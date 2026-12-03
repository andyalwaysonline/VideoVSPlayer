import { describe, it, expect, beforeAll } from 'vitest';
import { ensureSurveillanceFixtures, type SurveillanceFixtures } from './helpers/generateTestVideos';
import { probeVideo } from '../src/main/services/ffprobe';
import { runAutoAlignment } from '../src/main/services/alignment';
import { runMetricsEvaluation } from '../src/main/services/metrics';
import { getExactFramePair, getSingleFrameDataUrl } from '../src/main/services/frameServer';
import {
  saveProject,
  loadProject,
  listProjects,
  deleteProject,
  loadAppSettings,
  saveAppSettings,
} from '../src/main/services/storage';
import { detectHardwareProfile } from '../src/main/services/hardware';
import {
  DEFAULT_ALIGNMENT_CONFIG,
  DEFAULT_METRIC_CONFIG,
  type AlignmentResult,
  type EvaluationProject,
  type HardwareProfile,
  type VideoProbeInfo,
} from '../src/shared/types';

describe('Phase 3: Heterogeneous Metrics (PSNR/SSIM/VMAF), Frame Server & Local Storage', () => {
  let fixtures: SurveillanceFixtures;
  let hw: HardwareProfile;
  let ref1080: VideoProbeInfo;
  let dist1080: VideoProbeInfo;
  let align1080: AlignmentResult;

  beforeAll(async () => {
    hw = await detectHardwareProfile();
    fixtures = await ensureSurveillanceFixtures();
    ref1080 = await probeVideo(fixtures.osdRef1080p, { includePts: true });
    dist1080 = await probeVideo(fixtures.osdDist1080p, { includePts: true });
    align1080 = await runAutoAlignment({
      refPath: fixtures.osdRef1080p,
      distPath: fixtures.osdDist1080p,
      refProbe: ref1080,
      distProbe: dist1080,
      config: DEFAULT_ALIGNMENT_CONFIG,
      hwaccel: hw.ffmpeg.verifiedHwaccel,
    });
  }, 180000);

  it('matches official single-process libvmaf bit-for-bit (<0.001) under 4x chunked parallelism', async () => {
    const single = await runMetricsEvaluation({
      taskId: 'test_single_1080p',
      refVideo: ref1080,
      distVideo: dist1080,
      alignment: align1080,
      config: { ...DEFAULT_METRIC_CONFIG, parallelChunks: 1, subsample: 1 },
      hardware: hw,
    });

    let progressUpdates = 0;
    const parallel = await runMetricsEvaluation({
      taskId: 'test_parallel_1080p',
      refVideo: ref1080,
      distVideo: dist1080,
      alignment: align1080,
      config: { ...DEFAULT_METRIC_CONFIG, parallelChunks: 4, subsample: 1 },
      hardware: hw,
      onProgress: () => {
        progressUpdates++;
      },
    });

    console.log('[1080p Single vs 4x Chunked Parallel libvmaf]', {
      singleMs: single.summary.elapsedMs,
      singleFps: single.summary.processingFps,
      parallelMs: parallel.summary.elapsedMs,
      parallelFps: parallel.summary.processingFps,
      workersUsed: parallel.summary.parallelWorkersUsed,
      hwaccelUsed: parallel.summary.hwaccelUsed,
      vmafModel: parallel.summary.vmafModelUsed,
      psnrMean: parallel.summary.psnr.mean,
      ssimMean: parallel.summary.ssim.mean,
      vmafMean: parallel.summary.vmaf.mean,
      vmafMin: parallel.summary.vmaf.min,
      vmafHarmonicMean: parallel.summary.vmaf.harmonicMean,
      sizeSavingsPct: parallel.summary.sizeSavingsPercent,
    });

    expect(progressUpdates).toBeGreaterThan(0);
    expect(parallel.summary.parallelWorkersUsed).toBe(4);
    expect(parallel.summary.vmafModelUsed).toBe('vmaf_v0.6.1');
    expect(parallel.frames.length).toBe(300);
    expect(single.frames.length).toBe(300);

    // Frame-by-frame bit-exact parity verification
    let maxPsnrDiff = 0;
    let maxSsimDiff = 0;
    let maxVmafDiff = 0;
    for (let i = 0; i < 300; i++) {
      maxPsnrDiff = Math.max(maxPsnrDiff, Math.abs(single.frames[i].psnr - parallel.frames[i].psnr));
      maxSsimDiff = Math.max(maxSsimDiff, Math.abs(single.frames[i].ssim - parallel.frames[i].ssim));
      maxVmafDiff = Math.max(maxVmafDiff, Math.abs(single.frames[i].vmaf - parallel.frames[i].vmaf));
    }
    console.log('[Chunked Parity Max Frame Error]', { maxPsnrDiff, maxSsimDiff, maxVmafDiff });

    expect(maxPsnrDiff).toBeLessThan(0.001);
    expect(maxSsimDiff).toBeLessThan(0.001);
    expect(maxVmafDiff).toBeLessThan(0.001);

    // Realistic surveillance metric value sanity checks
    expect(parallel.summary.psnr.mean).toBeGreaterThan(25);
    expect(parallel.summary.psnr.mean).toBeLessThan(55);
    expect(parallel.summary.ssim.mean).toBeGreaterThan(0.8);
    expect(parallel.summary.ssim.mean).toBeLessThanOrEqual(1);
    expect(parallel.summary.vmaf.mean).toBeGreaterThan(50);
    expect(parallel.summary.vmaf.mean).toBeLessThan(99.5);
    expect(parallel.summary.worstFrames.length).toBe(5);
    expect(parallel.summary.worstFrames[0].vmaf).toBeLessThanOrEqual(
      parallel.summary.worstFrames[4].vmaf
    );
    expect(parallel.summary.medianFrame).not.toBeNull();
  });

  it('supports fast subsample preview mode (n_subsample=3) accurately', async () => {
    const fast = await runMetricsEvaluation({
      taskId: 'test_subsample3',
      refVideo: ref1080,
      distVideo: dist1080,
      alignment: align1080,
      config: { ...DEFAULT_METRIC_CONFIG, parallelChunks: 3, subsample: 3 },
      hardware: hw,
    });

    expect(fast.summary.subsampleUsed).toBe(3);
    expect(fast.frames.length).toBe(100);
    expect(fast.summary.vmaf.mean).toBeGreaterThan(50);
  });

  it('evaluates 1:1 resynced metrics accurately on Scenario C with 2 mid-clip dropped frames', async () => {
    const refDrop = await probeVideo(fixtures.dropRef720p, { includePts: true });
    const distDrop = await probeVideo(fixtures.dropDist720p, { includePts: true });
    const alignDrop = await runAutoAlignment({
      refPath: fixtures.dropRef720p,
      distPath: fixtures.dropDist720p,
      refProbe: refDrop,
      distProbe: distDrop,
      config: DEFAULT_ALIGNMENT_CONFIG,
      hwaccel: hw.ffmpeg.verifiedHwaccel,
    });

    const evalDrop = await runMetricsEvaluation({
      taskId: 'test_drop_resync',
      refVideo: refDrop,
      distVideo: distDrop,
      alignment: alignDrop,
      config: DEFAULT_METRIC_CONFIG,
      hardware: hw,
    });

    console.log('[Scenario C Dropped-Frame Resynced Metrics]', {
      evaluatedFrames: evalDrop.summary.evaluatedFrames,
      psnrMean: evalDrop.summary.psnr.mean,
      ssimMean: evalDrop.summary.ssim.mean,
      vmafMean: evalDrop.summary.vmaf.mean,
      vmafMin: evalDrop.summary.vmaf.min,
    });

    expect(evalDrop.summary.evaluatedFrames).toBe(198);
    // If mid-clip drops were NOT resynced, VMAF after frame 80 would plummet below 30.
    // High min & mean VMAF proves every single frame stayed 1:1 locked!
    expect(evalDrop.summary.vmaf.mean).toBeGreaterThan(60);
    expect(evalDrop.summary.vmaf.min).toBeGreaterThan(45);
  });

  it('extracts lossless exact frame pairs and persists evaluation projects locally', async () => {
    const pair = await getExactFramePair({
      refPath: fixtures.osdRef1080p,
      distPath: fixtures.osdDist1080p,
      alignment: align1080,
      pairIndex: 50,
      maxWidth: 960,
      hwaccel: hw.ffmpeg.verifiedHwaccel,
    });

    expect(pair.pairIndex).toBe(50);
    expect(pair.refFrame).toBe(95);
    expect(pair.distFrame).toBe(50);
    expect(pair.width).toBe(960);
    expect(pair.height).toBe(540);
    expect(pair.refRgba.byteLength).toBe(960 * 540 * 4);
    expect(pair.distRgba.byteLength).toBe(960 * 540 * 4);

    const dataUrl = await getSingleFrameDataUrl({
      filePath: fixtures.osdRef1080p,
      frameIndex: 45,
      maxWidth: 480,
    });
    expect(dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);

    // Local project & settings persistence round-trip
    const testId = `test_proj_${Date.now()}`;
    const proj: EvaluationProject = {
      id: testId,
      name: 'Unit Test 1080p Project',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      refVideo: ref1080,
      distVideo: dist1080,
      alignmentConfig: DEFAULT_ALIGNMENT_CONFIG,
      alignmentResult: align1080,
      metricConfig: DEFAULT_METRIC_CONFIG,
      summary: null,
      frames: [],
      hardwareSnapshot: hw.strategy,
    };
    saveProject(proj);
    const loaded = loadProject(testId);
    expect(loaded?.id).toBe(testId);
    expect(loaded?.name).toBe('Unit Test 1080p Project');
    expect(listProjects().some((p) => p.id === testId)).toBe(true);
    deleteProject(testId);
    expect(loadProject(testId)).toBeNull();

    const settings = loadAppSettings();
    const saved = saveAppSettings({ ...settings, language: 'zh-CN' });
    expect(saved.language).toBe('zh-CN');
  });
});
