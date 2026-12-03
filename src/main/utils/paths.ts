import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

let electronApp: { isPackaged?: boolean; getPath?: (name: string) => string } | null = null;
if (process.versions?.electron) {
  try {
    // Only load Electron inside an actual Electron process (never in Node/Vitest)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron');
    if (electron && typeof electron === 'object' && electron.app) {
      electronApp = electron.app;
    }
  } catch {
    electronApp = null;
  }
}

export function isPackagedApp(): boolean {
  return Boolean(electronApp?.isPackaged);
}

export function getResourcesRoot(): string {
  if (isPackagedApp() && process.resourcesPath) {
    return process.resourcesPath;
  }
  // Dev / test mode: locate workspace root containing resources/
  const candidates = [
    path.resolve(process.cwd(), 'resources'),
    path.resolve(__dirname, '../../../resources'),
    path.resolve(__dirname, '../../resources'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return path.resolve(process.cwd(), 'resources');
}

export function getBundledBinDir(): string {
  return path.join(getResourcesRoot(), 'bin');
}

export function getBundledModelsDir(): string {
  return path.join(getResourcesRoot(), 'models');
}

export function resolveFfmpegPath(customPath?: string): string {
  if (customPath && fs.existsSync(customPath)) {
    return customPath;
  }
  const bundled = path.join(getBundledBinDir(), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (fs.existsSync(bundled)) {
    return bundled;
  }
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
}

export function resolveFfprobePath(customPath?: string): string {
  if (customPath && fs.existsSync(customPath)) {
    return customPath;
  }
  const bundled = path.join(getBundledBinDir(), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  if (fs.existsSync(bundled)) {
    return bundled;
  }
  return process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
}

export function getAppDataDir(): string {
  if (electronApp?.getPath) {
    try {
      const dir = electronApp.getPath('userData');
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      // fallback
    }
  }
  const base =
    process.env.VIDEOVSPLAYER_DATA_DIR ||
    (process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'VideoVSPlayer')
      : path.join(os.homedir(), '.videovsplayer'));
  fs.mkdirSync(base, { recursive: true });
  return base;
}

export function getOpenVinoCacheDir(): string {
  const dir = path.join(getAppDataDir(), 'ov_cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getTempWorkDir(subFolder = 'jobs'): string {
  const dir = path.join(getAppDataDir(), 'tmp', subFolder);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
