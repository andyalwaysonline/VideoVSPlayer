import React from 'react';
import {
  Cpu,
  MonitorPlay,
  Sparkles,
  Settings,
  FileText,
  Layers,
  History,
  RefreshCw,
  Languages,
  Activity,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { getDict } from '../../i18n';

export const HardwareBar: React.FC<{ onRefreshHardware: () => void }> = ({ onRefreshHardware }) => {
  const {
    activeTab,
    setActiveTab,
    hardware,
    locale,
    setLocale,
    settings,
    setShowSettingsModal,
    openReportDialog,
    summary,
    batchItems,
  } = useAppStore();

  const t = getDict(locale);

  const toggleLanguage = async () => {
    const next = locale === 'zh-CN' ? 'en-US' : 'zh-CN';
    setLocale(next);
    try {
      await window.api.saveSettings({
        ...settings,
        language: next,
        reportBrand: { ...settings.reportBrand, language: next },
      });
    } catch {
      // ignore
    }
  };

  const hasSingleReport = Boolean(summary);
  const hasBatchDone = batchItems.some((b) => b.status === 'done');

  return (
    <header className="h-12 bg-surface-900 border-b border-slate-800 px-3 flex items-center justify-between gap-3 shrink-0 select-none">
      {/* Brand + Navigation Tabs */}
      <div className="flex items-center gap-4">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded bg-gradient-to-br from-cyan-500 to-blue-600 flex items-center justify-center text-slate-950 font-black text-xs shadow">
            VS
          </div>
          <div className="leading-tight">
            <div className="text-sm font-bold text-slate-100 tracking-tight">{t.app.title}</div>
            <div className="text-[10px] text-slate-400 hidden sm:block">{t.app.subtitle}</div>
          </div>
        </div>

        <nav className="flex items-center gap-1 bg-surface-950 p-0.5 rounded-md border border-slate-800 text-xs">
          <button
            onClick={() => setActiveTab('workbench')}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded transition ${
              activeTab === 'workbench'
                ? 'bg-cyan-500/20 text-cyan-300 font-medium'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>{t.app.workbench}</span>
          </button>
          <button
            onClick={() => setActiveTab('batch')}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded transition ${
              activeTab === 'batch'
                ? 'bg-cyan-500/20 text-cyan-300 font-medium'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{t.app.batch}</span>
            {batchItems.length > 0 && (
              <span className="px-1.5 rounded-full bg-slate-800 text-[10px] text-cyan-300">
                {batchItems.length}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('history')}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded transition ${
              activeTab === 'history'
                ? 'bg-cyan-500/20 text-cyan-300 font-medium'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>{t.app.history}</span>
          </button>
        </nav>
      </div>

      {/* Live CPU / GPU / NPU Hardware Acceleration Telemetry */}
      <div className="hidden xl:flex items-center gap-2 text-[11px] font-mono">
        {hardware ? (
          <>
            <div
              className="flex items-center gap-1.5 px-2 py-1 rounded bg-surface-850 border border-slate-800 text-slate-300"
              title={hardware.cpu.model}
            >
              <Cpu className="w-3.5 h-3.5 text-blue-400" />
              <span>
                {hardware.cpu.cores}C/{hardware.cpu.threads}T
              </span>
            </div>
            <div
              className="flex items-center gap-1.5 px-2 py-1 rounded bg-surface-850 border border-slate-800 text-emerald-300"
              title={hardware.strategy.decodeDevice}
            >
              <MonitorPlay className="w-3.5 h-3.5 text-emerald-400" />
              <span className="max-w-[170px] truncate">{hardware.strategy.decodeDevice}</span>
            </div>
            <div
              className={`flex items-center gap-1.5 px-2 py-1 rounded bg-surface-850 border ${
                hardware.npu.available
                  ? 'border-cyan-500/35 text-cyan-300'
                  : 'border-slate-800 text-slate-400'
              }`}
              title={hardware.strategy.ocrDevice}
            >
              <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
              <span className="max-w-[170px] truncate">{hardware.strategy.ocrDevice}</span>
            </div>
            <button
              onClick={onRefreshHardware}
              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200"
              title={t.app.refreshHw}
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </>
        ) : (
          <span className="text-slate-500">{t.hw.detecting}</span>
        )}
      </div>

      {/* Right Actions */}
      <div className="flex items-center gap-2">
        <button
          disabled={!hasSingleReport && !hasBatchDone}
          onClick={() => openReportDialog(activeTab === 'batch' && hasBatchDone ? 'batch' : 'single')}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-medium transition"
        >
          <FileText className="w-3.5 h-3.5" />
          <span>{t.app.exportReport}</span>
        </button>

        <button
          onClick={toggleLanguage}
          className="flex items-center gap-1 px-2 py-1.5 rounded bg-surface-850 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs"
          title="Switch Language"
        >
          <Languages className="w-3.5 h-3.5" />
          <span>{locale === 'zh-CN' ? 'EN' : '中'}</span>
        </button>

        <button
          onClick={() => setShowSettingsModal(true)}
          className="p-1.5 rounded bg-surface-850 hover:bg-slate-800 border border-slate-700 text-slate-300"
          title={t.app.settings}
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
