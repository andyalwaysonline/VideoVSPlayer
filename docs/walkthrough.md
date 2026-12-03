# VideoVSPlayer 开发完成与全阶段验证报告

已完成安防监控视频压缩画质评测桌面端软件 **VideoVSPlayer** 全部 6 个阶段的开发、真实硬件异构加速验证、仿真安防测试视频全链路测试及 Windows x64 离线打包交付。

---

## 一、核心交付架构与模块清单

| 阶段 | 核心模块 | 主要文件 |
| :--- | :--- | :--- |
| **阶段 1：工程脚手架与异构硬件探测** | Electron + React + TS + Tailwind 工程、离线依赖下载脚本、CPU/GPU/NPU 实时探测 | [package.json](../package.json)、[setup-deps.mjs](../scripts/setup-deps.mjs)、[types.ts](../src/shared/types.ts)、[hardware.ts](../src/main/services/hardware.ts) |
| **阶段 2：媒体解析与三阶段自动帧对齐** | FFprobe 深度解析（VFR/丢帧/色彩范围）、Intel NPU PP-OCRv4 OSD 识别、纯视觉 pHash 降级、ZNCC/SSIM 帧精对齐、中途丢帧单调 DP 1:1 配对、等帧视频导出 | [ffprobe.ts](../src/main/services/ffprobe.ts)、[npuOcr.ts](../src/main/services/npuOcr.ts)、[alignment.ts](../src/main/services/alignment.ts)、[clipExporter.ts](../src/main/services/clipExporter.ts) |
| **阶段 3：异构指标计算引擎与本地持久化** | 官方 `libvmaf` 单通道同步 PSNR/SSIM/VMAF、D3D11VA/GPU 硬解 + 带保护边界分段并行、无损精确帧 LRU 服务、本地项目/设置持久化 | [metrics.ts](../src/main/services/metrics.ts)、[frameServer.ts](../src/main/services/frameServer.ts)、[storage.ts](../src/main/services/storage.ts) |
| **阶段 4：WebGL2 同步播放器与交互式曲线** | WebGL2 双纹理对比渲染（卷帘分屏、左右并排同步十字准星、同步缩放平移、灰度残差与 Turbo 热力图、实时 HUD）、ECharts 逐帧曲线与最差帧 Top-5 联动、OSD ROI 框选与 ±1/±5 微调 | [shaders.ts](../src/renderer/src/components/ComparisonPlayer/shaders.ts)、[WebGLCanvas.tsx](../src/renderer/src/components/ComparisonPlayer/WebGLCanvas.tsx)、[FrameCurveChart.tsx](../src/renderer/src/components/MetricChart/FrameCurveChart.tsx)、[AlignmentStudio.tsx](../src/renderer/src/components/AlignmentPanel/AlignmentStudio.tsx)、[HardwareBar.tsx](../src/renderer/src/components/HardwareBadge/HardwareBar.tsx) |
| **阶段 5：批量评测队列与品牌化报告导出** | 多组视频队列批处理调度与汇总表、品牌定制（公司名/Logo/客户/项目/硬件与模型溯源）、嵌入式 SVG 曲线与中位/最差帧及 6x 热力图对比的独立 HTML / A4 PDF 报告 | [batchQueue.ts](../src/main/services/batchQueue.ts)、[reportGenerator.ts](../src/main/services/reportGenerator.ts)、[BatchView.tsx](../src/renderer/src/components/BatchQueue/BatchView.tsx)、[ReportDialog.tsx](../src/renderer/src/components/Report/ReportDialog.tsx) |
| **阶段 6：双语、历史、设置与离线打包** | 简中/英文一键切换、历史项目管理与缓存清理、系统加速与自定义 FFmpeg 设置、全量 Electron IPC 路由与 Windows x64 离线打包 | [zh-CN.ts](../src/renderer/src/i18n/zh-CN.ts)、[en-US.ts](../src/renderer/src/i18n/en-US.ts)、[HistoryView.tsx](../src/renderer/src/components/History/HistoryView.tsx)、[SettingsModal.tsx](../src/renderer/src/components/Settings/SettingsModal.tsx)、[index.ts](../src/main/index.ts)、[electron-builder.yml](../electron-builder.yml) |

---

## 二、仿真安防测试视频与自动化验证实测结果

