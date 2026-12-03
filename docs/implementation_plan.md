# VideoVSPlayer 开发实施计划

## 目标描述

开发一款面向安防行业监控视频压缩质量评测与客户演示的 Windows 本地离线桌面端软件 **VideoVSPlayer**。
核心解决四大业务痛点：
1. **自动精确对齐**：针对安防监控原始视频与压缩视频起止录制时间不同、存在 OSD 时间水印、轻微丢帧或可变帧率（VFR）的问题，实现“OSD 时间戳 OCR 粗定位（无 OSD 自动降级视觉指纹）→ 视觉相似度帧级精对齐 → 中途丢帧动态配对容错 → 界面微调与等帧视频导出”的完整流水线。
2. **本地异构加速（CPU + GPU + NPU）**：在保持 **官方 `libvmaf` / `FFmpeg` 指标公信口径** 的前提下，充分利用本地 PC 的 GPU 硬解（`QSV / D3D11VA / NVDEC`）、多进程分段并行单通道 `libvmaf`（同步输出 PSNR / SSIM / VMAF）、以及 **NPU（OpenVINO Intel NPU / ONNX Runtime DirectML）** 加速 OSD OCR 与智能帧特征提取。
3. **专业同步画质对比播放**：基于 WebGL2 实现卷帘分屏、左右并排、局部同步缩放平移、差异残差热力图、实时 HUD 叠加，并与 ECharts 逐帧质量曲线双向联动（点击最低分波谷直达精确帧、单帧步进）。
4. **客户交付级报告与批量评测**：支持多组视频批量队列评测，一键生成可自定义品牌（公司名/Logo/项目与硬件信息）的 PDF / HTML 评测报告，并可导出裁剪对齐后的等帧视频供客户交叉复核。

---

## 需要确认的关键决策（User Review Required）

> [!IMPORTANT]
> **技术栈与免编译约束（基于本机环境检测）**
> 本机配置为 **Intel Core Ultra 5 338H（12 核）+ Intel Arc B370 GPU + Intel NPU**，已安装 `Node v24.18.1`，未安装 MSVC（`cl.exe`）及 Python。
> 因此方案全程采用 **纯预编译 Windows x64 生态**（`Electron + React + TypeScript + openvino-node + onnxruntime-node + sharp` + 内置静态 `FFmpeg/FFprobe`），持久化层采用 **本地结构化文件库（JSON 索引 + 项目级压缩指标数据）** 替代需要 `node-gyp` 编译的 `better-sqlite3`，确保开发与打包零编译报错、客户机 100% 离线免环境双击运行。

> [!NOTE]
> **关于 `libvmaf` 与 CPU / GPU / NPU 加速的实际边界**
> 1. **NPU（Intel AI Boost / DirectML）**：通过 `openvino-node`（官方支持 Windows `NPU` 插件，需固定静态输入 Shape）运行轻量级 PP-OCRv4（OSD 识别）与视觉特征模型，自动按 `NPU → GPU → CPU` 降级。
> 2. **标准 FFmpeg Windows 预编译包（BtbN GPL Build）**：原生支持 `libvmaf`（含内置 `vmaf_v0.6.1` / `vmaf_4k_v0.6.1` / `vmaf_v0.6.1neg` 模型及单通道 `feature=name=psnr|name=float_ssim`）、`qsv`、`d3d11va`、`cuda/nvdec` 硬解，但不包含需 Linux 交叉编译的 `libvmaf_cuda`。
> 3. **性能提速策略**：默认采用 **GPU 硬解 + 单通道同步算 PSNR/SSIM/VMAF + 多进程分段并行（带首尾 1 帧保护边界以保证 VMAF 运动特征与单进程完全一致）**；同时代码层预留 `libvmaf_cuda` 自动探测入口，若用户在设置中指定了 CUDA 版 FFmpeg 且检测到 NVIDIA 显卡，将自动启用零拷贝 CUDA 路径。

> [!WARNING]
> **首次开发环境初始化需联网下载本地离线资源包**
> 计划批准后，初始化脚本将自动下载：
> - npm 依赖（Electron、React、Vite、ECharts、`openvino-node`、`onnxruntime-node`、`sharp` 等）
> - Windows x64 静态 `ffmpeg.exe` / `ffprobe.exe`（BtbN GPL Build，含 `libvmaf`，约 100MB）放入 `resources/bin/`
> - 静态输入 Shape 的轻量级 PP-OCRv4 检测/识别 ONNX 模型（约 12MB）放入 `resources/models/`
>
> 打包后的成品软件不再需要任何网络连接。

