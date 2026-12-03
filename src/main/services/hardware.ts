import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  CpuInfo,
  FfmpegCapabilities,
  GpuInfo,
  HardwareProfile,
  HwaccelType,
  NpuCapabilities,
  OcrBackendType,
} from '../../shared/types';
import { getTempWorkDir, resolveFfmpegPath, resolveFfprobePath } from '../utils/paths';

const execFileAsync = promisify(execFile);

let cachedProfile: HardwareProfile | null = null;
let cachedKey = '';

async function runCmd(
  bin: string,
  args: string[],
  timeoutMs = 15000
): Promise<{ stdout: string; stderr: string; ok: boolean }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), ok: true };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string };
    return {
      stdout: String(e?.stdout ?? ''),
      stderr: String(e?.stderr ?? ''),
      ok: false,
    };
  }
}

async function detectCpu(): Promise<CpuInfo> {
  const cpus = os.cpus();
  let model = cpus[0]?.model?.trim() || 'Unknown CPU';
  let threads = cpus.length || 4;
  let cores = Math.max(1, Math.floor(threads / 2));

  if (process.platform === 'win32') {
    const res = await runCmd(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors | ConvertTo-Json -Compress',
      ],
      10000
    );
    if (res.ok && res.stdout.trim()) {
      try {
        const parsed = JSON.parse(res.stdout.trim());
        const item = Array.isArray(parsed) ? parsed[0] : parsed;
        if (item?.Name) model = String(item.Name).trim();
        if (Number(item?.NumberOfCores) > 0) cores = Number(item.NumberOfCores);
        if (Number(item?.NumberOfLogicalProcessors) > 0) {
          threads = Number(item.NumberOfLogicalProcessors);
        }
      } catch {
        // ignore parse failure
      }
    }
  }

  const recommendedWorkers = Math.max(2, Math.min(4, Math.floor(threads / 3) || 2));
  return { model, cores, threads, recommendedWorkers };
}

function classifyGpuVendor(name: string): GpuInfo['vendor'] {
  const lower = name.toLowerCase();
  if (lower.includes('nvidia') || lower.includes('geforce') || lower.includes('rtx') || lower.includes('quadro')) {
    return 'nvidia';
  }
  if (lower.includes('intel') || lower.includes('arc') || lower.includes('uhd') || lower.includes('iris')) {
    return 'intel';
  }
  if (lower.includes('amd') || lower.includes('radeon')) {
    return 'amd';
  }
  return 'unknown';
}

async function detectGpus(): Promise<GpuInfo[]> {
  if (process.platform !== 'win32') return [];
  const res = await runCmd(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion, AdapterRAM | ConvertTo-Json -Compress',
    ],
    10000
  );
  if (!res.ok || !res.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(res.stdout.trim());
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const gpus: GpuInfo[] = list
      .filter((item) => item && item.Name)
      .map((item) => {
        const name = String(item.Name).trim();
        const ramBytes = Number(item.AdapterRAM || 0);
        return {
          name,
          vendor: classifyGpuVendor(name),
          driverVersion: item.DriverVersion ? String(item.DriverVersion) : undefined,
          vramMB: ramBytes > 0 ? Math.round(ramBytes / (1024 * 1024)) : undefined,
        };
      });
    // Filter out virtual display drivers if real hardware GPUs exist, and sort hardware GPUs first
    const realGpus = gpus.filter(
      (g) => g.vendor !== 'unknown' && !/virtual|idd|oray|parsec|rdp|mirror/i.test(g.name)
    );
    return realGpus.length > 0 ? realGpus : gpus;
  } catch {
    return [];
  }
}

async function smokeTestHwaccel(
  ffmpegPath: string,
  candidates: HwaccelType[]
): Promise<HwaccelType> {
  if (candidates.length === 0) return 'none';
  const workDir = getTempWorkDir('hw_smoke');
  const sampleFile = path.join(workDir, `smoke_${process.pid}.mp4`);

  try {
    // Generate a tiny 4-frame 160x120 H.264 test clip
    const gen = await runCmd(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=160x120:rate=25:duration=0.2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-frames:v',
        '4',
        sampleFile,
      ],
      10000
    );
    if (!gen.ok || !fs.existsSync(sampleFile)) {
      return 'none';
    }

    for (const hw of candidates) {
      if (hw === 'none') continue;
      const test = await runCmd(
        ffmpegPath,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-hwaccel',
          hw,
          '-i',
          sampleFile,
          '-frames:v',
          '2',
          '-f',
          'null',
          '-',
        ],
        8000
      );
      if (test.ok) {
        return hw;
      }
    }
  } finally {
    try {
      if (fs.existsSync(sampleFile)) fs.unlinkSync(sampleFile);
    } catch {
      // ignore cleanup
    }
  }
  return 'none';
}

