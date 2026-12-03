import { spawn } from 'node:child_process';
import type {
  AlignmentConfig,
  AlignmentResult,
  FramePair,
  HwaccelType,
  OcrCorner,
  OcrTimestampSample,
  VideoProbeInfo,
} from '../../shared/types';
import { resolveFfmpegPath } from '../utils/paths';
import { probeVideo } from './ffprobe';
import { npuOcrEngine } from './npuOcr';

export interface AlignmentProgressCallback {
  (progress: number, message: string, activeDevice?: string): void;
}

export interface RunAlignmentOptions {
  refPath: string;
  distPath: string;
  refProbe?: VideoProbeInfo;
  distProbe?: VideoProbeInfo;
  config: AlignmentConfig;
  hwaccel?: HwaccelType;
  preferredOcrDevice?: 'auto' | 'NPU' | 'GPU' | 'CPU';
  customFfmpegPath?: string;
  customFfprobePath?: string;
  onProgress?: AlignmentProgressCallback;
}

function runFfmpegToBuffer(ffmpegPath: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    const chunks: Buffer[] = [];
    let stderr = '';

    proc.stdout.on('data', (d: Buffer) => chunks.push(d));
    proc.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) {
        resolve(Buffer.concat(chunks));
      } else {
        reject(new Error(`FFmpeg frame extract failed (code ${code}): ${stderr.slice(-500)}`));
      }
    });
  });
}

async function extractGrayFrameRange(options: {
  ffmpegPath: string;
  filePath: string;
  startFrame: number;
  count: number;
  width: number;
  height: number;
  hwaccel?: HwaccelType;
}): Promise<Uint8Array[]> {
  const { ffmpegPath, filePath, startFrame, count, width, height, hwaccel } = options;
  if (count <= 0) return [];
  const endFrame = startFrame + count;
  const hwArgs = hwaccel && hwaccel !== 'none' ? ['-hwaccel', hwaccel] : [];
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    ...hwArgs,
    '-i',
    filePath,
    '-vf',
    `trim=start_frame=${startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS,scale=${width}:${height}:flags=fast_bilinear,format=gray`,
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'gray',
    'pipe:1',
  ];

  let buf: Buffer;
  try {
    buf = await runFfmpegToBuffer(ffmpegPath, args);
  } catch {
    // Fallback without hwaccel in case codec/profile doesn't support it
    const swArgs = args.filter((a, idx) => a !== '-hwaccel' && args[idx - 1] !== '-hwaccel');
    buf = await runFfmpegToBuffer(ffmpegPath, swArgs);
  }

  const frameSize = width * height;
  const actualCount = Math.floor(buf.length / frameSize);
  const frames: Uint8Array[] = [];
  for (let i = 0; i < actualCount; i++) {
    frames.push(new Uint8Array(buf.buffer, buf.byteOffset + i * frameSize, frameSize));
  }
  return frames;
}

async function extractSampleRgbFrames(options: {
  ffmpegPath: string;
  filePath: string;
  video: VideoProbeInfo;
  sampleWidth: number;
  sampleHeight: number;
  maxDurationSec: number;
  sampleFps: number;
  hwaccel?: HwaccelType;
}): Promise<Array<{ frame: number; timeSec: number; rgb: Buffer }>> {
  const { ffmpegPath, filePath, video, sampleWidth, sampleHeight, maxDurationSec, sampleFps, hwaccel } =
    options;
  const spanSec = Math.min(video.durationSec, maxDurationSec);
  const fps = video.avgFps > 0 ? video.avgFps : 25;
  const stepFrames = Math.max(1, Math.round(fps / sampleFps));
  const maxFrame = Math.min(video.frameCount - 1, Math.floor(spanSec * fps));
  const indices: number[] = [];
  for (let f = 0; f <= maxFrame; f += stepFrames) {
    indices.push(f);
  }
  if (indices.length === 0) indices.push(0);

  // Limit to at most 16 OCR samples for speed (spread across span)
  let selected = indices;
  if (selected.length > 16) {
    const stride = selected.length / 16;
    selected = Array.from({ length: 16 }, (_, i) => indices[Math.min(indices.length - 1, Math.floor(i * stride))]);
  }

  const selectExpr = selected.map((idx) => `eq(n\\,${idx})`).join('+');
  const hwArgs = hwaccel && hwaccel !== 'none' ? ['-hwaccel', hwaccel] : [];
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    ...hwArgs,
    '-i',
    filePath,
    '-vf',
    `select='${selectExpr}',scale=${sampleWidth}:${sampleHeight}:flags=bilinear,format=rgb24`,
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ];

  let buf: Buffer;
  try {
    buf = await runFfmpegToBuffer(ffmpegPath, args);
  } catch {
    const swArgs = args.filter((a, idx) => a !== '-hwaccel' && args[idx - 1] !== '-hwaccel');
    buf = await runFfmpegToBuffer(ffmpegPath, swArgs);
  }

  const frameBytes = sampleWidth * sampleHeight * 3;
  const outCount = Math.min(selected.length, Math.floor(buf.length / frameBytes));
  const out: Array<{ frame: number; timeSec: number; rgb: Buffer }> = [];
  for (let i = 0; i < outCount; i++) {
    const frameIdx = selected[i];
    const timeSec =
      video.ptsList && video.ptsList[frameIdx] !== undefined
        ? video.ptsList[frameIdx]
        : frameIdx / fps;
    out.push({
      frame: frameIdx,
      timeSec,
      rgb: Buffer.from(buf.subarray(i * frameBytes, (i + 1) * frameBytes)),
    });
  }
  return out;
}