---

## 系统架构设计

```mermaid
flowchart TD
    subgraph Renderer["Electron 渲染进程 (React + TypeScript + TailwindCSS)"]
        UI_Work["工作台 / 批量评测队列 / 历史项目"]
        UI_Player["WebGL2 同步对比播放器<br/>(卷帘/并排/残差热力图/同步缩放/HUD)"]
        UI_Chart["ECharts 逐帧指标曲线<br/>(波谷定位/单帧步进/起止微调)"]
        UI_Report["报告预览与品牌配置 / PDF导出"]
    end

    subgraph Main["Electron 主进程 (Node.js 本地计算后端)"]
        IPC["Typed IPC Router + 任务进度事件流"]
        HW["异构硬件探测器<br/>(CPU / GPU:QSV,D3D11VA,CUDA / NPU:OpenVINO,DML)"]
        Align["三阶段自动帧对齐引擎<br/>1. NPU/GPU OSD OCR 粗定位 (降级 pHash)<br/>2. ZNCC/SSIM 帧级精对齐<br/>3. 中途丢帧动态配对 (1:1 FrameMap)"]
        Metric["异构指标计算引擎<br/>GPU硬解 + 分段并行单通道 libvmaf<br/>(PSNR + SSIM + VMAF 同步输出)"]
        FrameSrv["混合帧服务<br/>(流畅播放流 + 暂停/步进无损精确帧 LRU 缓存)"]
        Export["报告渲染 (HTML + printToPDF) & 等帧视频导出"]
        Store["本地项目与历史记录持久化"]
    end

    subgraph Native["离线内置二进制与模型 (resources/)"]
        FF["ffmpeg.exe / ffprobe.exe (含 libvmaf)"]
        OV["openvino-node (Intel NPU / Arc GPU / CPU)"]
        ORT["onnxruntime-node (DirectML / CUDA / CPU)"]
        Models["PP-OCRv4 静态 Shape ONNX 模型"]
    end

    Renderer <--> IPC
    IPC --> HW
    IPC --> Align
    IPC --> Metric
    IPC --> FrameSrv
    IPC --> Export
    IPC --> Store

    Align --> FF
    Align --> OV
    Align --> ORT
    OV --> Models
    ORT --> Models
    Metric --> FF
    FrameSrv --> FF
    Export --> FF
```

---

## 拟定项目结构与分阶段实施计划（Proposed Changes）

工作区 `d:\code\anti\VideoVSPlayer` 当前为空仓库，所有文件均为 `[NEW]`。开发分为 **6 个阶段**，按依赖顺序逐层推进，每阶段均可独立运行与验证。

---

### 阶段 1：工程脚手架、离线资源准备与异构硬件探测

建立 `electron-vite` + React + TypeScript 工程结构，完成本地 FFmpeg/OCR 模型下载脚本及 CPU/GPU/NPU 实时硬件探测模块。

#### [NEW] `package.json`, `electron.vite.config.ts`, `tsconfig.json`, `tsconfig.node.json`, `tsconfig.web.json`, `tailwind.config.js`, `postcss.config.js`
- 配置 Electron 主进程、预加载脚本（`preload`）与 React 渲染进程三端构建与热更新。
- 集成 `electron-builder.yml`（预配置 Windows NSIS 安装包 + Portable 绿色免安装版，将 `resources/bin` 与 `resources/models` 打包进 `extraResources`）。

#### [NEW] `scripts/setup-deps.mjs`
- 一键准备离线资源脚本：自动下载并校验 BtbN Windows x64 `ffmpeg.exe` / `ffprobe.exe`（校验 `libvmaf` 滤镜存在）及轻量级 PP-OCRv4 ONNX 模型与字典文件至 `resources/`。

#### [NEW] `src/shared/types.ts`
- 定义全栈共享类型契约：`HardwareProfile`、`VideoProbeInfo`、`AlignmentConfig`、`AlignmentResult`、`FramePair`、`MetricConfig`、`FrameMetricPoint`、`EvaluationSummary`、`EvaluationProject`、`BatchQueueItem`、`ReportBrandConfig`。

