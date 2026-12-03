import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import type { AlignmentResult, DecodedFramePayload, HwaccelType } from '../../shared/types';
import { getTempWorkDir, resolveFfmpegPath } from '../utils/paths';
import { probeVideo } from './ffprobe';
import { exportAlignedVideoClips } from './clipExporter';

const execFileAsync = promisify(execFile);

class LruCache<K, V> {
  private map = new Map<K, V>();
  constructor(private readonly maxSize: number) {}

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
  }
}

const framePairCache = new LruCache<string, DecodedFramePayload>(36);
const videoMetaCache = new Map<string, { width: number; height: number; fps: number }>();

function runFfmpegStdout(ffmpegPath: string, args: string[]): Promise<Buffer> {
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
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`FFmpeg extract frame failed (${code}): ${stderr.slice(-400)}`));
    });
  });
}

async function getVideoDims(filePath: string): Promise<{ width: number; height: number; fps: number }> {
  const cached = videoMetaCache.get(filePath);
  if (cached) return cached;
  const info = await probeVideo(filePath);
  const meta = { width: info.width, height: info.height, fps: info.avgFps || 25 };
  videoMetaCache.set(filePath, meta);
  return meta;
}

export async function extractExactRgbaFrame(options: {
  filePath: string;
  frameIndex: number;
  targetWidth: number;
  targetHeight: number;
  hwaccel?: HwaccelType;
  customFfmpegPath?: string;
}): Promise<Uint8Array> {
  const ffmpegPath = resolveFfmpegPath(options.customFfmpegPath);
  const { filePath, frameIndex, targetWidth, targetHeight } = options;

  // Frame-exact trim guarantees zero seek drift regardless of GOP/B-frame structure
  const buildArgs = (hw: HwaccelType): string[] => {
    const hwArgs = hw !== 'none' ? ['-hwaccel', hw] : [];
    return [
      '-hide_banner',
      '-loglevel',
      'error',
      ...hwArgs,
      '-i',
      filePath,
      '-vf',
      `trim=start_frame=${frameIndex}:end_frame=${frameIndex + 1},setpts=PTS-STARTPTS,scale=${targetWidth}:${targetHeight}:flags=bicubic,format=rgba`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ];
  };

  let buf: Buffer;
  try {
    buf = await runFfmpegStdout(ffmpegPath, buildArgs(options.hwaccel ?? 'none'));
  } catch {
    buf = await runFfmpegStdout(ffmpegPath, buildArgs('none'));
  }

  const expectedBytes = targetWidth * targetHeight * 4;
  if (buf.length < expectedBytes) {
    const padded = Buffer.alloc(expectedBytes);
    buf.copy(padded);
    return new Uint8Array(padded.buffer, padded.byteOffset, expectedBytes);
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, expectedBytes);
}

export async function getExactFramePair(options: {
  refPath: string;
  distPath: string;
  alignment: AlignmentResult;
  pairIndex: number;
  maxWidth?: number;
  hwaccel?: HwaccelType;
  customFfmpegPath?: string;
}): Promise<DecodedFramePayload> {
  const { refPath, distPath, alignment, maxWidth = 1920 } = options;
  const clampedIdx = Math.max(0, Math.min(alignment.alignedFrameCount - 1, Math.round(options.pairIndex)));
  const pair = alignment.framePairs[clampedIdx] ?? {
    pairIndex: clampedIdx,
    refFrame: alignment.refStartFrame + clampedIdx,
    distFrame: alignment.distStartFrame + clampedIdx,
  };

  const cacheKey = `${refPath}|${distPath}|${pair.refFrame}|${pair.distFrame}|${maxWidth}`;
  const cached = framePairCache.get(cacheKey);
  if (cached) return cached;

  const refMeta = await getVideoDims(refPath);
  const scale = refMeta.width > maxWidth ? maxWidth / refMeta.width : 1;
  const targetWidth = Math.max(2, Math.round((refMeta.width * scale) / 2) * 2);
  const targetHeight = Math.max(2, Math.round((refMeta.height * scale) / 2) * 2);

  const [refRgba, distRgba] = await Promise.all([
    extractExactRgbaFrame({
      filePath: refPath,
      frameIndex: pair.refFrame,
      targetWidth,
      targetHeight,
      hwaccel: options.hwaccel,
      customFfmpegPath: options.customFfmpegPath,
    }),
    extractExactRgbaFrame({
      filePath: distPath,
      frameIndex: pair.distFrame,
      targetWidth,
      targetHeight,
      hwaccel: options.hwaccel,
      customFfmpegPath: options.customFfmpegPath,
    }),
  ]);

  const payload: DecodedFramePayload = {
    pairIndex: clampedIdx,
    width: targetWidth,
    height: targetHeight,
    refFrame: pair.refFrame,
    distFrame: pair.distFrame,
    refRgba,
    distRgba,
  };
  framePairCache.set(cacheKey, payload);
  return payload;
}

