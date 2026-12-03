import { contextBridge, ipcRenderer } from 'electron';
import type { VideoVsApi } from './index.d';
import type { BatchQueueItem, TaskProgressEvent } from '../shared/types';

const api: VideoVsApi = {
  openVideoDialog: (title) => ipcRenderer.invoke('dialog:openVideo', title),
  openMultiVideoDialog: (title) => ipcRenderer.invoke('dialog:openMultiVideo', title),
  openDirectoryDialog: (title) => ipcRenderer.invoke('dialog:openDirectory', title),
  openImageDialog: (title) => ipcRenderer.invoke('dialog:openImage', title),
  saveFileDialog: (options) => ipcRenderer.invoke('dialog:saveFile', options),
  openPathInShell: (targetPath) => ipcRenderer.invoke('shell:openPath', targetPath),

  getHardwareProfile: (forceRefresh) => ipcRenderer.invoke('hardware:detect', forceRefresh),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),

  probeVideo: (filePath) => ipcRenderer.invoke('video:probe', filePath),
  runAlignment: (args) => ipcRenderer.invoke('alignment:run', args),
  adjustAlignment: (args) => ipcRenderer.invoke('alignment:adjust', args),
  exportAlignedClips: (options) => ipcRenderer.invoke('alignment:exportClips', options),

  runMetrics: (args) => ipcRenderer.invoke('metrics:run', args),
  cancelTask: (taskId) => ipcRenderer.invoke('task:cancel', taskId),

  getExactFramePair: (args) => ipcRenderer.invoke('frames:getPair', args),
  getSingleFrameDataUrl: (args) => ipcRenderer.invoke('frames:getSingleDataUrl', args),
  preparePlaybackProxies: (args) => ipcRenderer.invoke('frames:prepareProxies', args),

  listProjects: () => ipcRenderer.invoke('storage:listProjects'),
  loadProject: (projectId) => ipcRenderer.invoke('storage:loadProject', projectId),
  saveProject: (project) => ipcRenderer.invoke('storage:saveProject', project),
  deleteProject: (projectId) => ipcRenderer.invoke('storage:deleteProject', projectId),
  clearCache: () => ipcRenderer.invoke('storage:clearCache'),

  runBatchQueue: (args) => ipcRenderer.invoke('batch:run', args),
  cancelBatchQueue: () => ipcRenderer.invoke('batch:cancel'),

  exportReport: (request) => ipcRenderer.invoke('report:export', request),

  onProgress: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, data: TaskProgressEvent) => callback(data);
    ipcRenderer.on('task:progress', handler);
    return () => ipcRenderer.removeListener('task:progress', handler);
  },
  onBatchUpdate: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, items: BatchQueueItem[]) => callback(items);
    ipcRenderer.on('batch:update', handler);
    return () => ipcRenderer.removeListener('batch:update', handler);
  },
};

contextBridge.exposeInMainWorld('api', api);
