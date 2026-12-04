# Cycling Route Studio — iGPSPORT Cycling Video Workbench

<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong> · <a href="./CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  A local 3D route-animation video workbench tailored for cycling rides and vlogs.<br>
  One-click import `.fit` tracks and sensor telemetry from iGPSPORT ride pages, overlay a customizable cycling HUD, photo moments, speed-matched 3D cyclist animation, and background music, then preview live and export MP4 locally.
</p>

<p align="center">
  <a href="#key-features">Key Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#workbench-overview">Workbench</a> ·
  <a href="#12-themes">12 Themes</a> ·
  <a href="#architecture--performance">Architecture</a> ·
  <a href="#development--verification">Development</a> ·
  <a href="#license--credits">License</a>
</p>

---

## Key Features

- **One-Click iGPSPORT Extension & Auto-Start**: The bundled Chrome extension (`extension/`) captures ride summaries and `.fit` files directly from `app.igpsport.cn` detail pages. Combined with a cross-platform Native Messaging Host, clicking **「制作骑行视频」** launches the local server on demand and cleanly shuts it down when idle or when Chrome closes.
- **Full Cycling Telemetry & Customizable Chinese HUD**: Parses per-point `.fit` / `.gpx` telemetry with toggles for **12 live metrics** (speed, heart rate, grade, elevation, mini elevation profile, power, cadence, elapsed time, device temperature, distance, progress, and coordinates), and automatically selects a recommended video duration based on ride distance.
- **Photo Moments & Live Map Drag Preview**: Upload up to 12 ride photos (JPEG / PNG / WebP plus automatic **HEIC/HEIF transcoding**). Photos are matched by **EXIF capture time (with GPS cross-check) → GPS projection → explicit unmatched safeguard**. Dragging a photo's position slider pops up an interactive **MapLibre mini-map preview** showing streets, waterways, distance, elevation, elapsed time, and privacy trim zones.
- **Strava-Style Privacy Trim**: Trim `0–5000 m` off the start and/or end of a ride (`0 / 200 / 500 / 1000 / 2000 m` presets) while automatically recalculating trimmed coordinates, distance, telemetry, elevation profile, landmarks, and photo positions.
- **Theme-Matched 3D Cyclist & Head Marker Selector**: Procedural Three.js 3D road bike and rider featuring deterministic 2-bone analytic IK pedaling, rotating wheels and chainring, upper-body sway, and corner lean—all dynamically matched to actual riding speed with dedicated palettes across all 12 themes. Switch freely between `Auto (Follow Theme) / 3D Cyclist / Dot`.
- **Background Music (BGM)**: Ships with 4 royalty-free cycling tracks (`chill`, `synth`, `indie`, `cinematic`) plus local audio upload (MP3 / M4A / WAV / OGG / FLAC up to 25 MB) with volume, start-offset trimming, and smooth fade-in / cosine fade-out envelopes.
- **Fast, Cancelable Cross-Platform Export**: Uses native OS save dialogs (macOS / Windows / Linux), supports mid-render cancellation and Reveal-in-File-Manager, and accelerates renders with content-hashed Remotion bundle caching, background warm-up, a local tile/glyph cache proxy, and 3-tier hardware-acceleration fallback.

---

## Quick Start

### Prerequisites

- **Node.js**: `22.12+`, `24+`, or `26+`
- **Package manager**: `pnpm` (`pnpm@10` recommended)
- **Browser**: Chrome / Edge / Chromium (to load the `extension/` folder)
- **Optional**: `ffmpeg` / `ffprobe` (needed for HEIC conversion on non-macOS systems and for running `pnpm e2e`)

### 1. Install Dependencies

```bash
pnpm install
```

### 2. Load the Chrome Extension

1. Open `chrome://extensions/` and enable **Developer mode**.
2. Click **Load unpacked** and select this repository's `extension/` directory.

### 3. Register Native Messaging Auto-Start (Recommended)

Run the cross-platform setup script once so clicking the button on iGPSPORT automatically starts the local workbench server without opening a terminal:

```bash
# Auto-detect installed extension IDs across Chrome / Edge (macOS / Windows / Linux)
pnpm run setup:native

# Or specify the extension ID manually:
pnpm run setup:native -- --ext-id <YOUR_EXTENSION_ID>

# Uninstall registration:
pnpm run uninstall:native
```

### 4. Launch & Use

- **Via Extension (Recommended)**: Visit any ride detail page at `https://app.igpsport.cn/sport/detail/...` and click the injected **「制作骑行视频」** button to import your ride directly into the workbench.
- **Manual Launch / Built-in Samples**: Start the local server at `http://127.0.0.1:5317` (you can load built-in Chengdu / Chongqing sample routes when no iGPSPORT ride is imported yet):

```bash
pnpm start
```

---

## Workbench Overview

A compact ride summary bar stays pinned at the top (distance, moving time, average speed, ascent, average HR, average power, and route health checks), followed by **5 tabs** on the left and a live Remotion Player preview on the right (preferences persist in `localStorage`):

| Tab | Capabilities |
| --- | --- |
| **Data (数据)** | Toggle 12 telemetry metrics; configure start/end Strava-style privacy trim; upload ride photos (with HEIC conversion), auto-match by EXIF/GPS, resolve unmatched photos, and fine-tune positions with the floating MapLibre map preview |
| **Style (风格)** | Choose head marker (`Auto / 3D Cyclist / Dot`); switch instantaneously across 12 themes in 4 visual groups |
| **Music (音乐)** | Pick from 4 built-in royalty-free cycling tracks or upload custom audio (MP3/M4A/WAV/OGG/FLAC); adjust volume, start offset, and fade-out duration |
| **Camera (镜头)** | 3 aspect ratios (`9:16`, `3:4`, `16:9`), `1×` / `2×` resolution, `30fps` / `60fps`, 6–180 s duration, camera dynamics / pitch / zoom, label size & density, component toggles, and optional custom HTTPS XYZ satellite tiles |
| **Text (文案)** | Two-tone top title, GPS badge & device/date info, closing summary line, and start/via/end landmark captions |

