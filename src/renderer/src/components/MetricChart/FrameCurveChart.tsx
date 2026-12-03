import React, { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import { AlertTriangle } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { getDict } from '../../i18n';

export const FrameCurveChart: React.FC = () => {
  const { locale, frames, summary, currentPairIndex, setCurrentPairIndex, setIsPlaying } =
    useAppStore();
  const t = getDict(locale);
  const chartDivRef = useRef<HTMLDivElement | null>(null);
  const chartInstanceRef = useRef<echarts.ECharts | null>(null);

  // Initialize ECharts instance
  useEffect(() => {
    if (!chartDivRef.current) return;
    const chart = echarts.init(chartDivRef.current, undefined, { renderer: 'canvas' });
    chartInstanceRef.current = chart;

    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(chartDivRef.current);

    return () => {
      ro.disconnect();
      chart.dispose();
      chartInstanceRef.current = null;
    };
  }, []);

  // Update chart data & click handler
  useEffect(() => {
    const chart = chartInstanceRef.current;
    if (!chart) return;
    if (frames.length === 0) {
      chart.clear();
      return;
    }

    const xLabels = frames.map((f) => f.pairIndex);
    const vmafData = frames.map((f) => [f.pairIndex, f.vmaf]);
    const psnrData = frames.map((f) => [f.pairIndex, f.psnr]);
    const ssimData = frames.map((f) => [f.pairIndex, Number((f.ssim * 100).toFixed(3))]);

    chart.setOption(
      {
        backgroundColor: 'transparent',
        animation: false,
        tooltip: {
          trigger: 'axis',
          backgroundColor: '#0f172a',
          borderColor: '#334155',
          textStyle: { color: '#e2e8f0', fontSize: 12 },
          formatter: (params: unknown) => {
            const arr = Array.isArray(params) ? params : [];
            if (arr.length === 0) return '';
            const frameIdx = arr[0].axisValue;
            const lines = [`<div style="font-weight:600;margin-bottom:4px">Frame #${frameIdx}</div>`];
            for (const p of arr) {
              const val = Array.isArray(p.value) ? p.value[1] : p.value;
              const suffix = p.seriesName === 'PSNR' ? ' dB' : p.seriesName === 'SSIM×100' ? '' : '';
              lines.push(
                `<div><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color};margin-right:6px"></span>${p.seriesName}: <b>${val}${suffix}</b></div>`
              );
            }
            return lines.join('');
          },
        },
        legend: {
          top: 2,
          left: 8,
          textStyle: { color: '#94a3b8', fontSize: 11 },
          itemWidth: 12,
          itemHeight: 8,
        },
        grid: {
          top: 30,
          left: 48,
          right: 52,
          bottom: 34,
        },
        dataZoom: [
          { type: 'inside', xAxisIndex: 0 },
          {
            type: 'slider',
            xAxisIndex: 0,
            height: 16,
            bottom: 4,
            borderColor: '#1e293b',
            fillerColor: 'rgba(6, 182, 212, 0.2)',
            handleStyle: { color: '#06b6d4' },
            textStyle: { color: '#64748b', fontSize: 10 },
          },
        ],
        xAxis: {
          type: 'value',
          min: xLabels[0],
          max: xLabels[xLabels.length - 1],
          axisLine: { lineStyle: { color: '#334155' } },
          axisLabel: { color: '#64748b', fontSize: 10 },
          splitLine: { show: false },
        },
        yAxis: [
          {
            type: 'value',
            name: 'VMAF / SSIM×100',
            nameTextStyle: { color: '#64748b', fontSize: 10 },
            min: (v: { min: number }) => Math.max(0, Math.floor(v.min - 5)),
            max: 100,
            axisLine: { show: false },
            axisLabel: { color: '#94a3b8', fontSize: 10 },
            splitLine: { lineStyle: { color: '#1e293b' } },
          },
          {
            type: 'value',
            name: 'PSNR (dB)',
            nameTextStyle: { color: '#64748b', fontSize: 10 },
            min: (v: { min: number }) => Math.max(0, Math.floor(v.min - 3)),
            max: (v: { max: number }) => Math.ceil(v.max + 3),
            axisLine: { show: false },
            axisLabel: { color: '#94a3b8', fontSize: 10 },
            splitLine: { show: false },
          },
        ],
        series: [
          {
            name: 'VMAF',
            type: 'line',
            yAxisIndex: 0,
            showSymbol: false,
            lineStyle: { color: '#06b6d4', width: 2 },
            itemStyle: { color: '#06b6d4' },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: 'rgba(6, 182, 212, 0.22)' },
                { offset: 1, color: 'rgba(6, 182, 212, 0.01)' },
              ]),
            },
            data: vmafData,
            markLine: {
              silent: true,
              symbol: 'none',
              lineStyle: { color: '#f43f5e', width: 1.5, type: 'dashed' },
              data: [{ xAxis: currentPairIndex }],
              label: { show: false },
            },
          },
          {
            name: 'PSNR',
            type: 'line',
            yAxisIndex: 1,
            showSymbol: false,
            lineStyle: { color: '#10b981', width: 1.5 },
            itemStyle: { color: '#10b981' },
            data: psnrData,
          },
          {
            name: 'SSIM×100',
            type: 'line',
            yAxisIndex: 0,
            showSymbol: false,
            lineStyle: { color: '#f59e0b', width: 1.5 },
            itemStyle: { color: '#f59e0b' },
            data: ssimData,
          },
        ],
      },
      true
    );

    const zr = chart.getZr();
    const onZrClick = (params: { offsetX: number; offsetY: number }) => {
      const pointInPixel = [params.offsetX, params.offsetY];
      if (!chart.containPixel('grid', pointInPixel)) return;
      const pointInGrid = chart.convertFromPixel({ seriesIndex: 0 }, pointInPixel);
      if (Array.isArray(pointInGrid) && Number.isFinite(pointInGrid[0])) {
        const targetIdx = Math.max(0, Math.round(pointInGrid[0]));
        setIsPlaying(false);
        setCurrentPairIndex(targetIdx);
      }
    };
    zr.off('click');
    zr.on('click', onZrClick);
  }, [frames, setCurrentPairIndex, setIsPlaying]);

  // Fast cursor-only update when currentPairIndex changes
  useEffect(() => {
    const chart = chartInstanceRef.current;
    if (!chart || frames.length === 0) return;
    chart.setOption({
      series: [
        {
          name: 'VMAF',
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: '#f43f5e', width: 1.5, type: 'dashed' },
            data: [{ xAxis: currentPairIndex }],
            label: { show: false },
          },
        },
      ],
    });
  }, [currentPairIndex, frames.length]);

  return (
    <div className="bg-surface-900 border border-slate-800 rounded-lg p-3 flex flex-col gap-2">
      {/* Header + Summary Metrics Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <span className="text-xs font-semibold text-slate-200">{t.metrics.title}</span>
          <span className="text-[11px] text-slate-500 hidden xl:inline">{t.metrics.clickCurveHint}</span>
        </div>

        {summary && (
          <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
            <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300">
              VMAF {summary.vmaf.mean.toFixed(2)} (min {summary.vmaf.min.toFixed(2)})
            </span>
            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
              PSNR {summary.psnr.mean.toFixed(2)} dB
            </span>
            <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300">
              SSIM {summary.ssim.mean.toFixed(4)}
            </span>
            <span className="text-slate-400">
              {summary.vmafModelUsed} · {summary.processingFps} fps
            </span>
          </div>
        )}
      </div>

      {/* Main Chart + Worst Frames Top-5 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
        <div className="lg:col-span-9 h-48 relative">
          <div ref={chartDivRef} className="w-full h-full" />
          {frames.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-500">
              {t.metrics.clickCurveHint}
            </div>
          )}
        </div>

        <div className="lg:col-span-3 bg-surface-850 border border-slate-800 rounded p-2 flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-300 pb-1 border-b border-slate-800">
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>{t.metrics.worstFrames}</span>
          </div>
          {summary && summary.worstFrames.length > 0 ? (
            <div className="flex flex-col gap-1 overflow-y-auto">
              {summary.worstFrames.map((wf: { pairIndex: number; vmaf: number; psnr: number }, idx: number) => (
                <button
                  key={`${wf.pairIndex}-${idx}`}
                  onClick={() => {
                    setIsPlaying(false);
                    setCurrentPairIndex(wf.pairIndex);
                  }}
                  className={`flex items-center justify-between px-2 py-1 rounded text-[11px] font-mono transition ${
                    currentPairIndex === wf.pairIndex
                      ? 'bg-rose-500/25 border border-rose-500/50 text-rose-100'
                      : 'bg-surface-900 hover:bg-slate-800 text-slate-300 border border-transparent'
                  }`}
                >
                  <span>#{wf.pairIndex}</span>
                  <span className="text-rose-300 font-semibold">VMAF {wf.vmaf.toFixed(1)}</span>
                  <span className="text-emerald-300/80">{wf.psnr.toFixed(1)}dB</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[11px] text-slate-500">
              —
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
