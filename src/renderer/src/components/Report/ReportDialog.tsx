import React, { useState, useEffect } from 'react';
import { X, FileText, Upload, Trash2, ExternalLink } from 'lucide-react';
import type { ReportBrandConfig } from '@shared/types';
import { useAppStore } from '../../store/useAppStore';
import { getDict } from '../../i18n';

export const ReportDialog: React.FC = () => {
  const {
    showReportDialog,
    reportMode,
    closeReportDialog,
    locale,
    settings,
    setSettings,
    currentProject,
    batchItems,
    hardware,
    showToast,
  } = useAppStore();

  const t = getDict(locale);
  const [brand, setBrand] = useState<ReportBrandConfig>(settings.reportBrand);
  const [format, setFormat] = useState<'pdf' | 'html'>('pdf');
  const [exporting, setExporting] = useState(false);
  const [lastOutputPath, setLastOutputPath] = useState<string | null>(null);

  useEffect(() => {
    if (showReportDialog) {
      setBrand({ ...settings.reportBrand, language: locale });
      setLastOutputPath(null);
    }
  }, [showReportDialog, settings.reportBrand, locale]);

  if (!showReportDialog) return null;

  const handleLogoFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setBrand((b) => ({ ...b, logoDataUrl: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
  };

  const handleExport = async () => {
    const ext = format === 'pdf' ? 'pdf' : 'html';
    const defaultName = `${(brand.projectName || 'VideoVSPlayer_Report').replace(/[<>:"/\\|?*]+/g, '_')}.${ext}`;
    const outputPath = await window.api.saveFileDialog({
      title: t.report.title,
      defaultPath: defaultName,
      filters:
        format === 'pdf'
          ? [{ name: 'PDF Document', extensions: ['pdf'] }]
          : [{ name: 'Standalone HTML Report', extensions: ['html'] }],
    });
    if (!outputPath) return;

    setExporting(true);
    try {
      // Persist brand preferences for future reports
      const savedSettings = await window.api.saveSettings({
        ...settings,
        reportBrand: brand,
      });
      setSettings(savedSettings);

      const res = await window.api.exportReport({
        project: reportMode === 'single' ? currentProject ?? undefined : undefined,
        batchItems: reportMode === 'batch' ? batchItems : undefined,
        brand,
        format,
        outputPath,
        hardware: hardware ?? undefined,
      });

      setLastOutputPath(res.outputPath);
      showToast(`Report exported: ${res.outputPath}`, 'success');
    } catch (err) {
      showToast(`Report export failed: ${(err as Error).message}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-surface-900 border border-slate-700 rounded-xl w-full max-w-lg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 bg-surface-850 border-b border-slate-800">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <FileText className="w-4 h-4 text-cyan-400" />
            <span>{t.report.title}</span>
          </div>
          <button onClick={closeReportDialog} className="text-slate-400 hover:text-slate-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">{t.report.companyName}</label>
              <input
                value={brand.companyName}
                onChange={(e) => setBrand({ ...brand, companyName: e.target.value })}
                className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">{t.report.logo}</label>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{t.report.uploadLogo}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/svg+xml,image/webp"
                    onChange={handleLogoFileInput}
                    className="hidden"
                  />
                </label>
                {brand.logoDataUrl && (
                  <>
                    <img
                      src={brand.logoDataUrl}
                      alt="Logo"
                      className="h-7 max-w-[70px] object-contain rounded bg-white p-0.5"
                    />
                    <button
                      onClick={() => setBrand({ ...brand, logoDataUrl: undefined })}
                      className="p-1 text-rose-400 hover:bg-slate-800 rounded"
                      title={t.report.clearLogo}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">{t.report.projectName}</label>
            <input
              value={brand.projectName}
              onChange={(e) => setBrand({ ...brand, projectName: e.target.value })}
              className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">{t.report.customerName}</label>
              <input
                value={brand.customerName}
                onChange={(e) => setBrand({ ...brand, customerName: e.target.value })}
                className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">{t.report.testerName}</label>
              <input
                value={brand.testerName}
                onChange={(e) => setBrand({ ...brand, testerName: e.target.value })}
                className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">{t.report.notes}</label>
            <textarea
              rows={3}
              value={brand.notes}
              onChange={(e) => setBrand({ ...brand, notes: e.target.value })}
              className="w-full bg-surface-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 resize-none"
            />
          </div>

          <div>
            <label className="block text-slate-400 mb-1">{t.report.format}</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setFormat('pdf')}
                className={`py-2 px-3 rounded border text-left transition ${
                  format === 'pdf'
                    ? 'border-cyan-500 bg-cyan-500/15 text-cyan-200 font-medium'
                    : 'border-slate-700 bg-surface-950 text-slate-400'
                }`}
              >
                {t.report.formatPdf}
              </button>
              <button
                onClick={() => setFormat('html')}
                className={`py-2 px-3 rounded border text-left transition ${
                  format === 'html'
                    ? 'border-cyan-500 bg-cyan-500/15 text-cyan-200 font-medium'
                    : 'border-slate-700 bg-surface-950 text-slate-400'
                }`}
              >
                {t.report.formatHtml}
              </button>
            </div>
          </div>

          {lastOutputPath && (
            <div className="p-2.5 rounded bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between gap-2 text-emerald-200">
              <span className="truncate font-mono text-[11px]">{lastOutputPath}</span>
              <button
                onClick={() => window.api.openPathInShell(lastOutputPath)}
                className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white shrink-0"
              >
                <ExternalLink className="w-3 h-3" />
                <span>{t.report.openFile}</span>
              </button>
            </div>
          )}
        </div>

        <div className="px-4 py-3 bg-surface-850 border-t border-slate-800 flex items-center justify-end gap-2">
          <button
            onClick={closeReportDialog}
            className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs"
          >
            {t.report.cancel}
          </button>
          <button
            disabled={exporting}
            onClick={handleExport}
            className="px-4 py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-medium"
          >
            {exporting ? t.report.exporting : t.report.exportBtn}
          </button>
        </div>
      </div>
    </div>
  );
};