export function computeZncc(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += a[i];
    sumB += b[i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;

  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  const denom = Math.sqrt(varA * varB);
  if (denom < 1e-6) return varA < 1e-6 && varB < 1e-6 ? 1 : 0;
  return cov / denom;
}

export function computeBlockSsim(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number
): number {
  const blockSize = 8;
  const c1 = 6.5025; // (0.01 * 255)^2
  const c2 = 58.5225; // (0.03 * 255)^2
  let ssimSum = 0;
  let blocks = 0;

  for (let by = 0; by + blockSize <= height; by += blockSize) {
    for (let bx = 0; bx + blockSize <= width; bx += blockSize) {
      let sumA = 0;
      let sumB = 0;
      for (let y = 0; y < blockSize; y++) {
        const row = (by + y) * width + bx;
        for (let x = 0; x < blockSize; x++) {
          sumA += a[row + x];
          sumB += b[row + x];
        }
      }
      const n = blockSize * blockSize;
      const muA = sumA / n;
      const muB = sumB / n;
      let varA = 0;
      let varB = 0;
      let cov = 0;
      for (let y = 0; y < blockSize; y++) {
        const row = (by + y) * width + bx;
        for (let x = 0; x < blockSize; x++) {
          const da = a[row + x] - muA;
          const db = b[row + x] - muB;
          varA += da * da;
          varB += db * db;
          cov += da * db;
        }
      }
      varA /= n - 1;
      varB /= n - 1;
      cov /= n - 1;
      const ssim =
        ((2 * muA * muB + c1) * (2 * cov + c2)) /
        ((muA * muA + muB * muB + c1) * (varA + varB + c2));
      ssimSum += ssim;
      blocks++;
    }
  }
  return blocks > 0 ? ssimSum / blocks : 0;
}

function computeCombinedSim(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number
): number {
  const zncc = computeZncc(a, b);
  const ssim = computeBlockSsim(a, b, width, height);
  return 0.65 * zncc + 0.35 * ssim;
}

// 64-bit DCT pHash + 16x16 normalized luma vector for fast pure-visual coarse alignment
interface VisualFingerprint {
  timeSec: number;
  frame: number;
  phash: bigint;
  luma16: Float32Array;
}

const COS_TABLE_32: Float64Array[] = Array.from({ length: 8 }, (_, u) => {
  const row = new Float64Array(32);
  for (let x = 0; x < 32; x++) {
    row[x] = Math.cos(((2 * x + 1) * u * Math.PI) / 64);
  }
  return row;
});

function buildFingerprint(gray64: Uint8Array, frame: number, timeSec: number): VisualFingerprint {
  // Downsample 64x64 -> 16x16 luma vector (zero-mean, unit-norm)
  const luma16 = new Float32Array(256);
  let mean = 0;
  for (let ty = 0; ty < 16; ty++) {
    for (let tx = 0; tx < 16; tx++) {
      let s = 0;
      for (let dy = 0; dy < 4; dy++) {
        const row = (ty * 4 + dy) * 64 + tx * 4;
        s += gray64[row] + gray64[row + 1] + gray64[row + 2] + gray64[row + 3];
      }
      const val = s / 16;
      luma16[ty * 16 + tx] = val;
      mean += val;
    }
  }
  mean /= 256;
  let normSq = 0;
  for (let i = 0; i < 256; i++) {
    luma16[i] -= mean;
    normSq += luma16[i] * luma16[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  for (let i = 0; i < 256; i++) luma16[i] /= norm;

  // Downsample 64x64 -> 32x32 for top-left 8x8 2D DCT pHash
  const g32 = new Float64Array(1024);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const r0 = y * 2 * 64 + x * 2;
      const r1 = (y * 2 + 1) * 64 + x * 2;
      g32[y * 32 + x] = (gray64[r0] + gray64[r0 + 1] + gray64[r1] + gray64[r1 + 1]) * 0.25;
    }
  }

  // Separable 2D DCT for u,v in 0..7
  const tmp = new Float64Array(32 * 8);
  for (let y = 0; y < 32; y++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      const cosU = COS_TABLE_32[u];
      const rowOff = y * 32;
      for (let x = 0; x < 32; x++) sum += g32[rowOff + x] * cosU[x];
      tmp[y * 8 + u] = sum;
    }
  }
  const dct64 = new Float64Array(64);
  for (let v = 0; v < 8; v++) {
    const cosV = COS_TABLE_32[v];
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let y = 0; y < 32; y++) sum += tmp[y * 8 + u] * cosV[y];
      dct64[v * 8 + u] = sum;
    }
  }

  // Median of AC coefficients (exclude DC at 0)
  const ac = Array.from(dct64.subarray(1)).sort((a, b) => a - b);
  const med = ac[Math.floor(ac.length / 2)];
  let hash = 0n;
  for (let i = 0; i < 64; i++) {
    if (dct64[i] > med) {
      hash |= 1n << BigInt(i);
    }
  }

  return { frame, timeSec, phash: hash, luma16 };
}

