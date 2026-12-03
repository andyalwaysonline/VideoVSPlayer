import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type {
  AlignmentResult,
  EvaluationSummary,
  FrameMetricPoint,
  HardwareProfile,
  HwaccelType,
  MetricConfig,
  MetricStats,
  VideoProbeInfo,
} from '../../shared/types';
import { getTempWorkDir, resolveFfmpegPath } from '../utils/paths';
import { computeCompressionMetrics } from './ffprobe';
import { detectHardwareProfile } from './hardware';

export interface MetricProgressCallback {
  (data: {
    progress: number;
    message: string;
    fps?: number;
    etaSec?: number;
    activeDevice?: string;
  }): void;
}

export interface RunMetricsOptions {
  taskId: string;
  refVideo: VideoProbeInfo;
  distVideo: VideoProbeInfo;
  alignment: AlignmentResult;
  config: MetricConfig;
  hardware?: HardwareProfile;
  customFfmpegPath?: string;
  onProgress?: MetricProgressCallback;
}

export interface RunMetricsResult {
  summary: EvaluationSummary;
  frames: FrameMetricPoint[];
}

const activeTasks = new Map<string, { procs: Set<ChildProcess>; cancelled: boolean }>();

export function cancelMetricTask(taskId: string): void {
  const entry = activeTasks.get(taskId);
  if (!entry) return;
  entry.cancelled = true;
  for (const proc of entry.procs) {
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  entry.procs.clear();
}

function resolveVmafModel(config: MetricConfig, refVideo: VideoProbeInfo): string {
  if (config.vmafModel !== 'auto') return config.vmafModel;
  if (refVideo.width > 1920 || refVideo.height > 1080) {
    return 'vmaf_4k_v0.6.1';
  }
  return 'vmaf_v0.6.1';
}

function buildSelectRangeExpr(indices: number[]): string {
  if (indices.length === 0) return '0';
  const sorted = [...indices].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `eq(n,${start})` : `between(n,${start},${prev})`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `eq(n,${start})` : `between(n,${start},${prev})`);
  return ranges.join('+');
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((p / 100) * (sorted.length - 1))));
  return sorted[idx];
}

export function computeMetricStats(values: number[], precision = 3): MetricStats {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0) {
    return { mean: 0, harmonicMean: 0, min: 0, max: 0, median: 0, p5: 0, p1: 0 };
  }
  const sorted = [...clean].sort((a, b) => a - b);
  const sum = clean.reduce((acc, v) => acc + v, 0);
  const mean = sum / clean.length;

  // Netflix VMAF harmonic mean convention: n / sum(1 / (x_i + 1)) - 1 (handles 0 safely)
  const invSum = clean.reduce((acc, v) => acc + 1 / (Math.max(0, v) + 1), 0);
  const harmonicMean = Math.max(0, clean.length / invSum - 1);

  const round = (x: number) => Number(x.toFixed(precision));
  return {
    mean: round(mean),
    harmonicMean: round(harmonicMean),
    min: round(sorted[0]),
    max: round(sorted[sorted.length - 1]),
    median: round(percentile(sorted, 50)),
    p5: round(percentile(sorted, 5)),
    p1: round(percentile(sorted, 1)),
  };
}

interface RawVmafFrameEntry {
  frameNum: number;
  metrics: {
    vmaf?: number;
    psnr_y?: number;
    psnr?: number;
    float_ssim?: number;
    ssim?: number;
  };
}

interface ChunkRunSpec {
  chunkIndex: number;
  logicalStart: number; // relative pairIndex start (inclusive)
  logicalEnd: number; // relative pairIndex end (exclusive)
  guardBefore: number;
  guardAfter: number;
  refTrimStart: number;
  refTrimEnd: number;
  distTrimStart: number;
  distTrimEnd: number;
}

