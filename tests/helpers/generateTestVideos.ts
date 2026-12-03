import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { resolveFfmpegPath } from '../../src/main/utils/paths';

export interface SurveillanceFixtures {
  dir: string;
  // Scenario A: 1080p realistic surveillance with OSD, +45 frame offset (+1.8s), H.264 compression
  osdRef1080p: string;
  osdDist1080p: string;
  osdExpectedRefStart: number; // 45
  osdExpectedDistStart: number; // 0
  osdExpectedAlignedFrames: number; // 300 (12s @ 25fps)

  // Scenario B: 720p realistic surveillance WITHOUT OSD, -30 frame offset (-1.2s), H.265 compression
  noOsdRef720p: string;
  noOsdDist720p: string;
  noOsdExpectedRefStart: number; // 0
  noOsdExpectedDistStart: number; // 30
  noOsdExpectedAlignedFrames: number; // 200 (8s @ 25fps)

  // Scenario C: 720p realistic surveillance WITH OSD + start offset (+20f) + 2 dropped frames mid-clip
  dropRef720p: string;
  dropDist720p: string;
  dropExpectedRefStart: number; // 20
  dropExpectedDistStart: number; // 0
  dropExpectedDroppedRefIndices: number[]; // relative to aligned start: [80, 140]
  dropExpectedAlignedFrames: number; // 198 (200 - 2 dropped)
}

function escapeFfmpegPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:');
}