async function detectFfmpeg(
  gpus: GpuInfo[],
  customFfmpegPath?: string,
  customFfprobePath?: string
): Promise<FfmpegCapabilities> {
  const ffmpegPath = resolveFfmpegPath(customFfmpegPath);
  const ffprobePath = resolveFfprobePath(customFfprobePath);

  const [verRes, hwRes, filterRes, encRes] = await Promise.all([
    runCmd(ffmpegPath, ['-version'], 10000),
    runCmd(ffmpegPath, ['-hide_banner', '-hwaccels'], 10000),
    runCmd(ffmpegPath, ['-hide_banner', '-filters'], 10000),
    runCmd(ffmpegPath, ['-hide_banner', '-encoders'], 10000),
  ]);

  const version = verRes.ok
    ? verRes.stdout.split(/\r?\n/)[0]?.replace(/^ffmpeg version\s+/i, '').trim() || 'unknown'
    : 'not-found';

  const availableHwaccels = hwRes.ok
    ? hwRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.toLowerCase().includes('hardware acceleration'))
    : [];

  const hasLibvmaf = filterRes.ok && /\blibvmaf\b/.test(filterRes.stdout);
  const hasLibvmafCuda = filterRes.ok && /\blibvmaf_cuda\b/.test(filterRes.stdout);

  const encoderCandidates = ['h264_qsv', 'hevc_qsv', 'h264_nvenc', 'hevc_nvenc', 'h264_amf', 'libx264'];
  const availableEncoders = encRes.ok
    ? encoderCandidates.filter((enc) => new RegExp(`\\b${enc}\\b`).test(encRes.stdout))
    : [];

  // Prioritize hardware decoder candidates according to detected GPU vendors
  const vendors = new Set(gpus.map((g) => g.vendor));
  const candidateOrder: HwaccelType[] = [];
  if (vendors.has('nvidia')) candidateOrder.push('cuda');
  if (vendors.has('intel')) candidateOrder.push('qsv');
  candidateOrder.push('d3d11va');
  if (vendors.has('amd')) candidateOrder.push('amf');

  const filteredCandidates = candidateOrder.filter((c) => availableHwaccels.includes(c));
  const verifiedHwaccel = verRes.ok
    ? await smokeTestHwaccel(ffmpegPath, filteredCandidates)
    : 'none';

  const availableVmafModels = hasLibvmaf
    ? ['vmaf_v0.6.1', 'vmaf_4k_v0.6.1', 'vmaf_v0.6.1neg']
    : [];

  return {
    ffmpegPath,
    ffprobePath,
    version,
    hasLibvmaf,
    hasLibvmafCuda,
    availableHwaccels,
    verifiedHwaccel,
    availableEncoders,
    availableVmafModels,
  };
}

async function detectWindowsNpuPnpName(): Promise<string> {
  if (process.platform !== 'win32') return '';
  const res = await runCmd(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      "Get-CimInstance Win32_PnPEntity | Where-Object { $_.PNPClass -eq 'ComputeAccelerator' -or $_.Name -match 'NPU|Neural|AI Boost' } | Select-Object -First 1 -ExpandProperty Name",
    ],
    8000
  );
  return res.ok ? res.stdout.trim() : '';
}