function hammingDistance64(a: bigint, b: bigint): number {
  let x = a ^ b;
  let count = 0;
  while (x > 0n) {
    x &= x - 1n;
    count++;
  }
  return count;
}

function fingerprintSimilarity(a: VisualFingerprint, b: VisualFingerprint): number {
  let dot = 0;
  for (let i = 0; i < 256; i++) dot += a.luma16[i] * b.luma16[i];
  const phashSim = 1 - hammingDistance64(a.phash, b.phash) / 64;
  return 0.72 * dot + 0.28 * phashSim;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

async function runCoarseVisualAlignment(options: {
  ffmpegPath: string;
  refPath: string;
  distPath: string;
  refVideo: VideoProbeInfo;
  distVideo: VideoProbeInfo;
  searchWindowSec: number;
  hwaccel?: HwaccelType;
}): Promise<{ coarseOffsetSec: number; score: number }> {
  const { ffmpegPath, refPath, distPath, refVideo, distVideo, searchWindowSec, hwaccel } = options;
  const sampleFps = 2;
  const maxSpan = Math.min(Math.max(searchWindowSec * 2, 20), Math.max(refVideo.durationSec, distVideo.durationSec));

  async function extractFingerprints(filePath: string, video: VideoProbeInfo): Promise<VisualFingerprint[]> {
    const fps = video.avgFps > 0 ? video.avgFps : 25;
    const step = Math.max(1, Math.round(fps / sampleFps));
    const maxF = Math.min(video.frameCount - 1, Math.floor(maxSpan * fps));
    const hwArgs = hwaccel && hwaccel !== 'none' ? ['-hwaccel', hwaccel] : [];
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      ...hwArgs,
      '-i',
      filePath,
      '-vf',
      `select='not(mod(n\\,${step}))*lte(n\\,${maxF})',scale=64:64:flags=fast_bilinear,format=gray`,
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ];
    let buf: Buffer;
    try {
      buf = await runFfmpegToBuffer(ffmpegPath, args);
    } catch {
      const swArgs = args.filter((a, idx) => a !== '-hwaccel' && args[idx - 1] !== '-hwaccel');
      buf = await runFfmpegToBuffer(ffmpegPath, swArgs);
    }
    const frameBytes = 64 * 64;
    const n = Math.floor(buf.length / frameBytes);
    const fpsOut: VisualFingerprint[] = [];
    for (let i = 0; i < n; i++) {
      const frameIdx = i * step;
      const gray = new Uint8Array(buf.buffer, buf.byteOffset + i * frameBytes, frameBytes);
      fpsOut.push(buildFingerprint(gray, frameIdx, frameIdx / fps));
    }
    return fpsOut;
  }

  const [refFps, distFps] = await Promise.all([
    extractFingerprints(refPath, refVideo),
    extractFingerprints(distPath, distVideo),
  ]);

  if (refFps.length < 2 || distFps.length < 2) {
    return { coarseOffsetSec: 0, score: 0 };
  }

  const maxLagSamples = Math.min(
    Math.ceil(searchWindowSec * sampleFps),
    Math.max(refFps.length, distFps.length) - 3
  );
  let bestLag = 0;
  let bestScore = -Infinity;

  for (let lag = -maxLagSamples; lag <= maxLagSamples; lag++) {
    const rStart = Math.max(0, lag);
    const dStart = Math.max(0, -lag);
    const overlap = Math.min(refFps.length - rStart, distFps.length - dStart);
    if (overlap < Math.min(4, Math.min(refFps.length, distFps.length))) continue;

    let sum = 0;
    for (let k = 0; k < overlap; k++) {
      sum += fingerprintSimilarity(refFps[rStart + k], distFps[dStart + k]);
    }
    const avg = sum / overlap;
    if (avg > bestScore) {
      bestScore = avg;
      bestLag = lag;
    }
  }

  const refStepSec = refFps.length > 1 ? refFps[1].timeSec - refFps[0].timeSec : 1 / sampleFps;
  return {
    coarseOffsetSec: bestLag * refStepSec,
    score: bestScore,
  };
}