async function createSceneAssets(assetsDir: string, width: number, height: number): Promise<{
  bgPath: string;
  car1Path: string;
  car2Path: string;
  vanPath: string;
  pedPath: string;
}> {
  fs.mkdirSync(assetsDir, { recursive: true });
  const bgPath = path.join(assetsDir, `bg_${width}x${height}.png`);
  const car1Path = path.join(assetsDir, `car1_${width}.png`);
  const car2Path = path.join(assetsDir, `car2_${width}.png`);
  const vanPath = path.join(assetsDir, `van_${width}.png`);
  const pedPath = path.join(assetsDir, `ped_${width}.png`);

  if (fs.existsSync(bgPath) && fs.existsSync(car1Path)) {
    return { bgPath, car1Path, car2Path, vanPath, pedPath };
  }

  const sx = width / 1920;
  const sy = height / 1080;

  // Realistic outdoor security camera view: perimeter building, gate, road, parking lines, trees, signage
  const windowRects: string[] = [];
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 14; col++) {
      const wx = 80 + col * 125;
      const wy = 95 + row * 48;
      const lit = (row * 7 + col * 3) % 5 === 0 ? '#d8e6f2' : '#2c3d52';
      windowRects.push(
        `<rect x="${wx}" y="${wy}" width="84" height="30" rx="2" fill="${lit}" stroke="#1c2736" stroke-width="2"/>`
      );
      windowRects.push(
        `<line x1="${wx + 42}" y1="${wy}" x2="${wx + 42}" y2="${wy + 30}" stroke="#1b2635" stroke-width="1.5"/>`
      );
    }
  }

  const parkingLines: string[] = [];
  for (let i = 0; i < 8; i++) {
    const px = 120 + i * 225;
    parkingLines.push(
      `<line x1="${px}" y1="810" x2="${px - 50}" y2="1075" stroke="#d9dde3" stroke-width="6" opacity="0.82"/>`
    );
  }

  const laneDashes: string[] = [];
  for (let i = 0; i < 12; i++) {
    laneDashes.push(
      `<rect x="${40 + i * 165}" y="618" width="95" height="10" fill="#e6c453" opacity="0.88"/>`
    );
  }

  const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 1920 1080">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#3a4c63"/>
        <stop offset="100%" stop-color="#697d94"/>
      </linearGradient>
      <linearGradient id="road" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#3a3f46"/>
        <stop offset="55%" stop-color="#2e333a"/>
        <stop offset="100%" stop-color="#252a30"/>
      </linearGradient>
      <linearGradient id="bldg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#535d6b"/>
        <stop offset="100%" stop-color="#3d4652"/>
      </linearGradient>
    </defs>
    <!-- Overcast daytime sky -->
    <rect x="0" y="0" width="1920" height="360" fill="url(#sky)"/>
    <!-- Industrial / office building complex -->
    <rect x="40" y="65" width="1840" height="310" fill="url(#bldg)" stroke="#2a313b" stroke-width="4"/>
    ${windowRects.join('\n')}
    <!-- Ground floor portico & signage -->
    <rect x="740" y="315" width="440" height="60" fill="#1e293b" stroke="#94a3b8" stroke-width="2"/>
    <text x="960" y="353" fill="#e2e8f0" font-family="Consolas, monospace" font-size="28" font-weight="bold" text-anchor="middle">SECURITY GATE A-01 / LOGISTICS</text>
    <!-- Sidewalk & curb -->
    <rect x="0" y="375" width="1920" height="90" fill="#777e87"/>
    <rect x="0" y="458" width="1920" height="14" fill="#a2a9b2"/>
    <!-- Landscaping bushes / trees -->
    <circle cx="140" cy="410" r="38" fill="#2d4f38"/>
    <circle cx="178" cy="416" r="30" fill="#376144"/>
    <circle cx="520" cy="408" r="36" fill="#2b4a35"/>
    <circle cx="1420" cy="406" r="40" fill="#2e523a"/>
    <circle cx="1760" cy="412" r="38" fill="#32583e"/>
    <!-- Two-lane asphalt road -->
    <rect x="0" y="472" width="1920" height="338" fill="url(#road)"/>
    <line x1="0" y1="485" x2="1920" y2="485" stroke="#cfd6de" stroke-width="5"/>
    <line x1="0" y1="798" x2="1920" y2="798" stroke="#cfd6de" stroke-width="6"/>
    ${laneDashes.join('\n')}
    <!-- Crosswalk stripes -->
    <g opacity="0.82">
      <rect x="920" y="498" width="110" height="22" fill="#e2e8f0"/>
      <rect x="920" y="538" width="110" height="22" fill="#e2e8f0"/>
      <rect x="920" y="578" width="110" height="22" fill="#e2e8f0"/>
      <rect x="920" y="648" width="110" height="22" fill="#e2e8f0"/>
      <rect x="920" y="688" width="110" height="22" fill="#e2e8f0"/>
      <rect x="920" y="728" width="110" height="22" fill="#e2e8f0"/>
      <rect x="920" y="764" width="110" height="20" fill="#e2e8f0"/>
    </g>
    <!-- Foreground parking zone -->
    <rect x="0" y="810" width="1920" height="270" fill="#2b3036"/>
    ${parkingLines.join('\n')}
    <!-- Fine asphalt aggregate markings -->
    <rect x="1480" y="860" width="170" height="75" rx="4" fill="none" stroke="#eab308" stroke-width="4" opacity="0.7"/>
    <text x="1565" y="908" fill="#eab308" font-family="Consolas, monospace" font-size="30" font-weight="bold" text-anchor="middle" opacity="0.75">P-07</text>
  </svg>`;

  // Render SVG and inject subtle deterministic asphalt/concrete micro-texture so encoders work realistically
  const { data: rawBg, info } = await sharp(Buffer.from(bgSvg))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Deterministic PRNG for realistic fine micro-grain texture on pavement/buildings
  let seed = 133742;
  for (let i = 0; i < rawBg.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const grain = ((seed >>> 24) & 0x1f) - 16; // -16..+15
    rawBg[i] = Math.max(0, Math.min(255, rawBg[i] + grain));
    rawBg[i + 1] = Math.max(0, Math.min(255, rawBg[i + 1] + grain));
    rawBg[i + 2] = Math.max(0, Math.min(255, rawBg[i + 2] + grain));
  }

  await sharp(rawBg, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png()
    .toFile(bgPath);

  // Sedan 1 (moving right, crisp license plate & highlights)
  const car1W = Math.round(240 * sx);
  const car1H = Math.round(110 * sy);
  const car1Svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${car1W}" height="${car1H}" viewBox="0 0 240 110">
    <ellipse cx="120" cy="96" rx="108" ry="12" fill="rgba(0,0,0,0.45)"/>
    <path d="M18 76 L26 48 L68 22 L154 22 L198 46 L224 54 L228 80 L18 82 Z" fill="#cbd5e1" stroke="#334155" stroke-width="3"/>
    <path d="M72 28 L148 28 L182 47 L46 47 Z" fill="#1e293b"/>
    <line x1="112" y1="28" x2="112" y2="47" stroke="#94a3b8" stroke-width="3"/>
    <rect x="208" y="56" width="16" height="10" rx="2" fill="#fef08a"/>
    <rect x="20" y="56" width="12" height="12" rx="2" fill="#ef4444"/>
    <rect x="92" y="60" width="58" height="16" rx="2" fill="#1d4ed8" stroke="#ffffff" stroke-width="1.5"/>
    <text x="121" y="72" fill="#ffffff" font-family="Consolas" font-size="11" font-weight="bold" text-anchor="middle">A88291</text>
    <circle cx="62" cy="82" r="18" fill="#0f172a" stroke="#64748b" stroke-width="4"/>
    <circle cx="182" cy="82" r="18" fill="#0f172a" stroke="#64748b" stroke-width="4"/>
  </svg>`;
  await sharp(Buffer.from(car1Svg)).png().toFile(car1Path);

  // Dark SUV (moving left)
  const car2W = Math.round(260 * sx);
  const car2H = Math.round(120 * sy);
  const car2Svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${car2W}" height="${car2H}" viewBox="0 0 260 120">
    <ellipse cx="130" cy="105" rx="116" ry="12" fill="rgba(0,0,0,0.48)"/>
    <path d="M16 86 L20 52 L54 44 L86 20 L218 20 L242 46 L246 86 Z" fill="#1e3a5f" stroke="#0f172a" stroke-width="3"/>
    <path d="M90 27 L210 27 L226 48 L66 48 Z" fill="#0f172a"/>
    <rect x="18" y="58" width="16" height="12" rx="2" fill="#fef9c3"/>
    <rect x="232" y="56" width="12" height="16" rx="2" fill="#dc2626"/>
    <rect x="108" y="64" width="60" height="16" rx="2" fill="#15803d" stroke="#ffffff" stroke-width="1.5"/>
    <text x="138" y="76" fill="#ffffff" font-family="Consolas" font-size="11" font-weight="bold" text-anchor="middle">EV9042</text>
    <circle cx="68" cy="90" r="20" fill="#0f172a" stroke="#94a3b8" stroke-width="4"/>
    <circle cx="196" cy="90" r="20" fill="#0f172a" stroke="#94a3b8" stroke-width="4"/>
  </svg>`;
  await sharp(Buffer.from(car2Svg)).png().toFile(car2Path);

  // Delivery Van (high-contrast lettering to stress video encoder detail)
  const vanW = Math.round(310 * sx);
  const vanH = Math.round(145 * sy);
  const vanSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${vanW}" height="${vanH}" viewBox="0 0 310 145">
    <ellipse cx="155" cy="128" rx="140" ry="13" fill="rgba(0,0,0,0.45)"/>
    <rect x="16" y="22" width="210" height="88" rx="6" fill="#f1f5f9" stroke="#475569" stroke-width="3"/>
    <path d="M226 36 L274 44 L294 74 L294 110 L226 110 Z" fill="#e2e8f0" stroke="#475569" stroke-width="3"/>
    <path d="M236 44 L268 50 L282 72 L236 72 Z" fill="#1e293b"/>
    <text x="120" y="62" fill="#0f172a" font-family="Consolas" font-size="22" font-weight="bold" text-anchor="middle">EXPRESS 24H</text>
    <text x="120" y="88" fill="#dc2626" font-family="Consolas" font-size="16" font-weight="bold" text-anchor="middle">LOGISTICS #409</text>
    <circle cx="72" cy="112" r="21" fill="#0f172a" stroke="#64748b" stroke-width="4"/>
    <circle cx="250" cy="112" r="21" fill="#0f172a" stroke="#64748b" stroke-width="4"/>
  </svg>`;
  await sharp(Buffer.from(vanSvg)).png().toFile(vanPath);

  // Pedestrian crossing crosswalk
  const pedW = Math.round(48 * sx);
  const pedH = Math.round(108 * sy);
  const pedSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pedW}" height="${pedH}" viewBox="0 0 48 108">
    <ellipse cx="24" cy="100" rx="14" ry="5" fill="rgba(0,0,0,0.4)"/>
    <circle cx="24" cy="16" r="10" fill="#e2b89b"/>
    <rect x="12" y="28" width="24" height="36" rx="6" fill="#ea580c"/>
    <rect x="14" y="64" width="8" height="34" rx="3" fill="#1e293b"/>
    <rect x="26" y="64" width="8" height="34" rx="3" fill="#1e293b"/>
  </svg>`;
  await sharp(Buffer.from(pedSvg)).png().toFile(pedPath);

  return { bgPath, car1Path, car2Path, vanPath, pedPath };
}

function generateMasterVideo(options: {
  ffmpegPath: string;
  assets: { bgPath: string; car1Path: string; car2Path: string; vanPath: string; pedPath: string };
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  withOsd: boolean;
  baseEpochSec?: number;
}) {
  const { ffmpegPath, assets, outputPath, width, height, fps, durationSec, withOsd } = options;
  if (fs.existsSync(outputPath)) return;

  const sx = width / 1920;
  const sy = height / 1080;
  const fontPath = escapeFfmpegPath('C:\\Windows\\Fonts\\consola.ttf');
  const baseEpoch = options.baseEpochSec ?? 1796221800; // 2026-12-02 14:30:00 UTC

  // Complex filtergraph: moving vehicles with varying speeds + pedestrian + temporal camera grain + optional authentic OSD
  const car1Y = Math.round(635 * sy);
  const car2Y = Math.round(500 * sy);
  const vanY = Math.round(680 * sy);
  const pedX = Math.round(950 * sx);
  const speed1 = (240 * sx).toFixed(2);
  const speed2 = (290 * sx).toFixed(2);
  const speedVan = (165 * sx).toFixed(2);
  const wPlus = Math.round(width + 360 * sx);

  const filterParts = [
    `[0:v]scale=${width}:${height},fps=${fps}[bg]`,
    // Car 1 moving left -> right
    `[bg][1:v]overlay=x='mod(t*${speed1}+${Math.round(100 * sx)},${wPlus})-${Math.round(280 * sx)}':y=${car1Y}[v1]`,
    // Car 2 moving right -> left
    `[v1][2:v]overlay=x='${width}-mod(t*${speed2}+${Math.round(350 * sx)},${wPlus})+${Math.round(40 * sx)}':y=${car2Y}[v2]`,
    // Van moving slower left -> right in lower lane
    `[v2][3:v]overlay=x='mod(t*${speedVan}+${Math.round(900 * sx)},${wPlus})-${Math.round(320 * sx)}':y=${vanY}[v3]`,
    // Pedestrian walking up & down near crosswalk
    `[v3][4:v]overlay=x='${pedX}+sin(t*1.1)*${Math.round(35 * sx)}':y='${Math.round(390 * sy)}+mod(t*${(42 * sy).toFixed(2)},${Math.round(380 * sy)})'[v4]`,
    // Realistic IPC sensor noise (moderate temporal grain + brief high-noise motion burst around t=5..6s to create realistic VMAF dip)
    `[v4]noise=alls=7:allf=t+u:all_seed=42,eq=brightness='0.015*sin(t*0.7)'[v5]`,
  ];

  let lastLabel = '[v5]';
  if (withOsd) {
    const fontSize = Math.round(40 * sy);
    const boxPad = Math.round(8 * sy);
    const osdX = Math.round(36 * sx);
    const osdY = Math.round(28 * sy);
    const chanY = Math.round(height - 62 * sy);
    const chanX = Math.round(width - 420 * sx);
    filterParts.push(
      `[v5]drawtext=fontfile='${fontPath}':text='%{pts\\:gmtime\\:${baseEpoch}\\:%Y-%m-%d %H\\\\\\:%M\\\\\\:%S}':x=${osdX}:y=${osdY}:fontsize=${fontSize}:fontcolor=white:borderw=2:bordercolor=black:box=1:boxcolor=black@0.65:boxborderw=${boxPad}[v6]`,
      `[v6]drawtext=fontfile='${fontPath}':text='CAM-01 MAIN GATE ${height}P':x=${chanX}:y=${chanY}:fontsize=${Math.round(28 * sy)}:fontcolor=white@0.92:borderw=2:bordercolor=black:box=1:boxcolor=black@0.55:boxborderw=${Math.round(6 * sy)}[vout]`
    );
    lastLabel = '[vout]';
  }

  execFileSync(
    ffmpegPath,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-loop',
      '1',
      '-t',
      String(durationSec),
      '-i',
      assets.bgPath,
      '-loop',
      '1',
      '-t',
      String(durationSec),
      '-i',
      assets.car1Path,
      '-loop',
      '1',
      '-t',
      String(durationSec),
      '-i',
      assets.car2Path,
      '-loop',
      '1',
      '-t',
      String(durationSec),
      '-i',
      assets.vanPath,
      '-loop',
      '1',
      '-t',
      String(durationSec),
      '-i',
      assets.pedPath,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      lastLabel,
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '12',
      '-pix_fmt',
      'yuv420p',
      '-color_range',
      'tv',
      '-r',
      String(fps),
      '-frames:v',
      String(Math.round(durationSec * fps)),
      outputPath,
    ],
    { stdio: 'inherit', timeout: 120000 }
  );
}

export async function ensureSurveillanceFixtures(
  baseDir = path.resolve(process.cwd(), 'tests', 'fixtures')
): Promise<SurveillanceFixtures> {
  fs.mkdirSync(baseDir, { recursive: true });
  const ffmpegPath = resolveFfmpegPath();
  const assets1080 = await createSceneAssets(path.join(baseDir, '_assets'), 1920, 1080);
  const assets720 = await createSceneAssets(path.join(baseDir, '_assets'), 1280, 720);

  // --- Scenario A: 1080p realistic surveillance WITH OSD, +45f offset ---
  const masterOsd1080 = path.join(baseDir, 'master_osd_1080p.mp4');
  const osdRef1080p = path.join(baseDir, 'scenarioA_osd_ref_1080p.mp4');
  const osdDist1080p = path.join(baseDir, 'scenarioA_osd_dist_1080p.mp4');

  // Master is 15.0s (375 frames @ 25fps)
  generateMasterVideo({
    ffmpegPath,
    assets: assets1080,
    outputPath: masterOsd1080,
    width: 1920,
    height: 1080,
    fps: 25,
    durationSec: 15,
    withOsd: true,
    baseEpochSec: 1796221800, // 2026-12-02 14:30:00
  });

  // Ref: frames [0..345) (345 frames = 13.8s), high bitrate raw camera stream (~10 Mbps, CRF 14)
  if (!fs.existsSync(osdRef1080p)) {
    execFileSync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        masterOsd1080,
        '-vf',
        'trim=start_frame=0:end_frame=345,setpts=PTS-STARTPTS',
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '14',
        '-pix_fmt',
        'yuv420p',
        '-r',
        '25',
        osdRef1080p,
      ],
      { stdio: 'inherit', timeout: 120000 }
    );
  }

  // Dist: frames [45..375) (330 frames = 13.2s, starts +45f after ref, ends +30f after ref -> overlap is 300 frames: ref[45..345) <-> dist[0..300))
  // Realistic surveillance compression: CRF 30 (~70-85% smaller), yielding realistic PSNR ~34-40 dB, SSIM ~0.93-0.98, VMAF ~75-92
  if (!fs.existsSync(osdDist1080p)) {
    execFileSync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        masterOsd1080,
        '-vf',
        'trim=start_frame=45:end_frame=375,setpts=PTS-STARTPTS',
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        '30',
        '-pix_fmt',
        'yuv420p',
        '-r',
        '25',
        osdDist1080p,
      ],
      { stdio: 'inherit', timeout: 120000 }
    );
  }

  // --- Scenario B: 720p realistic surveillance WITHOUT OSD, -30f offset ---
  const masterNoOsd720 = path.join(baseDir, 'master_no_osd_720p.mp4');
  const noOsdRef720p = path.join(baseDir, 'scenarioB_no_osd_ref_720p.mp4');
  const noOsdDist720p = path.join(baseDir, 'scenarioB_no_osd_dist_720p.mp4');

  // Master is 10.0s (250 frames @ 25fps)
  generateMasterVideo({
    ffmpegPath,
    assets: assets720,
    outputPath: masterNoOsd720,
    width: 1280,
    height: 720,
    fps: 25,
    durationSec: 10,
    withOsd: false,
  });

  // Ref: frames [30..230) (200 frames)
  if (!fs.existsSync(noOsdRef720p)) {
    execFileSync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        masterNoOsd720,
        '-vf',
        'trim=start_frame=30:end_frame=230,setpts=PTS-STARTPTS',
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '14',
        '-pix_fmt',
        'yuv420p',
        '-r',
        '25',
        noOsdRef720p,
      ],
      { stdio: 'inherit', timeout: 120000 }
    );
  }

  // Dist: frames [0..230) (230 frames, starts 30 frames BEFORE ref -> overlap is ref[0..200) <-> dist[30..230))
  // Compressed with H.265 (libx265 CRF 28) — realistic modern IPC HEVC compression!
  if (!fs.existsSync(noOsdDist720p)) {
    execFileSync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        masterNoOsd720,
        '-vf',
        'trim=start_frame=0:end_frame=230,setpts=PTS-STARTPTS',
        '-c:v',
        'libx265',
        '-preset',
        'fast',
        '-crf',
        '28',
        '-tag:v',
        'hvc1',
        '-pix_fmt',
        'yuv420p',
        '-r',
        '25',
        noOsdDist720p,
      ],
      { stdio: 'inherit', timeout: 120000 }
    );
  }

  // --- Scenario C: 720p WITH OSD + start offset (+20f) + 2 dropped frames mid-clip ---
  const masterDrop720 = path.join(baseDir, 'master_drop_720p.mp4');
  const dropRef720p = path.join(baseDir, 'scenarioC_drop_ref_720p.mp4');
  const dropDist720p = path.join(baseDir, 'scenarioC_drop_dist_720p.mp4');

  // Master 9.6s = 240 frames
  generateMasterVideo({
    ffmpegPath,
    assets: assets720,
    outputPath: masterDrop720,
    width: 1280,
    height: 720,
    fps: 25,
    durationSec: 9.6,
    withOsd: true,
    baseEpochSec: 1796225400, // 2026-12-02 15:30:00
  });

  // Ref: frames [0..220) (220 frames)
  if (!fs.existsSync(dropRef720p)) {
    execFileSync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        masterDrop720,
        '-vf',
        'trim=start_frame=0:end_frame=220,setpts=PTS-STARTPTS',
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '14',
        '-pix_fmt',
        'yuv420p',
        '-r',
        '25',
        dropRef720p,
      ],
      { stdio: 'inherit', timeout: 120000 }
    );
  }

  // Dist: starts at master frame 20, goes to 220 (200 frames), but DROPS master frames 100 and 160
  // (which correspond to aligned relative indices 80 and 140), leaving 198 frames with constant-index shift!
  if (!fs.existsSync(dropDist720p)) {
    execFileSync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        masterDrop720,
        '-vf',
        "select='gte(n,20)*lt(n,220)*not(eq(n,100))*not(eq(n,160))',setpts=N/(25*TB)",
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '28',
        '-pix_fmt',
        'yuv420p',
        '-fps_mode',
        'passthrough',
        dropDist720p,
      ],
      { stdio: 'inherit', timeout: 120000 }
    );
  }

  return {
    dir: baseDir,
    osdRef1080p,
    osdDist1080p,
    osdExpectedRefStart: 45,
    osdExpectedDistStart: 0,
    osdExpectedAlignedFrames: 300,
    noOsdRef720p,
    noOsdDist720p,
    noOsdExpectedRefStart: 0,
    noOsdExpectedDistStart: 30,
    noOsdExpectedAlignedFrames: 200,
    dropRef720p,
    dropDist720p,
    dropExpectedRefStart: 20,
    dropExpectedDistStart: 0,
    dropExpectedDroppedRefIndices: [80, 140],
    dropExpectedAlignedFrames: 198,
  };
}