在 [generateTestVideos.ts](../tests/helpers/generateTestVideos.ts) 中构建了高度仿真的室外园区监控场景（含建筑物窗格、车道线、斑马线、传感器微粒噪点、多辆不同车速带车牌车辆及行人轨迹、动态秒级时间戳 OSD 与通道水印），生成了 **1080p H.264 压缩**、**720p H.265 无 OSD 负偏移** 及 **中途丢 2 帧** 三类实战测试视频。

### 1. 全量自动化测试（`npm run test` — 4 套件 / 11 用例全绿通过）

测试平台：`Intel Core Ultra 5 338H (12C/12T)` + `Intel Arc B370 GPU` + `Intel AI Boost NPU`（Windows x64）。

| 测试套件 | 验证项 | 实测结果 |
| :--- | :--- | :--- |
| [hardware.test.ts](../tests/hardware.test.ts) | 本机 CPU / GPU / NPU 与离线工具链探测 | 准确识别 `Intel Core Ultra 5 338H`（12 核）、`Intel Arc B370 GPU`（QSV 硬解 1 帧冒烟通过）、`Intel AI Boost NPU`（OpenVINO 设备可见并优先调度 `openvino-npu`）；内置 FFmpeg 含 `libvmaf` 及全套 PP-OCRv4 ONNX 模型 |
| [alignment.test.ts](../tests/alignment.test.ts) | 场景 A（1080p OSD +45 帧） | 命中 **Intel NPU PP-OCRv4**（`top-left`），精对齐 `refStart=45, distStart=0, count=300`（**0 帧误差**，相似度 `0.9741 / 0.9970`）；导出等帧双视频严格均为 `300` 帧 |
| [alignment.test.ts](../tests/alignment.test.ts) | 场景 B（720p 无 OSD H.265 -30 帧） | 自动降级 `visual-phash`，精对齐 `refStart=0, distStart=30, count=200`（**0 帧误差**，相似度 `0.9844`） |
| [alignment.test.ts](../tests/alignment.test.ts) | 场景 C（720p OSD +20 帧 + 中途丢 2 帧） | 准确识别漂移并通过单调 DP 精确剔除第 **`[100, 160]`** 帧孤立帧，产出严格 `198` 对 1:1 帧（平均相似度 `0.9965`）；导出等帧双视频严格均为 `198` 帧 |
| [metrics.test.ts](../tests/metrics.test.ts) | 1080p 300 帧官方单进程 vs 4 进程分段并行 + D3D11VA 硬解 | PSNR `32.503 dB`、SSIM `0.98296`、VMAF `93.225`（调和均值 `93.222`，最低 `91.462`）；**300 帧逐帧最大误差严格为 `0.000`（PSNR / SSIM / VMAF 全 0 误差）** |
| [metrics.test.ts](../tests/metrics.test.ts) | 抽帧预览模式（`n_subsample=3`）与丢帧重同步打分 | `subsample=3` 精确返回 `100` 帧；场景 C 重同步 `198` 帧平均 VMAF `93.986`（最低 `92.653`），证明丢帧后全程保持严格 1:1 帧锁步 |
| [batch_report.test.ts](../tests/batch_report.test.ts) | 批量 2 组队列评测 + 品牌独立 HTML 报告 | 2 组全部完成并入库；生成的单组/批量 HTML 报告包含品牌信息、矢量 SVG 曲线与 Base64 中位/最差帧及 6x 热力图，零外链依赖 |

### 2. 真实 Electron 运行时、WebGL2 与 A4 PDF 导出验证
通过 [smoke-electron-pdf.mjs](../scripts/smoke-electron-pdf.mjs) 启动编译后的真实 Electron 渲染进程：
- React 渲染进程挂载与 `window.api` 暴露：`true`（零控制台错误）
- WebGL2 渲染上下文可用：`true`
- Electron `webContents.printToPDF()` A4 PDF 导出：成功生成 `713.2 KB` 合法 `%PDF-` 交付文档

### 3. TypeScript、生产构建与 Windows x64 离线打包验证
- `npm run typecheck`（Node + Web 双工程严格类型检查）：**0 错误**
- `npm run build`（`electron-vite build` 主进程 / 预加载 / 渲染进程）：**构建成功**
- `npm run package:dir`（`electron-builder --win --x64 --dir`）：成功输出离线目录 `release/win-unpacked/`，已逐项核验 `VideoVSPlayer.exe`、`resources/bin/ffmpeg.exe`、`resources/bin/ffprobe.exe`、`resources/models/*.onnx` 及 `app.asar.unpacked` 中的 `openvino-node`、`onnxruntime-node`、`sharp` 全部完整内置。
