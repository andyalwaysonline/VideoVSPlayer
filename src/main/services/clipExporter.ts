import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ExportClipOptions, ExportClipResult } from '../../shared/types';
import { getTempWorkDir, resolveFfmpegPath } from '../utils/paths';

const execFileAsync = promisify(execFile);

function buildSelectRangesExpression(frameIndices: number[]): string {
  if (frameIndices.length === 0) return '0';
  const sorted = [...frameIndices].sort((a, b) => a - b);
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

export async function exportAlignedVideoClips(
  options: ExportClipOptions,
  customFfmpegPath?: string
): Promise<ExportClipResult> {
  const startTime = Date.now();
  const ffmpegPath = resolveFfmpegPath(customFfmpegPath);
  fs.mkdirSync(options.outputDir, { recursive: true });

  const safeBase = options.baseName.replace(/[<>:"/\\|?*]+/g, '_');
  const refOutputPath = path.join(options.outputDir, `${safeBase}_aligned_ref.mp4`);
  const distOutputPath = path.join(options.outputDir, `${safeBase}_aligned_dist.mp4`);

  const crf = options.crf ?? 16;
  const encoder = options.codec === 'h264_qsv' ? 'h264_qsv' : 'libx264';
  const encArgs =
    encoder === 'h264_qsv'
      ? ['-c:v', 'h264_qsv', '-global_quality', String(crf)]
      : ['-c:v', 'libx264', '-preset', 'fast', '-crf', String(crf)];

  const { alignment } = options;
  const tmpDir = getTempWorkDir('export_filters');

  async function exportSingle(
    inputPath: string,
    outputPath: string,
    isRef: boolean
  ): Promise<void> {
    if (!alignment.hasMidClipDrops) {
      const startF = isRef ? alignment.refStartFrame : alignment.distStartFrame;
      const endF = startF + alignment.alignedFrameCount;
      await execFileAsync(
        ffmpegPath,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          inputPath,
          '-vf',
          `trim=start_frame=${startF}:end_frame=${endF},setpts=PTS-STARTPTS`,
          '-an',
          ...encArgs,
          '-pix_fmt',
          'yuv420p',
          '-fps_mode',
          'passthrough',
          outputPath,
        ],
        { timeout: 300000, windowsHide: true }
      );
      return;
    }

    // Mid-clip drops present: use compact range-compressed select filter script file
    const frameIndices = alignment.framePairs.map((p) => (isRef ? p.refFrame : p.distFrame));
    const expr = buildSelectRangesExpression(frameIndices);
    const scriptPath = path.join(
      tmpDir,
      `select_${isRef ? 'ref' : 'dist'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.txt`
    );
    fs.writeFileSync(scriptPath, `select='${expr}',setpts=N/FRAME_RATE/TB`, 'utf8');

    try {
      await execFileAsync(
        ffmpegPath,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          inputPath,
          '-/filter:v',
          scriptPath,
          '-an',
          ...encArgs,
          '-pix_fmt',
          'yuv420p',
          '-fps_mode',
          'passthrough',
          outputPath,
        ],
        { timeout: 300000, windowsHide: true }
      );
    } finally {
      try {
        if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
      } catch {
        // ignore cleanup
      }
    }
  }

  await Promise.all([
    exportSingle(options.refPath, refOutputPath, true),
    exportSingle(options.distPath, distOutputPath, false),
  ]);

  return {
    refOutputPath,
    distOutputPath,
    frameCount: alignment.alignedFrameCount,
    elapsedMs: Date.now() - startTime,
  };
}