Click **Render Video** at the bottom right to choose an output path via the native save dialog. You can keep previewing other themes or click **Cancel Render** at any time, then reveal the finished MP4 directly in your file manager.

---

## 12 Themes

Clicking a theme thumbnail updates the entire visual language—basemap textures, 3D building massing, terrain relief, glowing trail, HUD styling, and the 3D cyclist palette:

| Group | Themes | Visual Character |
| --- | --- | --- |
| **Night Neon** | Midnight Cyan · Cyber Neon · Hologram · Blueprint · Dark Vermilion | Dark 3D city massing with glowing trails and high-contrast night-ride cyclist palettes |
| **Daylight** | Daylight · Miniature | Clean bright maps; **Miniature** adds tilt-shift blur and defaults to the **3D Cyclist** |
| **Paper & Toon** | Storybook · Vintage Paper · Ink Sketch | Paper grain and bold road casing; **Storybook** defaults to the **3D Cyclist** |
| **Real Terrain** | Terrain Relief · Night Hills | True elevation relief and hillshading—ideal for climbs and mountain rides |

### 3 Aspect Ratios

- **9:16 Vertical (`1080×1920`, `2160×3840` at 2×)**: Ready for short-form platforms with safe-zone-aware HUD placement.
- **3:4 Portrait (`1080×1440`, `2160×2880` at 2×)**: Ideal for portrait feeds and cover cards.
- **16:9 Landscape (`1920×1080`, `3840×2160` at 2×)**: Full-screen widescreen vlogs and desktop edits.

---

## Architecture & Performance

- **Single Deterministic Timeline**: Camera pose, trail progress, telemetry interpolation, photo popup scheduling, and 3D cyclist pedaling/wheel/lean phases are computed deterministically per frame so live preview and headless MP4 export match frame-for-frame.
- **Local Tile & Glyph Cache Proxy** (`server/tileCache.ts`): Allowlisted proxy for OpenFreeMap vector tiles, glyph PBFs, and AWS DEM elevation tiles with a 64 MB in-memory LRU, disk cache, and in-flight request deduplication shared by preview and export.
- **Cross-Platform Render Acceleration & Fallback** (`server/render.ts`):
  - Source-hash-keyed Remotion bundle cache on disk with silent background warm-up 1.5 s after startup.
  - Platform- and hardware-aware concurrency with automatic 3-tier fallback: **multi-tab ANGLE hardware acceleration → single-tab ANGLE software encode → `swangle` software rasterization**.
- **Local Security & Privacy**: The Express server binds strictly to `127.0.0.1:5317` with `Host`, `Origin`, and `Sec-Fetch-Site` guards. Ride tracks, photos, and uploaded audio stay completely local (only viewport map/elevation tiles are fetched from public tile endpoints).

---

## Development & Verification

Running `pnpm e2e` requires `ffprobe` on your machine (e.g., `brew install ffmpeg` on macOS).

```bash
pnpm typecheck   # TypeScript static type checking
pnpm test        # Unit tests (core, iGPSPORT telemetry, photo moments, music, render perf, privacy & 3D bike animation)
pnpm e2e         # End-to-end test: security guards → 3D cyclist clip render → ffprobe spec verification
pnpm studio      # Launch Remotion Studio for video component debugging
```

<details>
<summary>Project Layout</summary>

```text
extension/       Chrome Extension (MV3): hooks iGPSPORT ride detail & FIT data, injects UI button, bridges Native Messaging
native-host/     Cross-platform Native Messaging Host: launches local server on demand and cleans up child processes on exit
scripts/         Setup & test scripts (setup-native-host.mjs, copy-worker.mjs, e2e.ts)
server/          Local Express server: security guard, iGPSPORT sessions, HEIC conversion, audio Range streaming, tile cache proxy, Remotion pipeline
src/app/         Workbench UI (React + Vite): 5-tab editor, PhotoMapPopover drag map preview, live preview & export controls
src/video/       Video engine (Remotion + MapLibre + Three.js): timeline, 12 themes, 3D cyclist, Chinese telemetry HUD, music envelope
src/shared/      Shared modules: FIT/GPX parser, telemetry sampling, privacy trim, EXIF parser, photo matching, route health checks
src/samples/     Built-in sample routes (Chengdu, Chongqing)
public/music/    4 built-in royalty-free cycling background tracks
tests/           Vitest test suites
```

</details>

---

## License & Credits

- **Project source code**: [MIT License](./LICENSE).
- **Upstream credit**: Built upon [route-map-studio](https://github.com/manwithshit/route-map-studio) (V4.1 keyless edition) and extensively evolved for cycling workflows. See [CHANGELOG.md](./CHANGELOG.md) for the full list of additions and changes.
- **Video engine**: Powered by [Remotion](https://www.remotion.dev/docs/license) (free for individuals and small teams; organizations above Remotion's commercial threshold must follow Remotion's licensing terms).
- **Map & elevation data**: Uses OpenStreetMap, OpenFreeMap, and AWS open elevation tiles; keep map attribution visible and follow each provider's license and fair-use terms.
