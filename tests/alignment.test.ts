import { describe, it, expect, beforeAll } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { ensureSurveillanceFixtures, type SurveillanceFixtures } from './helpers/generateTestVideos';
import { probeVideo, computeCompressionMetrics } from '../src/main/services/ffprobe';
import { runAutoAlignment, adjustAlignmentOffsets } from '../src/main/services/alignment';
import { exportAlignedVideoClips } from '../src/main/services/clipExporter';
import { detectHardwareProfile } from '../src/main/services/hardware';
import { parseSecurityTimestamp } from '../src/main/services/npuOcr';
import { DEFAULT_ALIGNMENT_CONFIG } from '../src/shared/types';

describe('Phase 2: Media Probe, NPU OSD OCR & 3-Stage Auto-Alignment', () => {
  let fixtures: SurveillanceFixtures;
  let verifiedHwaccel: 'qsv' | 'd3d11va' | 'cuda' | 'amf' | 'none' = 'none';

  beforeAll(async () => {
    const hw = await detectHardwareProfile();
    verifiedHwaccel = hw.ffmpeg.verifiedHwaccel;
    fixtures = await ensureSurveillanceFixtures();
  }, 180000);

  it('parses common surveillance OSD timestamp formats accurately', () => {
    expect(parseSecurityTimestamp('2026-12-02 14:30:05')?.normalizedText).toBe(
      '2026-12-02 14:30:05'
    );
    expect(parseSecurityTimestamp('2026年12月02日 星期三 14:30:05')?.normalizedText).toBe(
      '2026-12-02 14:30:05'
    );
    expect(parseSecurityTimestamp('2026/12/02 Wed 09:05:59')?.normalizedText).toBe(
      '2026-12-02 09:05:59'
    );
    expect(parseSecurityTimestamp('CAM-01 MAIN GATE 1080P')).toBeNull();
  });

  it('probes 1080p realistic surveillance videos and computes compression savings', async () => {
    const refInfo = await probeVideo(fixtures.osdRef1080p, { includePts: true });
    const distInfo = await probeVideo(fixtures.osdDist1080p, { includePts: true });
    const comp = computeCompressionMetrics(refInfo, distInfo);

    console.log('[Probe 1080p]', {
      ref: `${refInfo.width}x${refInfo.height} ${refInfo.codecName} ${refInfo.frameCount}f ${(refInfo.bitrateBps / 1e6).toFixed(2)}Mbps`,
      dist: `${distInfo.width}x${distInfo.height} ${distInfo.codecName} ${distInfo.frameCount}f ${(distInfo.bitrateBps / 1e6).toFixed(2)}Mbps`,
      compression: comp,
    });

    expect(refInfo.width).toBe(1920);
    expect(refInfo.height).toBe(1080);
    expect(refInfo.frameCount).toBe(345);
    expect(distInfo.frameCount).toBe(330);
    expect(comp.compressionRatio).toBeGreaterThan(2.0);
    expect(comp.sizeSavingsPercent).toBeGreaterThan(50);
  });

  it('Scenario A: aligns 1080p OSD video (+45f offset) via Intel NPU PP-OCRv4 with 0-frame error', async () => {
    const res = await runAutoAlignment({
      refPath: fixtures.osdRef1080p,
      distPath: fixtures.osdDist1080p,
      config: { ...DEFAULT_ALIGNMENT_CONFIG, mode: 'auto' },
      hwaccel: verifiedHwaccel,
    });

    console.log('[Scenario A OSD Alignment]', {
      method: res.method,
      ocrBackendUsed: res.ocrBackendUsed,
      osdDetected: res.osdDetected,
      osdCorner: res.osdCorner,
      coarseOffsetSec: res.coarseOffsetSec,
      fineOffsetFrames: res.fineOffsetFrames,
      refStart: res.refStartFrame,
      distStart: res.distStartFrame,
      alignedCount: res.alignedFrameCount,
      startSim: res.startSimilarity,
      endSim: res.endSimilarity,
      elapsedMs: res.elapsedMs,
    });

    expect(res.method).toBe('osd-ocr');
    expect(res.osdDetected).toBe(true);
    expect(res.ocrBackendUsed).toBe('openvino-npu');
    expect(res.osdCorner).toBe('top-left');
    expect(res.refStartFrame).toBe(fixtures.osdExpectedRefStart);
    expect(res.distStartFrame).toBe(fixtures.osdExpectedDistStart);
    expect(res.alignedFrameCount).toBe(fixtures.osdExpectedAlignedFrames);
    expect(res.hasMidClipDrops).toBe(false);
    expect(res.startSimilarity).toBeGreaterThan(0.95);

    // Also test manual fine-tuning helper (+2f shift)
    const refInfo = await probeVideo(fixtures.osdRef1080p);
    const distInfo = await probeVideo(fixtures.osdDist1080p);
    const adjusted = adjustAlignmentOffsets(refInfo, distInfo, res, 2, -5);
    expect(adjusted.refStartFrame).toBe(47);
    expect(adjusted.alignedFrameCount).toBe(295);

    // Export aligned equal-frame clips and verify exact frame count
    const outDir = path.join(fixtures.dir, 'exported_scenarioA');
    const exported = await exportAlignedVideoClips({
      refPath: fixtures.osdRef1080p,
      distPath: fixtures.osdDist1080p,
      alignment: res,
      outputDir: outDir,
      baseName: 'scenarioA',
    });
    expect(fs.existsSync(exported.refOutputPath)).toBe(true);
    expect(fs.existsSync(exported.distOutputPath)).toBe(true);
    const expRef = await probeVideo(exported.refOutputPath);
    const expDist = await probeVideo(exported.distOutputPath);
    expect(expRef.frameCount).toBe(fixtures.osdExpectedAlignedFrames);
    expect(expDist.frameCount).toBe(fixtures.osdExpectedAlignedFrames);
  });

  it('Scenario B: automatically falls back to visual fingerprint on No-OSD H.265 video (-30f offset) with 0-frame error', async () => {
    const res = await runAutoAlignment({
      refPath: fixtures.noOsdRef720p,
      distPath: fixtures.noOsdDist720p,
      config: { ...DEFAULT_ALIGNMENT_CONFIG, mode: 'auto' },
      hwaccel: verifiedHwaccel,
    });

    console.log('[Scenario B Visual Fallback Alignment]', {
      method: res.method,
      osdDetected: res.osdDetected,
      coarseOffsetSec: res.coarseOffsetSec,
      fineOffsetFrames: res.fineOffsetFrames,
      refStart: res.refStartFrame,
      distStart: res.distStartFrame,
      alignedCount: res.alignedFrameCount,
      startSim: res.startSimilarity,
      elapsedMs: res.elapsedMs,
    });

    expect(res.method).toBe('visual-phash');
    expect(res.osdDetected).toBe(false);
    expect(res.refStartFrame).toBe(fixtures.noOsdExpectedRefStart);
    expect(res.distStartFrame).toBe(fixtures.noOsdExpectedDistStart);
    expect(res.alignedFrameCount).toBe(fixtures.noOsdExpectedAlignedFrames);
    expect(res.hasMidClipDrops).toBe(false);
    expect(res.startSimilarity).toBeGreaterThan(0.95);
  });

  it('Scenario C: detects 2 mid-clip dropped frames and produces exact 1:1 paired frames via Monotonic DP', async () => {
    const res = await runAutoAlignment({
      refPath: fixtures.dropRef720p,
      distPath: fixtures.dropDist720p,
      config: { ...DEFAULT_ALIGNMENT_CONFIG, mode: 'auto', enableMidClipResync: true },
      hwaccel: verifiedHwaccel,
    });

    const avgPairSim =
      res.framePairs.reduce((acc, p) => acc + (p.similarity ?? 1), 0) /
      Math.max(1, res.framePairs.length);

    console.log('[Scenario C Mid-Clip Drop Resync]', {
      method: res.method,
      refStart: res.refStartFrame,
      distStart: res.distStartFrame,
      alignedCount: res.alignedFrameCount,
      hasMidClipDrops: res.hasMidClipDrops,
      droppedRefFrames: res.droppedRefFrames,
      droppedDistFrames: res.droppedDistFrames,
      avgPairSim: Number(avgPairSim.toFixed(4)),
      elapsedMs: res.elapsedMs,
    });

    expect(res.refStartFrame).toBe(fixtures.dropExpectedRefStart);
    expect(res.distStartFrame).toBe(fixtures.dropExpectedDistStart);
    expect(res.hasMidClipDrops).toBe(true);
    expect(res.alignedFrameCount).toBe(fixtures.dropExpectedAlignedFrames);
    // Expected dropped frames in ref are master frames 100 & 160 (since ref starts at master 0)
    expect(res.droppedRefFrames.length).toBe(2);
    expect(Math.abs(res.droppedRefFrames[0] - 100)).toBeLessThanOrEqual(1);
    expect(Math.abs(res.droppedRefFrames[1] - 160)).toBeLessThanOrEqual(1);
    expect(avgPairSim).toBeGreaterThan(0.95);

    // Export equal-frame clips even with mid-clip drops and verify exact frame count
    const outDir = path.join(fixtures.dir, 'exported_scenarioC');
    const exported = await exportAlignedVideoClips({
      refPath: fixtures.dropRef720p,
      distPath: fixtures.dropDist720p,
      alignment: res,
      outputDir: outDir,
      baseName: 'scenarioC',
    });
    const expRef = await probeVideo(exported.refOutputPath);
    const expDist = await probeVideo(exported.distOutputPath);
    expect(expRef.frameCount).toBe(fixtures.dropExpectedAlignedFrames);
    expect(expDist.frameCount).toBe(fixtures.dropExpectedAlignedFrames);
  });
});
