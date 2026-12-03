import React, { useState, useEffect } from 'react';
import { X, Settings as SettingsIcon } from 'lucide-react';
import type { AppSettings, HwaccelType, Locale } from '@shared/types';
import { useAppStore } from '../../store/useAppStore';
import { getDict } from '../../i18n';

export const SettingsModal: React.FC<{ onHardwareRefresh: () => void }> = ({
  onHardwareRefresh,
}) => {
  const {
    showSettingsModal,
    setShowSettingsModal,
    locale,
    settings,
    setSettings,
    showToast,
  } = useAppStore();

  const t = getDict(locale);
  const [draft, setDraft] = useState<AppSettings>(settings);

  useEffect(() => {
    if (showSettingsModal) setDraft(settings);
  }, [showSettingsModal, settings]);

  if (!showSettingsModal) return null;

  const handleSave = async () => {
    const saved = await window.api.saveSettings(draft);
    setSettings(saved);
    setShowSettingsModal(false);
    showToast(t.settings.saved, 'success');
    onHardwareRefresh();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-surface-900 border border-slate-700 rounded-xl w-full max-w-lg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 bg-surface-850 border-b border-slate-800">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <SettingsIcon className="w-4 h-4 text-cyan-400" />
            <span>{t.settings.title}</span>
          </div>
          <button
            onClick={() => setShowSettingsModal(false)}
            className="text-slate-400 hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">{t.settings.language}</label>
              <select
                value={draft.language}
                onChange={(e) => setDraft({ ...draft, language: e.target.value as Locale })}
                className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
              >
                <option value="zh-CN">简体中文 (zh-CN)</option>
                <option value="en-US">English (en-US)</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">{t.settings.ocrDevicePref}</label>
              <select
                value={draft.preferredOcrDevice}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    preferredOcrDevice: e.target.value as AppSettings['preferredOcrDevice'],
                  })
                }
                className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
              >
                <option value="auto">{t.settings.auto} (NPU → GPU → CPU)</option>
                <option value="NPU">Intel NPU (OpenVINO)</option>
                <option value="GPU">GPU (OpenVINO / DirectML)</option>
                <option value="CPU">CPU</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">{t.settings.hwDecodePref}</label>
              <select
                value={draft.preferredHwaccel}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    preferredHwaccel: e.target.value as 'auto' | HwaccelType,
                  })
                }
                className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
              >
                <option value="auto">{t.settings.auto}</option>
                <option value="d3d11va">D3D11VA</option>
                <option value="qsv">Intel QSV</option>
                <option value="cuda">NVIDIA CUDA / NVDEC</option>
                <option value="none">CPU Software</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">{t.settings.parallelWorkers}</label>
              <select
                value={String(draft.defaultParallelChunks)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    defaultParallelChunks:
                      e.target.value === 'auto' ? 'auto' : Number(e.target.value),
                  })
                }
                className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
              >
                <option value="auto">{t.settings.auto}</option>
                <option value="1">1 (Single Process)</option>
                <option value="2">2 Workers</option>
                <option value="3">3 Workers</option>
                <option value="4">4 Workers</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">{t.settings.customFfmpeg}</label>
            <input
              value={draft.customFfmpegPath}
              onChange={(e) => setDraft({ ...draft, customFfmpegPath: e.target.value })}
              placeholder="Leave empty to use bundled ffmpeg.exe (with libvmaf)"
              className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 font-mono text-[11px]"
            />
          </div>

          <div>
            <label className="block text-slate-400 mb-1">{t.settings.customFfprobe}</label>
            <input
              value={draft.customFfprobePath}
              onChange={(e) => setDraft({ ...draft, customFfprobePath: e.target.value })}
              placeholder="Leave empty to use bundled ffprobe.exe"
              className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 font-mono text-[11px]"
            />
          </div>
        </div>

        <div className="px-4 py-3 bg-surface-850 border-t border-slate-800 flex items-center justify-end gap-2">
          <button
            onClick={() => setShowSettingsModal(false)}
            className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs"
          >
            {t.settings.close}
          </button>
          <button
            onClick={handleSave}
            className="px-4 py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium"
          >
            {t.settings.save}
          </button>
        </div>
      </div>
    </div>
  );
};
