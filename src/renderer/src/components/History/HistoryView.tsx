import React, { useState } from 'react';
import { FolderOpen, Trash2, Search, HardDrive, Clock } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { getDict } from '../../i18n';

export const HistoryView: React.FC = () => {
  const {
    locale,
    projectsIndex,
    setProjectsIndex,
    loadEvaluationProject,
    showToast,
  } = useAppStore();

  const t = getDict(locale);
  const [query, setQuery] = useState('');

  const filtered = projectsIndex.filter((p) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      p.refFileName.toLowerCase().includes(q) ||
      p.distFileName.toLowerCase().includes(q)
    );
  });

  const handleOpen = async (id: string) => {
    const proj = await window.api.loadProject(id);
    if (proj) {
      loadEvaluationProject(proj);
    } else {
      showToast('Project data could not be loaded', 'error');
    }
  };

  const handleDelete = async (id: string) => {
    await window.api.deleteProject(id);
    const list = await window.api.listProjects();
    setProjectsIndex(list);
  };

  const handleClearCache = async () => {
    const res = await window.api.clearCache();
    const mb = (res.freedBytes / (1024 * 1024)).toFixed(2);
    showToast(`${t.history.cacheCleared} (${mb} MB)`, 'success');
  };

  return (
    <div className="flex-1 flex flex-col h-full p-4 space-y-4 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-surface-900 border border-slate-800 rounded-lg p-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
          <Clock className="w-4 h-4 text-cyan-400" />
          <span>{t.history.title}</span>
          <span className="text-xs font-mono text-slate-400">({projectsIndex.length})</span>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search..."
              className="bg-surface-950 border border-slate-700 rounded pl-8 pr-3 py-1 text-xs text-slate-200 w-56"
            />
          </div>

          <button
            onClick={handleClearCache}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs"
          >
            <HardDrive className="w-3.5 h-3.5 text-amber-400" />
            <span>{t.history.clearCache}</span>
          </button>
        </div>
      </div>

      <div className="flex-1 bg-surface-900 border border-slate-800 rounded-lg overflow-auto">
        {filtered.length === 0 ? (
          <div className="h-full flex items-center justify-center text-sm text-slate-500">
            {t.history.empty}
          </div>
        ) : (
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-surface-850 text-slate-400 border-b border-slate-800 sticky top-0">
              <tr>
                <th className="py-2.5 px-3">Project / Files</th>
                <th className="py-2.5 px-3">Resolution</th>
                <th className="py-2.5 px-3 text-right">Frames</th>
                <th className="py-2.5 px-3 text-right">Savings</th>
                <th className="py-2.5 px-3 text-right">PSNR</th>
                <th className="py-2.5 px-3 text-right">SSIM</th>
                <th className="py-2.5 px-3 text-right">VMAF (Avg / Min)</th>
                <th className="py-2.5 px-3">Updated</th>
                <th className="py-2.5 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 font-mono tabular-nums">
              {filtered.map((item) => (
                <tr key={item.id} className="hover:bg-surface-850/70">
                  <td className="py-2.5 px-3 font-sans">
                    <div className="text-slate-100 font-medium truncate max-w-[260px]">
                      {item.name}
                    </div>
                    <div className="text-[10px] text-slate-500 truncate max-w-[260px]">
                      {item.refFileName} ↔ {item.distFileName}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-slate-300">{item.resolution}</td>
                  <td className="py-2.5 px-3 text-right text-slate-300">
                    {item.alignedFrameCount}
                  </td>
                  <td className="py-2.5 px-3 text-right text-cyan-300">
                    {item.sizeSavingsPercent !== undefined
                      ? `${item.sizeSavingsPercent.toFixed(1)}%`
                      : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right text-emerald-300">
                    {item.avgPsnr !== undefined ? `${item.avgPsnr.toFixed(2)} dB` : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right text-amber-300">
                    {item.avgSsim !== undefined ? item.avgSsim.toFixed(4) : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right text-cyan-300 font-semibold">
                    {item.avgVmaf !== undefined
                      ? `${item.avgVmaf.toFixed(2)} / ${(item.minVmaf ?? 0).toFixed(1)}`
                      : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-[11px] text-slate-400">
                    {new Date(item.updatedAt).toLocaleString()}
                  </td>
                  <td className="py-2.5 px-3 text-right font-sans">
                    <div className="inline-flex items-center gap-1">
                      <button
                        onClick={() => handleOpen(item.id)}
                        className="flex items-center gap-1 px-2 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-[11px]"
                      >
                        <FolderOpen className="w-3 h-3" />
                        <span>{t.history.open}</span>
                      </button>
                      <button
                        onClick={() => handleDelete(item.id)}
                        className="p-1.5 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                        title={t.history.delete}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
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
