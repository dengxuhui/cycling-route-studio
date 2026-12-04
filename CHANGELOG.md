# 更新日志 (Changelog)

本文件记录 **Cycling Route Studio** 基于原始项目 [route-map-studio](https://github.com/manwithshit/route-map-studio)（V4.1 keyless edition，基线提交 `4544bed`）以来的所有功能新增、交互改进、性能优化、问题修复与移除项。

---

## [Unreleased] — 基于 Route Map Studio V4.1 的骑行工作台改造

### Added（新增功能）

#### iGPSPORT 生态接入与自动启动
- **Chrome 扩展（MV3）**（`extension/`）：在 `https://app.igpsport.cn` 骑行详情页拦截活动接口与 `.fit` 轨迹文件，注入「制作骑行视频」一键入口，直接将骑行数据导入本地工作台。
- **跨平台 Native Messaging 自动启动**（`native-host/host.mjs`、`scripts/setup-native-host.mjs`）：支持 macOS / Windows / Linux；点击插件按钮时按需拉起本地渲染服务，扩展断开、浏览器关闭或空闲超时后自动清理子进程树。新增 `pnpm run setup:native` 与 `pnpm run uninstall:native` 命令。
- **iGPSPORT 会话管理接口**（`server/igpsport.ts`、`server/index.ts`）：新增 `/api/igpsport/import`、`/api/igpsport/latest`、`/api/igpsport/session/:id` 与 `/api/health` 接口，限定本机回环访问与可信扩展来源，校验 FIT 文件白名单域名。

#### 骑行遥测与可自定义 HUD
- **完整 FIT / GPX 传感器遥测解析**（`src/shared/track.ts`）：提取逐点海拔、平滑坡度、心率、速度、踏频、功率、设备温度、真实骑行经过秒数与起始 UTC 时间戳，以及活动摘要（设备型号、均/极速、均/最大心率、功率/NP/TSS、总爬升等）。
- **12 项可自由开关的遥测指标**（`src/video/config.ts`、`src/video/Hud.tsx`、`src/app/Panels.tsx`）：支持开关实时速度、实时心率、实时坡度、当前海拔、迷你海拔剖面图、实时功率、实时踏频、骑行用时、设备温度、实时里程、完成进度与经纬度。

#### 沿途照片打卡（Photo Moments）与拖动地图预览
- **EXIF 解析与 HEIC/HEIF 自动转码**（`src/shared/exif.ts`、`server/index.ts`）：支持上传最多 12 张照片（JPEG / PNG / WebP / HEIC），前端提取拍摄时间与 GPS 坐标；新增 `/api/photo/convert`（macOS 使用系统 `sips`，其他平台使用 `ffmpeg`）将苹果 HEIC 自动转换为压缩 JPEG。
- **智能轨迹匹配与未匹配保护**（`src/shared/photoMatch.ts`）：按「拍摄时间优先（±3 分钟容差 + GPS 交叉校验）→ GPS 轨迹投影（1 km 阈值）→ 标记未匹配」落点，避免无法定位的照片被错误放入轨迹，并提示具体原因与支持手动调整位置。
- **拖动进度条实时悬浮地图预览**（`src/app/PhotoMapPopover.tsx`）：调整照片在轨迹上的位置时弹出 MapLibre 矢量悬浮地图（含路名/地名/水系）及右下角全程缩略图，实时显示当前里程、海拔、用时、其他照片位置与隐私区状态。
- **视频内照片弹层与地图聚合**（`src/video/timeline.ts`、`src/video/TravelMap.tsx`、`src/video/Hud.tsx`）：行进至照片位置时触发平滑弹层展示，自动排期防重叠并对邻近点做聚合展示。

#### Strava 风格起终点隐私裁剪
- **起终点隐私隐藏**（`src/shared/track.ts`、`src/app/state.ts`、`src/app/Panels.tsx`）：支持分别隐藏起点与终点 `0–5000 m`（内置 `0 / 200 / 500 / 1000 / 2000 m` 快捷预设），自动重算裁剪后的轨迹坐标、总里程、海拔剖面与遥测序列，并联动重映射或隐藏落入隐私区的地标和照片。

#### 3D 骑行小人与行进标识选择
- **程序化 3D 骑行者与公路车模型**（`src/video/bikeLayer.ts`）：用 Three.js 构建 Q 版公路车与骑行者模型，采用 2 骨平面解析 IK 逐帧求解腿部踩踏动作，联动前后轮/牙盘旋转、上半身节律微摆与过弯压弯倾角。
- **真实速度匹配的确定性动画**（`src/video/timeline.ts`、`src/video/bikeLayer.ts`）：踩踏频率与车轮转速随真实骑行速度动态匹配，帧级完全确定性，确保工作台预览与无头导出严格一致。
- **全主题专属配色与行进标识选择器**（`src/video/themes.ts`、`src/video/config.ts`、`src/app/Panels.tsx`）：为全部 12 套主题定制专属骑行配色与夜景微发光效果；新增 `跟随风格 / 骑行小人 / 光点` 三档行进标识切换。

#### 背景音乐（BGM）
- **4 首内置无版权骑行音乐**（`src/video/music.ts`、`public/music/`）：内置《晴风律动》《霓虹破风》《公路漫游》《山巅远行》。
- **本地音频上传与 Range 流式分发**（`server/audio.ts`）：新增 `/api/audio/upload` 与 `/api/audio/*`，支持 MP3 / M4A / WAV / OGG / FLAC（魔数校验，上限 25 MB），工作台预览与 Remotion 无头混音共享流式读取。
- **混音控制与淡入淡出包络**（`src/video/music.ts`、`src/app/Panels.tsx`）：支持音量调节、截取起始秒数、开头轻淡入与结尾余弦缓动淡出，自动持久化预置音乐偏好。

#### 导出控制与跨平台渲染加速
- **系统原生保存路径选择与取消导出**（`server/index.ts`、`server/render.ts`、`src/app/App.tsx`）：新增 `/api/pick-save-path`（兼容 macOS AppleScript / Windows PowerShell / Linux Zenity 并通过一次性 `saveToken` 授权）与 `/api/render/:id/cancel` 随时取消渲染。
- **本地地图瓦片与字体缓存代理**（`server/tileCache.ts`、`src/video/mapStyle.ts`）：白名单代理 OpenFreeMap 矢量瓦片、字体 PBF 与 AWS DEM 地形瓦片；64 MB 内存 LRU + 磁盘缓存 + 并发上游请求合并，预览与导出共享缓存。
- **跨平台自适应并发与三级降级回退**（`server/render.ts`）：基于源码哈希持久化 Remotion Bundle 缓存并在启动后静默预热；按平台/CPU/内存/分辨率自适应并发，支持「多并发 ANGLE 硬件加速 → 单并发 ANGLE 软编 → `swangle` 软件光栅」三级自动回退并记忆降级档位。

#### 自动化测试
- 新增 5 个专项测试套件：
  - `tests/igpsport-telemetry.test.ts`（iGPSPORT 活动导入与 FIT 遥测解析）
  - `tests/photo-moments.test.ts`（EXIF 解析、照片匹配与未匹配保护、时间轴排期）
  - `tests/music.test.ts`（音频格式校验、Range 流式分发与淡入淡出包络）
  - `tests/render-perf.test.ts`（瓦片缓存代理、并发档位与三级降级回退）
  - `tests/privacy-and-bike-anim.test.ts`（隐私裁剪映射、2 骨腿部 IK 与速度匹配骑行动画）

---

### Changed（修改与优化）

- **工作台 UI 与主题重构**（`src/app/styles.css`、`src/app/App.tsx`、`src/app/Panels.tsx`、`index.html`）：整体配色与交互对齐 iGPSPORT 风格；改为顶部常驻紧凑骑行概览条 + 5 个编辑分页（数据 / 风格 / 音乐 / 镜头 / 文案），并持久化用户偏好至 `localStorage`。
- **HUD 全面中文化与自动时长推荐**（`src/video/Hud.tsx`、`src/shared/health.ts`、`src/app/state.ts`）：HUD 指标名称与状态提示全面中文化；导入骑行活动后默认按路线总距离采用推荐视频时长，减少长距离导入时的速度告警。
- **默认服务端口与安全守卫**（`server/index.ts`）：统一监听 `127.0.0.1:5317`，完善 `Host` / `Origin` / `Sec-Fetch-Site` 校验，并支持托管模式空闲自动退出与前端心跳保活。

---

### Fixed（问题修复）

- **WebGL 与 MapLibre 内存泄漏修复**（`src/video/TravelMap.tsx`、`src/app/App.tsx`）：完善预览切换与页面卸载时的 MapLibre 实例释放及 `pagehide` 监听器解绑；优化配置签名计算，避免将大体积照片 Base64 与海量坐标字符串驻留内存。

---

### Removed（移除项）

- 移除原版 3D 几何小车图层（`src/video/carLayer.ts`），由主题匹配的 3D 骑行小人图层（`src/video/bikeLayer.ts`）替代。
- 移除原版与骑行工作流无关的地点搜索与高德 Key 引导模块（`src/app/KeyGate.tsx`、`src/app/PlaceSearch.tsx`）以及对应服务端旧接口（`/api/key`、`/api/search`、`/api/route`）。

---

## [0.1.0-base] — 2026-12-03（基线导入）

- `4544bed`：基于 **Route Map Studio V4.1 keyless edition** 初始导入（12 套地图主题、3 种画幅、Remotion + MapLibre 渲染管线、基础 GPX/FIT 坐标导入与内置示例路线）。
