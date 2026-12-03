import type {
  AlignmentConfig,
  AlignmentResult,
  AppSettings,
  BatchQueueItem,
  DecodedFramePayload,
  EvaluationProject,
  ExportClipOptions,
  ExportClipResult,
  HardwareProfile,
  MetricConfig,
  ProjectIndexItem,
  ReportExportRequest,
  ReportExportResult,
  TaskProgressEvent,
  VideoProbeInfo,
} from '../shared/types';

export interface VideoVsApi {
  // Dialogs & System
  openVideoDialog: (title?: string) => Promise<string | null>;
  openMultiVideoDialog: (title?: string) => Promise<string[]>;
  openDirectoryDialog: (title?: string) => Promise<string | null>;
  openImageDialog: (title?: string) => Promise<string | null>;
  saveFileDialog: (options: {
    title?: string;
    defaultPath?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => Promise<string | null>;
  openPathInShell: (targetPath: string) => Promise<void>;

  // Hardware & Settings
  getHardwareProfile: (forceRefresh?: boolean) => Promise<HardwareProfile>;
  getSettings: () => Promise<AppSettings>;
  saveSettings: (settings: AppSettings) => Promise<AppSettings>;

  // Probe & Alignment
  probeVideo: (filePath: string) => Promise<VideoProbeInfo>;
  runAlignment: (args: {
    refPath: string;
    distPath: string;
    config: AlignmentConfig;
  }) => Promise<AlignmentResult>;
  adjustAlignment: (args: {
    refVideo: VideoProbeInfo;
    distVideo: VideoProbeInfo;
    alignment: AlignmentResult;
    startDelta: number;
    endDelta: number;
  }) => Promise<AlignmentResult>;
  exportAlignedClips: (options: ExportClipOptions) => Promise<ExportClipResult>;

  // Metrics & Evaluation
  runMetrics: (args: {
    taskId: string;
    refVideo: VideoProbeInfo;
    distVideo: VideoProbeInfo;
    alignment: AlignmentResult;
    config: MetricConfig;
    projectName?: string;
  }) => Promise<EvaluationProject>;
  cancelTask: (taskId: string) => Promise<void>;

  // Frame Server (Lossless Exact Frames + Playback Proxy)
  getExactFramePair: (args: {
    refPath: string;
    distPath: string;
    alignment: AlignmentResult;
    pairIndex: number;
    maxWidth?: number;
  }) => Promise<DecodedFramePayload>;
  getSingleFrameDataUrl: (args: {
    filePath: string;
    frameIndex: number;
    maxWidth?: number;
  }) => Promise<string>;
  preparePlaybackProxies: (args: {
    projectId: string;
    refPath: string;
    distPath: string;
    alignment: AlignmentResult;
  }) => Promise<{ refUrl: string; distUrl: string }>;

  // Persistence / History
  listProjects: () => Promise<ProjectIndexItem[]>;
  loadProject: (projectId: string) => Promise<EvaluationProject | null>;
  saveProject: (project: EvaluationProject) => Promise<void>;
  deleteProject: (projectId: string) => Promise<void>;
  clearCache: () => Promise<{ freedBytes: number }>;

  // Batch Queue
  runBatchQueue: (args: {
    items: Array<{ id: string; name: string; refPath: string; distPath: string }>;
    alignmentConfig: AlignmentConfig;
    metricConfig: MetricConfig;
  }) => Promise<BatchQueueItem[]>;
  cancelBatchQueue: () => Promise<void>;

  // Report Export
  exportReport: (request: ReportExportRequest) => Promise<ReportExportResult>;

  // Event Subscriptions
  onProgress: (callback: (event: TaskProgressEvent) => void) => () => void;
  onBatchUpdate: (callback: (items: BatchQueueItem[]) => void) => () => void;
}

declare global {
  interface Window {
    api: VideoVsApi;
  }
}