#### [NEW] `src/main/services/hardware.ts`
- **CPU 探测**：获取型号、物理/逻辑核心数、建议分段并行 Worker 数。
- **GPU 探测**：通过 PowerShell `Win32_VideoController` + `ffmpeg -hwaccels` + `ffmpeg -filters` 探测 `qsv`、`d3d11va`、`cuda`、`amf` 及 `libvmaf_cuda` 可用性，并对本机实际执行 1 帧空解码冒烟验证，防止虚报硬解导致运行崩溃。
- **NPU 探测**：调用 `openvino-node` 的 `core.getAvailableDevices()` 检测 `NPU`、`GPU`、`CPU` 设备名称与状态；同时探测 `onnxruntime-node` DirectML 可用性，生成最终各阶段推荐调度策略（解码 / OCR 对齐 / 指标计算）。

---

### 阶段 2：媒体解析与三阶段自动帧对齐引擎

实现安防视频元数据深度探测、NPU/GPU 加速的 OSD 时间戳识别、纯视觉兜底、帧级精对齐及中途丢帧 1:1 动态配对。

#### [NEW] `src/main/services/ffprobe.ts`
- 调用 `ffprobe` 解析封装格式、编码（H.264/H.265 等）、分辨率、平均帧率/标称帧率、总帧数、码率、文件体积、像素格式（`yuv420p` / `yuvj420p`）、色彩范围（`tv` / `pc`）以及逐帧 `pts_time` / `pkt_duration` 表。
- 自动检测 VFR（帧间隔方差超阈值）与疑似丢帧时间点（`Δpts > 1.5 × median_dt`），并计算原始与压缩视频的码率/体积压缩比。

#### [NEW] `src/main/services/npuOcr.ts`
- 封装推理运行时抽象 `InferenceBackend`：优先使用 `openvino-node` 加载固定静态输入 Shape 的 PP-OCRv4 检测/识别模型并编译到 `NPU`（失败自动回退 `GPU` → `CPU`，支持 OpenVINO 模型缓存 `CACHE_DIR` 加速二次冷启动）；非 Intel 平台无缝切换 `onnxruntime-node`（DirectML → CPU）。
- 针对安防监控画面特点，默认扫描四角 OSD 区域（Top-Left / Top-Right / Bottom-Left / Bottom-Right），支持用户自定义框选 ROI。
- 内置多格式安防时间水印正则解析器（兼容 `YYYY-MM-DD HH:MM:SS`、`YYYY/MM/DD HH:MM:SS`、`YYYY年MM月DD日`、带星期/毫秒后缀等常见海康/大华/宇视 OSD 格式）。

#### [NEW] `src/main/services/alignment.ts`
- **阶段 2.1 粗定位（Coarse Alignment）**：
  - 优先对原始/压缩视频按 1fps 抽取关键采样帧运行 `npuOcr`，通过时间戳公共交集 `[T_start, T_end]` 与中位数偏移直接锁定粗偏移量 `Δt_coarse`（精度 ±1.5s）。
  - 若任一视频无可读 OSD 或置信度不足，自动降级为 **纯视觉指纹粗定位**：提取下采样 `64×64` 灰度帧计算 64-bit DCT pHash + `16×16` 亮度向量，在合法重叠区间内执行滑窗互相关搜索锁定 `Δt_coarse`。
- **阶段 2.2 帧级精对齐（Fine Frame Alignment）**：
  - 在粗定位首尾 ±2.5s 窗口内，利用 FFmpeg 管道解码 `320×180` 灰度帧序列，计算零均值归一化互相关（ZNCC）+ 轻量 SSIM 矩阵，精确锁定起始对齐对 `(refStartFrame, distStartFrame)` 与结束对齐对 `(refEndFrame, distEndFrame)`。
- **阶段 2.3 中途丢帧 / VFR 容错（Mid-Clip Resync）**：
  - 结合 `ffprobe` 识别的 PTS 异常点与每隔 10 秒的周期性锚点，检测偏移量是否漂移。
  - 若全程无丢帧（偏移恒定），生成紧凑区间映射（走高速分段路径）；若某区段检测到偏移漂移，在该局部窗口运行 **单调动态规划帧配对（Monotonic DP Alignment）**，自动剔除单侧孤立帧，产出严格 1:1 对应的 `AlignedFrameMap`（记录丢帧位置与配对相似度）。

#### [NEW] `src/main/services/clipExporter.ts`
- 支持根据 `AlignedFrameMap`（含用户手动微调后的起止帧偏移）一键导出 **时长与帧数严格相等的原始与压缩对比视频片段**（无丢帧时用 `trim=start_frame=...:end_frame=...,setpts=PTS-STARTPTS`，含中途丢帧时用精确 `select` 帧集），方便客户用官方 FFmpeg 独立交叉复核。

