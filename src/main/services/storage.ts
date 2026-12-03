import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type EvaluationProject,
  type ProjectIndexItem,
} from '../../shared/types';
import { getAppDataDir } from '../utils/paths';

function getProjectsDir(): string {
  const dir = path.join(getAppDataDir(), 'projects');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getIndexPath(): string {
  return path.join(getProjectsDir(), 'index.json');
}

function getSettingsPath(): string {
  return path.join(getAppDataDir(), 'settings.json');
}

export function loadAppSettings(): AppSettings {
  const p = getSettingsPath();
  if (!fs.existsSync(p)) {
    return {
      ...DEFAULT_APP_SETTINGS,
      reportBrand: { ...DEFAULT_APP_SETTINGS.reportBrand },
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      ...DEFAULT_APP_SETTINGS,
      ...raw,
      reportBrand: {
        ...DEFAULT_APP_SETTINGS.reportBrand,
        ...(raw.reportBrand || {}),
      },
    };
  } catch {
    return {
      ...DEFAULT_APP_SETTINGS,
      reportBrand: { ...DEFAULT_APP_SETTINGS.reportBrand },
    };
  }
}

export function saveAppSettings(settings: AppSettings): AppSettings {
  const merged: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    ...settings,
    reportBrand: {
      ...DEFAULT_APP_SETTINGS.reportBrand,
      ...(settings.reportBrand || {}),
    },
  };
  fs.writeFileSync(getSettingsPath(), JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

export function listProjects(): ProjectIndexItem[] {
  const idxPath = getIndexPath();
  if (!fs.existsSync(idxPath)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(idxPath, 'utf8')) as ProjectIndexItem[];
    return Array.isArray(list)
      ? list.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      : [];
  } catch {
    return [];
  }
}

function toIndexItem(project: EvaluationProject): ProjectIndexItem {
  return {
    id: project.id,
    name: project.name,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    refFileName: project.refVideo.fileName,
    distFileName: project.distVideo.fileName,
    resolution: `${project.refVideo.width}x${project.refVideo.height}`,
    alignedFrameCount: project.alignmentResult?.alignedFrameCount ?? 0,
    avgPsnr: project.summary?.psnr.mean,
    avgSsim: project.summary?.ssim.mean,
    avgVmaf: project.summary?.vmaf.mean,
    minVmaf: project.summary?.vmaf.min,
    sizeSavingsPercent: project.summary?.sizeSavingsPercent,
  };
}

export function saveProject(project: EvaluationProject): void {
  const projectsDir = getProjectsDir();
  const safeId = project.id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const projectFile = path.join(projectsDir, `${safeId}.json`);
  const updated: EvaluationProject = {
    ...project,
    id: safeId,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(projectFile, JSON.stringify(updated), 'utf8');

  const currentIndex = listProjects().filter((item) => item.id !== safeId);
  currentIndex.unshift(toIndexItem(updated));
  fs.writeFileSync(getIndexPath(), JSON.stringify(currentIndex, null, 2), 'utf8');
}

export function loadProject(projectId: string): EvaluationProject | null {
  const safeId = projectId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const projectFile = path.join(getProjectsDir(), `${safeId}.json`);
  if (!fs.existsSync(projectFile)) return null;
  try {
    return JSON.parse(fs.readFileSync(projectFile, 'utf8')) as EvaluationProject;
  } catch {
    return null;
  }
}

export function deleteProject(projectId: string): void {
  const safeId = projectId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const projectFile = path.join(getProjectsDir(), `${safeId}.json`);
  if (fs.existsSync(projectFile)) {
    fs.unlinkSync(projectFile);
  }
  const currentIndex = listProjects().filter((item) => item.id !== safeId);
  fs.writeFileSync(getIndexPath(), JSON.stringify(currentIndex, null, 2), 'utf8');
}

function getDirSize(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += getDirSize(full);
    else total += fs.statSync(full).size;
  }
  return total;
}

export function clearTempCache(): { freedBytes: number } {
  const tmpDir = path.join(getAppDataDir(), 'tmp');
  const freedBytes = getDirSize(tmpDir);
  if (fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
  }
  return { freedBytes };
}
