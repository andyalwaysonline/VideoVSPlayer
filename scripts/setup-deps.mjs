#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const BIN_DIR = path.join(ROOT, 'resources', 'bin');
const MODELS_DIR = path.join(ROOT, 'resources', 'models');

fs.mkdirSync(BIN_DIR, { recursive: true });
fs.mkdirSync(MODELS_DIR, { recursive: true });

async function downloadFile(urls, destPath, label) {
  const urlList = Array.isArray(urls) ? urls : [urls];
  let lastErr = null;
  for (const url of urlList) {
    try {
      console.log(`[setup-deps] Downloading ${label} from:\n  ${url}`);
      const res = await fetch(url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'VideoVSPlayer-Setup/1.0' },
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const total = Number(res.headers.get('content-length') || 0);
      let downloaded = 0;
      let lastLog = Date.now();
      const tmpPath = `${destPath}.part`;
      const out = fs.createWriteStream(tmpPath);
      const reader = res.body.getReader();
      const nodeStream = new Readable({
        async read() {
          try {
            const { done, value } = await reader.read();
            if (done) {
              this.push(null);
              return;
            }
            downloaded += value.byteLength;
            const now = Date.now();
            if (now - lastLog > 1500) {
              const mb = (downloaded / (1024 * 1024)).toFixed(1);
              const pct = total > 0 ? ` (${((downloaded / total) * 100).toFixed(1)}%)` : '';
              console.log(`  ... ${label}: ${mb} MB${pct}`);
              lastLog = now;
            }
            this.push(Buffer.from(value));
          } catch (err) {
            this.destroy(err);
          }
        },
      });
      await pipeline(nodeStream, out);
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      fs.renameSync(tmpPath, destPath);
      const sizeMB = (fs.statSync(destPath).size / (1024 * 1024)).toFixed(2);
      console.log(`[setup-deps] Saved ${label} (${sizeMB} MB) -> ${destPath}`);
      return;
    } catch (err) {
      lastErr = err;
      console.warn(`[setup-deps] Failed from ${url}: ${err.message}`);
    }
  }
  throw new Error(`All download mirrors failed for ${label}: ${lastErr?.message}`);
}

function verifyFfmpeg(ffmpegPath, ffprobePath) {
  if (!fs.existsSync(ffmpegPath) || !fs.existsSync(ffprobePath)) return false;
  try {
    const versionOut = execFileSync(ffmpegPath, ['-version'], { encoding: 'utf8', timeout: 10000 });
    const filtersOut = execFileSync(ffmpegPath, ['-hide_banner', '-filters'], {
      encoding: 'utf8',
      timeout: 10000,
    });
    const probeOut = execFileSync(ffprobePath, ['-version'], { encoding: 'utf8', timeout: 10000 });
    const hasLibvmaf = /\blibvmaf\b/.test(filtersOut);
    if (!hasLibvmaf) {
      console.warn('[setup-deps] Existing ffmpeg.exe lacks libvmaf filter!');
      return false;
    }
    const firstLine = versionOut.split(/\r?\n/)[0];
    console.log(`[setup-deps] Verified FFmpeg: ${firstLine}`);
    console.log(`[setup-deps] Verified FFprobe: ${probeOut.split(/\r?\n/)[0]}`);
    console.log('[setup-deps] Verified libvmaf filter: YES');
    return true;
  } catch (err) {
    console.warn(`[setup-deps] FFmpeg verification failed: ${err.message}`);
    return false;
  }
}

async function ensureFfmpeg() {
  const ffmpegPath = path.join(BIN_DIR, 'ffmpeg.exe');
  const ffprobePath = path.join(BIN_DIR, 'ffprobe.exe');
  if (verifyFfmpeg(ffmpegPath, ffprobePath)) {
    return;
  }

  const zipPath = path.join(BIN_DIR, 'ffmpeg-win64-gpl.zip');
  const extractDir = path.join(BIN_DIR, '_extract_tmp');
  await downloadFile(
    [
      'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
      'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n7.1-latest-win64-gpl-7.1.zip',
    ],
    zipPath,
    'BtbN FFmpeg Win64 GPL'
  );

  if (fs.existsSync(extractDir)) {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
  console.log('[setup-deps] Extracting ffmpeg.exe and ffprobe.exe...');
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
    ],
    { stdio: 'inherit', timeout: 120000 }
  );

  // Locate bin/ffmpeg.exe and bin/ffprobe.exe recursively
  function findFile(dir, targetName) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const found = findFile(full, targetName);
        if (found) return found;
      } else if (entry.name.toLowerCase() === targetName.toLowerCase()) {
        return full;
      }
    }
    return null;
  }

  const extractedFfmpeg = findFile(extractDir, 'ffmpeg.exe');
  const extractedFfprobe = findFile(extractDir, 'ffprobe.exe');
  if (!extractedFfmpeg || !extractedFfprobe) {
    throw new Error('Could not find ffmpeg.exe / ffprobe.exe inside downloaded archive');
  }

  fs.copyFileSync(extractedFfmpeg, ffmpegPath);
  fs.copyFileSync(extractedFfprobe, ffprobePath);
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.unlinkSync(zipPath);

  if (!verifyFfmpeg(ffmpegPath, ffprobePath)) {
    throw new Error('Downloaded FFmpeg failed verification (missing libvmaf?)');
  }
}

async function ensureOcrModels() {
  const assets = [
    {
      name: 'ch_PP-OCRv4_det_infer.onnx',
      minBytes: 1_000_000,
      urls: [
        'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
        'https://hf-mirror.com/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
      ],
    },
    {
      name: 'ch_PP-OCRv4_rec_infer.onnx',
      minBytes: 1_000_000,
      urls: [
        'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx',
        'https://hf-mirror.com/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx',
      ],
    },
    {
      name: 'ppocr_keys_v1.txt',
      minBytes: 10_000,
      urls: [
        'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/main/ppocr/utils/ppocr_keys_v1.txt',
        'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/release/2.7/ppocr/utils/ppocr_keys_v1.txt',
        'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ppocr_keys_v1.txt',
      ],
    },
  ];

  for (const asset of assets) {
    const dest = path.join(MODELS_DIR, asset.name);
    if (fs.existsSync(dest) && fs.statSync(dest).size >= asset.minBytes) {
      console.log(
        `[setup-deps] Already exists: ${asset.name} (${(fs.statSync(dest).size / 1024).toFixed(1)} KB)`
      );
      continue;
    }
    await downloadFile(asset.urls, dest, asset.name);
    const actual = fs.statSync(dest).size;
    if (actual < asset.minBytes) {
      throw new Error(`Downloaded ${asset.name} is too small (${actual} bytes)`);
    }
  }
}

async function main() {
  console.log('[setup-deps] Preparing offline dependencies for VideoVSPlayer...');
  await ensureFfmpeg();
  await ensureOcrModels();
  console.log('[setup-deps] All offline binaries and OCR models are ready!');
}

main().catch((err) => {
  console.error('[setup-deps] ERROR:', err);
  process.exit(1);
});
