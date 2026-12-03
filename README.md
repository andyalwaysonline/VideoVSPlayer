# VideoVSPlayer

面向安防监控视频压缩画质评测与客户演示的 **Windows 本地离线桌面端工具**。支持原始监控视频与压缩视频的 **自动起止帧对齐（含中途丢帧容错）**、**CPU / GPU / NPU 异构加速计算官方口径 PSNR / SSIM / VMAF**、**WebGL2 同步画质对比播放**、**批量队列评测** 以及 **品牌化 PDF / HTML 客户交付报告导出**。

> **Windows 离线成品下载**：前往 [Releases 页面](https://github.com/andyalwaysonline/VideoVSPlayer/releases/latest) 直接下载 `VideoVSPlayer-1.0.0-win-x64-setup.exe`（安装包）或 `VideoVSPlayer-1.0.0-win-x64-portable.exe`（绿色免安装单文件版），内置完整 FFmpeg（含 `libvmaf`）、PP-OCRv4 模型与 OpenVINO / DirectML 运行时，客户机双击即用，无需联网或安装 Python。

---

## 核心特性

### 1. 三阶段自动帧对齐引擎（支持中途丢帧 & VFR）
- **阶段 1 — OSD 时间戳 OCR 粗定位（NPU/GPU 加速）**：基于 `openvino-node`（优先调度 **Intel AI Boost NPU → GPU → CPU**，并支持 `onnxruntime-node` DirectML 回退）运行静态 Shape `PP-OCRv4` 自动扫描监控画面四角时间水印（兼容海康/大华/宇视常见格式及自定义 ROI 框选）。
- **无 OSD 自动降级**：若视频无时间戳水印，自动无缝降级为 **64-bit DCT pHash + 16×16 亮度特征** 滑窗互相关粗定位。
- **阶段 2 — 帧级精对齐**：在粗定位窗口内基于 `320×180` 灰度帧计算 **ZNCC + 分块 SSIM**，锁定 0 帧误差起止对齐帧。
- **阶段 3 — 中途丢帧 / VFR 动态配对**：检测片段中后段偏移漂移，通过 **单调动态规划（Monotonic DP）** 精确剔除孤立丢帧，构建严格 1:1 对齐帧表，并支持界面 `±1 / ±5` 帧微调与 **等帧对齐视频导出**（方便第三方交叉复核）。

### 2. 本地异构加速与官方指标公信口径
- **严格对齐 Netflix `libvmaf` 标准**：内置静态 `ffmpeg.exe / ffprobe.exe`（含 `libvmaf`），单通道同步输出 **PSNR、SSIM、VMAF**，自动根据分辨率选用 `vmaf_v0.6.1`（≤1080p）或 `vmaf_4k_v0.6.1`（4K），支持 `vmaf_v0.6.1neg`（防锐化作弊模型）以及全帧精确 / 快速抽帧预览模式。
- **GPU 硬解 + 分段并行零误差合并**：支持 `D3D11VA / QSV / CUDA` 硬件解码，多进程分段并行计算 `libvmaf` 时自动附加首尾保护帧边界，实测与单进程官方口径 **逐帧最大误差为 `0.000`**。
- **一致性自动校验**：自动检测色彩范围差异（`yuvj420p` vs `yuv420p`）与分辨率差异（按官方规范 Bicubic 缩放对齐）。

### 3. WebGL2 同步对比播放器与 ECharts 逐帧曲线
- **多模式 GPU 渲染**：卷帘分屏（可拖拽分割线）、左右并排（带联动十字准星）、灰度残差放大图、Turbo 伪彩色差异热力图（1x–20x 实时增益调节）。
- **像素级同步缩放平移 & HUD**：滚轮同步放大细节（车牌/人脸/暗部噪点）、拖拽平移、实时浮层显示帧号/VMAF/PSNR/SSIM/压缩比。
- **曲线双向联动**：ECharts 逐帧波动曲线实时游标同步，点击任意点或 **最差画质帧 Top-5** 列表直达无损精确帧；支持 `Space`、`←/→`、`Shift+←/→` 快捷键。

### 4. 批量评测队列与品牌化 PDF / HTML 报告
- 支持多组监控视频队列无人值守批处理、汇总横向对比表及一键载入播放器复查。
- 导出 **A4 PDF** 与 **独立单文件 HTML**（零外链、离线可打开），支持自定义公司名称/Logo/项目/客户/测试结论，自动嵌入矢量质量曲线、中位帧与最差帧的「原始 / 压缩 / 6x 残差热力图」三联对比图及硬件环境溯源信息。

---

## 技术栈

- **桌面与前端**：Electron + React + TypeScript + TailwindCSS + WebGL2 + ECharts 6 + Zustand
- **本地异构计算后端（纯 Node.js，零 Python / 零本地编译依赖）**：
  - 静态内置 `FFmpeg / FFprobe`（含 `libvmaf`、`qsv`、`d3d11va`、`cuda`）
  - `openvino-node`（Intel NPU / Arc GPU / CPU）
  - `onnxruntime-node`（DirectML / CPU）
  - `sharp`（高性能图像处理）

---

## 快速开始

### 环境要求
- Windows 10 / 11 (x64)
- Node.js >= 22（推荐 v24+）

### 1. 安装依赖与拉取离线资源
```powershell
npm install

# 若 npm 11 提示 allow-scripts，确保 native 运行时已就绪
node node_modules/electron/install.js
cd node_modules/openvino-node && npm run install_runtime && cd ../..

# 一键下载 BtbN Windows x64 FFmpeg (含 libvmaf) 与 PP-OCRv4 ONNX 模型至 resources/
npm run setup:deps
```

### 2. 开发运行与测试
```powershell
# 启动桌面端开发调试
npm run dev

# 类型检查
npm run typecheck

# 运行全量自动化测试（硬件探测 / 仿真监控对齐 / libvmaf 并行口径一致 / 批量与报告）
npm run test
```

### 3. Windows 离线打包
```powershell
# 生成免安装离线目录 (release/win-unpacked/VideoVSPlayer.exe)
npm run package:dir

# 生成 Windows NSIS 安装包 + Portable 绿色单文件版
npm run package:win
```

---

## 开发文档

- [系统架构与 6 阶段开发实施计划](docs/implementation_plan.md)
- [全阶段实测验收与硬件基准报告](docs/walkthrough.md)
