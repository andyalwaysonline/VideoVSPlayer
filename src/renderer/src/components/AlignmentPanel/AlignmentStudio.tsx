import React, { useState, useEffect, useRef } from 'react';
import {
  Upload,
  Crosshair,
  Play,
  Scissors,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Sparkles,
  Scan,
  Trash2,
} from 'lucide-react';
import type { OcrRoi, VideoProbeInfo, VmafModelOption, HwaccelType } from '@shared/types';
import { useAppStore } from '../../store/useAppStore';
import { getDict } from '../../i18n';

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatBitrate(bps: number): string {
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  return `${(bps / 1_000).toFixed(0)} kbps`;
}

export const AlignmentStudio: React.FC = () => {
  const {
    locale,
    refVideo,
    distVideo,
    alignmentConfig,
    alignmentResult,
    metricConfig,
    isAligning,
    isEvaluating,
    taskProgress,
    activeTaskId,
    setRefVideo,
    setDistVideo,
    setAlignmentConfig,
    setAlignmentResult,
    setMetricConfig,
    setIsAligning,
    setIsEvaluating,
    setActiveTaskId,
    setTaskProgress,
    loadEvaluationProject,
    setProjectsIndex,
    showToast,
  } = useAppStore();

  const t = getDict(locale);
  const [probingSide, setProbingSide] = useState<'ref' | 'dist' | null>(null);
  const [exportingClips, setExportingClips] = useState(false);
  const [showRoiPicker, setShowRoiPicker] = useState(false);
  const [refPreviewUrl, setRefPreviewUrl] = useState<string | null>(null);
  const [startThumbs, setStartThumbs] = useState<{ ref: string; dist: string } | null>(null);
  const [endThumbs, setEndThumbs] = useState<{ ref: string; dist: string } | null>(null);

  // Interactive ROI drag box state
  const roiImgRef = useRef<HTMLDivElement | null>(null);
  const [roiDragStart, setRoiDragStart] = useState<{ x: number; y: number } | null>(null);
  const [draftRoi, setDraftRoi] = useState<OcrRoi | null>(null);

  const handleLoadVideoFile = async (side: 'ref' | 'dist', filePath: string) => {
    setProbingSide(side);
    try {
      const info = await window.api.probeVideo(filePath);
      if (side === 'ref') {
        setRefVideo(info);
        const preview = await window.api.getSingleFrameDataUrl({
          filePath: info.filePath,
          frameIndex: Math.min(25, Math.max(0, info.frameCount - 1)),
          maxWidth: 640,
        });
        setRefPreviewUrl(preview);
      } else {
        setDistVideo(info);
      }
      setStartThumbs(null);
      setEndThumbs(null);
    } catch (err) {
      showToast(`Probe failed: ${(err as Error).message}`, 'error');
    } finally {
      setProbingSide(null);
    }
  };

  const handleBrowse = async (side: 'ref' | 'dist') => {
    const filePath = await window.api.openVideoDialog(
      side === 'ref' ? t.import.refTitle : t.import.distTitle
    );
    if (filePath) await handleLoadVideoFile(side, filePath);
  };

  const handleDrop = async (side: 'ref' | 'dist', e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0] as (File & { path?: string }) | undefined;
    if (file?.path) {
      await handleLoadVideoFile(side, file.path);
    }
  };

  // Load start & end confirmation thumbnails whenever alignment changes
  useEffect(() => {
    if (!refVideo || !distVideo || !alignmentResult) {
      setStartThumbs(null);
      setEndThumbs(null);
      return;
    }
    let cancelled = false;
    Promise.all([
      window.api.getSingleFrameDataUrl({
        filePath: refVideo.filePath,
        frameIndex: alignmentResult.refStartFrame,
        maxWidth: 320,
      }),
      window.api.getSingleFrameDataUrl({
        filePath: distVideo.filePath,
        frameIndex: alignmentResult.distStartFrame,
        maxWidth: 320,
      }),
      window.api.getSingleFrameDataUrl({
        filePath: refVideo.filePath,
        frameIndex: alignmentResult.refEndFrame,
        maxWidth: 320,
      }),
      window.api.getSingleFrameDataUrl({
        filePath: distVideo.filePath,
        frameIndex: alignmentResult.distEndFrame,
        maxWidth: 320,
      }),
    ])
      .then(([rs, ds, re, de]) => {
        if (cancelled) return;
        setStartThumbs({ ref: rs, dist: ds });
        setEndThumbs({ ref: re, dist: de });
      })
      .catch(() => {
        // ignore thumbnail errors
      });
    return () => {
      cancelled = true;
    };
  }, [refVideo, distVideo, alignmentResult]);

  const handleRunAlignment = async () => {
    if (!refVideo || !distVideo) return;
    setIsAligning(true);
    setTaskProgress({ taskId: 'align', stage: 'align', progress: 5, message: t.align.running });
    try {
      const res = await window.api.runAlignment({
        refPath: refVideo.filePath,
        distPath: distVideo.filePath,
        config: alignmentConfig,
      });
      setAlignmentResult(res);
      showToast(
        `${res.method === 'osd-ocr' ? t.align.methodOsd : t.align.methodVisual}: ${res.alignedFrameCount} frames`,
        'success'
      );
    } catch (err) {
      showToast(`Alignment failed: ${(err as Error).message}`, 'error');
    } finally {
      setIsAligning(false);
      setTaskProgress(null);
    }
  };

  const handleNudge = async (startDelta: number, endDelta: number) => {
    if (!refVideo || !distVideo || !alignmentResult) return;
    try {
      const updated = await window.api.adjustAlignment({
        refVideo,
        distVideo,
        alignment: alignmentResult,
        startDelta,
        endDelta,
      });
      setAlignmentResult(updated);
    } catch (err) {
      showToast(`Adjust failed: ${(err as Error).message}`, 'error');
    }
  };

  const handleExportClips = async () => {
    if (!refVideo || !distVideo || !alignmentResult) return;
    const outputDir = await window.api.openDirectoryDialog(t.align.exportClips);
    if (!outputDir) return;
    setExportingClips(true);
    try {
      const baseName = refVideo.fileName.replace(/\.[^.]+$/, '');
      const res = await window.api.exportAlignedClips({
        refPath: refVideo.filePath,
        distPath: distVideo.filePath,
        alignment: alignmentResult,
        outputDir,
        baseName,
      });
      showToast(`${t.align.exportedOk} (${res.frameCount} frames)`, 'success');
      await window.api.openPathInShell(outputDir);
    } catch (err) {
      showToast(`Export clips failed: ${(err as Error).message}`, 'error');
    } finally {
      setExportingClips(false);
    }
  };

  const handleRunMetrics = async () => {
    if (!refVideo || !distVideo || !alignmentResult) return;
    const taskId = `eval_${Date.now()}`;
    setActiveTaskId(taskId);
    setIsEvaluating(true);
    try {
      const proj = await window.api.runMetrics({
        taskId,
        refVideo,
        distVideo,
        alignment: alignmentResult,
        config: metricConfig,
        projectName: `${refVideo.fileName} vs ${distVideo.fileName}`,
      });
      loadEvaluationProject(proj);
      const list = await window.api.listProjects();
      setProjectsIndex(list);
      showToast(
        `VMAF ${proj.summary?.vmaf.mean.toFixed(2)} | PSNR ${proj.summary?.psnr.mean.toFixed(2)} dB | SSIM ${proj.summary?.ssim.mean.toFixed(4)}`,
        'success'
      );
    } catch (err) {
      const msg = (err as Error).message;
      if (!msg.includes('cancelled')) {
        showToast(`Evaluation failed: ${msg}`, 'error');
      }
    } finally {
      setIsEvaluating(false);
      setActiveTaskId(null);
      setTaskProgress(null);
    }
  };

  const handleCancelMetrics = async () => {
    if (!activeTaskId) return;
    await window.api.cancelTask(activeTaskId);
    setIsEvaluating(false);
    setActiveTaskId(null);
    setTaskProgress(null);
  };

  const colorMismatch =
    refVideo &&
    distVideo &&
    refVideo.colorRange !== 'unknown' &&
    distVideo.colorRange !== 'unknown' &&
    refVideo.colorRange !== distVideo.colorRange;

  const resMismatch =
    refVideo &&
    distVideo &&
    (refVideo.width !== distVideo.width || refVideo.height !== distVideo.height);

  const renderVideoCard = (side: 'ref' | 'dist', video: VideoProbeInfo | null) => {
    const title = side === 'ref' ? t.import.refTitle : t.import.distTitle;
    const accentBorder = side === 'ref' ? 'border-cyan-500/40' : 'border-amber-500/40';
    const badgeColor = side === 'ref' ? 'text-cyan-300' : 'text-amber-300';

    return (
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => handleDrop(side, e)}
        className={`bg-surface-850 border ${
          video ? accentBorder : 'border-dashed border-slate-700 hover:border-slate-500'
        } rounded-lg p-2.5 transition`}
      >
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className={`text-xs font-semibold ${badgeColor}`}>{title}</span>
          <button
            onClick={() => handleBrowse(side)}
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200"
          >
            <Upload className="w-3 h-3" />
            <span>{t.import.selectFile}</span>
          </button>
        </div>

        {probingSide === side ? (
          <div className="text-[11px] text-cyan-300 py-3 text-center">{t.import.probing}</div>
        ) : video ? (
          <div className="space-y-1 text-[11px]">
            <div className="text-slate-100 font-medium truncate" title={video.filePath}>
              {video.fileName}
            </div>
            <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-slate-400 font-mono tabular-nums">
              <span>
                {video.width}×{video.height} · {video.codecName.toUpperCase()}
              </span>
              <span className="text-right">
                {video.avgFps} fps · {video.frameCount}f
              </span>
              <span>{formatBitrate(video.bitrateBps)}</span>
              <span className="text-right">
                {formatBytes(video.fileSizeBytes)} · {video.colorRange.toUpperCase()}
              </span>
            </div>
            {video.isVfr && (
              <div className="text-[10px] text-amber-300 flex items-center gap-1 pt-0.5">
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>{t.import.vfrWarn}</span>
              </div>
            )}
          </div>
        ) : (
          <button
            onClick={() => handleBrowse(side)}
            className="w-full py-3 text-[11px] text-slate-500 hover:text-slate-300 text-center"
          >
            {t.import.dropHint}
          </button>
        )}
      </div>
    );
  };

  return (
    <aside className="w-[360px] xl:w-[390px] shrink-0 bg-surface-900 border-r border-slate-800 flex flex-col h-full overflow-y-auto p-3 space-y-3">
      {/* 1. Video Import Cards */}
      <div className="space-y-2">
        {renderVideoCard('ref', refVideo)}
        {renderVideoCard('dist', distVideo)}

        {colorMismatch && (
          <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{t.import.colorMismatch}</span>
          </div>
        )}
        {resMismatch && (
          <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{t.import.resMismatch}</span>
          </div>
        )}
      </div>

      {/* 2. Auto-Alignment Panel */}
      <div className="bg-surface-850 border border-slate-800 rounded-lg p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
            <Crosshair className="w-4 h-4 text-cyan-400" />
            <span>{t.align.title}</span>
          </div>
          {refPreviewUrl && (
            <button
              onClick={() => setShowRoiPicker(!showRoiPicker)}
              className={`flex items-center gap-1 text-[11px] px-2 py-0.5 rounded border ${
                alignmentConfig.customRoi
                  ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
            >
              <Scan className="w-3 h-3" />
              <span>{t.align.customRoi}</span>
            </button>
          )}
        </div>

        {/* Optional Interactive OSD ROI Picker */}
        {showRoiPicker && refPreviewUrl && (
          <div className="space-y-1.5 bg-surface-950 p-2 rounded border border-slate-700">
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span>{t.align.roiHint}</span>
              {alignmentConfig.customRoi && (
                <button
                  onClick={() => {
                    setAlignmentConfig({ customRoi: null });
                    setDraftRoi(null);
                  }}
                  className="text-rose-400 hover:underline flex items-center gap-0.5"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>{t.align.clearRoi}</span>
                </button>
              )}
            </div>
            <div
              ref={roiImgRef}
              className="relative w-full aspect-video rounded overflow-hidden cursor-crosshair select-none border border-slate-800"
              onMouseDown={(e) => {
                const rect = roiImgRef.current?.getBoundingClientRect();
                if (!rect) return;
                const x = (e.clientX - rect.left) / rect.width;
                const y = (e.clientY - rect.top) / rect.height;
                setRoiDragStart({ x, y });
                setDraftRoi({ x, y, width: 0.01, height: 0.01 });
              }}
              onMouseMove={(e) => {
                if (!roiDragStart || !roiImgRef.current) return;
                const rect = roiImgRef.current.getBoundingClientRect();
                const cx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                const cy = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                setDraftRoi({
                  x: Math.min(roiDragStart.x, cx),
                  y: Math.min(roiDragStart.y, cy),
                  width: Math.max(0.03, Math.abs(cx - roiDragStart.x)),
                  height: Math.max(0.03, Math.abs(cy - roiDragStart.y)),
                });
              }}
              onMouseUp={() => {
                if (draftRoi && draftRoi.width >= 0.04 && draftRoi.height >= 0.03) {
                  setAlignmentConfig({ customRoi: draftRoi });
                }
                setRoiDragStart(null);
              }}
            >
              <img src={refPreviewUrl} alt="OSD ROI Preview" className="w-full h-full object-fill pointer-events-none" />
              {(draftRoi || alignmentConfig.customRoi) && (
                <div
                  style={{
                    left: `${(draftRoi || alignmentConfig.customRoi)!.x * 100}%`,
                    top: `${(draftRoi || alignmentConfig.customRoi)!.y * 100}%`,
                    width: `${(draftRoi || alignmentConfig.customRoi)!.width * 100}%`,
                    height: `${(draftRoi || alignmentConfig.customRoi)!.height * 100}%`,
                  }}
                  className="absolute border-2 border-cyan-400 bg-cyan-400/20 pointer-events-none"
                />
              )}
            </div>
          </div>
        )}

        <div className="space-y-2 text-xs">
          <select
            value={alignmentConfig.mode}
            onChange={(e) =>
              setAlignmentConfig({ mode: e.target.value as 'auto' | 'osd' | 'visual' })
            }
            className="w-full bg-surface-950 border border-slate-700 rounded px-2 py-1.5 text-slate-200 text-xs"
          >
            <option value="auto">{t.align.modeAuto}</option>
            <option value="osd">{t.align.modeOsd}</option>
            <option value="visual">{t.align.modeVisual}</option>
          </select>

          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={alignmentConfig.enableMidClipResync !== false}
              onChange={(e) => setAlignmentConfig({ enableMidClipResync: e.target.checked })}
              className="accent-cyan-500 rounded"
            />
            <span>{t.align.midClipResync}</span>
          </label>

          <button
            disabled={!refVideo || !distVideo || isAligning || isEvaluating}
            onClick={handleRunAlignment}
            className="w-full py-2 rounded bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-500 text-white font-medium text-xs flex items-center justify-center gap-1.5 transition"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{isAligning ? t.align.running : t.align.runBtn}</span>
          </button>
        </div>

        {/* Alignment Result Summary + Manual ±1/±5 Fine-Tuning + Equal-Frame Clip Export */}
        {alignmentResult && (
          <div className="pt-2 border-t border-slate-800 space-y-2 text-[11px]">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1 text-emerald-400 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {alignmentResult.method === 'osd-ocr'
                  ? `${t.align.methodOsd} (${alignmentResult.ocrBackendUsed || 'NPU'})`
                  : alignmentResult.method === 'manual'
                    ? t.align.methodManual
                    : t.align.methodVisual}
              </span>
              <span className="font-mono text-cyan-300">
                {(alignmentResult.confidence * 100).toFixed(1)}%
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5 font-mono bg-surface-950 p-2 rounded border border-slate-800 text-[11px]">
              <div>
                <span className="text-slate-500">{t.align.alignedFrames}: </span>
                <span className="text-slate-100 font-semibold">
                  {alignmentResult.alignedFrameCount}
                </span>
              </div>
              <div>
                <span className="text-slate-500">{t.align.offset}: </span>
                <span className="text-cyan-300">
                  {alignmentResult.fineOffsetFrames >= 0 ? '+' : ''}
                  {alignmentResult.fineOffsetFrames}f
                </span>
              </div>
              <div className="col-span-2 text-[10px] text-slate-400">
                Ref [{alignmentResult.refStartFrame}..{alignmentResult.refEndFrame}] ↔ Dist [
                {alignmentResult.distStartFrame}..{alignmentResult.distEndFrame}]
              </div>
              <div className="col-span-2">
                {alignmentResult.hasMidClipDrops ? (
                  <span className="text-amber-300">
                    ⚠ {t.align.dropsDetected}: Ref -{alignmentResult.droppedRefFrames.length} / Dist -
                    {alignmentResult.droppedDistFrames.length}
                  </span>
                ) : (
                  <span className="text-emerald-400/90">✓ {t.align.noDrops}</span>
                )}
              </div>
            </div>

            {/* Start / End Frame Confirmation Thumbnails */}
            {startThumbs && endThumbs && (
              <div className="grid grid-cols-2 gap-1.5">
                <div className="space-y-0.5">
                  <div className="text-[10px] text-slate-400">{t.align.startPreview}</div>
                  <div className="grid grid-cols-2 gap-0.5 rounded overflow-hidden border border-slate-800">
                    <img src={startThumbs.ref} alt="Ref Start" className="w-full h-12 object-cover" />
                    <img src={startThumbs.dist} alt="Dist Start" className="w-full h-12 object-cover" />
                  </div>
                </div>
                <div className="space-y-0.5">
                  <div className="text-[10px] text-slate-400">{t.align.endPreview}</div>
                  <div className="grid grid-cols-2 gap-0.5 rounded overflow-hidden border border-slate-800">
                    <img src={endThumbs.ref} alt="Ref End" className="w-full h-12 object-cover" />
                    <img src={endThumbs.dist} alt="Dist End" className="w-full h-12 object-cover" />
                  </div>
                </div>
              </div>
            )}

            {/* Manual ±1 / ±5 Nudge Controls */}
            <div className="flex items-center justify-between gap-1 text-[10px]">
              <span className="text-slate-400">{t.align.nudgeStart}:</span>
              <div className="flex items-center gap-1 font-mono">
                {[-5, -1, 1, 5].map((delta) => (
                  <button
                    key={delta}
                    onClick={() => handleNudge(delta, 0)}
                    className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
                  >
                    {delta > 0 ? `+${delta}` : delta}f
                  </button>
                ))}
              </div>
            </div>

            <button
              disabled={exportingClips}
              onClick={handleExportClips}
              className="w-full py-1.5 rounded bg-surface-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px] flex items-center justify-center gap-1.5 transition"
            >
              <Scissors className="w-3.5 h-3.5 text-cyan-400" />
              <span>{exportingClips ? t.align.exporting : t.align.exportClips}</span>
            </button>
          </div>
        )}
      </div>

      {/* 3. Metric Computation Panel */}
      <div className="bg-surface-850 border border-slate-800 rounded-lg p-3 space-y-2.5">
        <div className="text-xs font-semibold text-slate-200">{t.metrics.title}</div>

        <div className="space-y-2 text-xs">
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">{t.metrics.vmafModel}</label>
            <select
              value={metricConfig.vmafModel}
              onChange={(e) => setMetricConfig({ vmafModel: e.target.value as VmafModelOption })}
              className="w-full bg-surface-950 border border-slate-700 rounded px-2 py-1.5 text-slate-200 text-xs"
            >
              <option value="auto">{t.metrics.modelAuto}</option>
              <option value="vmaf_v0.6.1">{t.metrics.model1080}</option>
              <option value="vmaf_4k_v0.6.1">{t.metrics.model4k}</option>
              <option value="vmaf_v0.6.1neg">{t.metrics.modelNeg}</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">
                {t.metrics.precisionMode}
              </label>
              <select
                value={metricConfig.subsample}
                onChange={(e) => setMetricConfig({ subsample: Number(e.target.value) })}
                className="w-full bg-surface-950 border border-slate-700 rounded px-2 py-1.5 text-slate-200 text-xs"
              >
                <option value={1}>{t.metrics.exactFull}</option>
                <option value={2}>{t.metrics.fastSubsample} (2x)</option>
                <option value={3}>{t.metrics.fastSubsample} (3x)</option>
                <option value={5}>{t.metrics.fastSubsample} (5x)</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">{t.metrics.hwDecode}</label>
              <select
                value={metricConfig.hwaccel}
                onChange={(e) =>
                  setMetricConfig({ hwaccel: e.target.value as 'auto' | HwaccelType })
                }
                className="w-full bg-surface-950 border border-slate-700 rounded px-2 py-1.5 text-slate-200 text-xs"
              >
                <option value="auto">Auto</option>
                <option value="d3d11va">D3D11VA</option>
                <option value="qsv">Intel QSV</option>
                <option value="cuda">NVIDIA CUDA</option>
                <option value="none">CPU Software</option>
              </select>
            </div>
          </div>

          {!isEvaluating ? (
            <button
              disabled={!alignmentResult || isAligning}
              onClick={handleRunMetrics}
              className="w-full py-2 rounded bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 text-white font-semibold text-xs flex items-center justify-center gap-1.5 transition"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{t.metrics.runBtn}</span>
            </button>
          ) : (
            <button
              onClick={handleCancelMetrics}
              className="w-full py-2 rounded bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs flex items-center justify-center gap-1.5 transition"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>{t.metrics.cancelBtn}</span>
            </button>
          )}

          {/* Live Progress / FPS / ETA */}
          {taskProgress && (
            <div className="space-y-1 pt-1">
              <div className="flex items-center justify-between text-[11px] text-cyan-300 font-mono">
                <span>{taskProgress.progress}%</span>
                <span>
                  {taskProgress.fps ? `${taskProgress.fps} fps` : ''}
                  {taskProgress.etaSec !== undefined ? ` · ETA ${taskProgress.etaSec}s` : ''}
                </span>
              </div>
              <div className="w-full h-1.5 bg-surface-950 rounded-full overflow-hidden">
                <div
                  style={{ width: `${Math.min(100, Math.max(2, taskProgress.progress))}%` }}
                  className="h-full bg-gradient-to-r from-cyan-500 to-emerald-400 transition-all duration-200"
                />
              </div>
              <div className="text-[10px] text-slate-400 truncate" title={taskProgress.message}>
                {taskProgress.message}
              </div>
              {taskProgress.activeDevice && (
                <div className="text-[10px] text-cyan-400/80 font-mono truncate">
                  ⚡ {taskProgress.activeDevice}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
