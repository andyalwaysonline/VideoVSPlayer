import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Eye,
  EyeOff,
  Columns,
  SplitSquareHorizontal,
  Flame,
  Contrast,
} from 'lucide-react';
import { useAppStore, type CompareViewMode } from '../../store/useAppStore';
import { getDict } from '../../i18n';
import { FRAGMENT_SHADER_SOURCE, VERTEX_SHADER_SOURCE } from './shaders';

interface GlResources {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  refTex: WebGLTexture;
  distTex: WebGLTexture;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create shader');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${log}`);
  }
  return shader;
}

function createTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('Failed to create texture');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return tex;
}

export const WebGLCanvas: React.FC = () => {
  const {
    locale,
    refVideo,
    distVideo,
    alignmentResult,
    summary,
    frames,
    currentPairIndex,
    isPlaying,
    compareMode,
    wipePosition,
    diffGain,
    showHud,
    zoom,
    panX,
    panY,
    setCurrentPairIndex,
    setIsPlaying,
    setCompareMode,
    setWipePosition,
    setDiffGain,
    setShowHud,
    setZoomPan,
    resetZoomPan,
  } = useAppStore();

  const t = getDict(locale);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const glResRef = useRef<GlResources | null>(null);
  const videoSizeRef = useRef<{ w: number; h: number }>({ w: 1920, h: 1080 });
  const hasTextureRef = useRef(false);
  const fetchTokenRef = useRef(0);

  const [loadingFrame, setLoadingFrame] = useState(false);
  const [loadedMeta, setLoadedMeta] = useState<{ refFrame: number; distFrame: number } | null>(null);
  const [crosshairUv, setCrosshairUv] = useState<[number, number]>([-1, -1]);

  const draggingRef = useRef<{
    type: 'pan' | 'wipe' | null;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  }>({ type: null, startX: 0, startY: 0, origPanX: 0, origPanY: 0 });

  const totalFrames = alignmentResult?.alignedFrameCount ?? 0;
  const fps = refVideo?.avgFps || 25;

  // Locate current frame's metric point (handles subsample > 1 by nearest point)
  const currentMetric = React.useMemo(() => {
    if (frames.length === 0) return null;
    const exact = frames.find((f) => f.pairIndex === currentPairIndex);
    if (exact) return exact;
    let best = frames[0];
    let bestDist = Math.abs(best.pairIndex - currentPairIndex);
    for (let i = 1; i < frames.length; i++) {
      const d = Math.abs(frames[i].pairIndex - currentPairIndex);
      if (d < bestDist) {
        best = frames[i];
        bestDist = d;
      }
    }
    return best;
  }, [frames, currentPairIndex]);

  // Draw current WebGL2 scene
  const renderGl = useCallback(() => {
    const res = glResRef.current;
    const canvas = canvasRef.current;
    if (!res || !canvas || !hasTextureRef.current) return;
    const { gl, program, refTex, distTex, uniforms } = res;

    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(2, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(2, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    gl.viewport(0, 0, w, h);
    gl.clearColor(0.035, 0.051, 0.078, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);

    const modeMap: Record<CompareViewMode, number> = {
      wipe: 0,
      'side-by-side': 1,
      'diff-gray': 2,
      'diff-heatmap': 3,
    };

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, refTex);
    gl.uniform1i(uniforms.uRefTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, distTex);
    gl.uniform1i(uniforms.uDistTex, 1);

    gl.uniform1i(uniforms.uMode, modeMap[compareMode]);
    gl.uniform1f(uniforms.uWipeX, wipePosition);
    gl.uniform1f(uniforms.uZoom, zoom);
    gl.uniform2f(uniforms.uPan, panX, panY);
    gl.uniform1f(uniforms.uGain, diffGain);
    gl.uniform2f(uniforms.uCanvasSize, w, h);
    gl.uniform2f(uniforms.uVideoSize, videoSizeRef.current.w, videoSizeRef.current.h);
    gl.uniform2f(uniforms.uCrosshairUv, crosshairUv[0], crosshairUv[1]);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }, [compareMode, wipePosition, zoom, panX, panY, diffGain, crosshairUv]);

  // Initialize WebGL2 context once
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
    if (!gl) return;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
    const program = gl.createProgram()!;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('WebGL2 link error:', gl.getProgramInfoLog(program));
      return;
    }

    const refTex = createTexture(gl);
    const distTex = createTexture(gl);
    const uniforms: Record<string, WebGLUniformLocation | null> = {
      uRefTex: gl.getUniformLocation(program, 'uRefTex'),
      uDistTex: gl.getUniformLocation(program, 'uDistTex'),
      uMode: gl.getUniformLocation(program, 'uMode'),
      uWipeX: gl.getUniformLocation(program, 'uWipeX'),
      uZoom: gl.getUniformLocation(program, 'uZoom'),
      uPan: gl.getUniformLocation(program, 'uPan'),
      uGain: gl.getUniformLocation(program, 'uGain'),
      uCanvasSize: gl.getUniformLocation(program, 'uCanvasSize'),
      uVideoSize: gl.getUniformLocation(program, 'uVideoSize'),
      uCrosshairUv: gl.getUniformLocation(program, 'uCrosshairUv'),
    };

    glResRef.current = { gl, program, refTex, distTex, uniforms };
    const onResize = () => renderGl();
    const ro = new ResizeObserver(onResize);
    if (containerRef.current) ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      gl.deleteTexture(refTex);
      gl.deleteTexture(distTex);
      gl.deleteProgram(program);
      glResRef.current = null;
    };
  }, []);

  // Re-render whenever view parameters change
  useEffect(() => {
    renderGl();
  }, [renderGl]);

  // Fetch lossless exact frame pair from main process frameServer
  useEffect(() => {
    if (!refVideo || !distVideo || !alignmentResult || totalFrames === 0) {
      hasTextureRef.current = false;
      setLoadedMeta(null);
      return;
    }

    const token = ++fetchTokenRef.current;
    setLoadingFrame(true);

    window.api
      .getExactFramePair({
        refPath: refVideo.filePath,
        distPath: distVideo.filePath,
        alignment: alignmentResult,
        pairIndex: currentPairIndex,
        maxWidth: isPlaying ? 960 : 1920,
      })
      .then((payload) => {
        if (token !== fetchTokenRef.current) return;
        const res = glResRef.current;
        if (!res) return;
        const { gl, refTex, distTex } = res;
        videoSizeRef.current = { w: payload.width, h: payload.height };

        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.bindTexture(gl.TEXTURE_2D, refTex);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          payload.width,
          payload.height,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          payload.refRgba
        );

        gl.bindTexture(gl.TEXTURE_2D, distTex);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          payload.width,
          payload.height,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          payload.distRgba
        );

        hasTextureRef.current = true;
        setLoadedMeta({ refFrame: payload.refFrame, distFrame: payload.distFrame });
        setLoadingFrame(false);
        renderGl();
      })
      .catch((err) => {
        if (token !== fetchTokenRef.current) return;
        console.error('Exact frame load failed:', err);
        setLoadingFrame(false);
      });
  }, [refVideo, distVideo, alignmentResult, currentPairIndex, totalFrames, isPlaying, renderGl]);

  // Playback loop (advances frames smoothly while playing, auto-snaps to full lossless res on pause)
  useEffect(() => {
    if (!isPlaying || totalFrames <= 1) return;
    const stepMs = Math.max(80, Math.round(1000 / Math.min(fps, 12)));
    const timer = window.setInterval(() => {
      const state = useAppStore.getState();
      if (!state.isPlaying || !state.alignmentResult) return;
      const next = state.currentPairIndex + 1;
      if (next >= state.alignmentResult.alignedFrameCount) {
        state.setIsPlaying(false);
      } else {
        state.setCurrentPairIndex(next);
      }
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [isPlaying, totalFrames, fps]);

  // Keyboard shortcuts: Space (play/pause), Left/Right (±1f), Shift+Left/Right (±10f), R (reset zoom)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (totalFrames === 0) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying(!isPlaying);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        setIsPlaying(false);
        const step = e.shiftKey ? 10 : 1;
        setCurrentPairIndex(Math.min(totalFrames - 1, currentPairIndex + step));
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        setIsPlaying(false);
        const step = e.shiftKey ? 10 : 1;
        setCurrentPairIndex(Math.max(0, currentPairIndex - step));
      } else if (e.key === 'r' || e.key === 'R') {
        resetZoomPan();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [totalFrames, isPlaying, currentPairIndex, setIsPlaying, setCurrentPairIndex, resetZoomPan]);

  // Mouse interactions: wheel zoom, drag pan, wipe handle drag, synchronized crosshair
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const nextZoom = Math.max(1, Math.min(16, zoom * factor));
    if (nextZoom <= 1.01) {
      resetZoomPan();
    } else {
      setZoomPan(nextZoom, panX, panY);
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const normX = (e.clientX - rect.left) / rect.width;

    if (compareMode === 'wipe' && Math.abs(normX - wipePosition) < 0.025) {
      draggingRef.current = {
        type: 'wipe',
        startX: e.clientX,
        startY: e.clientY,
        origPanX: panX,
        origPanY: panY,
      };
      return;
    }

    draggingRef.current = {
      type: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origPanX: panX,
      origPanY: panY,
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;

    // Update synchronized side-by-side crosshair
    if (compareMode === 'side-by-side') {
      const sx = (e.clientX - rect.left) / rect.width;
      const sy = (e.clientY - rect.top) / rect.height;
      const halfX = sx < 0.5 ? sx * 2 : (sx - 0.5) * 2;
      const vpAspect = (rect.width * 0.5) / Math.max(1, rect.height);
      const vidAspect = videoSizeRef.current.w / Math.max(1, videoSizeRef.current.h);
      let cx = halfX - 0.5;
      let cy = sy - 0.5;
      if (vpAspect > vidAspect) cx *= vpAspect / vidAspect;
      else cy *= vidAspect / vpAspect;
      setCrosshairUv([cx / zoom + 0.5 - panX, cy / zoom + 0.5 - panY]);
    }

    if (!draggingRef.current.type) return;
    if (draggingRef.current.type === 'wipe') {
      const nextWipe = (e.clientX - rect.left) / rect.width;
      setWipePosition(nextWipe);
    } else if (draggingRef.current.type === 'pan' && zoom > 1.01) {
      const dx = (e.clientX - draggingRef.current.startX) / (rect.width * zoom);
      const dy = (e.clientY - draggingRef.current.startY) / (rect.height * zoom);
      const limit = Math.max(0, 0.5 - 0.5 / zoom);
      setZoomPan(
        zoom,
        Math.max(-limit, Math.min(limit, draggingRef.current.origPanX + dx)),
        Math.max(-limit, Math.min(limit, draggingRef.current.origPanY + dy))
      );
    }
  };

  const handleMouseUp = () => {
    draggingRef.current.type = null;
  };

  const vmafColor = (v?: number) => {
    if (v === undefined) return 'text-slate-300';
    if (v >= 85) return 'text-emerald-400';
    if (v >= 70) return 'text-amber-400';
    return 'text-rose-400';
  };

  return (
    <div className="flex flex-col h-full bg-surface-900 border border-slate-800 rounded-lg overflow-hidden">
      {/* Top Mode & View Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-surface-850 border-b border-slate-800 text-xs">
        <div className="flex items-center gap-1">
          {(
            [
              { id: 'wipe', label: t.player.wipe, Icon: SplitSquareHorizontal },
              { id: 'side-by-side', label: t.player.sideBySide, Icon: Columns },
              { id: 'diff-gray', label: t.player.diffGray, Icon: Contrast },
              { id: 'diff-heatmap', label: t.player.diffHeat, Icon: Flame },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              onClick={() => setCompareMode(id)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded font-medium transition ${
                compareMode === id
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800 border border-transparent'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          {(compareMode === 'diff-gray' || compareMode === 'diff-heatmap') && (
            <div className="flex items-center gap-2 text-slate-300">
              <span className="text-slate-400">{t.player.gain}</span>
              <input
                type="range"
                min={1}
                max={20}
                step={0.5}
                value={diffGain}
                onChange={(e) => setDiffGain(Number(e.target.value))}
                className="w-24 accent-cyan-400"
              />
              <span className="font-mono w-8 text-right text-cyan-300">{diffGain}x</span>
            </div>
          )}

          <div className="flex items-center gap-1 border-l border-slate-700 pl-3">
            <button
              onClick={() => setZoomPan(Math.max(1, zoom / 1.3), panX, panY)}
              className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
              title="Zoom Out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono text-cyan-300 w-11 text-center">{zoom.toFixed(1)}x</span>
            <button
              onClick={() => setZoomPan(Math.min(16, zoom * 1.3), panX, panY)}
              className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
              title="Zoom In"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={resetZoomPan}
              className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
              title={t.player.resetView}
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            onClick={() => setShowHud(!showHud)}
            className={`flex items-center gap-1 px-2 py-1 rounded border text-xs ${
              showHud
                ? 'bg-slate-800 border-cyan-500/40 text-cyan-300'
                : 'border-slate-700 text-slate-400'
            }`}
          >
            {showHud ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            <span>{t.player.hud}</span>
          </button>
        </div>
      </div>

      {/* Main WebGL2 Viewport */}
      <div
        ref={containerRef}
        className="relative flex-1 min-h-[300px] bg-surface-950 select-none overflow-hidden"
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          handleMouseUp();
          setCrosshairUv([-1, -1]);
        }}
        onDoubleClick={resetZoomPan}
      >
        <canvas
          ref={canvasRef}
          className={`w-full h-full block ${
            zoom > 1.01 ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'
          }`}
        />

        {totalFrames === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-500 gap-2 pointer-events-none px-6 text-center">
            <SplitSquareHorizontal className="w-10 h-10 opacity-40" />
            <p className="text-sm">{t.player.noData}</p>
          </div>
        )}

        {/* Wipe / Side-by-side corner badges */}
        {totalFrames > 0 && (compareMode === 'wipe' || compareMode === 'side-by-side') && (
          <>
            <div className="absolute top-3 left-3 px-2 py-0.5 rounded bg-black/65 border border-cyan-500/40 text-[11px] font-medium text-cyan-200 pointer-events-none">
              {t.player.refBadge}
              {loadedMeta ? ` #${loadedMeta.refFrame}` : ''}
            </div>
            <div className="absolute top-3 right-3 px-2 py-0.5 rounded bg-black/65 border border-amber-500/40 text-[11px] font-medium text-amber-200 pointer-events-none">
              {t.player.distBadge}
              {loadedMeta ? ` #${loadedMeta.distFrame}` : ''}
            </div>
          </>
        )}

        {/* Draggable Wipe Handle Pill */}
        {totalFrames > 0 && compareMode === 'wipe' && (
          <div
            style={{ left: `${wipePosition * 100}%` }}
            onMouseDown={(e) => {
              e.stopPropagation();
              draggingRef.current = {
                type: 'wipe',
                startX: e.clientX,
                startY: e.clientY,
                origPanX: panX,
                origPanY: panY,
              };
            }}
            className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-7 h-10 rounded-full bg-cyan-500/90 hover:bg-cyan-400 text-slate-950 flex items-center justify-center shadow-lg cursor-ew-resize font-bold text-xs"
          >
            ⇆
          </div>
        )}

        {/* Real-Time Engineering HUD Overlay */}
        {totalFrames > 0 && showHud && (
          <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-end justify-between gap-2 pointer-events-none">
            <div className="bg-surface-950/85 backdrop-blur-sm border border-slate-700/80 rounded-md px-3 py-2 text-xs font-mono tabular-nums flex flex-wrap items-center gap-4 shadow-lg">
              <div>
                <span className="text-slate-400 mr-1.5">{t.player.frameLabel}</span>
                <span className="text-slate-100 font-semibold">
                  {currentPairIndex + 1} / {totalFrames}
                </span>
              </div>
              {currentMetric && (
                <>
                  <div className="border-l border-slate-700 pl-3">
                    <span className="text-slate-400 mr-1.5">VMAF</span>
                    <span className={`font-bold ${vmafColor(currentMetric.vmaf)}`}>
                      {currentMetric.vmaf.toFixed(2)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 mr-1.5">PSNR</span>
                    <span className="text-emerald-300 font-semibold">
                      {currentMetric.psnr.toFixed(2)} dB
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 mr-1.5">SSIM</span>
                    <span className="text-amber-300 font-semibold">
                      {currentMetric.ssim.toFixed(4)}
                    </span>
                  </div>
                </>
              )}
              {summary && (
                <div className="border-l border-slate-700 pl-3 text-cyan-300">
                  {t.import.savings}: {summary.sizeSavingsPercent.toFixed(1)}% ({summary.compressionRatio}x)
                </div>
              )}
            </div>

            {loadingFrame && (
              <div className="bg-surface-950/80 border border-slate-700 rounded px-2.5 py-1 text-[11px] text-cyan-300">
                {t.player.loadingFrame}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Transport & Single-Frame Stepping Bar */}
      <div className="px-3 py-2 bg-surface-850 border-t border-slate-800 flex items-center gap-3">
        <div className="flex items-center gap-1">
          <button
            disabled={totalFrames === 0}
            onClick={() => {
              setIsPlaying(false);
              setCurrentPairIndex(Math.max(0, currentPairIndex - 10));
            }}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-300 disabled:opacity-30"
            title="-10 frames (Shift+←)"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            disabled={totalFrames === 0}
            onClick={() => {
              setIsPlaying(false);
              setCurrentPairIndex(Math.max(0, currentPairIndex - 1));
            }}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-300 disabled:opacity-30"
            title="-1 frame (←)"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            disabled={totalFrames === 0}
            onClick={() => setIsPlaying(!isPlaying)}
            className="p-1.5 px-2.5 rounded bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-30"
            title="Play / Pause (Space)"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          </button>
          <button
            disabled={totalFrames === 0}
            onClick={() => {
              setIsPlaying(false);
              setCurrentPairIndex(Math.min(totalFrames - 1, currentPairIndex + 1));
            }}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-300 disabled:opacity-30"
            title="+1 frame (→)"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            disabled={totalFrames === 0}
            onClick={() => {
              setIsPlaying(false);
              setCurrentPairIndex(Math.min(totalFrames - 1, currentPairIndex + 10));
            }}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-300 disabled:opacity-30"
            title="+10 frames (Shift+→)"
          >
            <SkipForward className="w-4 h-4" />
          </button>
        </div>

        <input
          type="range"
          min={0}
          max={Math.max(0, totalFrames - 1)}
          value={currentPairIndex}
          disabled={totalFrames === 0}
          onChange={(e) => {
            setIsPlaying(false);
            setCurrentPairIndex(Number(e.target.value));
          }}
          className="flex-1 accent-cyan-500"
        />

        <span className="font-mono text-xs text-slate-400 tabular-nums w-28 text-right">
          {(currentPairIndex / fps).toFixed(2)}s / {(Math.max(0, totalFrames - 1) / fps).toFixed(2)}s
        </span>
      </div>
    </div>
  );
};
