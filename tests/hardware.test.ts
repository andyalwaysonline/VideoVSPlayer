import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { detectHardwareProfile } from '../src/main/services/hardware';
import { getBundledModelsDir } from '../src/main/utils/paths';

describe('Phase 1: Offline Dependencies & Heterogeneous Hardware Probe', () => {
  it('has bundled FFmpeg with libvmaf and PP-OCRv4 ONNX models', async () => {
    const profile = await detectHardwareProfile({ forceRefresh: true });
    console.log('\n[Hardware Probe Result]\n', JSON.stringify(profile, null, 2));

    // CPU
    expect(profile.cpu.model.length).toBeGreaterThan(0);
    expect(profile.cpu.threads).toBeGreaterThanOrEqual(4);
    expect(profile.cpu.recommendedWorkers).toBeGreaterThanOrEqual(2);

    // FFmpeg + libvmaf
    expect(fs.existsSync(profile.ffmpeg.ffmpegPath)).toBe(true);
    expect(fs.existsSync(profile.ffmpeg.ffprobePath)).toBe(true);
    expect(profile.ffmpeg.hasLibvmaf).toBe(true);
    expect(profile.ffmpeg.availableVmafModels).toContain('vmaf_v0.6.1');
    expect(profile.ffmpeg.availableVmafModels).toContain('vmaf_4k_v0.6.1');

    // GPU hardware decode verification on this Intel Arc B370 machine
    expect(profile.gpus.length).toBeGreaterThanOrEqual(1);
    expect(['qsv', 'd3d11va', 'cuda', 'amf']).toContain(profile.ffmpeg.verifiedHwaccel);

    // NPU / OpenVINO + ONNX Runtime verification
    expect(profile.npu.openvinoAvailable).toBe(true);
    expect(profile.npu.ortAvailable).toBe(true);
    expect(profile.npu.openvinoDevices.length).toBeGreaterThanOrEqual(1);
    expect(profile.npu.available).toBe(true);
    expect(profile.npu.recommendedOcrBackend).toBe('openvino-npu');

    // OCR model files
    const modelsDir = getBundledModelsDir();
    expect(fs.existsSync(path.join(modelsDir, 'ch_PP-OCRv4_det_infer.onnx'))).toBe(true);
    expect(fs.existsSync(path.join(modelsDir, 'ch_PP-OCRv4_rec_infer.onnx'))).toBe(true);
    expect(fs.existsSync(path.join(modelsDir, 'ppocr_keys_v1.txt'))).toBe(true);
  });
});
