export type Locale = 'zh-CN' | 'en-US';

export type HwaccelType = 'qsv' | 'd3d11va' | 'cuda' | 'amf' | 'none';

export type OcrBackendType =
  | 'openvino-npu'
  | 'openvino-gpu'
  | 'openvino-cpu'
  | 'ort-dml'
  | 'ort-cpu'
  | 'none';

export interface CpuInfo {
  model: string;
  cores: number;
  threads: number;
  recommendedWorkers: number;
}

export interface GpuInfo {
  name: string;
  vendor: 'intel' | 'nvidia' | 'amd' | 'unknown';
  driverVersion?: string;
  vramMB?: number;
}

export interface FfmpegCapabilities {
  ffmpegPath: string;
  ffprobePath: string;
  version: string;
  hasLibvmaf: boolean;
  hasLibvmafCuda: boolean;
  availableHwaccels: string[];
  verifiedHwaccel: HwaccelType;
  availableEncoders: string[];
  availableVmafModels: string[];
}

export interface NpuCapabilities {
  available: boolean;
  deviceName: string;
  openvinoAvailable: boolean;
  openvinoDevices: string[];
  openvinoDeviceNames: Record<string, string>;
  ortAvailable: boolean;
  ortExecutionProviders: string[];
  recommendedOcrBackend: OcrBackendType;
}

export interface AccelerationStrategy {
  decodeDevice: string;
  ocrDevice: string;
  metricsDevice: string;
  summaryText: string;
}

export interface HardwareProfile {
  detectedAt: string;
  cpu: CpuInfo;
  gpus: GpuInfo[];
  ffmpeg: FfmpegCapabilities;
  npu: NpuCapabilities;
  strategy: AccelerationStrategy;
}

export interface VideoProbeInfo {
  filePath: string;
  fileName: string;
  fileSizeBytes: number;
  formatName: string;
  durationSec: number;
  codecName: string;
  width: number;
  height: number;
  pixFmt: string;
  colorRange: 'tv' | 'pc' | 'unknown';
  colorSpace: string;
  avgFps: number;
  rFps: number;
  frameCount: number;
  bitrateBps: number;
  isVfr: boolean;
  droppedFrameHints: number[];
  ptsList?: number[];
}

export interface OcrRoi {
  x: number; // 0..1
  y: number; // 0..1
  width: number; // 0..1
  height: number; // 0..1
}

export type OcrCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'custom';

export interface OcrTimestampSample {
  frame: number;
  timeSec: number;
  text: string;
  parsedEpochMs: number;
  confidence: number;
  corner: OcrCorner;
}

export interface AlignmentConfig {
  mode: 'auto' | 'osd' | 'visual';
  customRoi?: OcrRoi | null;
  searchWindowSec?: number;
  enableMidClipResync?: boolean;
  manualStartOffsetDelta?: number;
  manualEndOffsetDelta?: number;
}

export interface FramePair {
  pairIndex: number;
  refFrame: number;
  distFrame: number;
  refPtsSec?: number;
  distPtsSec?: number;
  similarity?: number;
  osdTimestamp?: string;
}

export interface AlignmentResult {
  method: 'osd-ocr' | 'visual-phash' | 'manual';
  ocrBackendUsed?: string;
  osdDetected: boolean;
  osdCorner?: OcrCorner;
  osdSamplesRef?: OcrTimestampSample[];
  osdSamplesDist?: OcrTimestampSample[];
  refStartFrame: number;
  refEndFrame: number;
  distStartFrame: number;
  distEndFrame: number;
  alignedFrameCount: number;
  coarseOffsetSec: number;
  fineOffsetFrames: number;
  startSimilarity: number;
  endSimilarity: number;
  confidence: number;
  hasMidClipDrops: boolean;
  droppedRefFrames: number[];
  droppedDistFrames: number[];
  framePairs: FramePair[];
  warnings: string[];
  elapsedMs: number;
}

export type VmafModelOption = 'auto' | 'vmaf_v0.6.1' | 'vmaf_4k_v0.6.1' | 'vmaf_v0.6.1neg';

export interface MetricConfig {
  vmafModel: VmafModelOption;
  subsample: number; // 1 = exact, 2..5 = fast preview
  parallelChunks: number | 'auto';
  hwaccel: 'auto' | HwaccelType;
  useLibvmafCuda?: boolean;
  computePsnr: boolean;
  computeSsim: boolean;
  computeVmaf: boolean;
}

export interface FrameMetricPoint {
  pairIndex: number;
  refFrame: number;
  distFrame: number;
  timeSec: number;
  psnr: number;
  ssim: number;
  vmaf: number;
  osdTimestamp?: string;
}

export interface MetricStats {
  mean: number;
  harmonicMean: number;
  min: number;
  max: number;
  median: number;
  p5: number;
  p1: number;
}