export async function getSingleFrameDataUrl(options: {
  filePath: string;
  frameIndex: number;
  maxWidth?: number;
  customFfmpegPath?: string;
}): Promise<string> {
  const meta = await getVideoDims(options.filePath);
  const maxW = options.maxWidth ?? 640;
  const scale = meta.width > maxW ? maxW / meta.width : 1;
  const w = Math.max(2, Math.round((meta.width * scale) / 2) * 2);
  const h = Math.max(2, Math.round((meta.height * scale) / 2) * 2);

  const rgba = await extractExactRgbaFrame({
    filePath: options.filePath,
    frameIndex: Math.max(0, options.frameIndex),
    targetWidth: w,
    targetHeight: h,
    customFfmpegPath: options.customFfmpegPath,
  });

  const jpegBuf = await sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), {
    raw: { width: w, height: h, channels: 4 },
  })
    .jpeg({ quality: 90 })
    .toBuffer();

  return `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
}

export async function preparePlaybackProxies(options: {
  projectId: string;
  refPath: string;
  distPath: string;
  alignment: AlignmentResult;
  customFfmpegPath?: string;
}): Promise<{ refPath: string; distPath: string }> {
  const proxyDir = path.join(getTempWorkDir('proxies'), options.projectId);
  fs.mkdirSync(proxyDir, { recursive: true });
  const refOut = path.join(proxyDir, 'proxy_aligned_ref.mp4');
  const distOut = path.join(proxyDir, 'proxy_aligned_dist.mp4');

  if (fs.existsSync(refOut) && fs.existsSync(distOut)) {
    return { refPath: refOut, distPath: distOut };
  }

  const exported = await exportAlignedVideoClips(
    {
      refPath: options.refPath,
      distPath: options.distPath,
      alignment: options.alignment,
      outputDir: proxyDir,
      baseName: 'proxy',
      codec: 'libx264',
      crf: 20,
    },
    options.customFfmpegPath
  );

  return { refPath: exported.refOutputPath, distPath: exported.distOutputPath };
}

export function clearFrameMemoryCache(): void {
  framePairCache.clear();
  videoMetaCache.clear();
}

export async function renderFrameDiffPngBuffer(
  refRgba: Uint8Array,
  distRgba: Uint8Array,
  width: number,
  height: number,
  gain = 6
): Promise<Buffer> {
  const out = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    const dr = Math.abs(refRgba[idx] - distRgba[idx]);
    const dg = Math.abs(refRgba[idx + 1] - distRgba[idx + 1]);
    const db = Math.abs(refRgba[idx + 2] - distRgba[idx + 2]);
    const lumaDiff = Math.min(255, Math.round((0.299 * dr + 0.587 * dg + 0.114 * db) * gain));
    // Inferno/Turbo-inspired false-color ramp for report visualization
    const t = lumaDiff / 255;
    out[idx] = Math.min(255, Math.round(255 * Math.pow(t, 0.55)));
    out[idx + 1] = Math.min(255, Math.round(255 * Math.sin(t * Math.PI) * 0.85));
    out[idx + 2] = Math.min(255, Math.round(255 * Math.max(0, 0.65 - t) * 1.4));
    out[idx + 3] = 255;
  }
  return sharp(out, { raw: { width, height, channels: 4 } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

export { execFileAsync };