// Endpoint-constrained Banded Monotonic DP to align ref[0..R-1] and dist[0..D-1]
// when mid-clip dropped frames exist.
function monotonicDpAlign(
  refFrames: Uint8Array[],
  distFrames: Uint8Array[],
  refOffset: number,
  distOffset: number
): {
  pairs: Array<{ refFrame: number; distFrame: number; similarity: number }>;
  droppedRef: number[];
  droppedDist: number[];
} {
  const R = refFrames.length;
  const D = distFrames.length;
  if (R === 0 || D === 0) {
    return { pairs: [], droppedRef: [], droppedDist: [] };
  }

  const delta = R - D;
  const band = Math.abs(delta) + 6;
  const NEG_INF = -1e12;

  // DP dimensions (R+1) x (D+1), sparse-banded via flat arrays
  const stride = D + 1;
  const dp = new Float64Array((R + 1) * stride);
  const trace = new Uint8Array((R + 1) * stride); // 1=match, 2=skipRef(i-1,j), 3=skipDist(i,j-1)
  dp.fill(NEG_INF);
  dp[0] = 0;

  // Small penalty for skipping in the opposite direction of known net drop, preventing bogus double-skips
  const skipRefPenalty = delta >= 0 ? 0.0 : 0.45;
  const skipDistPenalty = delta <= 0 ? 0.0 : 0.45;

  for (let i = 0; i <= R; i++) {
    const jMin = Math.max(0, i - Math.max(0, delta) - band);
    const jMax = Math.min(D, i - Math.min(0, delta) + band);
    for (let j = jMin; j <= jMax; j++) {
      if (i === 0 && j === 0) continue;
      let best = NEG_INF;
      let dir = 0;

      if (i > 0 && j > 0 && dp[(i - 1) * stride + (j - 1)] > NEG_INF / 2) {
        const sim = computeZncc(refFrames[i - 1], distFrames[j - 1]);
        const val = dp[(i - 1) * stride + (j - 1)] + sim;
        if (val > best) {
          best = val;
          dir = 1;
        }
      }
      if (i > 0 && dp[(i - 1) * stride + j] > NEG_INF / 2) {
        const val = dp[(i - 1) * stride + j] - skipRefPenalty;
        if (val > best) {
          best = val;
          dir = 2;
        }
      }
      if (j > 0 && dp[i * stride + (j - 1)] > NEG_INF / 2) {
        const val = dp[i * stride + (j - 1)] - skipDistPenalty;
        if (val > best) {
          best = val;
          dir = 3;
        }
      }
      dp[i * stride + j] = best;
      trace[i * stride + j] = dir;
    }
  }

  // Backtrack from (R, D) -> (0, 0)
  const pairs: Array<{ refFrame: number; distFrame: number; similarity: number }> = [];
  const droppedRef: number[] = [];
  const droppedDist: number[] = [];

  let i = R;
  let j = D;
  while (i > 0 || j > 0) {
    const dir = trace[i * stride + j];
    if (dir === 1) {
      const sim = computeZncc(refFrames[i - 1], distFrames[j - 1]);
      pairs.push({
        refFrame: refOffset + (i - 1),
        distFrame: distOffset + (j - 1),
        similarity: Number(sim.toFixed(4)),
      });
      i--;
      j--;
    } else if (dir === 2 || j === 0) {
      droppedRef.push(refOffset + (i - 1));
      i--;
    } else {
      droppedDist.push(distOffset + (j - 1));
      j--;
    }
  }

  pairs.reverse();
  droppedRef.reverse();
  droppedDist.reverse();
  return { pairs, droppedRef, droppedDist };
}