export interface EvaluationSummary {
  psnr: MetricStats;
  ssim: MetricStats;
  vmaf: MetricStats;
  vmafModelUsed: string;
  subsampleUsed: number;
  hwaccelUsed: string;
  parallelWorkersUsed: number;
  totalAlignedFrames: number;
  evaluatedFrames: number;
  elapsedMs: number;
  processingFps: number;
  worstFrames: FrameMetricPoint[];
  medianFrame: FrameMetricPoint | null;
  compressionRatio: number;
  sizeSavingsPercent: number;
  bitrateRatio: number;
  bitrateSavingsPercent: number;
  warnings: string[];
}

export interface EvaluationProject {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  refVideo: VideoProbeInfo;
  distVideo: VideoProbeInfo;
  alignmentConfig: AlignmentConfig;
  alignmentResult: AlignmentResult | null;
  metricConfig: MetricConfig;
  summary: EvaluationSummary | null;
  frames: FrameMetricPoint[];
  hardwareSnapshot?: AccelerationStrategy;
}

export interface ProjectIndexItem {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  refFileName: string;
  distFileName: string;
  resolution: string;
  alignedFrameCount: number;
  avgPsnr?: number;
  avgSsim?: number;
  avgVmaf?: number;
  minVmaf?: number;
  sizeSavingsPercent?: number;
}

export type BatchItemStatus =
  | 'pending'
  | 'probing'
  | 'aligning'
  | 'evaluating'
  | 'done'
  | 'error'
  | 'cancelled';

export interface BatchQueueItem {
  id: string;
  name: string;
  refPath: string;
  distPath: string;
  status: BatchItemStatus;
  progress: number;
  stageText: string;
  projectId?: string;
  refVideo?: VideoProbeInfo;
  distVideo?: VideoProbeInfo;
  alignmentResult?: AlignmentResult;
  summary?: EvaluationSummary;
  error?: string;
}

export interface ReportBrandConfig {
  companyName: string;
  logoDataUrl?: string;
  projectName: string;
  customerName: string;
  testerName: string;
  notes: string;
  language: Locale;
}

export interface AppSettings {
  language: Locale;
  customFfmpegPath: string;
  customFfprobePath: string;
  defaultVmafModel: VmafModelOption;
  defaultSubsample: number;
  defaultParallelChunks: number | 'auto';
  preferredHwaccel: 'auto' | HwaccelType;
  preferredOcrDevice: 'auto' | 'NPU' | 'GPU' | 'CPU';
  reportBrand: ReportBrandConfig;
}

export interface TaskProgressEvent {
  taskId: string;
  stage: 'probe' | 'align' | 'metrics' | 'export' | 'batch' | 'report' | 'frame';
  progress: number; // 0..100
  message: string;
  fps?: number;
  etaSec?: number;
  activeDevice?: string;
  itemId?: string;
}

export interface DecodedFramePayload {
  pairIndex: number;
  width: number;
  height: number;
  refFrame: number;
  distFrame: number;
  refRgba: Uint8Array;
  distRgba: Uint8Array;
}

export interface ExportClipOptions {
  refPath: string;
  distPath: string;
  alignment: AlignmentResult;
  outputDir: string;
  baseName: string;
  codec?: 'libx264' | 'h264_qsv' | 'copy-reencode';
  crf?: number;
}

export interface ExportClipResult {
  refOutputPath: string;
  distOutputPath: string;
  frameCount: number;
  elapsedMs: number;
}

export interface ReportExportRequest {
  projectId?: string;
  project?: EvaluationProject;
  batchItems?: BatchQueueItem[];
  brand: ReportBrandConfig;
  format: 'html' | 'pdf';
  outputPath?: string;
  hardware?: HardwareProfile;
}

export interface ReportExportResult {
  outputPath: string;
  format: 'html' | 'pdf';
  htmlContent?: string;
  elapsedMs: number;
}

export const DEFAULT_METRIC_CONFIG: MetricConfig = {
  vmafModel: 'auto',
  subsample: 1,
  parallelChunks: 'auto',
  hwaccel: 'auto',
  useLibvmafCuda: true,
  computePsnr: true,
  computeSsim: true,
  computeVmaf: true,
};

export const DEFAULT_ALIGNMENT_CONFIG: AlignmentConfig = {
  mode: 'auto',
  customRoi: null,
  searchWindowSec: 30,
  enableMidClipResync: true,
  manualStartOffsetDelta: 0,
  manualEndOffsetDelta: 0,
};

export const DEFAULT_REPORT_BRAND: ReportBrandConfig = {
  companyName: 'VideoVSPlayer',
  projectName: '监控视频压缩画质评测报告',
  customerName: '',
  testerName: '',
  notes: '',
  language: 'zh-CN',
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  language: 'zh-CN',
  customFfmpegPath: '',
  customFfprobePath: '',
  defaultVmafModel: 'auto',
  defaultSubsample: 1,
  defaultParallelChunks: 'auto',
  preferredHwaccel: 'auto',
  preferredOcrDevice: 'auto',
  reportBrand: DEFAULT_REPORT_BRAND,
};
