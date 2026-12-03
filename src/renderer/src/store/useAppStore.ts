import { create } from 'zustand';
import {
  DEFAULT_ALIGNMENT_CONFIG,
  DEFAULT_APP_SETTINGS,
  DEFAULT_METRIC_CONFIG,
  type AlignmentConfig,
  type AlignmentResult,
  type AppSettings,
  type BatchQueueItem,
  type EvaluationProject,
  type EvaluationSummary,
  type FrameMetricPoint,
  type HardwareProfile,
  type Locale,
  type MetricConfig,
  type ProjectIndexItem,
  type TaskProgressEvent,
  type VideoProbeInfo,
} from '@shared/types';

export type CompareViewMode = 'wipe' | 'side-by-side' | 'diff-gray' | 'diff-heatmap';
export type AppTab = 'workbench' | 'batch' | 'history';

interface AppState {
  activeTab: AppTab;
  hardware: HardwareProfile | null;
  settings: AppSettings;
  locale: Locale;

  // Active workbench state
  refVideo: VideoProbeInfo | null;
  distVideo: VideoProbeInfo | null;
  alignmentConfig: AlignmentConfig;
  alignmentResult: AlignmentResult | null;
  metricConfig: MetricConfig;
  currentProject: EvaluationProject | null;
  summary: EvaluationSummary | null;
  frames: FrameMetricPoint[];

  // Player state
  currentPairIndex: number;
  isPlaying: boolean;
  compareMode: CompareViewMode;
  wipePosition: number;
  diffGain: number;
  showHud: boolean;
  zoom: number;
  panX: number;
  panY: number;

  // Tasks & modals
  activeTaskId: string | null;
  taskProgress: TaskProgressEvent | null;
  isAligning: boolean;
  isEvaluating: boolean;
  isBatchRunning: boolean;
  batchItems: BatchQueueItem[];
  projectsIndex: ProjectIndexItem[];
  showSettingsModal: boolean;
  showReportDialog: boolean;
  reportMode: 'single' | 'batch';
  toast: { type: 'info' | 'success' | 'error'; text: string } | null;

