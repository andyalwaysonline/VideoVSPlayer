import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type {
  BatchQueueItem,
  EvaluationProject,
  FrameMetricPoint,
  HardwareProfile,
  ReportBrandConfig,
  ReportExportRequest,
  ReportExportResult,
} from '../../shared/types';
import { getExactFramePair, renderFrameDiffPngBuffer } from './frameServer';
import { getTempWorkDir } from '../utils/paths';

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBitrate(bps: number): string {
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  return `${(bps / 1_000).toFixed(0)} kbps`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function buildQualityCurveSvg(frames: FrameMetricPoint[], isZh: boolean): string {
  if (frames.length === 0) return '';
  const W = 900;
  const H = 260;
  const padL = 54;
  const padR = 54;
  const padT = 26;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const minX = frames[0].pairIndex;
  const maxX = Math.max(minX + 1, frames[frames.length - 1].pairIndex);

  const vmafVals = frames.map((f) => f.vmaf);
  const psnrVals = frames.map((f) => f.psnr);
  const minVmafY = Math.max(0, Math.floor(Math.min(...vmafVals, 60) - 5));
  const maxVmafY = 100;
  const minPsnrY = Math.max(0, Math.floor(Math.min(...psnrVals) - 3));
  const maxPsnrY = Math.ceil(Math.max(...psnrVals) + 3);

  const mapX = (x: number) => padL + ((x - minX) / (maxX - minX)) * plotW;
  const mapYLeft = (y: number) =>
    padT + plotH - ((Math.max(minVmafY, Math.min(maxVmafY, y)) - minVmafY) / Math.max(1, maxVmafY - minVmafY)) * plotH;
  const mapYRight = (y: number) =>
    padT + plotH - ((Math.max(minPsnrY, Math.min(maxPsnrY, y)) - minPsnrY) / Math.max(1, maxPsnrY - minPsnrY)) * plotH;

  // Decimate smoothly if huge frame count so SVG stays lightweight & crisp
  const step = Math.max(1, Math.floor(frames.length / 450));
  const pts: FrameMetricPoint[] = [];
  for (let i = 0; i < frames.length; i += step) pts.push(frames[i]);
  if (pts[pts.length - 1] !== frames[frames.length - 1]) pts.push(frames[frames.length - 1]);

  const vmafLine = pts.map((p) => `${mapX(p.pairIndex).toFixed(1)},${mapYLeft(p.vmaf).toFixed(1)}`).join(' ');
  const ssimLine = pts
    .map((p) => `${mapX(p.pairIndex).toFixed(1)},${mapYLeft(p.ssim * 100).toFixed(1)}`)
    .join(' ');
  const psnrLine = pts
    .map((p) => `${mapX(p.pairIndex).toFixed(1)},${mapYRight(p.psnr).toFixed(1)}`)
    .join(' ');

  // Highlight worst VMAF frame
  let worst = frames[0];
  for (const f of frames) {
    if (f.vmaf < worst.vmaf) worst = f;
  }
  const wx = mapX(worst.pairIndex);
  const wy = mapYLeft(worst.vmaf);

  const gridLines: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const gy = padT + (plotH * i) / 4;
    const vLeft = maxVmafY - ((maxVmafY - minVmafY) * i) / 4;
    const vRight = maxPsnrY - ((maxPsnrY - minPsnrY) * i) / 4;
    gridLines.push(
      `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}" stroke="#e2e8f0" stroke-dasharray="3,3"/>`,
      `<text x="${padL - 8}" y="${(gy + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#64748b">${vLeft.toFixed(0)}</text>`,
      `<text x="${W - padR + 8}" y="${(gy + 4).toFixed(1)}" text-anchor="start" font-size="10" fill="#059669">${vRight.toFixed(1)}</text>`
    );
  }

  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;display:block;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
    ${gridLines.join('\n')}
    <text x="${padL}" y="15" font-size="11" font-weight="600" fill="#0f172a">${isZh ? '逐帧画质波动曲线 (VMAF / SSIM×100 / PSNR)' : 'Per-Frame Quality Fluctuation (VMAF / SSIM×100 / PSNR)'}</text>
    <g transform="translate(${W - 290}, 14)" font-size="10" fill="#334155">
      <line x1="0" y1="-3" x2="14" y2="-3" stroke="#0284c7" stroke-width="2.5"/><text x="18" y="0">VMAF</text>
      <line x1="65" y1="-3" x2="79" y2="-3" stroke="#d97706" stroke-width="2"/><text x="83" y="0">SSIM×100</text>
      <line x1="150" y1="-3" x2="164" y2="-3" stroke="#059669" stroke-width="2"/><text x="168" y="0">PSNR (dB)</text>
    </g>
    <polyline fill="none" stroke="#059669" stroke-width="1.4" opacity="0.85" points="${psnrLine}"/>
    <polyline fill="none" stroke="#d97706" stroke-width="1.5" opacity="0.9" points="${ssimLine}"/>
    <polyline fill="none" stroke="#0284c7" stroke-width="2.2" points="${vmafLine}"/>
    <circle cx="${wx.toFixed(1)}" cy="${wy.toFixed(1)}" r="4.5" fill="#e11d48" stroke="#ffffff" stroke-width="1.5"/>
    <text x="${Math.min(W - padR - 90, Math.max(padL + 6, wx + 8)).toFixed(1)}" y="${Math.max(padT + 14, wy - 6).toFixed(1)}" font-size="10" font-weight="600" fill="#be123c">Min #${worst.pairIndex} (${worst.vmaf.toFixed(1)})</text>
    <text x="${padL}" y="${H - 10}" font-size="10" fill="#64748b">Frame ${minX}</text>
    <text x="${W - padR}" y="${H - 10}" text-anchor="end" font-size="10" fill="#64748b">Frame ${maxX}</text>
  </svg>`;
}

interface VisualCardImages {
  label: string;
  point: FrameMetricPoint;
  refDataUrl: string;
  distDataUrl: string;
  diffDataUrl: string;
}

async function captureFrameCard(
  project: EvaluationProject,
  point: FrameMetricPoint,
  label: string,
  customFfmpegPath?: string
): Promise<VisualCardImages | null> {
  if (!project.alignmentResult) return null;
  try {
    const payload = await getExactFramePair({
      refPath: project.refVideo.filePath,
      distPath: project.distVideo.filePath,
      alignment: project.alignmentResult,
      pairIndex: point.pairIndex,
      maxWidth: 720,
      customFfmpegPath,
    });
    const [refJpg, distJpg, diffJpg] = await Promise.all([
      sharp(Buffer.from(payload.refRgba.buffer, payload.refRgba.byteOffset, payload.refRgba.byteLength), {
        raw: { width: payload.width, height: payload.height, channels: 4 },
      })
        .jpeg({ quality: 88 })
        .toBuffer(),
      sharp(Buffer.from(payload.distRgba.buffer, payload.distRgba.byteOffset, payload.distRgba.byteLength), {
        raw: { width: payload.width, height: payload.height, channels: 4 },
      })
        .jpeg({ quality: 88 })
        .toBuffer(),
      renderFrameDiffPngBuffer(payload.refRgba, payload.distRgba, payload.width, payload.height, 6),
    ]);
    return {
      label,
      point,
      refDataUrl: `data:image/jpeg;base64,${refJpg.toString('base64')}`,
      distDataUrl: `data:image/jpeg;base64,${distJpg.toString('base64')}`,
      diffDataUrl: `data:image/jpeg;base64,${diffJpg.toString('base64')}`,
    };
  } catch {
    return null;
  }
}

function renderBaseStyles(): string {
  return `
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Microsoft YaHei UI", "Segoe UI", -apple-system, sans-serif;
      color: #0f172a;
      background: #ffffff;
      margin: 0;
      padding: 24px;
      line-height: 1.5;
      font-size: 12px;
    }
    .container { max-width: 960px; margin: 0 auto; }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 2px solid #0284c7;
      padding-bottom: 14px;
      margin-bottom: 18px;
    }
    .brand-left { display: flex; align-items: center; gap: 12px; }
    .brand-logo { max-height: 44px; max-width: 140px; object-fit: contain; }
    .title { font-size: 20px; font-weight: 700; color: #0f172a; margin: 0; }
    .subtitle { font-size: 12px; color: #475569; margin-top: 2px; }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 8px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px 14px;
      margin-bottom: 16px;
      font-size: 11px;
    }
    .meta-label { color: #64748b; display: block; font-size: 10px; }
    .meta-val { color: #0f172a; font-weight: 600; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
      margin-bottom: 16px;
    }
    .kpi-card {
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 12px;
      background: #ffffff;
    }
    .kpi-title { font-size: 11px; color: #64748b; margin-bottom: 4px; }
    .kpi-value { font-size: 22px; font-weight: 700; font-family: Consolas, monospace; }
    .kpi-sub { font-size: 10px; color: #475569; margin-top: 2px; }
    .c-blue { color: #0284c7; }
    .c-green { color: #059669; }
    .c-amber { color: #d97706; }
    .c-slate { color: #0f172a; }
    h2 {
      font-size: 14px;
      font-weight: 700;
      color: #0f172a;
      border-left: 3px solid #0284c7;
      padding-left: 8px;
      margin: 18px 0 10px 0;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
      margin-bottom: 14px;
    }
    th, td {
      border: 1px solid #e2e8f0;
      padding: 6px 8px;
      text-align: left;
    }
    th { background: #f1f5f9; font-weight: 600; color: #334155; }
    td.num, th.num { text-align: right; font-family: Consolas, monospace; }
    .visual-card {
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px;
      margin-bottom: 14px;
      page-break-inside: avoid;
    }
    .visual-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 8px;
      font-size: 11px;
      font-weight: 600;
    }
    .visual-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
    }
    .visual-col img {
      width: 100%;
      border-radius: 4px;
      border: 1px solid #cbd5e1;
      display: block;
    }
    .visual-caption {
      font-size: 10px;
      color: #475569;
      text-align: center;
      margin-top: 4px;
    }
    .notes-box {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px 14px;
      font-size: 11px;
      color: #334155;
      white-space: pre-wrap;
    }
    .footer {
      margin-top: 20px;
      padding-top: 10px;
      border-top: 1px solid #e2e8f0;
      font-size: 10px;
      color: #64748b;
      display: flex;
      justify-content: space-between;
    }
  </style>`;
}

export async function generateSingleReportHtml(options: {
  project: EvaluationProject;
  brand: ReportBrandConfig;
  hardware?: HardwareProfile;
  customFfmpegPath?: string;
}): Promise<string> {
  const { project, brand, hardware } = options;
  const summary = project.summary;
  if (!summary) {
    throw new Error('Project has no computed metric summary.');
  }
  const isZh = brand.language !== 'en-US';
  const generatedAt = new Date().toLocaleString(isZh ? 'zh-CN' : 'en-US');

  // Capture representative median frame + worst quality frame comparisons
  const cards: VisualCardImages[] = [];
  if (summary.medianFrame) {
    const medCard = await captureFrameCard(
      project,
      summary.medianFrame,
      isZh ? '典型中位质量帧 (Median Frame)' : 'Median Representative Frame',
      options.customFfmpegPath
    );
    if (medCard) cards.push(medCard);
  }
  if (
    summary.worstFrames[0] &&
    summary.worstFrames[0].pairIndex !== summary.medianFrame?.pairIndex
  ) {
    const worstCard = await captureFrameCard(
      project,
      summary.worstFrames[0],
      isZh ? '最低画质波谷帧 (Worst VMAF Frame)' : 'Worst Quality Frame (Min VMAF)',
      options.customFfmpegPath
    );
    if (worstCard) cards.push(worstCard);
  }

  const curveSvg = buildQualityCurveSvg(project.frames, isZh);
  const hwText =
    hardware?.strategy.summaryText ||
    project.hardwareSnapshot?.summaryText ||
    'Local CPU/GPU/NPU';

  const alignMethodText =
    project.alignmentResult?.method === 'osd-ocr'
      ? `OSD OCR (${project.alignmentResult.ocrBackendUsed || 'NPU'})`
      : project.alignmentResult?.method === 'visual-phash'
        ? isZh
          ? '视觉指纹精对齐'
          : 'Visual Fingerprint'
        : isZh
          ? '手动微调'
          : 'Manual';

  return `<!DOCTYPE html>
<html lang="${brand.language}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(brand.projectName || project.name)}</title>
  ${renderBaseStyles()}
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="brand-left">
        ${brand.logoDataUrl ? `<img class="brand-logo" src="${brand.logoDataUrl}" alt="Logo"/>` : ''}
        <div>
          <h1 class="title">${escapeHtml(brand.projectName || (isZh ? '监控视频压缩画质评测报告' : 'Surveillance Video Quality Report'))}</h1>
          <div class="subtitle">${escapeHtml(brand.companyName || 'VideoVSPlayer')}</div>
        </div>
      </div>
      <div style="text-align:right;font-size:11px;color:#475569;">
        <div><strong>${isZh ? '评测时间' : 'Date'}:</strong> ${escapeHtml(generatedAt)}</div>
        <div><strong>${isZh ? '评测标准' : 'Standard'}:</strong> Netflix libvmaf (${escapeHtml(summary.vmafModelUsed)})</div>
      </div>
    </div>

    <div class="meta-grid">
      <div><span class="meta-label">${isZh ? '客户名称' : 'Customer'}</span><span class="meta-val">${escapeHtml(brand.customerName || '—')}</span></div>
      <div><span class="meta-label">${isZh ? '测试人员' : 'Engineer'}</span><span class="meta-val">${escapeHtml(brand.testerName || '—')}</span></div>
      <div><span class="meta-label">${isZh ? '视频分辨率 / 帧率' : 'Resolution / FPS'}</span><span class="meta-val">${project.refVideo.width}×${project.refVideo.height} @ ${project.refVideo.avgFps} fps</span></div>
      <div><span class="meta-label">${isZh ? '有效对齐帧数 / 方式' : 'Aligned Frames / Method'}</span><span class="meta-val">${summary.totalAlignedFrames}f · ${escapeHtml(alignMethodText)}</span></div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-title">${isZh ? '平均 VMAF (满分 100)' : 'Mean VMAF (0-100)'}</div>
        <div class="kpi-value c-blue">${summary.vmaf.mean.toFixed(2)}</div>
        <div class="kpi-sub">${isZh ? '调和均值' : 'Harmonic'}: ${summary.vmaf.harmonicMean.toFixed(2)} · Min: ${summary.vmaf.min.toFixed(2)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">${isZh ? '平均 PSNR (dB)' : 'Mean PSNR (dB)'}</div>
        <div class="kpi-value c-green">${summary.psnr.mean.toFixed(2)}</div>
        <div class="kpi-sub">${isZh ? '中位数' : 'Median'}: ${summary.psnr.median.toFixed(2)} · P5: ${summary.psnr.p5.toFixed(2)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">${isZh ? '平均 SSIM (0-1)' : 'Mean SSIM (0-1)'}</div>
        <div class="kpi-value c-amber">${summary.ssim.mean.toFixed(4)}</div>
        <div class="kpi-sub">${isZh ? '最小值' : 'Min'}: ${summary.ssim.min.toFixed(4)} · P5: ${summary.ssim.p5.toFixed(4)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">${isZh ? '存储/码率节省率' : 'Size / Bitrate Savings'}</div>
        <div class="kpi-value c-slate">${summary.sizeSavingsPercent.toFixed(1)}%</div>
        <div class="kpi-sub">${isZh ? '压缩比' : 'Ratio'}: ${summary.compressionRatio}x (${formatBitrate(project.refVideo.bitrateBps)} → ${formatBitrate(project.distVideo.bitrateBps)})</div>
      </div>
    </div>

    <h2>${isZh ? '1. 视频流参数与压缩效率对比' : '1. Stream Comparison & Compression Efficiency'}</h2>
    <table>
      <thead>
        <tr>
          <th>${isZh ? '项目' : 'Stream'}</th>
          <th>${isZh ? '文件名' : 'File Name'}</th>
          <th>${isZh ? '编码格式' : 'Codec'}</th>
          <th>${isZh ? '分辨率' : 'Resolution'}</th>
          <th class="num">${isZh ? '平均码率' : 'Bitrate'}</th>
          <th class="num">${isZh ? '文件大小' : 'File Size'}</th>
          <th class="num">${isZh ? '对齐区间' : 'Aligned Range'}</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>${isZh ? '原始参考' : 'Reference'}</strong></td>
          <td>${escapeHtml(project.refVideo.fileName)}</td>
          <td>${escapeHtml(project.refVideo.codecName.toUpperCase())} (${escapeHtml(project.refVideo.pixFmt)})</td>
          <td>${project.refVideo.width}×${project.refVideo.height}</td>
          <td class="num">${formatBitrate(project.refVideo.bitrateBps)}</td>
          <td class="num">${formatBytes(project.refVideo.fileSizeBytes)}</td>
          <td class="num">[${project.alignmentResult?.refStartFrame ?? 0} .. ${project.alignmentResult?.refEndFrame ?? 0}]</td>
        </tr>
        <tr>
          <td><strong>${isZh ? '压缩待测' : 'Compressed'}</strong></td>
          <td>${escapeHtml(project.distVideo.fileName)}</td>
          <td>${escapeHtml(project.distVideo.codecName.toUpperCase())} (${escapeHtml(project.distVideo.pixFmt)})</td>
          <td>${project.distVideo.width}×${project.distVideo.height}</td>
          <td class="num">${formatBitrate(project.distVideo.bitrateBps)}</td>
          <td class="num">${formatBytes(project.distVideo.fileSizeBytes)}</td>
          <td class="num">[${project.alignmentResult?.distStartFrame ?? 0} .. ${project.alignmentResult?.distEndFrame ?? 0}]</td>
        </tr>
      </tbody>
    </table>

    <h2>${isZh ? '2. 客观画质指标统计汇总' : '2. Objective Quality Metrics Summary'}</h2>
    <table>
      <thead>
        <tr>
          <th>${isZh ? '指标' : 'Metric'}</th>
          <th class="num">${isZh ? '算术均值' : 'Mean'}</th>
          <th class="num">${isZh ? '调和均值' : 'Harmonic'}</th>
          <th class="num">${isZh ? '中位数' : 'Median'}</th>
          <th class="num">P5</th>
          <th class="num">P1</th>
          <th class="num">${isZh ? '最小值' : 'Min'}</th>
          <th class="num">${isZh ? '最大值' : 'Max'}</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>VMAF</strong> (${escapeHtml(summary.vmafModelUsed)})</td>
          <td class="num"><strong>${summary.vmaf.mean.toFixed(3)}</strong></td>
          <td class="num">${summary.vmaf.harmonicMean.toFixed(3)}</td>
          <td class="num">${summary.vmaf.median.toFixed(3)}</td>
          <td class="num">${summary.vmaf.p5.toFixed(3)}</td>
          <td class="num">${summary.vmaf.p1.toFixed(3)}</td>
          <td class="num">${summary.vmaf.min.toFixed(3)}</td>
          <td class="num">${summary.vmaf.max.toFixed(3)}</td>
        </tr>
        <tr>
          <td><strong>PSNR (dB)</strong></td>
          <td class="num"><strong>${summary.psnr.mean.toFixed(3)}</strong></td>
          <td class="num">${summary.psnr.harmonicMean.toFixed(3)}</td>
          <td class="num">${summary.psnr.median.toFixed(3)}</td>
          <td class="num">${summary.psnr.p5.toFixed(3)}</td>
          <td class="num">${summary.psnr.p1.toFixed(3)}</td>
          <td class="num">${summary.psnr.min.toFixed(3)}</td>
          <td class="num">${summary.psnr.max.toFixed(3)}</td>
        </tr>
        <tr>
          <td><strong>SSIM</strong></td>
          <td class="num"><strong>${summary.ssim.mean.toFixed(5)}</strong></td>
          <td class="num">${summary.ssim.harmonicMean.toFixed(5)}</td>
          <td class="num">${summary.ssim.median.toFixed(5)}</td>
          <td class="num">${summary.ssim.p5.toFixed(5)}</td>
          <td class="num">${summary.ssim.p1.toFixed(5)}</td>
          <td class="num">${summary.ssim.min.toFixed(5)}</td>
          <td class="num">${summary.ssim.max.toFixed(5)}</td>
        </tr>
      </tbody>
    </table>

    <h2>${isZh ? '3. 逐帧画质稳定性曲线' : '3. Per-Frame Quality Curve'}</h2>
    ${curveSvg}

    ${
      cards.length > 0
        ? `<h2>${isZh ? '4. 关键帧主观画质与残差热力图对比' : '4. Key Frame Visual & Residual Heatmap Comparison'}</h2>
      ${cards
        .map(
          (c) => `<div class="visual-card">
        <div class="visual-head">
          <span>${escapeHtml(c.label)} · Frame #${c.point.pairIndex} (Ref #${c.point.refFrame} ↔ Dist #${c.point.distFrame})</span>
          <span style="font-family:Consolas,monospace;color:#0284c7;">VMAF ${c.point.vmaf.toFixed(2)} · PSNR ${c.point.psnr.toFixed(2)} dB · SSIM ${c.point.ssim.toFixed(4)}</span>
        </div>
        <div class="visual-grid">
          <div class="visual-col"><img src="${c.refDataUrl}" alt="Ref"/><div class="visual-caption">${isZh ? '原始参考帧 (Reference)' : 'Reference Frame'}</div></div>
          <div class="visual-col"><img src="${c.distDataUrl}" alt="Dist"/><div class="visual-caption">${isZh ? '压缩帧 (Compressed)' : 'Compressed Frame'}</div></div>
          <div class="visual-col"><img src="${c.diffDataUrl}" alt="Diff"/><div class="visual-caption">${isZh ? '6x 放大差异残差热力图' : '6x Amplified Residual Heatmap'}</div></div>
        </div>
      </div>`
        )
        .join('\n')}`
        : ''
    }

    ${
      brand.notes
        ? `<h2>${isZh ? '5. 测试结论与工程备注' : '5. Engineer Notes & Conclusions'}</h2>
           <div class="notes-box">${escapeHtml(brand.notes)}</div>`
        : ''
    }

    <div class="footer">
      <span>${isZh ? '评测环境' : 'Compute Environment'}: ${escapeHtml(hwText)}</span>
      <span>Generated offline by VideoVSPlayer</span>
    </div>
  </div>
</body>
</html>`;
}

export function generateBatchReportHtml(options: {
  items: BatchQueueItem[];
  brand: ReportBrandConfig;
  hardware?: HardwareProfile;
}): string {
  const { items, brand, hardware } = options;
  const doneItems = items.filter((i) => i.status === 'done' && i.summary);
  const isZh = brand.language !== 'en-US';
  const generatedAt = new Date().toLocaleString(isZh ? 'zh-CN' : 'en-US');

  const avgVmaf =
    doneItems.reduce((a, b) => a + (b.summary?.vmaf.mean ?? 0), 0) / Math.max(1, doneItems.length);
  const avgPsnr =
    doneItems.reduce((a, b) => a + (b.summary?.psnr.mean ?? 0), 0) / Math.max(1, doneItems.length);
  const avgSsim =
    doneItems.reduce((a, b) => a + (b.summary?.ssim.mean ?? 0), 0) / Math.max(1, doneItems.length);
  const avgSavings =
    doneItems.reduce((a, b) => a + (b.summary?.sizeSavingsPercent ?? 0), 0) /
    Math.max(1, doneItems.length);

  return `<!DOCTYPE html>
<html lang="${brand.language}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(brand.projectName || (isZh ? '批量监控视频压缩画质汇总报告' : 'Batch Video Quality Report'))}</title>
  ${renderBaseStyles()}
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="brand-left">
        ${brand.logoDataUrl ? `<img class="brand-logo" src="${brand.logoDataUrl}" alt="Logo"/>` : ''}
        <div>
          <h1 class="title">${escapeHtml(brand.projectName || (isZh ? '批量监控视频压缩画质汇总报告' : 'Batch Video Quality Summary Report'))}</h1>
          <div class="subtitle">${escapeHtml(brand.companyName || 'VideoVSPlayer')}</div>
        </div>
      </div>
      <div style="text-align:right;font-size:11px;color:#475569;">
        <div><strong>${isZh ? '评测时间' : 'Date'}:</strong> ${escapeHtml(generatedAt)}</div>
        <div><strong>${isZh ? '样本数' : 'Evaluated Pairs'}:</strong> ${doneItems.length}</div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-title">${isZh ? '批量平均 VMAF' : 'Batch Avg VMAF'}</div>
        <div class="kpi-value c-blue">${avgVmaf.toFixed(2)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">${isZh ? '批量平均 PSNR (dB)' : 'Batch Avg PSNR (dB)'}</div>
        <div class="kpi-value c-green">${avgPsnr.toFixed(2)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">${isZh ? '批量平均 SSIM' : 'Batch Avg SSIM'}</div>
        <div class="kpi-value c-amber">${avgSsim.toFixed(4)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">${isZh ? '平均体积节省率' : 'Avg Size Savings'}</div>
        <div class="kpi-value c-slate">${avgSavings.toFixed(1)}%</div>
      </div>
    </div>

    <h2>${isZh ? '批量评测明细对比表' : 'Batch Evaluation Comparison Table'}</h2>
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>${isZh ? '测试点位 / 文件' : 'Task / Clip'}</th>
          <th>${isZh ? '分辨率' : 'Res'}</th>
          <th class="num">${isZh ? '对齐帧数' : 'Frames'}</th>
          <th class="num">${isZh ? '原码率 → 压后码率' : 'Bitrate (Ref→Dist)'}</th>
          <th class="num">${isZh ? '体积节省' : 'Savings'}</th>
          <th class="num">PSNR (dB)</th>
          <th class="num">SSIM</th>
          <th class="num">VMAF (${isZh ? '均/低' : 'Avg/Min'})</th>
        </tr>
      </thead>
      <tbody>
        ${doneItems
          .map(
            (item, idx) => `<tr>
          <td>${idx + 1}</td>
          <td><strong>${escapeHtml(item.name)}</strong></td>
          <td>${item.refVideo?.width ?? 0}×${item.refVideo?.height ?? 0}</td>
          <td class="num">${item.summary?.totalAlignedFrames ?? 0}</td>
          <td class="num">${formatBitrate(item.refVideo?.bitrateBps ?? 0)} → ${formatBitrate(item.distVideo?.bitrateBps ?? 0)}</td>
          <td class="num">${(item.summary?.sizeSavingsPercent ?? 0).toFixed(1)}%</td>
          <td class="num">${(item.summary?.psnr.mean ?? 0).toFixed(2)}</td>
          <td class="num">${(item.summary?.ssim.mean ?? 0).toFixed(4)}</td>
          <td class="num"><strong>${(item.summary?.vmaf.mean ?? 0).toFixed(2)}</strong> / ${(item.summary?.vmaf.min ?? 0).toFixed(2)}</td>
        </tr>`
          )
          .join('\n')}
      </tbody>
    </table>

    ${
      brand.notes
        ? `<h2>${isZh ? '评测备注' : 'Notes'}</h2><div class="notes-box">${escapeHtml(brand.notes)}</div>`
        : ''
    }

    <div class="footer">
      <span>${escapeHtml(hardware?.strategy.summaryText || 'VideoVSPlayer Local Compute')}</span>
      <span>Customer: ${escapeHtml(brand.customerName || '—')} · Tester: ${escapeHtml(brand.testerName || '—')}</span>
    </div>
  </div>
</body>
</html>`;
}

export async function exportEvaluationReport(
  request: ReportExportRequest,
  customFfmpegPath?: string
): Promise<ReportExportResult> {
  const startTime = Date.now();
  let htmlContent = '';

  if (request.batchItems && request.batchItems.length > 0) {
    htmlContent = generateBatchReportHtml({
      items: request.batchItems,
      brand: request.brand,
      hardware: request.hardware,
    });
  } else if (request.project) {
    htmlContent = await generateSingleReportHtml({
      project: request.project,
      brand: request.brand,
      hardware: request.hardware,
      customFfmpegPath,
    });
  } else {
    throw new Error('Either project or batchItems must be provided for report export.');
  }

  const outPath =
    request.outputPath ||
    path.join(
      getTempWorkDir('reports'),
      `report_${Date.now()}.${request.format === 'pdf' ? 'pdf' : 'html'}`
    );
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  if (request.format === 'html') {
    fs.writeFileSync(outPath, htmlContent, 'utf8');
    return {
      outputPath: outPath,
      format: 'html',
      htmlContent,
      elapsedMs: Date.now() - startTime,
    };
  }

  // PDF rendering via offscreen Electron BrowserWindow
  if (!process.versions?.electron) {
    throw new Error('PDF export requires Electron runtime (use format="html" in pure Node tests).');
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { BrowserWindow } = require('electron') as typeof import('electron');
  const tmpHtmlPath = path.join(getTempWorkDir('reports'), `tmp_render_${Date.now()}.html`);
  fs.writeFileSync(tmpHtmlPath, htmlContent, 'utf8');

  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 1400,
    webPreferences: {
      javascript: false,
      contextIsolation: true,
    },
  });

  try {
    await win.loadFile(tmpHtmlPath);
    const pdfBuffer = await win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: {
        top: 0.35,
        bottom: 0.35,
        left: 0.35,
        right: 0.35,
      },
    });
    fs.writeFileSync(outPath, pdfBuffer);
    return {
      outputPath: outPath,
      format: 'pdf',
      elapsedMs: Date.now() - startTime,
    };
  } finally {
    win.destroy();
    try {
      if (fs.existsSync(tmpHtmlPath)) fs.unlinkSync(tmpHtmlPath);
    } catch {
      // ignore
    }
  }
}
