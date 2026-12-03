import React, { useState } from 'react';
import {
  Plus,
  Play,
  Square,
  Trash2,
  Eye,
  FileText,
  CheckCircle2,
  XCircle,
  Loader2,
  Clock,
} from 'lucide-react';
import type { BatchQueueItem } from '@shared/types';
import { useAppStore } from '../../store/useAppStore';
import { getDict } from '../../i18n';

function formatBitrate(bps?: number): string {
  if (!bps) return '—';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)}M`;
  return `${(bps / 1_000).toFixed(0)}k`;
}

export const BatchView: React.FC = () => {
  const {
    locale,
    batchItems,
    isBatchRunning,
    alignmentConfig,
    metricConfig,
    addBatchItem,
    removeBatchItem,
    setBatchItems,
    setIsBatchRunning,
    loadEvaluationProject,
    setProjectsIndex,
    openReportDialog,
    showToast,
  } = useAppStore();

  const t = getDict(locale);
  const [addingPair, setAddingPair] = useState(false);

  const handleAddPair = async () => {
    setAddingPair(true);
    try {
      const refPath = await window.api.openVideoDialog(t.import.refTitle);
      if (!refPath) return;
      const distPath = await window.api.openVideoDialog(t.import.distTitle);
      if (!distPath) return;

      const refName = refPath.split(/[\\/]/).pop() || 'ref';
      const distName = distPath.split(/[\\/]/).pop() || 'dist';
      const item: BatchQueueItem = {
        id: `b_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: `${refName.replace(/\.[^.]+$/, '')} vs ${distName.replace(/\.[^.]+$/, '')}`,
        refPath,
        distPath,
        status: 'pending',
        progress: 0,
        stageText: 'Pending',
      };
      addBatchItem(item);
    } finally {
      setAddingPair(false);
    }
  };

  const handleStartBatch = async () => {
    const pending = batchItems.filter((i) => i.status === 'pending' || i.status === 'error' || i.status === 'cancelled');
    if (pending.length === 0) return;
    setIsBatchRunning(true);
    try {
      const updated = await window.api.runBatchQueue({
        items: batchItems.map((b) => ({
          id: b.id,
          name: b.name,
          refPath: b.refPath,
          distPath: b.distPath,
        })),
        alignmentConfig,
        metricConfig,
      });
      setBatchItems(updated);
      const list = await window.api.listProjects();
      setProjectsIndex(list);
      showToast(
        `${updated.filter((u) => u.status === 'done').length} / ${updated.length} completed`,
        'success'
      );
    } catch (err) {
      showToast(`Batch failed: ${(err as Error).message}`, 'error');
    } finally {
      setIsBatchRunning(false);
    }
  };

  const handleCancelBatch = async () => {
    await window.api.cancelBatchQueue();
    setIsBatchRunning(false);
  };

  const handleInspect = async (projectId?: string) => {
    if (!projectId) return;
    const proj = await window.api.loadProject(projectId);
    if (proj) {
      loadEvaluationProject(proj);
    }
  };

  const hasDone = batchItems.some((b) => b.status === 'done');

  const statusBadge = (item: BatchQueueItem) => {
    switch (item.status) {
      case 'done':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[11px]">
            <CheckCircle2 className="w-3 h-3" /> Done
          </span>
        );
      case 'error':
        return (
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 text-[11px]"
            title={item.error}
          >
            <XCircle className="w-3 h-3" /> Error
          </span>
        );
      case 'cancelled':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-700 text-slate-300 text-[11px]">
            Cancelled
          </span>
        );
      case 'pending':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-slate-400 text-[11px]">
            <Clock className="w-3 h-3" /> Pending
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 text-[11px]">
            <Loader2 className="w-3 h-3 animate-spin" /> {item.progress}%
          </span>
        );
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full p-4 space-y-4 overflow-hidden">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-surface-900 border border-slate-800 rounded-lg p-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">{t.batch.title}</h2>
          <p className="text-xs text-slate-400">{t.batch.autoPairHint}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            disabled={isBatchRunning || addingPair}
            onClick={handleAddPair}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-medium"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t.batch.addPair}</span>
          </button>

          {!isBatchRunning ? (
            <button
              disabled={batchItems.length === 0}
              onClick={handleStartBatch}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-medium"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{t.batch.startQueue}</span>
            </button>
          ) : (
            <button
              onClick={handleCancelBatch}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium"
            >
              <Square className="w-3.5 h-3.5" />
              <span>{t.batch.cancelQueue}</span>
            </button>
          )}

          {hasDone && (
            <button
              onClick={() => openReportDialog('batch')}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{t.batch.exportBatchReport}</span>
            </button>
          )}
        </div>
      </div>

      {/* Queue Comparison Table */}
      <div className="flex-1 bg-surface-900 border border-slate-800 rounded-lg overflow-auto">
        {batchItems.length === 0 ? (
          <div className="h-full flex items-center justify-center text-sm text-slate-500">
            {t.batch.empty}
          </div>
        ) : (
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-surface-850 text-slate-400 border-b border-slate-800 sticky top-0">
              <tr>
                <th className="py-2.5 px-3">{t.batch.colName}</th>
                <th className="py-2.5 px-3">{t.batch.colRes}</th>
                <th className="py-2.5 px-3 text-right">{t.batch.colBitrate}</th>
                <th className="py-2.5 px-3 text-right">{t.batch.colSavings}</th>
                <th className="py-2.5 px-3 text-right">{t.batch.colPsnr}</th>
                <th className="py-2.5 px-3 text-right">{t.batch.colSsim}</th>
                <th className="py-2.5 px-3 text-right">{t.batch.colVmaf}</th>
                <th className="py-2.5 px-3">{t.batch.colStatus}</th>
                <th className="py-2.5 px-3 text-right">{t.batch.colAction}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 font-mono tabular-nums">
              {batchItems.map((item) => (
                <tr key={item.id} className="hover:bg-surface-850/70">
                  <td className="py-2.5 px-3 font-sans">
                    <div className="text-slate-100 font-medium truncate max-w-[240px]" title={item.name}>
                      {item.name}
                    </div>
                    <div className="text-[10px] text-slate-500 truncate max-w-[240px]">
                      {item.stageText}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-slate-300">
                    {item.refVideo ? `${item.refVideo.width}×${item.refVideo.height}` : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right text-slate-300">
                    {item.refVideo && item.distVideo
                      ? `${formatBitrate(item.refVideo.bitrateBps)} → ${formatBitrate(item.distVideo.bitrateBps)}`
                      : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right text-cyan-300">
                    {item.summary ? `${item.summary.sizeSavingsPercent.toFixed(1)}%` : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right text-emerald-300">
                    {item.summary ? `${item.summary.psnr.mean.toFixed(2)} dB` : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right text-amber-300">
                    {item.summary ? item.summary.ssim.mean.toFixed(4) : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right text-cyan-300 font-semibold">
                    {item.summary
                      ? `${item.summary.vmaf.mean.toFixed(2)} / ${item.summary.vmaf.min.toFixed(1)}`
                      : '—'}
                  </td>
                  <td className="py-2.5 px-3 font-sans">{statusBadge(item)}</td>
                  <td className="py-2.5 px-3 text-right font-sans">
                    <div className="inline-flex items-center gap-1">
                      {item.projectId && (
                        <button
                          onClick={() => handleInspect(item.projectId)}
                          className="p-1.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300"
                          title={t.batch.openInPlayer}
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {!isBatchRunning && (
                        <button
                          onClick={() => removeBatchItem(item.id)}
                          className="p-1.5 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                          title="Remove"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