function runFfmpegChunk(options: {
  taskId: string;
  ffmpegPath: string;
  cwd: string;
  args: string[];
  onFrameUpdate?: (framesProcessed: number) => void;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const taskState = activeTasks.get(options.taskId);
    if (taskState?.cancelled) {
      reject(new Error('Task cancelled'));
      return;
    }

    const proc = spawn(options.ffmpegPath, options.args, {
      cwd: options.cwd,
      windowsHide: true,
    });
    taskState?.procs.add(proc);

    let stderr = '';
    let stdoutBuf = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('frame=')) {
          const n = Number(line.slice(6).trim());
          if (Number.isFinite(n) && n >= 0) {
            options.onFrameUpdate?.(n);
          }
        }
      }
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-4000);
    });

    proc.on('error', (err) => {
      taskState?.procs.delete(proc);
      reject(err);
    });

    proc.on('close', (code) => {
      taskState?.procs.delete(proc);
      if (taskState?.cancelled) {
        reject(new Error('Task cancelled'));
      } else if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg libvmaf worker failed (code ${code}): ${stderr.slice(-600)}`));
      }
    });
  });
}

export async function runMetricsEvaluation(options: RunMetricsOptions): Promise<RunMetricsResult> {
  const startTime = Date.now();
  const { taskId, refVideo, distVideo, alignment, config } = options;
  const hw = options.hardware ?? (await detectHardwareProfile({ customFfmpegPath: options.customFfmpegPath }));
  const ffmpegPath = resolveFfmpegPath(options.customFfmpegPath || hw.ffmpeg.ffmpegPath);
  const warnings: string[] = [];

  if (!hw.ffmpeg.hasLibvmaf) {
    throw new Error('Bundled FFmpeg does not include libvmaf filter.');
  }

  const totalFrames = alignment.alignedFrameCount;
  if (totalFrames <= 0) {
    throw new Error('Alignment contains 0 frames.');
  }

  const vmafModelUsed = resolveVmafModel(config, refVideo);
  const subsample = Math.max(1, Math.min(5, Math.round(config.subsample || 1)));
  const fps = refVideo.avgFps > 0 ? refVideo.avgFps : 25;

  // Color range & resolution consistency checks
  let distColorNorm = '';
  let refColorNorm = '';
  if (
    refVideo.colorRange !== 'unknown' &&
    distVideo.colorRange !== 'unknown' &&
    refVideo.colorRange !== distVideo.colorRange
  ) {
    warnings.push(
      `Color range mismatch detected (ref=${refVideo.colorRange}, dist=${distVideo.colorRange}); normalized both streams to TV/limited yuv420p for fair metric parity.`
    );
    distColorNorm = `,scale=in_range=${distVideo.colorRange}:out_range=tv`;
    refColorNorm = `,scale=in_range=${refVideo.colorRange}:out_range=tv`;
  }

  let distScaleNorm = '';
  if (distVideo.width !== refVideo.width || distVideo.height !== refVideo.height) {
    warnings.push(
      `Resolution mismatch (dist=${distVideo.width}x${distVideo.height}, ref=${refVideo.width}x${refVideo.height}); upscaling distorted stream via bicubic per Netflix VMAF specification.`
    );
    distScaleNorm = `,scale=${refVideo.width}:${refVideo.height}:flags=bicubic`;
  }

  // Decide hardware decode acceleration
  // For dual-input CPU libvmaf pipelines on Windows, D3D11VA handles dual-stream GPU decode +
  // automatic system-memory download cleanly without QSV surface-format limitations.
  let hwaccelUsed: HwaccelType = 'none';
  if (config.hwaccel === 'auto') {
    if (hw.ffmpeg.verifiedHwaccel === 'qsv' && hw.ffmpeg.availableHwaccels.includes('d3d11va')) {
      hwaccelUsed = 'd3d11va';
    } else {
      hwaccelUsed = hw.ffmpeg.verifiedHwaccel;
    }
  } else {
    hwaccelUsed = config.hwaccel;
  }

  // Decide worker parallelism
  const requestedChunks =
    config.parallelChunks === 'auto'
      ? hw.cpu.recommendedWorkers
      : Math.max(1, Math.min(8, Number(config.parallelChunks) || 1));

  // Enable chunked parallelism only on contiguous (non-dropped) alignments with >= 180 frames
  const canParallelize = !alignment.hasMidClipDrops && totalFrames >= 180 && requestedChunks > 1;
  const workerCount = canParallelize ? Math.min(requestedChunks, Math.floor(totalFrames / 60)) : 1;
  const threadsPerWorker = Math.max(1, Math.floor(hw.cpu.threads / workerCount));

  // Build libvmaf feature string
  const features: string[] = [];
  if (config.computePsnr !== false) features.push('name=psnr');
  if (config.computeSsim !== false) features.push('name=float_ssim');
  const featureOpt = features.length > 0 ? `:feature=${features.join('|')}` : '';

  const jobDir = path.join(getTempWorkDir('metrics'), `job_${taskId}_${Date.now()}`);
  fs.mkdirSync(jobDir, { recursive: true });

  const taskState = { procs: new Set<ChildProcess>(), cancelled: false };
  activeTasks.set(taskId, taskState);

  const activeDeviceLabel = `${workerCount}x Chunked libvmaf (${hw.cpu.threads}T CPU${hwaccelUsed !== 'none' ? ` + ${hwaccelUsed.toUpperCase()} Decode` : ''})`;

  const emitProgress = options.onProgress ?? (() => {});
  emitProgress({
    progress: 2,
    message: `Starting ${vmafModelUsed} (subsample=${subsample}) with ${workerCount} worker(s)...`,
    activeDevice: activeDeviceLabel,
  });

  const frameMetricsMap = new Map<number, FrameMetricPoint>();

  try {
    if (!alignment.hasMidClipDrops) {
      // Build chunk specs aligned to subsample boundaries with 1-frame (or S-frame) guard margins
      // so temporal motion2(t) = min(motion(t,t-1), motion(t,t+1)) matches single-process run bit-for-bit!
      const chunks: ChunkRunSpec[] = [];
      const rawStep = Math.ceil(totalFrames / workerCount);
      const chunkStep = Math.max(subsample, Math.ceil(rawStep / subsample) * subsample);

      for (let c = 0; c < workerCount; c++) {
        const logicalStart = c * chunkStep;
        if (logicalStart >= totalFrames) break;
        const logicalEnd =
          c === workerCount - 1 ? totalFrames : Math.min(totalFrames, (c + 1) * chunkStep);
        if (logicalEnd <= logicalStart) break;

        // Guard before must be a multiple of subsample so evaluated frame phase stays aligned!
        const guardBefore = logicalStart >= subsample ? subsample : 0;
        const guardAfter = logicalEnd < totalFrames ? 1 : 0;

        chunks.push({
          chunkIndex: c,
          logicalStart,
          logicalEnd,
          guardBefore,
          guardAfter,
          refTrimStart: alignment.refStartFrame + logicalStart - guardBefore,
          refTrimEnd: alignment.refStartFrame + logicalEnd + guardAfter,
          distTrimStart: alignment.distStartFrame + logicalStart - guardBefore,
          distTrimEnd: alignment.distStartFrame + logicalEnd + guardAfter,
        });
      }

      const chunkProgress = new Array<number>(chunks.length).fill(0);
      const reportAggregatedProgress = () => {
        const done = chunkProgress.reduce((a, b) => a + b, 0);
        const elapsedSec = Math.max(0.1, (Date.now() - startTime) / 1000);
        const curFps = done / elapsedSec;
        const remaining = Math.max(0, totalFrames - done);
        const etaSec = curFps > 0.1 ? remaining / curFps : undefined;
        const pct = Math.min(98, Math.round((done / totalFrames) * 95) + 2);
        emitProgress({
          progress: pct,
          message: `Computing PSNR / SSIM / VMAF (${Math.min(done, totalFrames)} / ${totalFrames} frames)`,
          fps: Number(curFps.toFixed(1)),
          etaSec: etaSec !== undefined ? Math.round(etaSec) : undefined,
          activeDevice: activeDeviceLabel,
        });
      };

      await Promise.all(
        chunks.map(async (chunk) => {
          const logFileName = `chunk_${chunk.chunkIndex}.json`;
          const filterComplex = [
            `[0:v]trim=start_frame=${chunk.distTrimStart}:end_frame=${chunk.distTrimEnd},setpts=PTS-STARTPTS${distScaleNorm}${distColorNorm},format=yuv420p[dist]`,
            `[1:v]trim=start_frame=${chunk.refTrimStart}:end_frame=${chunk.refTrimEnd},setpts=PTS-STARTPTS${refColorNorm},format=yuv420p[ref]`,
            `[dist][ref]libvmaf=model=version=${vmafModelUsed}${featureOpt}:n_threads=${threadsPerWorker}:n_subsample=${subsample}:log_fmt=json:log_path=${logFileName}`,
          ].join(';');

          const buildArgs = (hwType: HwaccelType): string[] => {
            const hwArgs = hwType !== 'none' ? ['-hwaccel', hwType] : [];
            return [
              '-hide_banner',
              '-loglevel',
              'error',
              '-nostats',
              '-progress',
              'pipe:1',
              ...hwArgs,
              '-i',
              distVideo.filePath,
              ...hwArgs,
              '-i',
              refVideo.filePath,
              '-filter_complex',
              filterComplex,
              '-f',
              'null',
              '-',
            ];
          };

          const initialChunkHw = hwaccelUsed;
          try {
            await runFfmpegChunk({
              taskId,
              ffmpegPath,
              cwd: jobDir,
              args: buildArgs(initialChunkHw),
              onFrameUpdate: (f) => {
                chunkProgress[chunk.chunkIndex] = Math.min(
                  chunk.logicalEnd - chunk.logicalStart,
                  Math.max(0, f - chunk.guardBefore)
                );
                reportAggregatedProgress();
              },
            });
          } catch (err) {
            if (taskState.cancelled || initialChunkHw === 'none') throw err;
            // Automatic fallback to software decode for this chunk if GPU decode failed on edge codec profile
            hwaccelUsed = 'none';
            await runFfmpegChunk({
              taskId,
              ffmpegPath,
              cwd: jobDir,
              args: buildArgs('none'),
              onFrameUpdate: (f) => {
                chunkProgress[chunk.chunkIndex] = Math.min(
                  chunk.logicalEnd - chunk.logicalStart,
                  Math.max(0, f - chunk.guardBefore)
                );
                reportAggregatedProgress();
              },
            });
          }

          // Parse chunk JSON and trim guard frames
          const rawJson = JSON.parse(fs.readFileSync(path.join(jobDir, logFileName), 'utf8'));
          const rawFrames: RawVmafFrameEntry[] = rawJson.frames || [];
          for (const entry of rawFrames) {
            const localFrame = entry.frameNum;
            const logicalIdx = chunk.logicalStart + (localFrame - chunk.guardBefore);
            if (logicalIdx < chunk.logicalStart || logicalIdx >= chunk.logicalEnd) continue;

            const pair = alignment.framePairs[logicalIdx];
            const m = entry.metrics || {};
            frameMetricsMap.set(logicalIdx, {
              pairIndex: logicalIdx,
              refFrame: pair?.refFrame ?? alignment.refStartFrame + logicalIdx,
              distFrame: pair?.distFrame ?? alignment.distStartFrame + logicalIdx,
              timeSec: Number((logicalIdx / fps).toFixed(3)),
              psnr: Number((m.psnr_y ?? m.psnr ?? 0).toFixed(3)),
              ssim: Number((m.float_ssim ?? m.ssim ?? 0).toFixed(5)),
              vmaf: Number((m.vmaf ?? 0).toFixed(3)),
              osdTimestamp: pair?.osdTimestamp,
            });
          }
        })
      );
    } else {
      // Mid-clip dropped frames path: feed exact 1:1 paired frame sets via -/filter_complex script file
      const distExpr = buildSelectRangeExpr(alignment.framePairs.map((p) => p.distFrame));
      const refExpr = buildSelectRangeExpr(alignment.framePairs.map((p) => p.refFrame));
      const logFileName = 'aligned_all.json';
      const filterScript = [
        `[0:v]select='${distExpr}',setpts=N/(${fps}*TB)${distScaleNorm}${distColorNorm},format=yuv420p[dist]`,
        `[1:v]select='${refExpr}',setpts=N/(${fps}*TB)${refColorNorm},format=yuv420p[ref]`,
        `[dist][ref]libvmaf=model=version=${vmafModelUsed}${featureOpt}:n_threads=${hw.cpu.threads}:n_subsample=${subsample}:log_fmt=json:log_path=${logFileName}`,
      ].join(';');

      const scriptPath = path.join(jobDir, 'vmaf_filter.txt');
      fs.writeFileSync(scriptPath, filterScript, 'utf8');

      const buildArgs = (hwType: HwaccelType): string[] => {
        const hwArgs = hwType !== 'none' ? ['-hwaccel', hwType] : [];
        return [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostats',
          '-progress',
          'pipe:1',
          ...hwArgs,
          '-i',
          distVideo.filePath,
          ...hwArgs,
          '-i',
          refVideo.filePath,
          '-/filter_complex',
          scriptPath,
          '-f',
          'null',
          '-',
        ];
      };

      const onFrame = (done: number) => {
        const elapsedSec = Math.max(0.1, (Date.now() - startTime) / 1000);
        const curFps = done / elapsedSec;
        const pct = Math.min(98, Math.round((done / totalFrames) * 95) + 2);
        emitProgress({
          progress: pct,
          message: `Computing PSNR / SSIM / VMAF (1:1 resynced ${Math.min(done, totalFrames)} / ${totalFrames})`,
          fps: Number(curFps.toFixed(1)),
          etaSec: curFps > 0.1 ? Math.round(Math.max(0, totalFrames - done) / curFps) : undefined,
          activeDevice: `1:1 Resynced libvmaf (${hw.cpu.threads}T CPU)`,
        });
      };

      try {
        await runFfmpegChunk({ taskId, ffmpegPath, cwd: jobDir, args: buildArgs(hwaccelUsed), onFrameUpdate: onFrame });
      } catch (err) {
        if (taskState.cancelled || hwaccelUsed === 'none') throw err;
        hwaccelUsed = 'none';
        await runFfmpegChunk({ taskId, ffmpegPath, cwd: jobDir, args: buildArgs('none'), onFrameUpdate: onFrame });
      }

      const rawJson = JSON.parse(fs.readFileSync(path.join(jobDir, logFileName), 'utf8'));
      const rawFrames: RawVmafFrameEntry[] = rawJson.frames || [];
      for (const entry of rawFrames) {
        const logicalIdx = entry.frameNum;
        if (logicalIdx < 0 || logicalIdx >= alignment.framePairs.length) continue;
        const pair = alignment.framePairs[logicalIdx];
        const m = entry.metrics || {};
        frameMetricsMap.set(logicalIdx, {
          pairIndex: logicalIdx,
          refFrame: pair.refFrame,
          distFrame: pair.distFrame,
          timeSec: Number((logicalIdx / fps).toFixed(3)),
          psnr: Number((m.psnr_y ?? m.psnr ?? 0).toFixed(3)),
          ssim: Number((m.float_ssim ?? m.ssim ?? 0).toFixed(5)),
          vmaf: Number((m.vmaf ?? 0).toFixed(3)),
          osdTimestamp: pair.osdTimestamp,
        });
      }
    }

    const frames = Array.from(frameMetricsMap.values()).sort((a, b) => a.pairIndex - b.pairIndex);
    const psnrStats = computeMetricStats(frames.map((f) => f.psnr), 3);
    const ssimStats = computeMetricStats(frames.map((f) => f.ssim), 5);
    const vmafStats = computeMetricStats(frames.map((f) => f.vmaf), 3);

    // Top-5 worst VMAF frames
    const sortedByVmaf = [...frames].sort((a, b) => a.vmaf - b.vmaf);
    const worstFrames = sortedByVmaf.slice(0, 5);
    const medianFrame =
      sortedByVmaf.length > 0 ? sortedByVmaf[Math.floor(sortedByVmaf.length / 2)] : null;

    const comp = computeCompressionMetrics(refVideo, distVideo);
    const elapsedMs = Date.now() - startTime;
    const processingFps = Number(((totalFrames / Math.max(1, elapsedMs)) * 1000).toFixed(2));

    const summary: EvaluationSummary = {
      psnr: psnrStats,
      ssim: ssimStats,
      vmaf: vmafStats,
      vmafModelUsed,
      subsampleUsed: subsample,
      hwaccelUsed,
      parallelWorkersUsed: workerCount,
      totalAlignedFrames: totalFrames,
      evaluatedFrames: frames.length,
      elapsedMs,
      processingFps,
      worstFrames,
      medianFrame,
      compressionRatio: comp.compressionRatio,
      sizeSavingsPercent: comp.sizeSavingsPercent,
      bitrateRatio: comp.bitrateRatio,
      bitrateSavingsPercent: comp.bitrateSavingsPercent,
      warnings,
    };

    emitProgress({
      progress: 100,
      message: `Evaluation complete: VMAF ${vmafStats.mean.toFixed(2)}, PSNR ${psnrStats.mean.toFixed(2)} dB, SSIM ${ssimStats.mean.toFixed(4)}`,
      fps: processingFps,
      etaSec: 0,
      activeDevice: activeDeviceLabel,
    });

    return { summary, frames };
  } finally {
    activeTasks.delete(taskId);
    try {
      fs.rmSync(jobDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}