---

### 阶段 3：异构加速 PSNR / SSIM / VMAF 指标计算引擎与本地持久化

实现严格符合官方 `libvmaf` 口径的高速指标计算流水线、多进程分段并行调度器与本地项目/历史存储。

#### [NEW] `src/main/services/metrics.ts`
- **自动模型与一致性校验**：
  - 分辨率 `≤ 1920×1080` 自动选用内置 `vmaf_v0.6.1`，`> 1080p`（如 4K）自动选用 `vmaf_4k_v0.6.1`，支持用户勾选 `vmaf_v0.6.1neg`（防锐化作弊模型）。
  - 支持 **全帧精确模式（默认 `n_subsample=1`）** 与 **抽帧快速预览模式（`n_subsample=2..5`）**。
  - 自动校验色彩范围（`yuvj420p` vs `yuv420p`）与分辨率差异：若色彩范围不一致自动发出提示并在滤镜链统一转换；若压缩视频分辨率低于原始视频，按 Netflix 官方建议以 `bicubic` 缩放对齐至参考分辨率。
- **单通道同步输出 PSNR + SSIM + VMAF**：
  - 核心 FFmpeg 滤镜链（注意 `distorted` 在前、`reference` 在后，子进程 `cwd` 设为临时目录避免 Windows 盘符冒号转义问题）：
    ```text
    [0:v]trim=...,setpts=PTS-STARTPTS,format=yuv420p[dist];
    [1:v]trim=...,setpts=PTS-STARTPTS,format=yuv420p[ref];
    [dist][ref]libvmaf=model=version=vmaf_v0.6.1:feature=name=psnr|name=float_ssim:n_threads=<T>:n_subsample=<S>:log_fmt=json:log_path=chunk_i.json
    ```
- **多进程分段并行调度器（Chunked Parallelism）**：
  - 无中途丢帧且总帧数 `≥ 300` 时，将对齐区间拆分为 `K` 个并发分段（默认 `K = clamp(floor(cores / 3), 2, 4)`，每段启用 GPU 硬解 `-hwaccel qsv/d3d11va/cuda`）。
  - **1 帧保护边界机制**：每个分段在首尾各多取 1 帧用于保证 VMAF `motion` 时域特征的精确计算，合并 JSON 结果时裁去保护帧，确保并行结果与单进程全量计算**逐帧分数完全一致**。
  - 含中途丢帧时，按 `AlignedFrameMap` 精确抽取配对帧序列送入 `libvmaf`，保证每一对参与打分的帧严格对齐。
  - 实时解析 FFmpeg `-progress pipe:1` 输出，通过 IPC 推送逐段综合进度、当前处理帧率（FPS）、预计剩余时间（ETA）与正在使用的加速设备标签。
- **统计聚合**：计算 PSNR / SSIM / VMAF 的均值（Arithmetic & Harmonic Mean）、最小值、最大值、中位数、P5/P1 低分位，并自动定位 Top-5 最差质量帧索引（用于界面快速跳转与报告截图）。

#### [NEW] `src/main/services/frameServer.ts`
- **双模帧供应服务**：
  - **无损精确帧提取 + LRU 缓存**：在暂停、单帧步进、曲线点击、缩放检查与差异热力图模式下，按对齐帧序号 `pairIndex` 直接从原片/压缩片提取无损解码帧（带前后 ±5 帧异步预取 LRU 缓存），通过二进制 Buffer IPC 送入前端 WebGL2 纹理，杜绝浏览器解码器 seek 漂移与代理压缩失真。
  - **流畅播放代理流**：对 Chromium 无法直接流畅播放的安防格式（`.ts` / `.avi` / 裸 `.h265` / 含中途删帧的序列），自动利用 GPU 硬编（`h264_qsv` / `h264_nvenc` / 回退 `libx264 ultrafast`）按需生成轻量级同步播放缓存；播放暂停时自动无缝切回无损精确帧。

#### [NEW] `src/main/services/storage.ts`
- 本地历史记录与项目缓存管理（存放在 `%APPDATA%/VideoVSPlayer/`）：保存项目列表索引 `index.json`、每个评测项目的对齐映射、逐帧指标数据、关键帧对比缩略图与用户品牌报告配置；支持重开复看、删除与缓存空间清理。

