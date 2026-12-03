import React, { useEffect, useCallback } from 'react';
import { useAppStore } from './store/useAppStore';
import { HardwareBar } from './components/HardwareBadge/HardwareBar';
import { AlignmentStudio } from './components/AlignmentPanel/AlignmentStudio';
import { WebGLCanvas } from './components/ComparisonPlayer/WebGLCanvas';
import { FrameCurveChart } from './components/MetricChart/FrameCurveChart';
import { BatchView } from './components/BatchQueue/BatchView';
import { HistoryView } from './components/History/HistoryView';
import { ReportDialog } from './components/Report/ReportDialog';
import { SettingsModal } from './components/Settings/SettingsModal';

export default function App(): React.ReactElement {
  const {
    activeTab,
    toast,
    setHardware,
    setSettings,
    setProjectsIndex,
    setTaskProgress,
    setBatchItems,
  } = useAppStore();

  const refreshHardware = useCallback(async (forceRefresh = false) => {
    try {
      const hw = await window.api.getHardwareProfile(forceRefresh);
      setHardware(hw);
    } catch (err) {
      console.error('Hardware probe failed:', err);
    }
  }, [setHardware]);

  useEffect(() => {
    // Bootstrap hardware, settings, local history, and IPC event streams
    refreshHardware(false);
    window.api
      .getSettings()
      .then((s) => setSettings(s))
      .catch(console.error);
    window.api
      .listProjects()
      .then((list) => setProjectsIndex(list))
      .catch(console.error);

    const unsubProgress = window.api.onProgress((ev) => setTaskProgress(ev));
    const unsubBatch = window.api.onBatchUpdate((items) => setBatchItems(items));

    return () => {
      unsubProgress();
      unsubBatch();
    };
  }, [refreshHardware, setSettings, setProjectsIndex, setTaskProgress, setBatchItems]);

  return (
    <div className="h-screen w-screen flex flex-col bg-surface-950 text-slate-100 overflow-hidden">
      <HardwareBar onRefreshHardware={() => refreshHardware(true)} />

      <main className="flex-1 flex min-h-0 overflow-hidden">
        {activeTab === 'workbench' && (
          <>
            <AlignmentStudio />
            <section className="flex-1 flex flex-col min-w-0 h-full p-3 gap-3 overflow-hidden">
              <div className="flex-1 min-h-0">
                <WebGLCanvas />
              </div>
              <div className="shrink-0">
                <FrameCurveChart />
              </div>
            </section>
          </>
        )}

        {activeTab === 'batch' && <BatchView />}
        {activeTab === 'history' && <HistoryView />}
      </main>

      <ReportDialog />
      <SettingsModal onHardwareRefresh={() => refreshHardware(true)} />

      {/* Global Engineering Toast */}
      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-lg border shadow-xl text-xs font-medium max-w-md ${
            toast.type === 'error'
              ? 'bg-rose-950/95 border-rose-500/50 text-rose-100'
              : toast.type === 'success'
                ? 'bg-emerald-950/95 border-emerald-500/50 text-emerald-100'
                : 'bg-surface-850/95 border-cyan-500/40 text-cyan-100'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
