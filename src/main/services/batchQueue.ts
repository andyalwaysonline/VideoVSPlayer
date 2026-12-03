import type {
  AlignmentConfig,
  BatchQueueItem,
  EvaluationProject,
  HardwareProfile,
  MetricConfig,
  TaskProgressEvent,
} from '../../shared/types';
import { probeVideo } from './ffprobe';
import { runAutoAlignment } from './alignment';
import { cancelMetricTask, runMetricsEvaluation } from './metrics';
import { detectHardwareProfile } from './hardware';
import { saveProject } from './storage';

export interface RunBatchOptions {
  items: Array<{ id: string; name: string; refPath: string; distPath: string }>;
  alignmentConfig: AlignmentConfig;
  metricConfig: MetricConfig;
  preferredOcrDevice?: 'auto' | 'NPU' | 'GPU' | 'CPU';
  customFfmpegPath?: string;
  customFfprobePath?: string;
  hardware?: HardwareProfile;
  onItemsUpdate?: (items: BatchQueueItem[]) => void;
  onProgress?: (event: TaskProgressEvent) => void;
}

class BatchQueueManager {
  private cancelled = false;
  private activeMetricTaskId: string | null = null;

  cancel(): void {
    this.cancelled = true;
    if (this.activeMetricTaskId) {
      cancelMetricTask(this.activeMetricTaskId);
      this.activeMetricTaskId = null;
    }
  }

  async run(options: RunBatchOptions): Promise<BatchQueueItem[]> {
    this.cancelled = false;
    const hw =
      options.hardware ??
      (await detectHardwareProfile({
        customFfmpegPath: options.customFfmpegPath,
        customFfprobePath: options.customFfprobePath,
      }));

    const state: BatchQueueItem[] = options.items.map((item) => ({
      id: item.id,
      name: item.name,
      refPath: item.refPath,
      distPath: item.distPath,
      status: 'pending',
      progress: 0,
      stageText: 'Pending',
    }));

    const emitItems = () => options.onItemsUpdate?.(state.map((s) => ({ ...s })));
    emitItems();

    for (let i = 0; i < state.length; i++) {
      const item = state[i];
      if (this.cancelled) {
        item.status = 'cancelled';
        item.stageText = 'Cancelled';
        emitItems();
        continue;
      }

      try {
        item.status = 'probing';
        item.progress = 5;
        item.stageText = 'Probing streams...';
        emitItems();

        const [refVideo, distVideo] = await Promise.all([
          probeVideo(item.refPath, {
            customFfprobePath: options.customFfprobePath,
            includePts: true,
          }),
          probeVideo(item.distPath, {
            customFfprobePath: options.customFfprobePath,
            includePts: true,
          }),
        ]);
        item.refVideo = refVideo;
        item.distVideo = distVideo;

        if (this.cancelled) throw new Error('Cancelled');

        item.status = 'aligning';
        item.progress = 15;
        item.stageText = 'Auto-aligning frames...';
        emitItems();

        const alignment = await runAutoAlignment({
          refPath: item.refPath,
          distPath: item.distPath,
          refProbe: refVideo,
          distProbe: distVideo,
          config: options.alignmentConfig,
          hwaccel: hw.ffmpeg.verifiedHwaccel,
          preferredOcrDevice: options.preferredOcrDevice,
          customFfmpegPath: options.customFfmpegPath,
          customFfprobePath: options.customFfprobePath,
          onProgress: (p, msg, activeDevice) => {
            item.progress = Math.round(15 + p * 0.25);
            item.stageText = msg;
            emitItems();
            options.onProgress?.({
              taskId: 'batch',
              itemId: item.id,
              stage: 'batch',
              progress: Math.round(((i + item.progress / 100) / state.length) * 100),
              message: `[${i + 1}/${state.length}] ${item.name}: ${msg}`,
              activeDevice,
            });
          },
        });
        item.alignmentResult = alignment;

        if (this.cancelled) throw new Error('Cancelled');

        item.status = 'evaluating';
        item.progress = 40;
        item.stageText = 'Computing PSNR / SSIM / VMAF...';
        emitItems();

        const taskId = `batch_${item.id}_${Date.now()}`;
        this.activeMetricTaskId = taskId;
        const evalRes = await runMetricsEvaluation({
          taskId,
          refVideo,
          distVideo,
          alignment,
          config: options.metricConfig,
          hardware: hw,
          customFfmpegPath: options.customFfmpegPath,
          onProgress: (ev) => {
            item.progress = Math.round(40 + ev.progress * 0.58);
            item.stageText = ev.message;
            emitItems();
            options.onProgress?.({
              taskId: 'batch',
              itemId: item.id,
              stage: 'batch',
              progress: Math.round(((i + item.progress / 100) / state.length) * 100),
              message: `[${i + 1}/${state.length}] ${item.name}: ${ev.message}`,
              fps: ev.fps,
              etaSec: ev.etaSec,
              activeDevice: ev.activeDevice,
            });
          },
        });
        this.activeMetricTaskId = null;

        const projectId = `proj_${Date.now()}_${i}`;
        const now = new Date().toISOString();
        const project: EvaluationProject = {
          id: projectId,
          name: item.name,
          createdAt: now,
          updatedAt: now,
          refVideo,
          distVideo,
          alignmentConfig: options.alignmentConfig,
          alignmentResult: alignment,
          metricConfig: options.metricConfig,
          summary: evalRes.summary,
          frames: evalRes.frames,
          hardwareSnapshot: hw.strategy,
        };
        saveProject(project);

        item.projectId = projectId;
        item.summary = evalRes.summary;
        item.status = 'done';
        item.progress = 100;
        item.stageText = `VMAF ${evalRes.summary.vmaf.mean.toFixed(2)} | PSNR ${evalRes.summary.psnr.mean.toFixed(2)} dB`;
        emitItems();
      } catch (err) {
        this.activeMetricTaskId = null;
        if (this.cancelled || (err as Error).message.toLowerCase().includes('cancel')) {
          item.status = 'cancelled';
          item.stageText = 'Cancelled';
        } else {
          item.status = 'error';
          item.error = (err as Error).message;
          item.stageText = `Error: ${(err as Error).message.slice(0, 80)}`;
        }
        emitItems();
      }
    }

    return state;
  }
}

export const batchQueueManager = new BatchQueueManager();
