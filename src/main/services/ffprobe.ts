import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { VideoProbeInfo } from '../../shared/types';
import { resolveFfprobePath } from '../utils/paths';

const execFileAsync = promisify(execFile);

function parseFraction(frac?: string): number {
  if (!frac) return 0;
  const parts = frac.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num)) return num / den;
  }
  const v = Number(frac);
  return Number.isFinite(v) ? v : 0;
}

function inferColorRange(colorRange?: string, pixFmt?: string): 'tv' | 'pc' | 'unknown' {
  const cr = (colorRange || '').toLowerCase();
  if (cr === 'pc' || cr === 'jpeg' || cr === 'full') return 'pc';
  if (cr === 'tv' || cr === 'mpeg' || cr === 'limited') return 'tv';
  if (pixFmt && pixFmt.toLowerCase().startsWith('yuvj')) return 'pc';
  return 'unknown';
}

export async function probeVideo(
  filePath: string,
  options?: { customFfprobePath?: string; includePts?: boolean }
): Promise<VideoProbeInfo> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Video file not found: ${filePath}`);
  }
  const ffprobePath = resolveFfprobePath(options?.customFfprobePath);
  const stat = fs.statSync(filePath);

  const { stdout } = await execFileAsync(
    ffprobePath,
    [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      '-select_streams',
      'v:0',
      filePath,
    ],
    { maxBuffer: 16 * 1024 * 1024, timeout: 30000, windowsHide: true }
  );

  const data = JSON.parse(String(stdout));
  const stream = data.streams?.[0];
  if (!stream) {
    throw new Error(`No video stream found in file: ${filePath}`);
  }
  const format = data.format || {};

  const width = Number(stream.width || 0);
  const height = Number(stream.height || 0);
  const avgFps = parseFraction(stream.avg_frame_rate) || parseFraction(stream.r_frame_rate) || 25;
  const rFps = parseFraction(stream.r_frame_rate) || avgFps;
  let durationSec = Number(stream.duration || format.duration || 0);
  let frameCount = Number(stream.nb_frames || 0);
  const bitrateBps = Number(stream.bit_rate || format.bit_rate || 0) ||
    (durationSec > 0 ? Math.round((stat.size * 8) / durationSec) : 0);

  let ptsList: number[] | undefined;
  let isVfr = false;
  const droppedFrameHints: number[] = [];

  // Scan packet timestamps when requested or when frameCount/duration is missing (e.g. .ts / .mkv / raw h264/h265)
  const shouldScanPackets = Boolean(options?.includePts) || frameCount <= 0 || durationSec <= 0;
  if (shouldScanPackets) {
    try {
      const { stdout: pktOut } = await execFileAsync(
        ffprobePath,
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'packet=pts_time,dts_time',
          '-of',
          'csv=p=0',
          filePath,
        ],
        { maxBuffer: 64 * 1024 * 1024, timeout: 60000, windowsHide: true }
      );
      const rawLines = String(pktOut)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      if (rawLines.length > 0) {
        const times: number[] = [];
        for (let i = 0; i < rawLines.length; i++) {
          const [ptsStr, dtsStr] = rawLines[i].split(',');
          const t =
            ptsStr && ptsStr !== 'N/A'
              ? Number(ptsStr)
              : dtsStr && dtsStr !== 'N/A'
                ? Number(dtsStr)
                : i / avgFps;
          if (Number.isFinite(t)) times.push(t);
        }
        // Sort PTS because B-frames arrive in decode order
        times.sort((a, b) => a - b);

        if (frameCount <= 0) frameCount = rawLines.length;
        if (times.length > 1) {
          const t0 = times[0];
          const normalized = times.map((t) => Math.max(0, t - t0));
          if (durationSec <= 0) {
            durationSec = normalized[normalized.length - 1] + 1 / avgFps;
          }

          // Compute frame interval deltas to detect VFR & dropped frame gaps
          const deltas: number[] = [];
          for (let i = 1; i < normalized.length; i++) {
            const dt = normalized[i] - normalized[i - 1];
            if (dt > 0) deltas.push(dt);
          }
          if (deltas.length >= 5) {
            const sortedDeltas = [...deltas].sort((a, b) => a - b);
            const medianDt = sortedDeltas[Math.floor(sortedDeltas.length / 2)];
            let vfrOutliers = 0;
            for (let i = 1; i < normalized.length; i++) {
              const dt = normalized[i] - normalized[i - 1];
              if (medianDt > 0 && Math.abs(dt - medianDt) > medianDt * 0.15) {
                vfrOutliers++;
              }
              if (medianDt > 0 && dt > medianDt * 1.55) {
                droppedFrameHints.push(i);
              }
            }
            isVfr = vfrOutliers > Math.max(3, normalized.length * 0.02);
          }

          if (options?.includePts) {
            ptsList = normalized;
          }
        }
      }
    } catch {
      // Fallback to estimated frameCount
      if (frameCount <= 0 && durationSec > 0 && avgFps > 0) {
        frameCount = Math.round(durationSec * avgFps);
      }
    }
  }

  if (frameCount <= 0 && durationSec > 0 && avgFps > 0) {
    frameCount = Math.round(durationSec * avgFps);
  }
  if (!isVfr && avgFps > 0 && rFps > 0 && Math.abs(avgFps - rFps) / rFps > 0.03) {
    isVfr = true;
  }

  return {
    filePath,
    fileName: path.basename(filePath),
    fileSizeBytes: stat.size,
    formatName: String(format.format_name || path.extname(filePath).replace('.', '')),
    durationSec,
    codecName: String(stream.codec_name || 'unknown'),
    width,
    height,
    pixFmt: String(stream.pix_fmt || 'yuv420p'),
    colorRange: inferColorRange(stream.color_range, stream.pix_fmt),
    colorSpace: String(stream.color_space || 'unknown'),
    avgFps: Number(avgFps.toFixed(3)),
    rFps: Number(rFps.toFixed(3)),
    frameCount,
    bitrateBps: Math.round(bitrateBps),
    isVfr,
    droppedFrameHints,
    ptsList,
  };
}

export function computeCompressionMetrics(refVideo: VideoProbeInfo, distVideo: VideoProbeInfo): {
  compressionRatio: number;
  sizeSavingsPercent: number;
  bitrateRatio: number;
  bitrateSavingsPercent: number;
} {
  // Normalize by duration so comparing clips of slightly different uncut lengths reflects true compression ratio
  const refBytesPerSec =
    refVideo.durationSec > 0 ? refVideo.fileSizeBytes / refVideo.durationSec : refVideo.fileSizeBytes;
  const distBytesPerSec =
    distVideo.durationSec > 0
      ? distVideo.fileSizeBytes / distVideo.durationSec
      : distVideo.fileSizeBytes;

  const compressionRatio = distBytesPerSec > 0 ? refBytesPerSec / distBytesPerSec : 1;
  const sizeSavingsPercent =
    refBytesPerSec > 0 ? ((refBytesPerSec - distBytesPerSec) / refBytesPerSec) * 100 : 0;

  const refBr = refVideo.bitrateBps || refBytesPerSec * 8;
  const distBr = distVideo.bitrateBps || distBytesPerSec * 8;
  const bitrateRatio = distBr > 0 ? refBr / distBr : 1;
  const bitrateSavingsPercent = refBr > 0 ? ((refBr - distBr) / refBr) * 100 : 0;

  return {
    compressionRatio: Number(compressionRatio.toFixed(2)),
    sizeSavingsPercent: Number(sizeSavingsPercent.toFixed(2)),
    bitrateRatio: Number(bitrateRatio.toFixed(2)),
    bitrateSavingsPercent: Number(bitrateSavingsPercent.toFixed(2)),
  };
}