  // Actions
  setActiveTab: (tab: AppTab) => void;
  setHardware: (hw: HardwareProfile) => void;
  setSettings: (settings: AppSettings) => void;
  setLocale: (locale: Locale) => void;
  setRefVideo: (v: VideoProbeInfo | null) => void;
  setDistVideo: (v: VideoProbeInfo | null) => void;
  setAlignmentConfig: (patch: Partial<AlignmentConfig>) => void;
  setAlignmentResult: (res: AlignmentResult | null) => void;
  setMetricConfig: (patch: Partial<MetricConfig>) => void;
  loadEvaluationProject: (proj: EvaluationProject) => void;
  setCurrentPairIndex: (idx: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setCompareMode: (mode: CompareViewMode) => void;
  setWipePosition: (pos: number) => void;
  setDiffGain: (gain: number) => void;
  setShowHud: (show: boolean) => void;
  setZoomPan: (zoom: number, panX: number, panY: number) => void;
  resetZoomPan: () => void;
  setTaskProgress: (ev: TaskProgressEvent | null) => void;
  setActiveTaskId: (id: string | null) => void;
  setIsAligning: (v: boolean) => void;
  setIsEvaluating: (v: boolean) => void;
  setIsBatchRunning: (v: boolean) => void;
  setBatchItems: (items: BatchQueueItem[]) => void;
  addBatchItem: (item: BatchQueueItem) => void;
  removeBatchItem: (id: string) => void;
  setProjectsIndex: (list: ProjectIndexItem[]) => void;
  setShowSettingsModal: (open: boolean) => void;
  openReportDialog: (mode: 'single' | 'batch') => void;
  closeReportDialog: () => void;
  showToast: (text: string, type?: 'info' | 'success' | 'error') => void;
}

export const useAppStore = create<AppState>((set) => ({
  activeTab: 'workbench',
  hardware: null,
  settings: DEFAULT_APP_SETTINGS,
  locale: 'zh-CN',

  refVideo: null,
  distVideo: null,
  alignmentConfig: DEFAULT_ALIGNMENT_CONFIG,
  alignmentResult: null,
  metricConfig: DEFAULT_METRIC_CONFIG,
  currentProject: null,
  summary: null,
  frames: [],

  currentPairIndex: 0,
  isPlaying: false,
  compareMode: 'wipe',
  wipePosition: 0.5,
  diffGain: 6,
  showHud: true,
  zoom: 1,
  panX: 0,
  panY: 0,

  activeTaskId: null,
  taskProgress: null,
  isAligning: false,
  isEvaluating: false,
  isBatchRunning: false,
  batchItems: [],
  projectsIndex: [],
  showSettingsModal: false,
  showReportDialog: false,
  reportMode: 'single',
  toast: null,

  setActiveTab: (activeTab) => set({ activeTab }),
  setHardware: (hardware) => set({ hardware }),
  setSettings: (settings) =>
    set({
      settings,
      locale: settings.language,
      metricConfig: {
        ...DEFAULT_METRIC_CONFIG,
        vmafModel: settings.defaultVmafModel,
        subsample: settings.defaultSubsample,
        parallelChunks: settings.defaultParallelChunks,
        hwaccel: settings.preferredHwaccel,
      },
    }),
  setLocale: (locale) => set((s) => ({ locale, settings: { ...s.settings, language: locale } })),
  setRefVideo: (refVideo) =>
    set({ refVideo, alignmentResult: null, summary: null, frames: [], currentProject: null, currentPairIndex: 0 }),
  setDistVideo: (distVideo) =>
    set({ distVideo, alignmentResult: null, summary: null, frames: [], currentProject: null, currentPairIndex: 0 }),
  setAlignmentConfig: (patch) =>
    set((s) => ({ alignmentConfig: { ...s.alignmentConfig, ...patch } })),
  setAlignmentResult: (alignmentResult) =>
    set({ alignmentResult, currentPairIndex: 0, isPlaying: false }),
  setMetricConfig: (patch) => set((s) => ({ metricConfig: { ...s.metricConfig, ...patch } })),
  loadEvaluationProject: (proj) =>
    set({
      currentProject: proj,
      refVideo: proj.refVideo,
      distVideo: proj.distVideo,
      alignmentConfig: proj.alignmentConfig,
      alignmentResult: proj.alignmentResult,
      metricConfig: proj.metricConfig,
      summary: proj.summary,
      frames: proj.frames,
      currentPairIndex: 0,
      isPlaying: false,
      activeTab: 'workbench',
    }),
  setCurrentPairIndex: (currentPairIndex) => set({ currentPairIndex }),
  setIsPlaying: (isPlaying) => set({ isPlaying }),
  setCompareMode: (compareMode) => set({ compareMode }),
  setWipePosition: (wipePosition) => set({ wipePosition: Math.max(0.02, Math.min(0.98, wipePosition)) }),
  setDiffGain: (diffGain) => set({ diffGain }),
  setShowHud: (showHud) => set({ showHud }),
  setZoomPan: (zoom, panX, panY) => set({ zoom, panX, panY }),
  resetZoomPan: () => set({ zoom: 1, panX: 0, panY: 0 }),
  setTaskProgress: (taskProgress) => set({ taskProgress }),
  setActiveTaskId: (activeTaskId) => set({ activeTaskId }),
  setIsAligning: (isAligning) => set({ isAligning }),
  setIsEvaluating: (isEvaluating) => set({ isEvaluating }),
  setIsBatchRunning: (isBatchRunning) => set({ isBatchRunning }),
  setBatchItems: (batchItems) => set({ batchItems }),
  addBatchItem: (item) => set((s) => ({ batchItems: [...s.batchItems, item] })),
  removeBatchItem: (id) => set((s) => ({ batchItems: s.batchItems.filter((i) => i.id !== id) })),
  setProjectsIndex: (projectsIndex) => set({ projectsIndex }),
  setShowSettingsModal: (showSettingsModal) => set({ showSettingsModal }),
  openReportDialog: (reportMode) => set({ showReportDialog: true, reportMode }),
  closeReportDialog: () => set({ showReportDialog: false }),
  showToast: (text, type = 'info') => {
    set({ toast: { text, type } });
    setTimeout(() => {
      set((s) => (s.toast?.text === text ? { toast: null } : s));
    }, 4500);
  },
}));
