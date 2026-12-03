import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import type {
  AlignmentConfig,
  AlignmentResult,
  AppSettings,
  BatchQueueItem,
  EvaluationProject,
  ExportClipOptions,
  MetricConfig,
  ReportExportRequest,
  TaskProgressEvent,
  VideoProbeInfo,
} from '../shared/types';
import { detectHardwareProfile } from './services/hardware';
import { probeVideo } from './services/ffprobe';
import { adjustAlignmentOffsets, runAutoAlignment } from './services/alignment';
import { exportAlignedVideoClips } from './services/clipExporter';
import { cancelMetricTask, runMetricsEvaluation } from './services/metrics';
import {
  clearFrameMemoryCache,
  getExactFramePair,
  getSingleFrameDataUrl,
  preparePlaybackProxies,
} from './services/frameServer';
import {
  clearTempCache,
  deleteProject,
  listProjects,
  loadAppSettings,
  loadProject,
  saveAppSettings,
  saveProject,
} from './services/storage';
import { batchQueueManager } from './services/batchQueue';
import { exportEvaluationReport } from './services/reportGenerator';

let mainWindow: BrowserWindow | null = null;

function emitProgress(event: TaskProgressEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('task:progress', event);
  }
}

function emitBatchUpdate(items: BatchQueueItem[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('batch:update', items);
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1200,
    minHeight: 760,
    backgroundColor: '#090d14',
    title: 'VideoVSPlayer',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

function registerIpcHandlers(): void {
  const VIDEO_FILTERS = [
    {
      name: 'Surveillance & Video Files',
      extensions: ['mp4', 'mkv', 'ts', 'avi', 'mov', 'h264', '264', 'h265', '265', 'hevc', 'flv', 'dav'],
    },
    { name: 'All Files', extensions: ['*'] },
  ];

  // Dialogs & Shell
  ipcMain.handle('dialog:openVideo', async (_e, title?: string) => {
    const res = await dialog.showOpenDialog({
      title: title || 'Select Video File',
      properties: ['openFile'],
      filters: VIDEO_FILTERS,
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });

  ipcMain.handle('dialog:openMultiVideo', async (_e, title?: string) => {
    const res = await dialog.showOpenDialog({
      title: title || 'Select Video Files',
      properties: ['openFile', 'multiSelections'],
      filters: VIDEO_FILTERS,
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:openDirectory', async (_e, title?: string) => {
    const res = await dialog.showOpenDialog({
      title: title || 'Select Output Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });

  ipcMain.handle('dialog:openImage', async (_e, title?: string) => {
    const res = await dialog.showOpenDialog({
      title: title || 'Select Image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'] }],
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });

  ipcMain.handle(
    'dialog:saveFile',
    async (
      _e,
      options: {
        title?: string;
        defaultPath?: string;
        filters?: Array<{ name: string; extensions: string[] }>;
      }
    ) => {
      const res = await dialog.showSaveDialog({
        title: options.title,
        defaultPath: options.defaultPath,
        filters: options.filters,
      });
      return res.canceled ? null : res.filePath ?? null;
    }
  );

  ipcMain.handle('shell:openPath', async (_e, targetPath: string) => {
    await shell.openPath(targetPath);
  });

  // Hardware & Settings
  ipcMain.handle('hardware:detect', async (_e, forceRefresh?: boolean) => {
    const settings = loadAppSettings();
    return detectHardwareProfile({
      forceRefresh,
      customFfmpegPath: settings.customFfmpegPath || undefined,
      customFfprobePath: settings.customFfprobePath || undefined,
    });
  });

  ipcMain.handle('settings:get', async () => loadAppSettings());
  ipcMain.handle('settings:save', async (_e, settings: AppSettings) => saveAppSettings(settings));

  // Probe & Alignment
  ipcMain.handle('video:probe', async (_e, filePath: string) => {
    const settings = loadAppSettings();
    return probeVideo(filePath, {
      customFfprobePath: settings.customFfprobePath || undefined,
      includePts: true,
    });
  });

  ipcMain.handle(
    'alignment:run',
    async (_e, args: { refPath: string; distPath: string; config: AlignmentConfig }) => {
      const settings = loadAppSettings();
      const hw = await detectHardwareProfile({
        customFfmpegPath: settings.customFfmpegPath || undefined,
        customFfprobePath: settings.customFfprobePath || undefined,
      });
      return runAutoAlignment({
        refPath: args.refPath,
        distPath: args.distPath,
        config: args.config,
        hwaccel: hw.ffmpeg.verifiedHwaccel,
        preferredOcrDevice: settings.preferredOcrDevice,
        customFfmpegPath: settings.customFfmpegPath || undefined,
        customFfprobePath: settings.customFfprobePath || undefined,
        onProgress: (progress, message, activeDevice) => {
          emitProgress({
            taskId: 'align',
            stage: 'align',
            progress,
            message,
            activeDevice,
          });
        },
      });
    }
  );

  ipcMain.handle(
    'alignment:adjust',
    async (
      _e,
      args: {
        refVideo: VideoProbeInfo;
        distVideo: VideoProbeInfo;
        alignment: AlignmentResult;
        startDelta: number;
        endDelta: number;
      }
    ) => {
      return adjustAlignmentOffsets(
        args.refVideo,
        args.distVideo,
        args.alignment,
        args.startDelta,
        args.endDelta
      );
    }
  );

  ipcMain.handle('alignment:exportClips', async (_e, options: ExportClipOptions) => {
    const settings = loadAppSettings();
    return exportAlignedVideoClips(options, settings.customFfmpegPath || undefined);
  });

  // Metrics & Evaluation
  ipcMain.handle(
    'metrics:run',
    async (
      _e,
      args: {
        taskId: string;
        refVideo: VideoProbeInfo;
        distVideo: VideoProbeInfo;
        alignment: AlignmentResult;
        config: MetricConfig;
        projectName?: string;
      }
    ): Promise<EvaluationProject> => {
      const settings = loadAppSettings();
      const hw = await detectHardwareProfile({
        customFfmpegPath: settings.customFfmpegPath || undefined,
        customFfprobePath: settings.customFfprobePath || undefined,
      });

      const res = await runMetricsEvaluation({
        taskId: args.taskId,
        refVideo: args.refVideo,
        distVideo: args.distVideo,
        alignment: args.alignment,
        config: args.config,
        hardware: hw,
        customFfmpegPath: settings.customFfmpegPath || undefined,
        onProgress: (ev) => {
          emitProgress({
            taskId: args.taskId,
            stage: 'metrics',
            progress: ev.progress,
            message: ev.message,
            fps: ev.fps,
            etaSec: ev.etaSec,
            activeDevice: ev.activeDevice,
          });
        },
      });

      const now = new Date().toISOString();
      const project: EvaluationProject = {
        id: `proj_${Date.now()}`,
        name: args.projectName || `${args.refVideo.fileName} vs ${args.distVideo.fileName}`,
        createdAt: now,
        updatedAt: now,
        refVideo: args.refVideo,
        distVideo: args.distVideo,
        alignmentConfig: {
          mode: args.alignment.method === 'osd-ocr' ? 'osd' : 'auto',
          enableMidClipResync: true,
        },
        alignmentResult: args.alignment,
        metricConfig: args.config,
        summary: res.summary,
        frames: res.frames,
        hardwareSnapshot: hw.strategy,
      };
      saveProject(project);
      return project;
    }
  );

  ipcMain.handle('task:cancel', async (_e, taskId: string) => {
    cancelMetricTask(taskId);
  });

  // Frame Server
  ipcMain.handle(
    'frames:getPair',
    async (
      _e,
      args: {
        refPath: string;
        distPath: string;
        alignment: AlignmentResult;
        pairIndex: number;
        maxWidth?: number;
      }
    ) => {
      const settings = loadAppSettings();
      const hw = await detectHardwareProfile();
      return getExactFramePair({
        ...args,
        hwaccel: hw.ffmpeg.verifiedHwaccel,
        customFfmpegPath: settings.customFfmpegPath || undefined,
      });
    }
  );

  ipcMain.handle(
    'frames:getSingleDataUrl',
    async (_e, args: { filePath: string; frameIndex: number; maxWidth?: number }) => {
      const settings = loadAppSettings();
      return getSingleFrameDataUrl({
        ...args,
        customFfmpegPath: settings.customFfmpegPath || undefined,
      });
    }
  );

  ipcMain.handle(
    'frames:prepareProxies',
    async (
      _e,
      args: { projectId: string; refPath: string; distPath: string; alignment: AlignmentResult }
    ) => {
      const settings = loadAppSettings();
      const res = await preparePlaybackProxies({
        ...args,
        customFfmpegPath: settings.customFfmpegPath || undefined,
      });
      return {
        refUrl: `file:///${res.refPath.replace(/\\/g, '/')}`,
        distUrl: `file:///${res.distPath.replace(/\\/g, '/')}`,
      };
    }
  );

  // Storage & History
  ipcMain.handle('storage:listProjects', async () => listProjects());
  ipcMain.handle('storage:loadProject', async (_e, id: string) => loadProject(id));
  ipcMain.handle('storage:saveProject', async (_e, project: EvaluationProject) =>
    saveProject(project)
  );
  ipcMain.handle('storage:deleteProject', async (_e, id: string) => deleteProject(id));
  ipcMain.handle('storage:clearCache', async () => {
    clearFrameMemoryCache();
    return clearTempCache();
  });

  // Batch Queue
  ipcMain.handle(
    'batch:run',
    async (
      _e,
      args: {
        items: Array<{ id: string; name: string; refPath: string; distPath: string }>;
        alignmentConfig: AlignmentConfig;
        metricConfig: MetricConfig;
      }
    ) => {
      const settings = loadAppSettings();
      return batchQueueManager.run({
        ...args,
        preferredOcrDevice: settings.preferredOcrDevice,
        customFfmpegPath: settings.customFfmpegPath || undefined,
        customFfprobePath: settings.customFfprobePath || undefined,
        onItemsUpdate: emitBatchUpdate,
        onProgress: emitProgress,
      });
    }
  );

  ipcMain.handle('batch:cancel', async () => {
    batchQueueManager.cancel();
  });

  // Report Export (HTML & Electron A4 PDF)
  ipcMain.handle('report:export', async (_e, request: ReportExportRequest) => {
    const settings = loadAppSettings();
    const hw = await detectHardwareProfile();
    return exportEvaluationReport(
      { ...request, hardware: request.hardware ?? hw },
      settings.customFfmpegPath || undefined
    );
  });
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