export async function runAutoAlignment(options: RunAlignmentOptions): Promise<AlignmentResult> {
  const startTime = Date.now();
  const ffmpegPath = resolveFfmpegPath(options.customFfmpegPath);
  const warnings: string[] = [];
  const emit = options.onProgress ?? (() => {});

  emit(5, 'Probing reference and compressed video streams...');
  const [refVideo, distVideo] = await Promise.all([
    options.refProbe ??
      probeVideo(options.refPath, {
        customFfprobePath: options.customFfprobePath,
        includePts: true,
      }),
    options.distProbe ??
      probeVideo(options.distPath, {
        customFfprobePath: options.customFfprobePath,
        includePts: true,
      }),
  ]);

  const fps = refVideo.avgFps > 0 ? refVideo.avgFps : 25;
  if (Math.abs(refVideo.avgFps - distVideo.avgFps) > 0.5) {
    warnings.push(
      `Frame rate difference detected (ref=${refVideo.avgFps} fps, dist=${distVideo.avgFps} fps)`
    );
  }
  if (refVideo.isVfr || distVideo.isVfr) {
    warnings.push('Variable frame rate (VFR) or PTS irregularity detected; enabling mid-clip resync.');
  }

  const searchWindowSec = options.config.searchWindowSec ?? 30;
  let method: AlignmentResult['method'] = 'visual-phash';
  let ocrBackendUsed: string | undefined;
  let osdDetected = false;
  let osdCorner: OcrCorner | undefined;
  let osdSamplesRef: OcrTimestampSample[] = [];
  let osdSamplesDist: OcrTimestampSample[] = [];
  let coarseOffsetSec = 0;

  // =========================================================================
  // STAGE 1: Coarse Alignment (NPU/GPU OSD OCR -> Automatic Visual Fallback)
  // =========================================================================
  if (options.config.mode !== 'visual') {
    emit(15, 'Stage 1: Scanning OSD timestamps with NPU/GPU PP-OCRv4...', 'NPU/GPU OCR');

    // Scale OCR frames to max 1280px width to keep OSD crisp while minimizing decode overhead
    const ocrScale = Math.min(1, 1280 / Math.max(1, refVideo.width));
    const ocrW = Math.max(320, Math.round((refVideo.width * ocrScale) / 2) * 2);
    const ocrH = Math.max(180, Math.round((refVideo.height * ocrScale) / 2) * 2);

    const [refSamplesRaw, distSamplesRaw] = await Promise.all([
      extractSampleRgbFrames({
        ffmpegPath,
        filePath: options.refPath,
        video: refVideo,
        sampleWidth: ocrW,
        sampleHeight: ocrH,
        maxDurationSec: Math.min(refVideo.durationSec, Math.max(16, searchWindowSec)),
        sampleFps: 1,
        hwaccel: options.hwaccel,
      }),
      extractSampleRgbFrames({
        ffmpegPath,
        filePath: options.distPath,
        video: distVideo,
        sampleWidth: ocrW,
        sampleHeight: ocrH,
        maxDurationSec: Math.min(distVideo.durationSec, Math.max(16, searchWindowSec)),
        sampleFps: 1,
        hwaccel: options.hwaccel,
      }),
    ]);

    let hintCorner: OcrCorner | undefined = options.config.customRoi ? 'custom' : undefined;
    const preferredOcr = options.preferredOcrDevice ?? 'auto';

    // Probe reference samples
    for (let i = 0; i < refSamplesRaw.length; i++) {
      const s = refSamplesRaw[i];
      const res = await npuOcrEngine.detectOsdTimestampInFrame(s.rgb, ocrW, ocrH, {
        customRoi: options.config.customRoi,
        hintCorner,
        preferredDevice: preferredOcr,
      });
      if (res) {
        ocrBackendUsed = res.backend;
        if (!hintCorner) hintCorner = res.corner;
        osdCorner = res.corner;
        osdSamplesRef.push({
          frame: s.frame,
          timeSec: s.timeSec,
          text: res.normalizedText,
          parsedEpochMs: res.parsedEpochMs,
          confidence: res.confidence,
          corner: res.corner,
        });
      } else if (i >= 2 && osdSamplesRef.length === 0) {
        // Early exit if first 3 frames have no readable OSD
        break;
      }
    }

    // Probe distorted samples only if ref had OSD
    if (osdSamplesRef.length >= 2) {
      for (let i = 0; i < distSamplesRaw.length; i++) {
        const s = distSamplesRaw[i];
        const res = await npuOcrEngine.detectOsdTimestampInFrame(s.rgb, ocrW, ocrH, {
          customRoi: options.config.customRoi,
          hintCorner,
          preferredDevice: preferredOcr,
        });
        if (res) {
          ocrBackendUsed = res.backend;
          osdSamplesDist.push({
            frame: s.frame,
            timeSec: s.timeSec,
            text: res.normalizedText,
            parsedEpochMs: res.parsedEpochMs,
            confidence: res.confidence,
            corner: res.corner,
          });
        } else if (i >= 2 && osdSamplesDist.length === 0) {
          break;
        }
      }
    }

    if (osdSamplesRef.length >= 2 && osdSamplesDist.length >= 2) {
      // Implied wall-clock start time for each clip: W0 = osdEpochMs - videoTimeSec * 1000
      const refW0s = osdSamplesRef.map((s) => s.parsedEpochMs - s.timeSec * 1000);
      const distW0s = osdSamplesDist.map((s) => s.parsedEpochMs - s.timeSec * 1000);
      const medRefW0 = median(refW0s);
      const medDistW0 = median(distW0s);
      const candidateOffset = (medDistW0 - medRefW0) / 1000;

      // Sanity check that the clips actually overlap in time
      if (
        candidateOffset > -(distVideo.durationSec - 0.5) &&
        candidateOffset < refVideo.durationSec - 0.5
      ) {
        coarseOffsetSec = candidateOffset;
        method = 'osd-ocr';
        osdDetected = true;
      } else {
        warnings.push(
          `OSD timestamps did not overlap (${candidateOffset.toFixed(2)}s); falling back to visual fingerprint alignment.`
        );
      }
    }
  }

  if (!osdDetected) {
    emit(30, 'Stage 1: Running visual fingerprint (DCT pHash + luma) coarse alignment...', 'CPU Visual');
    const vis = await runCoarseVisualAlignment({
      ffmpegPath,
      refPath: options.refPath,
      distPath: options.distPath,
      refVideo,
      distVideo,
      searchWindowSec,
      hwaccel: options.hwaccel,
    });
    coarseOffsetSec = vis.coarseOffsetSec;
    method = 'visual-phash';
  }

  // =========================================================================
  // STAGE 2: Frame-Level Fine Alignment (320x180 Gray ZNCC + Block SSIM)
  // =========================================================================
  emit(
    55,
    `Stage 2: Frame-exact fine alignment around offset ${coarseOffsetSec.toFixed(2)}s...`,
    options.hwaccel && options.hwaccel !== 'none' ? options.hwaccel.toUpperCase() : 'CPU'
  );

  const FINE_W = 320;
  const FINE_H = 180;
  const L0 = Math.round(coarseOffsetSec * fps);
  const searchRadius = Math.min(75, Math.max(35, Math.round(fps * 2.5)));
  const minLag = Math.max(-(distVideo.frameCount - 15), L0 - searchRadius);
  const maxLag = Math.min(refVideo.frameCount - 15, L0 + searchRadius);

  const verifySpan = Math.min(40, Math.floor(Math.min(refVideo.frameCount, distVideo.frameCount) * 0.4));
  const refWindowStart = Math.max(0, minLag);
  const refWindowEnd = Math.min(refVideo.frameCount, Math.max(0, maxLag) + verifySpan);
  const distWindowStart = Math.max(0, -maxLag);
  const distWindowEnd = Math.min(distVideo.frameCount, Math.max(0, -minLag) + verifySpan);

  const [refFineFrames, distFineFrames] = await Promise.all([
    extractGrayFrameRange({
      ffmpegPath,
      filePath: options.refPath,
      startFrame: refWindowStart,
      count: Math.max(1, refWindowEnd - refWindowStart),
      width: FINE_W,
      height: FINE_H,
      hwaccel: options.hwaccel,
    }),
    extractGrayFrameRange({
      ffmpegPath,
      filePath: options.distPath,
      startFrame: distWindowStart,
      count: Math.max(1, distWindowEnd - distWindowStart),
      width: FINE_W,
      height: FINE_H,
      hwaccel: options.hwaccel,
    }),
  ]);

  let bestLagStart = L0;
  let bestStartSim = -Infinity;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const rAbsStart = Math.max(0, lag);
    const dAbsStart = Math.max(0, -lag);
    const rRel = rAbsStart - refWindowStart;
    const dRel = dAbsStart - distWindowStart;
    const avail = Math.min(refFineFrames.length - rRel, distFineFrames.length - dRel, verifySpan);
    if (avail < 5) continue;

    // Sample up to 12 frames across the start verification span (step 3)
    const step = Math.max(1, Math.floor(avail / 12));
    let sumSim = 0;
    let count = 0;
    for (let k = 0; k < avail; k += step) {
      sumSim += computeCombinedSim(
        refFineFrames[rRel + k],
        distFineFrames[dRel + k],
        FINE_W,
        FINE_H
      );
      count++;
    }
    const avgSim = sumSim / Math.max(1, count);
    if (avgSim > bestStartSim) {
      bestStartSim = avgSim;
      bestLagStart = lag;
    }
  }

  let refStartFrame = Math.max(0, bestLagStart);
  let distStartFrame = Math.max(0, -bestLagStart);
  const initialOverlap = Math.min(
    refVideo.frameCount - refStartFrame,
    distVideo.frameCount - distStartFrame
  );

  if (initialOverlap <= 0) {
    throw new Error('Could not find valid overlapping frames between reference and compressed videos.');
  }

  // =========================================================================
  // STAGE 3: End Boundary Check & Mid-Clip Dropped Frame / VFR Resync
  // =========================================================================
  emit(75, 'Stage 3: Checking end boundary & mid-clip dropped frames...');

  const RESYNC_W = 160;
  const RESYNC_H = 90;
  let hasMidClipDrops = false;
  let framePairs: FramePair[] = [];
  let droppedRefFrames: number[] = [];
  let droppedDistFrames: number[] = [];
  let endSimilarity = bestStartSim;

  const enableResync = options.config.enableMidClipResync !== false;

  // Probe the end of the overlap to check if total lag drifted (caused by mid-clip dropped frames!)
  let bestLagEnd = bestLagStart;
  if (enableResync && initialOverlap >= 30) {
    const endCheckLen = Math.min(18, Math.floor(initialOverlap / 4));
    const endDriftRadius = Math.min(20, Math.max(8, Math.round(initialOverlap * 0.08)));

    // Pick a target near the end of the shorter remaining clip
    const distAnchorEnd = Math.max(
      distStartFrame + 10,
      Math.min(distVideo.frameCount - endCheckLen - 2, distStartFrame + initialOverlap - endCheckLen - 2)
    );
    const expectedRefAtEnd = distAnchorEnd + bestLagStart;
    const rWinS = Math.max(refStartFrame, expectedRefAtEnd - endDriftRadius);
    const rWinE = Math.min(refVideo.frameCount, expectedRefAtEnd + endDriftRadius + endCheckLen);
    const dWinS = Math.max(distStartFrame, distAnchorEnd);
    const dWinE = Math.min(distVideo.frameCount, distAnchorEnd + endCheckLen);

    const [rEndBufs, dEndBufs] = await Promise.all([
      extractGrayFrameRange({
        ffmpegPath,
        filePath: options.refPath,
        startFrame: rWinS,
        count: Math.max(1, rWinE - rWinS),
        width: RESYNC_W,
        height: RESYNC_H,
        hwaccel: options.hwaccel,
      }),
      extractGrayFrameRange({
        ffmpegPath,
        filePath: options.distPath,
        startFrame: dWinS,
        count: Math.max(1, dWinE - dWinS),
        width: RESYNC_W,
        height: RESYNC_H,
        hwaccel: options.hwaccel,
      }),
    ]);

    let bestEndSim = -Infinity;
    for (let lag = bestLagStart - endDriftRadius; lag <= bestLagStart + endDriftRadius; lag++) {
      const rStartIdx = dWinS + lag - rWinS;
      if (rStartIdx < 0 || rStartIdx + dEndBufs.length > rEndBufs.length) continue;
      let s = 0;
      const step = Math.max(1, Math.floor(dEndBufs.length / 8));
      let cnt = 0;
      for (let k = 0; k < dEndBufs.length; k += step) {
        s += computeZncc(rEndBufs[rStartIdx + k], dEndBufs[k]);
        cnt++;
      }
      const avg = s / Math.max(1, cnt);
      if (avg > bestEndSim) {
        bestEndSim = avg;
        bestLagEnd = lag;
      }
    }
    if (bestEndSim > -1) {
      endSimilarity = bestEndSim;
    }
  }

  const lagDrifted = bestLagEnd !== bestLagStart;
  const needsResync =
    enableResync &&
    (lagDrifted ||
      refVideo.droppedFrameHints.length > 0 ||
      distVideo.droppedFrameHints.length > 0 ||
      endSimilarity < 0.88);

  if (needsResync && initialOverlap <= 6000) {
    emit(84, `Mid-clip drift detected (Δlag = ${bestLagEnd - bestLagStart}f); running Monotonic DP 1:1 pairing...`);
    // Compute exact end frames given end lag:
    // distEnd + bestLagEnd = refEnd  =>  max distEnd = min(distTotal - 1, refTotal - 1 - bestLagEnd)
    const maxDistEnd = Math.min(distVideo.frameCount - 1, refVideo.frameCount - 1 - bestLagEnd);
    const maxRefEnd = maxDistEnd + bestLagEnd;
    const refSpanCount = maxRefEnd - refStartFrame + 1;
    const distSpanCount = maxDistEnd - distStartFrame + 1;

    if (refSpanCount > 0 && distSpanCount > 0) {
      const [allRefGray, allDistGray] = await Promise.all([
        extractGrayFrameRange({
          ffmpegPath,
          filePath: options.refPath,
          startFrame: refStartFrame,
          count: refSpanCount,
          width: RESYNC_W,
          height: RESYNC_H,
          hwaccel: options.hwaccel,
        }),
        extractGrayFrameRange({
          ffmpegPath,
          filePath: options.distPath,
          startFrame: distStartFrame,
          count: distSpanCount,
          width: RESYNC_W,
          height: RESYNC_H,
          hwaccel: options.hwaccel,
        }),
      ]);

      const dpRes = monotonicDpAlign(allRefGray, allDistGray, refStartFrame, distStartFrame);
      if (dpRes.droppedRef.length > 0 || dpRes.droppedDist.length > 0) {
        hasMidClipDrops = true;
        droppedRefFrames = dpRes.droppedRef;
        droppedDistFrames = dpRes.droppedDist;
        warnings.push(
          `Detected mid-clip frame drop(s): skipped ${droppedRefFrames.length} ref orphan(s), ${droppedDistFrames.length} dist orphan(s) to enforce 1:1 frame pairing.`
        );
      }
      framePairs = dpRes.pairs.map((p, idx) => ({
        pairIndex: idx,
        refFrame: p.refFrame,
        distFrame: p.distFrame,
        refPtsSec: refVideo.ptsList?.[p.refFrame] ?? p.refFrame / fps,
        distPtsSec: distVideo.ptsList?.[p.distFrame] ?? p.distFrame / fps,
        similarity: p.similarity,
      }));
      if (framePairs.length > 0) {
        endSimilarity = framePairs[framePairs.length - 1].similarity ?? endSimilarity;
      }
    }
  }

  // Fast Path: Constant 1:1 offset (zero dropped frames mid-clip)
  if (framePairs.length === 0) {
    for (let i = 0; i < initialOverlap; i++) {
      const rf = refStartFrame + i;
      const df = distStartFrame + i;
      framePairs.push({
        pairIndex: i,
        refFrame: rf,
        distFrame: df,
        refPtsSec: refVideo.ptsList?.[rf] ?? rf / fps,
        distPtsSec: distVideo.ptsList?.[df] ?? df / fps,
      });
    }
  }

  // Apply optional manual start/end offset deltas
  let result: AlignmentResult = {
    method,
    ocrBackendUsed,
    osdDetected,
    osdCorner,
    osdSamplesRef: osdSamplesRef.length > 0 ? osdSamplesRef : undefined,
    osdSamplesDist: osdSamplesDist.length > 0 ? osdSamplesDist : undefined,
    refStartFrame: framePairs[0].refFrame,
    refEndFrame: framePairs[framePairs.length - 1].refFrame,
    distStartFrame: framePairs[0].distFrame,
    distEndFrame: framePairs[framePairs.length - 1].distFrame,
    alignedFrameCount: framePairs.length,
    coarseOffsetSec: Number(coarseOffsetSec.toFixed(3)),
    fineOffsetFrames: bestLagStart,
    startSimilarity: Number(Math.max(0, Math.min(1, bestStartSim)).toFixed(4)),
    endSimilarity: Number(Math.max(0, Math.min(1, endSimilarity)).toFixed(4)),
    confidence: Number(
      Math.max(0, Math.min(1, 0.5 * bestStartSim + 0.5 * endSimilarity)).toFixed(4)
    ),
    hasMidClipDrops,
    droppedRefFrames,
    droppedDistFrames,
    framePairs,
    warnings,
    elapsedMs: Date.now() - startTime,
  };

  const manualStart = options.config.manualStartOffsetDelta ?? 0;
  const manualEnd = options.config.manualEndOffsetDelta ?? 0;
  if (manualStart !== 0 || manualEnd !== 0) {
    result = adjustAlignmentOffsets(refVideo, distVideo, result, manualStart, manualEnd);
  }

  emit(100, `Alignment complete: ${result.alignedFrameCount} paired frames (${result.method}).`);
  return result;
}