async function detectNpu(): Promise<NpuCapabilities> {
  let openvinoAvailable = false;
  let openvinoDevices: string[] = [];
  const openvinoDeviceNames: Record<string, string> = {};

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ovModule = require('openvino-node');
    const ov = ovModule?.addon ?? ovModule;
    if (ov?.Core) {
      const core = new ov.Core();
      openvinoAvailable = true;
      const devs = core.getAvailableDevices();
      if (Array.isArray(devs)) {
        openvinoDevices = devs.map(String);
        for (const dev of openvinoDevices) {
          try {
            const fullName = core.getProperty(dev, 'FULL_DEVICE_NAME');
            openvinoDeviceNames[dev] = String(fullName);
          } catch {
            openvinoDeviceNames[dev] = dev;
          }
        }
      }
    }
  } catch {
    openvinoAvailable = false;
  }

  let ortAvailable = false;
  const ortExecutionProviders: string[] = [];
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ort = require('onnxruntime-node');
    if (ort?.InferenceSession) {
      ortAvailable = true;
      if (process.platform === 'win32') {
        ortExecutionProviders.push('dml');
      }
      ortExecutionProviders.push('cpu');
    }
  } catch {
    ortAvailable = false;
  }

  const hasOvNpu = openvinoDevices.some((d) => d.toUpperCase().startsWith('NPU'));
  const hasOvGpu = openvinoDevices.some((d) => d.toUpperCase().startsWith('GPU'));
  const hasOvCpu = openvinoDevices.some((d) => d.toUpperCase().startsWith('CPU'));
  const pnpNpuName = await detectWindowsNpuPnpName();

  let deviceName = '';
  if (hasOvNpu) {
    const npuKey = openvinoDevices.find((d) => d.toUpperCase().startsWith('NPU'))!;
    deviceName = openvinoDeviceNames[npuKey] || pnpNpuName || 'Intel NPU';
  } else if (pnpNpuName) {
    deviceName = pnpNpuName;
  } else {
    deviceName = 'Not Detected';
  }

  let recommendedOcrBackend: OcrBackendType = 'none';
  if (hasOvNpu) {
    recommendedOcrBackend = 'openvino-npu';
  } else if (hasOvGpu) {
    recommendedOcrBackend = 'openvino-gpu';
  } else if (ortAvailable && ortExecutionProviders.includes('dml')) {
    recommendedOcrBackend = 'ort-dml';
  } else if (hasOvCpu) {
    recommendedOcrBackend = 'openvino-cpu';
  } else if (ortAvailable) {
    recommendedOcrBackend = 'ort-cpu';
  }

  return {
    available: hasOvNpu || Boolean(pnpNpuName),
    deviceName,
    openvinoAvailable,
    openvinoDevices,
    openvinoDeviceNames,
    ortAvailable,
    ortExecutionProviders,
    recommendedOcrBackend,
  };
}

export async function detectHardwareProfile(options?: {
  forceRefresh?: boolean;
  customFfmpegPath?: string;
  customFfprobePath?: string;
}): Promise<HardwareProfile> {
  const key = `${options?.customFfmpegPath || ''}|${options?.customFfprobePath || ''}`;
  if (!options?.forceRefresh && cachedProfile && cachedKey === key) {
    return cachedProfile;
  }

  const [cpu, gpus, npu] = await Promise.all([detectCpu(), detectGpus(), detectNpu()]);
  const ffmpeg = await detectFfmpeg(gpus, options?.customFfmpegPath, options?.customFfprobePath);

  const primaryGpu = gpus[0]?.name || 'CPU Software';
  const decodeDevice =
    ffmpeg.verifiedHwaccel !== 'none'
      ? `${primaryGpu} (${ffmpeg.verifiedHwaccel.toUpperCase()})`
      : `CPU (${cpu.threads}T)`;

  const ocrDeviceMap: Record<OcrBackendType, string> = {
    'openvino-npu': `OpenVINO NPU (${npu.deviceName})`,
    'openvino-gpu': `OpenVINO GPU (${npu.openvinoDeviceNames['GPU'] || primaryGpu})`,
    'openvino-cpu': `OpenVINO CPU (${cpu.model})`,
    'ort-dml': `ONNX Runtime DirectML (${primaryGpu})`,
    'ort-cpu': `ONNX Runtime CPU`,
    none: 'Visual Fallback (CPU)',
  };

  const ocrDevice = ocrDeviceMap[npu.recommendedOcrBackend];
  const metricsDevice = ffmpeg.hasLibvmafCuda
    ? `CUDA libvmaf_cuda (${primaryGpu})`
    : `CPU ${cpu.threads}T (${cpu.recommendedWorkers}x Chunked libvmaf) + ${ffmpeg.verifiedHwaccel !== 'none' ? ffmpeg.verifiedHwaccel.toUpperCase() + ' Decode' : 'SW Decode'}`;

  const profile: HardwareProfile = {
    detectedAt: new Date().toISOString(),
    cpu,
    gpus,
    ffmpeg,
    npu,
    strategy: {
      decodeDevice,
      ocrDevice,
      metricsDevice,
      summaryText: `Decode: ${decodeDevice} | OCR: ${ocrDevice} | Metrics: ${metricsDevice}`,
    },
  };

  cachedProfile = profile;
  cachedKey = key;
  return profile;
}
