import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSurveillanceFixtures, type SurveillanceFixtures } from './helpers/generateTestVideos';
import { batchQueueManager } from '../src/main/services/batchQueue';
import { exportEvaluationReport } from '../src/main/services/reportGenerator';
import { loadProject, deleteProject } from '../src/main/services/storage';
import { detectHardwareProfile } from '../src/main/services/hardware';
import {
  DEFAULT_ALIGNMENT_CONFIG,
  DEFAULT_METRIC_CONFIG,
  type HardwareProfile,
} from '../src/shared/types';

describe('Phase 5: Batch Evaluation Queue & Branded HTML Report Generation', () => {
  let fixtures: SurveillanceFixtures;
  let hw: HardwareProfile;

  beforeAll(async () => {
    hw = await detectHardwareProfile();
    fixtures = await ensureSurveillanceFixtures();
  }, 180000);

  it('runs a 2-pair batch queue end-to-end and generates single + batch branded standalone HTML reports', async () => {
    const results = await batchQueueManager.run({
      items: [
        {
          id: 'pair_1080p_osd',
          name: 'CAM-01 南门主干道 1080p (H.264 压缩)',
          refPath: fixtures.osdRef1080p,
          distPath: fixtures.osdDist1080p,
        },
        {
          id: 'pair_720p_hevc',
          name: 'CAM-02 园区通道 720p (H.265 压缩)',
          refPath: fixtures.noOsdRef720p,
          distPath: fixtures.noOsdDist720p,
        },
      ],
      alignmentConfig: DEFAULT_ALIGNMENT_CONFIG,
      metricConfig: { ...DEFAULT_METRIC_CONFIG, subsample: 2 },
      hardware: hw,
    });

    expect(results.length).toBe(2);
    expect(results[0].status).toBe('done');
    expect(results[1].status).toBe('done');
    expect(results[0].projectId).toBeTruthy();
    expect(results[1].projectId).toBeTruthy();
    expect(results[0].summary?.vmaf.mean).toBeGreaterThan(60);
    expect(results[1].summary?.vmaf.mean).toBeGreaterThan(60);

    console.log(
      '[Batch Queue Summary]',
      results.map((r) => ({
        name: r.name,
        alignedFrames: r.alignmentResult?.alignedFrameCount,
        method: r.alignmentResult?.method,
        vmaf: r.summary?.vmaf.mean,
        psnr: r.summary?.psnr.mean,
        ssim: r.summary?.ssim.mean,
        savingsPct: r.summary?.sizeSavingsPercent,
      }))
    );

    const outDir = path.join(fixtures.dir, 'reports');
    const brand = {
      companyName: '安视智压科技有限公司',
      projectName: '智慧园区安防监控视频压缩画质交付验收报告',
      customerName: '某市公安交警支队',
      testerName: '系统评测工程师',
      notes: '经本地官方 libvmaf 逐帧校验，压缩后体积节省超 85% 且关键车牌/人脸区域主观与客观画质保持优秀。',
      language: 'zh-CN' as const,
    };

    // 1. Single-pair branded report (with embedded SVG chart + Base64 Median & Worst visual/diff captures)
    const proj0 = loadProject(results[0].projectId!);
    expect(proj0).not.toBeNull();
    const singleOut = path.join(outDir, 'single_report_demo.html');
    const singleRes = await exportEvaluationReport({
      project: proj0!,
      brand,
      format: 'html',
      outputPath: singleOut,
      hardware: hw,
    });

    expect(fs.existsSync(singleRes.outputPath)).toBe(true);
    const singleHtml = fs.readFileSync(singleRes.outputPath, 'utf8');
    expect(singleHtml).toContain('安视智压科技有限公司');
    expect(singleHtml).toContain('某市公安交警支队');
    expect(singleHtml).toContain('<svg viewBox="0 0 900 260"');
    expect(singleHtml).toContain('data:image/jpeg;base64,');
    // Ensure 100% offline self-contained (zero external http/https script/link tags)
    expect(singleHtml).not.toMatch(/<script[^>]+src="https?:/i);
    expect(singleHtml).not.toMatch(/<link[^>]+href="https?:/i);

    // 2. Batch summary branded report
    const batchOut = path.join(outDir, 'batch_report_demo.html');
    const batchRes = await exportEvaluationReport({
      batchItems: results,
      brand,
      format: 'html',
      outputPath: batchOut,
      hardware: hw,
    });
    expect(fs.existsSync(batchRes.outputPath)).toBe(true);
    const batchHtml = fs.readFileSync(batchRes.outputPath, 'utf8');
    expect(batchHtml).toContain('CAM-01 南门主干道 1080p');
    expect(batchHtml).toContain('CAM-02 园区通道 720p');

    // Clean up test projects from user's history index
    if (results[0].projectId) deleteProject(results[0].projectId);
    if (results[1].projectId) deleteProject(results[1].projectId);
  });
});
