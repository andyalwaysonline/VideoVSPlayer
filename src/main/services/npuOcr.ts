import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { OcrCorner, OcrRoi } from '../../shared/types';
import { getBundledModelsDir, getOpenVinoCacheDir } from '../utils/paths';

const DET_H = 256;
const DET_W = 512;
const REC_H = 48;
const REC_W = 320;

export interface ParsedTimestamp {
  normalizedText: string;
  epochMs: number;
}

export interface OcrBoxResult {
  text: string;
  confidence: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrFrameTimestampResult {
  rawText: string;
  normalizedText: string;
  parsedEpochMs: number;
  confidence: number;
  corner: OcrCorner;
  backend: string;
}

interface ModelRunner {
  backend: string;
  runDet(input: Float32Array): Promise<{ data: Float32Array; shape: number[] }>;
  runRec(input: Float32Array): Promise<{ data: Float32Array; shape: number[] }>;
}

export function parseSecurityTimestamp(rawText: string): ParsedTimestamp | null {
  if (!rawText) return null;

  // Normalize full-width characters and whitespace
  let text = rawText
    .replace(/[：]/g, ':')
    .replace(/[／]/g, '/')
    .replace(/[－—–]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

  // Fix common OCR digit confusions inside timestamp-like substrings
  text = text.replace(/(\d)[Oo](\d)/g, '$10$2').replace(/(\d)[lI|](\d)/g, '$11$2');

  // Pattern 1: Standard YYYY-MM-DD [Weekday] HH:MM:SS[.ms] (also supports YYYY年MM月DD日)
  const patterns = [
    /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?\s*(?:(?:星期|周)[一二三四五六日天]|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*)?\s*[, ]*\s*(\d{1,2})\s*[:;.]\s*(\d{1,2})\s*[:;.]\s*(\d{1,2})(?:[.,](\d{1,3}))?/i,
    // Pattern 2: Missing space between DD and HH (e.g., 2026-12-0214:30:05)
    /(20\d{2})[-/.](\d{2})[-/.](\d{2})(\d{2})[:;](\d{2})[:;](\d{2})(?:[.,](\d{1,3}))?/,
  ];

  for (const re of patterns) {
    const m = text.match(re);
    if (!m) continue;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = Number(m[6]);
    const msStr = m[7] || '0';
    const ms = Number(msStr.padEnd(3, '0').slice(0, 3));

    if (
      year >= 2000 &&
      year <= 2099 &&
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      hour >= 0 &&
      hour <= 23 &&
      minute >= 0 &&
      minute <= 59 &&
      second >= 0 &&
      second <= 59
    ) {
      const epochMs = Date.UTC(year, month - 1, day, hour, minute, second, ms);
      const pad2 = (n: number) => String(n).padStart(2, '0');
      const normalizedText = `${year}-${pad2(month)}-${pad2(day)} ${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
      return { normalizedText, epochMs };
    }
  }
  return null;
}

function getCornerRoi(corner: Exclude<OcrCorner, 'custom'>): OcrRoi {
  switch (corner) {
    case 'top-left':
      return { x: 0.0, y: 0.0, width: 0.52, height: 0.22 };
    case 'top-right':
      return { x: 0.48, y: 0.0, width: 0.52, height: 0.22 };
    case 'bottom-left':
      return { x: 0.0, y: 0.78, width: 0.52, height: 0.22 };
    case 'bottom-right':
      return { x: 0.48, y: 0.78, width: 0.52, height: 0.22 };
  }
}

class NpuOcrEngine {
  private runner: ModelRunner | null = null;
  private dict: string[] = [];
  private initPromise: Promise<ModelRunner | null> | null = null;
  private activePreferred = 'auto';

  private loadDictionary(dictPath: string): string[] {
    const raw = fs.readFileSync(dictPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    // Keep non-empty lines; PP-OCRv4 appends a trailing space character
    const chars = lines.filter((l) => l.length > 0);
    chars.push(' ');
    return chars;
  }

  async ensureInitialized(preferredDevice: 'auto' | 'NPU' | 'GPU' | 'CPU' = 'auto'): Promise<ModelRunner | null> {
    if (this.runner && this.activePreferred === preferredDevice) {
      return this.runner;
    }
    if (this.initPromise && this.activePreferred === preferredDevice) {
      return this.initPromise;
    }

    this.activePreferred = preferredDevice;
    this.initPromise = this.initialize(preferredDevice);
    this.runner = await this.initPromise;
    return this.runner;
  }

  getActiveBackend(): string {
    return this.runner?.backend || 'uninitialized';
  }

  private async initialize(preferredDevice: 'auto' | 'NPU' | 'GPU' | 'CPU'): Promise<ModelRunner | null> {
    const modelsDir = getBundledModelsDir();
    const detPath = path.join(modelsDir, 'ch_PP-OCRv4_det_infer.onnx');
    const recPath = path.join(modelsDir, 'ch_PP-OCRv4_rec_infer.onnx');
    const dictPath = path.join(modelsDir, 'ppocr_keys_v1.txt');

    if (!fs.existsSync(detPath) || !fs.existsSync(recPath) || !fs.existsSync(dictPath)) {
      return null;
    }
    this.dict = this.loadDictionary(dictPath);

    // 1. Try OpenVINO (Intel NPU -> GPU -> CPU) with static shape & cache dir
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ovModule = require('openvino-node');
      const ov = ovModule?.addon ?? ovModule;
      if (ov?.Core) {
        const core = new ov.Core();
        try {
          core.setProperty({ CACHE_DIR: getOpenVinoCacheDir() });
        } catch {
          // Cache dir property optional
        }

        const available: string[] = core.getAvailableDevices() || [];
        const order: string[] = [];
        if (preferredDevice !== 'auto' && available.includes(preferredDevice)) {
          order.push(preferredDevice);
        }
        for (const d of ['NPU', 'GPU', 'CPU']) {
          if (available.includes(d) && !order.includes(d)) {
            order.push(d);
          }
        }

        for (const device of order) {
          try {
            const detModel = core.readModelSync(detPath);
            detModel.reshape(`[1,3,${DET_H},${DET_W}]`);
            const compiledDet = core.compileModelSync(detModel, device);
            const detReq = compiledDet.createInferRequest();

            const recModel = core.readModelSync(recPath);
            recModel.reshape(`[1,3,${REC_H},${REC_W}]`);
            const compiledRec = core.compileModelSync(recModel, device);
            const recReq = compiledRec.createInferRequest();

            const backendLabel = `openvino-${device.toLowerCase()}`;
            return {
              backend: backendLabel,
              async runDet(input: Float32Array) {
                const tensor = new ov.Tensor('f32', [1, 3, DET_H, DET_W], input);
                const outputs = detReq.infer([tensor]);
                const outTensor = Object.values(outputs)[0] as {
                  data: Float32Array;
                  getShape: () => number[];
                };
                return {
                  data: Float32Array.from(outTensor.data),
                  shape: outTensor.getShape(),
                };
              },
              async runRec(input: Float32Array) {
                const tensor = new ov.Tensor('f32', [1, 3, REC_H, REC_W], input);
                const outputs = recReq.infer([tensor]);
                const outTensor = Object.values(outputs)[0] as {
                  data: Float32Array;
                  getShape: () => number[];
                };
                return {
                  data: Float32Array.from(outTensor.data),
                  shape: outTensor.getShape(),
                };
              },
            };
          } catch {
            // Try next OpenVINO device
          }
        }
      }
    } catch {
      // Fall through to ONNX Runtime
    }

    // 2. Fallback to ONNX Runtime (DirectML -> CPU)
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ort = require('onnxruntime-node');
      const providerAttempts: Array<{ label: string; providers: string[] }> =
        process.platform === 'win32'
          ? [
              { label: 'ort-dml', providers: ['dml', 'cpu'] },
              { label: 'ort-cpu', providers: ['cpu'] },
            ]
          : [{ label: 'ort-cpu', providers: ['cpu'] }];

      for (const attempt of providerAttempts) {
        try {
          const detSession = await ort.InferenceSession.create(detPath, {
            executionProviders: attempt.providers,
          });
          const recSession = await ort.InferenceSession.create(recPath, {
            executionProviders: attempt.providers,
          });
          const detInputName = detSession.inputNames[0];
          const recInputName = recSession.inputNames[0];
          return {
            backend: attempt.label,
            async runDet(input: Float32Array) {
              const tensor = new ort.Tensor('float32', input, [1, 3, DET_H, DET_W]);
              const res = await detSession.run({ [detInputName]: tensor });
              const out = res[detSession.outputNames[0]];
              return {
                data: Float32Array.from(out.data as Float32Array),
                shape: [...out.dims],
              };
            },
            async runRec(input: Float32Array) {
              const tensor = new ort.Tensor('float32', input, [1, 3, REC_H, REC_W]);
              const res = await recSession.run({ [recInputName]: tensor });
              const out = res[recSession.outputNames[0]];
              return {
                data: Float32Array.from(out.data as Float32Array),
                shape: [...out.dims],
              };
            },
          };
        } catch {
          // Try next ORT provider
        }
      }
    } catch {
      // Neither OpenVINO nor ORT available
    }

    return null;
  }

  private async preprocessDet(cropRgb: Buffer, cropW: number, cropH: number): Promise<{
    tensor: Float32Array;
    scale: number;
    resizedW: number;
    resizedH: number;
  }> {
    const scale = Math.min(DET_W / cropW, DET_H / cropH);
    const resizedW = Math.max(1, Math.min(DET_W, Math.round(cropW * scale)));
    const resizedH = Math.max(1, Math.min(DET_H, Math.round(cropH * scale)));

    const resized = await sharp(cropRgb, { raw: { width: cropW, height: cropH, channels: 3 } })
      .resize(resizedW, resizedH, { fit: 'fill', kernel: 'lanczos3' })
      .raw()
      .toBuffer();

    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    const planeSize = DET_H * DET_W;
    const tensor = new Float32Array(3 * planeSize);
    // Fill padded area with normalized 0
    for (let c = 0; c < 3; c++) {
      const fillVal = (0 - mean[c]) / std[c];
      tensor.fill(fillVal, c * planeSize, (c + 1) * planeSize);
    }

    // PaddleOCR det uses BGR order
    for (let y = 0; y < resizedH; y++) {
      for (let x = 0; x < resizedW; x++) {
        const srcIdx = (y * resizedW + x) * 3;
        const r = resized[srcIdx] / 255.0;
        const g = resized[srcIdx + 1] / 255.0;
        const b = resized[srcIdx + 2] / 255.0;
        const dstIdx = y * DET_W + x;
        tensor[0 * planeSize + dstIdx] = (b - mean[0]) / std[0];
        tensor[1 * planeSize + dstIdx] = (g - mean[1]) / std[1];
        tensor[2 * planeSize + dstIdx] = (r - mean[2]) / std[2];
      }
    }

    return { tensor, scale, resizedW, resizedH };
  }

  private extractBoxesFromProbMap(
    probMap: Float32Array,
    resizedW: number,
    resizedH: number,
    scale: number,
    cropW: number,
    cropH: number
  ): Array<{ x: number; y: number; width: number; height: number; score: number }> {
    const visited = new Uint8Array(DET_H * DET_W);
    const boxes: Array<{ x: number; y: number; width: number; height: number; score: number }> = [];
    const thresh = 0.3;

    const queueX = new Int16Array(DET_H * DET_W);
    const queueY = new Int16Array(DET_H * DET_W);

    for (let y = 0; y < resizedH; y++) {
      for (let x = 0; x < resizedW; x++) {
        const startIdx = y * DET_W + x;
        if (visited[startIdx] || probMap[startIdx] < thresh) continue;

        let head = 0;
        let tail = 0;
        queueX[tail] = x;
        queueY[tail] = y;
        tail++;
        visited[startIdx] = 1;

        let minX = x;
        let maxX = x;
        let minY = y;
        let maxY = y;
        let sumProb = 0;
        let count = 0;

        while (head < tail) {
          const cx = queueX[head];
          const cy = queueY[head];
          head++;
          const p = probMap[cy * DET_W + cx];
          sumProb += p;
          count++;

          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          // 4-connected neighbors
          if (cx + 1 < resizedW) {
            const ni = cy * DET_W + (cx + 1);
            if (!visited[ni] && probMap[ni] >= thresh) {
              visited[ni] = 1;
              queueX[tail] = cx + 1;
              queueY[tail] = cy;
              tail++;
            }
          }
          if (cx - 1 >= 0) {
            const ni = cy * DET_W + (cx - 1);
            if (!visited[ni] && probMap[ni] >= thresh) {
              visited[ni] = 1;
              queueX[tail] = cx - 1;
              queueY[tail] = cy;
              tail++;
            }
          }
          if (cy + 1 < resizedH) {
            const ni = (cy + 1) * DET_W + cx;
            if (!visited[ni] && probMap[ni] >= thresh) {
              visited[ni] = 1;
              queueX[tail] = cx;
              queueY[tail] = cy + 1;
              tail++;
            }
          }
          if (cy - 1 >= 0) {
            const ni = (cy - 1) * DET_W + cx;
            if (!visited[ni] && probMap[ni] >= thresh) {
              visited[ni] = 1;
              queueX[tail] = cx;
              queueY[tail] = cy - 1;
              tail++;
            }
          }
        }

        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const meanScore = sumProb / Math.max(1, count);
        if (bw < 6 || bh < 4 || count < 18 || meanScore < 0.45) continue;

        // Unclip padding typical of DBNet (expand height/width around tight text kernel)
        const padX = Math.max(4, Math.round(bh * 0.45));
        const padY = Math.max(3, Math.round(bh * 0.42));

        const origX = Math.max(0, Math.floor((minX - padX) / scale));
        const origY = Math.max(0, Math.floor((minY - padY) / scale));
        const origX2 = Math.min(cropW, Math.ceil((maxX + padX) / scale));
        const origY2 = Math.min(cropH, Math.ceil((maxY + padY) / scale));
        const ow = origX2 - origX;
        const oh = origY2 - origY;

        if (ow >= 8 && oh >= 6) {
          boxes.push({ x: origX, y: origY, width: ow, height: oh, score: meanScore });
        }
      }
    }

    // Merge horizontally adjacent boxes on the same text line (e.g., date + time separated by a space)
    boxes.sort((a, b) => a.y - b.y || a.x - b.x);
    const merged: typeof boxes = [];
    for (const box of boxes) {
      const target = merged.find((m) => {
        const yOverlap =
          Math.min(m.y + m.height, box.y + box.height) - Math.max(m.y, box.y);
        const minH = Math.min(m.height, box.height);
        const sameLine = yOverlap > minH * 0.45;
        const xGap = Math.max(box.x - (m.x + m.width), m.x - (box.x + box.width));
        return sameLine && xGap < Math.max(m.height, box.height) * 2.2;
      });
      if (target) {
        const nx = Math.min(target.x, box.x);
        const ny = Math.min(target.y, box.y);
        const nx2 = Math.max(target.x + target.width, box.x + box.width);
        const ny2 = Math.max(target.y + target.height, box.y + box.height);
        target.x = nx;
        target.y = ny;
        target.width = nx2 - nx;
        target.height = ny2 - ny;
        target.score = Math.max(target.score, box.score);
      } else {
        merged.push({ ...box });
      }
    }

    return merged.slice(0, 6);
  }

  private async preprocessRec(boxRgb: Buffer, boxW: number, boxH: number): Promise<Float32Array> {
    const ratio = boxW / Math.max(1, boxH);
    const targetW = Math.max(1, Math.min(REC_W, Math.round(REC_H * ratio)));

    const resized = await sharp(boxRgb, { raw: { width: boxW, height: boxH, channels: 3 } })
      .resize(targetW, REC_H, { fit: 'fill', kernel: 'lanczos3' })
      .raw()
      .toBuffer();

    const planeSize = REC_H * REC_W;
    const tensor = new Float32Array(3 * planeSize);
    tensor.fill(0); // normalized mid-gray padding (0 corresponds to pixel 127.5)

    // PaddleOCR rec uses BGR order, normalized to [-1, 1]
    for (let y = 0; y < REC_H; y++) {
      for (let x = 0; x < targetW; x++) {
        const srcIdx = (y * targetW + x) * 3;
        const r = resized[srcIdx] / 255.0;
        const g = resized[srcIdx + 1] / 255.0;
        const b = resized[srcIdx + 2] / 255.0;
        const dstIdx = y * REC_W + x;
        tensor[0 * planeSize + dstIdx] = (b - 0.5) / 0.5;
        tensor[1 * planeSize + dstIdx] = (g - 0.5) / 0.5;
        tensor[2 * planeSize + dstIdx] = (r - 0.5) / 0.5;
      }
    }
    return tensor;
  }

  private decodeCtc(data: Float32Array, shape: number[]): { text: string; confidence: number } {
    const steps = shape[1] || 40;
    const classes = shape[2] || 6625;
    let prevIdx = -1;
    let text = '';
    let confSum = 0;
    let charCount = 0;

    for (let t = 0; t < steps; t++) {
      const offset = t * classes;
      let bestIdx = 0;
      let bestVal = -Infinity;
      for (let c = 0; c < classes; c++) {
        const v = data[offset + c];
        if (v > bestVal) {
          bestVal = v;
          bestIdx = c;
        }
      }
      if (bestIdx !== 0 && bestIdx !== prevIdx) {
        const dictIdx = bestIdx - 1;
        if (dictIdx >= 0 && dictIdx < this.dict.length) {
          text += this.dict[dictIdx];
          confSum += Math.min(1, Math.max(0, bestVal));
          charCount++;
        }
      }
      prevIdx = bestIdx;
    }

    return {
      text: text.trim(),
      confidence: charCount > 0 ? confSum / charCount : 0,
    };
  }

  async recognizeRoiText(
    frameRgb: Buffer,
    frameWidth: number,
    frameHeight: number,
    roi: OcrRoi,
    preferredDevice: 'auto' | 'NPU' | 'GPU' | 'CPU' = 'auto'
  ): Promise<{ boxes: OcrBoxResult[]; combinedText: string; confidence: number; backend: string }> {
    const runner = await this.ensureInitialized(preferredDevice);
    if (!runner) {
      return { boxes: [], combinedText: '', confidence: 0, backend: 'none' };
    }

    const left = Math.max(0, Math.min(frameWidth - 4, Math.floor(roi.x * frameWidth)));
    const top = Math.max(0, Math.min(frameHeight - 4, Math.floor(roi.y * frameHeight)));
    const cropW = Math.max(4, Math.min(frameWidth - left, Math.ceil(roi.width * frameWidth)));
    const cropH = Math.max(4, Math.min(frameHeight - top, Math.ceil(roi.height * frameHeight)));

    const cropRgb = await sharp(frameRgb, {
      raw: { width: frameWidth, height: frameHeight, channels: 3 },
    })
      .extract({ left, top, width: cropW, height: cropH })
      .raw()
      .toBuffer();

    const { tensor: detInput, scale, resizedW, resizedH } = await this.preprocessDet(
      cropRgb,
      cropW,
      cropH
    );
    const detOut = await runner.runDet(detInput);
    const detBoxes = this.extractBoxesFromProbMap(
      detOut.data,
      resizedW,
      resizedH,
      scale,
      cropW,
      cropH
    );

    const results: OcrBoxResult[] = [];
    for (const box of detBoxes) {
      const boxRgb = await sharp(cropRgb, { raw: { width: cropW, height: cropH, channels: 3 } })
        .extract({ left: box.x, top: box.y, width: box.width, height: box.height })
        .raw()
        .toBuffer();
      const recInput = await this.preprocessRec(boxRgb, box.width, box.height);
      const recOut = await runner.runRec(recInput);
      const decoded = this.decodeCtc(recOut.data, recOut.shape);
      if (decoded.text) {
        results.push({
          text: decoded.text,
          confidence: decoded.confidence,
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
        });
      }
    }

    // Fallback: if det found no boxes on a custom tight ROI, run rec directly on the whole ROI
    if (results.length === 0 && cropW / Math.max(1, cropH) >= 2.0) {
      const recInput = await this.preprocessRec(cropRgb, cropW, cropH);
      const recOut = await runner.runRec(recInput);
      const decoded = this.decodeCtc(recOut.data, recOut.shape);
      if (decoded.text && decoded.confidence >= 0.45) {
        results.push({
          text: decoded.text,
          confidence: decoded.confidence,
          x: 0,
          y: 0,
          width: cropW,
          height: cropH,
        });
      }
    }

    const combinedText = results.map((r) => r.text).join(' ').trim();
    const confidence =
      results.length > 0
        ? results.reduce((acc, r) => acc + r.confidence, 0) / results.length
        : 0;

    return { boxes: results, combinedText, confidence, backend: runner.backend };
  }

  async detectOsdTimestampInFrame(
    frameRgb: Buffer,
    frameWidth: number,
    frameHeight: number,
    options?: {
      customRoi?: OcrRoi | null;
      hintCorner?: OcrCorner;
      preferredDevice?: 'auto' | 'NPU' | 'GPU' | 'CPU';
    }
  ): Promise<OcrFrameTimestampResult | null> {
    const preferred = options?.preferredDevice ?? 'auto';
    const cornersToCheck: Array<{ corner: OcrCorner; roi: OcrRoi }> = [];

    if (options?.customRoi) {
      cornersToCheck.push({ corner: 'custom', roi: options.customRoi });
    } else if (options?.hintCorner && options.hintCorner !== 'custom') {
      cornersToCheck.push({ corner: options.hintCorner, roi: getCornerRoi(options.hintCorner) });
    } else {
      const defaultOrder: Array<Exclude<OcrCorner, 'custom'>> = [
        'top-left',
        'top-right',
        'bottom-left',
        'bottom-right',
      ];
      for (const c of defaultOrder) {
        cornersToCheck.push({ corner: c, roi: getCornerRoi(c) });
      }
    }

    for (const item of cornersToCheck) {
      const ocr = await this.recognizeRoiText(
        frameRgb,
        frameWidth,
        frameHeight,
        item.roi,
        preferred
      );
      if (!ocr.combinedText) continue;

      // Try individual boxes first, then combined text
      for (const b of ocr.boxes) {
        const parsed = parseSecurityTimestamp(b.text);
        if (parsed && b.confidence >= 0.5) {
          return {
            rawText: b.text,
            normalizedText: parsed.normalizedText,
            parsedEpochMs: parsed.epochMs,
            confidence: b.confidence,
            corner: item.corner,
            backend: ocr.backend,
          };
        }
      }
      const parsedCombined = parseSecurityTimestamp(ocr.combinedText);
      if (parsedCombined && ocr.confidence >= 0.5) {
        return {
          rawText: ocr.combinedText,
          normalizedText: parsedCombined.normalizedText,
          parsedEpochMs: parsedCombined.epochMs,
          confidence: ocr.confidence,
          corner: item.corner,
          backend: ocr.backend,
        };
      }
    }
    return null;
  }
}

export const npuOcrEngine = new NpuOcrEngine();