---

### 阶段 4：WebGL2 同步画质对比播放器与交互式指标曲线界面

构建专业安防暗色系前端界面、WebGL2 双纹理对比渲染器、ECharts 逐帧联动曲线及手动对齐微调工具。

#### [NEW] `src/renderer/components/ComparisonPlayer/WebGLCanvas.tsx` & `shaders.ts`
- **WebGL2 核心片元着色器**：双纹理采样（`uRefTex`、`uDistTex`），支持统一视图矩阵（`uZoom`、`uPan`，鼠标滚轮以光标为中心同步缩放、左键拖拽同步平移，双击复位）：
  - **卷帘分屏模式**：可拖拽垂直分割线（带 `原始 / 压缩` 浮动角标）。
  - **左右并排模式**：双视口像素级同步缩放与联动十字准星（精准比对车牌/人脸/暗部噪点）。
  - **差异热力图 / 残差图模式**：Shader 实时计算 `abs(ref - dist) * uGain`，支持灰度放大残差与 Turbo/Inferno 伪彩色热力图切换，滑块实时调节增益（1x~20x）。
  - **实时 HUD 叠加层**：可一键显隐，浮层展示当前帧号、OSD 时间、实时 PSNR / SSIM / VMAF 数值、码率与压缩比。

#### [NEW] `src/renderer/components/MetricChart/FrameCurveChart.tsx`
- 基于 **ECharts 6** 构建多指标联动曲线（PSNR / SSIM / VMAF 独立纵轴与显隐切换，支持 DataZoom 区域缩放）。
- 播放时显示实时垂直游标；点击曲线任意位置或右侧“最差帧 Top-5 列表”直接跳转播放器至对应精确帧；支持键盘快捷键 `Space`（播放/暂停）、`← / →`（单帧步进）、`Shift + ←/→`（步进 10 帧）。

#### [NEW] `src/renderer/components/AlignmentPanel/AlignmentStudio.tsx`
- 导入原始与压缩视频（支持拖拽导入），实时展示文件元数据、色彩范围校验告警、OSD ROI 框选画布、自动对齐进度与置信度报告（显示命中 OSD 对齐还是视觉降级、是否检测到中途丢帧）。
- 提供首帧/尾帧缩略图并排确认与 `±1 / ±5` 帧手动偏移微调按钮，支持“导出等帧对齐视频”。

#### [NEW] `src/renderer/components/HardwareBadge/HardwareBar.tsx`
- 顶部状态栏实时展示本机检测到的 **CPU / GPU / NPU** 型号与当前引擎加速链路状态（例如：`解码: Intel Arc QSV` · `OCR对齐: Intel NPU` · `指标: 12核分段并行 libvmaf`）。

---

### 阶段 5：批量评测队列与品牌化 PDF / HTML 报告导出

打通多组视频批量评测管理与面向 B2B 客户交付的专业评测报告生成。

#### [NEW] `src/main/services/batchQueue.ts` & `src/renderer/components/BatchQueue/BatchView.tsx`
- 支持一次性导入多组（原始 + 压缩）视频对（或按文件名规则批量配对），按队列依次执行自动对齐与指标评测，支持暂停、重试、取消与单条结果一键打开进对比播放器复查。
- 生成批量汇总横向对比表（文件名、分辨率、原码率、压缩后码率、压缩率、平均 PSNR/SSIM/VMAF、最低 VMAF），支持汇总报告导出。

#### [NEW] `src/main/services/reportGenerator.ts` & `src/renderer/components/Report/ReportDialog.tsx`
- **品牌与项目配置**：可配置并持久保存公司名称、公司 Logo（本地图片导入）、项目名称、客户名称、测试人员与备注说明，自动附加测试机器 CPU/GPU/NPU 硬件与 `libvmaf` 模型版本信息（提升客户公信力）。
- **高质量报告内容**：
  1. 摘要看板：文件体积压缩比、码率节省率、PSNR / SSIM / VMAF 核心统计表（均值 / 调和均值 / 最小值 / P5 / 中位数 / 最大值）。
  2. 高清矢量曲线图：嵌入 ECharts 生成的 SVG/高清逐帧质量波动图。
  3. 典型帧与最差帧视觉对比：自动抽取 **中位代表帧 + 最低 VMAF 帧** 的原图、压缩图及局部放大细节/残差对比截图并附帧号与单项指标。
  4. 评测口径说明：自动记录对齐方式（OSD/视觉）、有效比对帧数、VMAF 模型版本与色彩范围校验结果。