export function adjustAlignmentOffsets(
  refVideo: VideoProbeInfo,
  distVideo: VideoProbeInfo,
  current: AlignmentResult,
  startDelta: number,
  endDelta: number
): AlignmentResult {
  const fps = refVideo.avgFps > 0 ? refVideo.avgFps : 25;
  // Shift dist relative to ref by startDelta (or trim start/end) while keeping 1:1 count
  const newLag = current.fineOffsetFrames + startDelta;
  const refStart = Math.max(0, newLag);
  const distStart = Math.max(0, -newLag);
  const maxOverlap = Math.min(refVideo.frameCount - refStart, distVideo.frameCount - distStart);
  const targetCount = Math.max(
    1,
    Math.min(maxOverlap, (current.alignedFrameCount || maxOverlap) + endDelta)
  );

  const pairs: FramePair[] = [];
  for (let i = 0; i < targetCount; i++) {
    const rf = refStart + i;
    const df = distStart + i;
    pairs.push({
      pairIndex: i,
      refFrame: rf,
      distFrame: df,
      refPtsSec: refVideo.ptsList?.[rf] ?? rf / fps,
      distPtsSec: distVideo.ptsList?.[df] ?? df / fps,
    });
  }

  return {
    ...current,
    method: startDelta !== 0 || endDelta !== 0 ? 'manual' : current.method,
    refStartFrame: pairs[0].refFrame,
    refEndFrame: pairs[pairs.length - 1].refFrame,
    distStartFrame: pairs[0].distFrame,
    distEndFrame: pairs[pairs.length - 1].distFrame,
    alignedFrameCount: pairs.length,
    fineOffsetFrames: newLag,
    hasMidClipDrops: false,
    droppedRefFrames: [],
    droppedDistFrames: [],
    framePairs: pairs,
  };
}