- **双格式导出**：支持导出 **独立单文件 HTML 报告**（内嵌 Base64 图片与样式，无外部依赖）及通过 Electron 离屏窗口 `webContents.printToPDF()` 渲染排版精美的 **A4 PDF 报告**。

---

### 阶段 6：界面打磨、双语支持与 Windows 离线打包交付

#### [NEW] `src/renderer/i18n/zh-CN.ts`, `src/renderer/i18n/en-US.ts`
- 全量 UI 文案与报告模板支持简体中文（默认）与英文一键切换。

#### [NEW] `src/renderer/components/History/HistoryDrawer.tsx` & `SettingsModal.tsx`
- 历史项目列表（检索、复看、重导报告、清理缓存）。
- 设置面板：硬件加速策略偏好（自动 / 强制设备）、VMAF 模型与分段并行数、自定义 FFmpeg 路径（允许客户机接入 CUDA 版 FFmpeg）、报告默认品牌模板与界面语言。

#### [NEW] `electron-builder.yml`
- 配置 Windows x64 `nsis` 安装包与 `portable` 绿色免安装版，完整打入 `ffmpeg.exe`、`ffprobe.exe`、`openvino-node` 运行时 DLL 与 OCR 模型，验证断网环境下独立运行。

---

## 验证计划（Verification Plan）

### 自动化测试（Automated Tests）

在项目内构建合成监控测试集生成脚本（使用内置 `ffmpeg.exe` 自动生成带动态时间水印 OSD 的测试原始视频，以及带有**已知起止偏移（如 +1.8s / -1.2s）、已知码率压缩（H.264/H.265 CRF）、以及模拟中途丢 2 帧**的压缩视频），通过 Vitest 执行全链路自动化验证：

1. **硬件探测测试**：
   ```powershell
   npm run test -- tests/hardware.test.ts
   ```
   验证在本机准确识别 `Intel Core Ultra 5 338H`、`Intel Arc B370`（`qsv`/`d3d11va` 可用）与 `Intel NPU`（`openvino-node` 设备列表包含 `NPU`）。
2. **NPU OSD OCR 与三阶段自动对齐精度测试**：
   ```powershell
   npm run test -- tests/alignment.test.ts
   ```
   - 用例 A（含 OSD + 固定偏移 +45 帧）：验证 OSD 粗定位命中 NPU 加速，最终起始帧误差为 `0` 帧。
   - 用例 B（无 OSD 画面 + 固定偏移 -30 帧）：验证自动降级纯视觉指纹定位，最终起始帧误差为 `0` 帧。
   - 用例 C（含中途丢 2 帧）：验证动态配对准确剔除 2 个孤立帧，对齐后帧数严格相等且配对相似度 `> 0.95`。
3. **指标计算口径一致性与并行正确性测试**：
   ```powershell
   npm run test -- tests/metrics.test.ts
   ```
   - 将多进程分段并行计算结果与官方单进程原始 `ffmpeg -lavfi libvmaf` 逐帧结果做差值断言，验证 **VMAF / PSNR / SSIM 逐帧误差 < 0.001**。
4. **TypeScript 类型检查与打包构建测试**：
   ```powershell
   npm run typecheck
   npm run build
   ```

### 人工验证（Manual Verification）

1. **真实安防视频端到端验证**：导入一组真实的安防原始与压缩监控录像（1080P/4K、含 OSD），验证自动对齐耗时、起止帧画面完全重合、以及 `Intel Arc GPU` 硬解与 `Intel NPU` 在 Windows 任务管理器中的实时负载曲线。
2. **WebGL2 对比播放器交互验证**：逐项测试卷帘分屏拖动、左右并排、局部放大查看车牌/文字细节、残差热力图增益调节、点击 ECharts 曲线最低分波谷精准跳转及 `← / →` 单帧步进流畅度。
3. **交付物核验**：
   - 导出品牌化 PDF 与 HTML 报告，检查中文字体渲染、Logo、分页排版、图表清晰度与最差帧截图准确性。
   - 导出等帧对齐视频，使用命令行 `ffprobe` 校验原始与压缩裁剪片帧数严格相等，并对比第三方 FFmpeg 复算分数一致。
4. **离线交付验证**：运行打包产物，验证在断网环境下双击即可完整运行全部功能。
