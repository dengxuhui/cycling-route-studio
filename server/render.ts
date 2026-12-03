// 渲染管线：
// 1. 按源码内容哈希持久化 Remotion 打包产物并支持后台预热，二次启动零打包等待；
// 2. 自动对接本机瓦片缓存代理，预览与导出共用磁盘/内存瓦片；
// 3. 按平台（macOS / Windows / Linux）与硬件资源自适应并发与硬件编码，
//    并具备「加速档 → 单并发 ANGLE 软编 → 软件光栅 swangle」三级自动回退，保证画质不变、跨平台稳定出片。
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {bundle} from '@remotion/bundler';
import {makeCancelSignal, openBrowser, renderMedia, selectComposition} from '@remotion/renderer';
import {ASPECTS, durationFrames, type VideoConfig} from '../src/video/config';
import {closeStandaloneTileProxy, ensureTileProxyBase} from './tileCache';
import {validateVideoConfig} from './validate';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const OUTPUT_DIR = path.join(os.homedir(), 'Downloads');
const BUNDLE_CACHE_ROOT = path.join(os.tmpdir(), 'cycling-route-studio-bundle');
const BROWSER_IDLE_MS = 2 * 60 * 1000;

export type Job = {
	id: string;
	status: 'bundling' | 'rendering' | 'done' | 'error' | 'canceled';
	progress: number; // 0–1
	output?: string;
	error?: string;
	startedAt: number;
};

export type RenderProfile = {
	name: 'accelerated' | 'angle-safe' | 'swangle-fallback';
	gl: 'angle' | 'swangle';
	concurrency: number;
	hardwareAcceleration: 'if-possible' | 'disable';
	x264Preset: 'fast' | 'medium';
};

export type HardwareHints = {
	platform: NodeJS.Platform;
	cpus: number;
	totalMemBytes: number;
	scale: number;
	totalFrames: number;
	envConcurrency?: string;
};

const GiB = 1024 ** 3;

const parseEnvConcurrency = (raw?: string): number | null => {
	if (!raw) return null;
	const n = Number(raw);
	return Number.isInteger(n) && n >= 1 && n <= 8 ? n : null;
};

// 根据系统平台、CPU 核心数、内存和分辨率计算安全的默认并发与三级回退方案（画质参数完全一致）
export const buildRenderProfiles = (hints: HardwareHints): RenderProfile[] => {
	const override = parseEnvConcurrency(hints.envConcurrency);
	let fastConcurrency: number;
	if (override !== null) {
		fastConcurrency = override;
	} else if (hints.totalMemBytes < 8 * GiB) {
		fastConcurrency = 1;
	} else if (hints.platform === 'darwin') {
		fastConcurrency =
			hints.scale >= 2 || hints.totalMemBytes < 12 * GiB
				? Math.min(2, Math.max(1, Math.floor(hints.cpus / 4)))
				: Math.min(4, Math.max(2, Math.floor(hints.cpus / 2)));
	} else if (hints.platform === 'win32') {
		fastConcurrency =
			hints.scale >= 2 || hints.totalMemBytes < 16 * GiB
				? Math.min(2, Math.max(1, Math.floor(hints.cpus / 4)))
				: Math.min(3, Math.max(2, Math.floor(hints.cpus / 3)));
	} else {
		fastConcurrency = Math.min(2, Math.max(1, Math.floor(hints.cpus / 4)));
	}

	// 极短视频限制并发数，避免多 tab 启动耗时大于渲染收益
	if (override === null) {
		if (hints.totalFrames < 40) fastConcurrency = 1;
		else if (hints.totalFrames < 90) fastConcurrency = Math.min(fastConcurrency, 2);
	}

	const profiles: RenderProfile[] = [
		{
			name: 'accelerated',
			gl: 'angle',
			concurrency: fastConcurrency,
			hardwareAcceleration: 'if-possible',
			x264Preset: 'fast',
		},
		{
			name: 'angle-safe',
			gl: 'angle',
			concurrency: 1,
			hardwareAcceleration: 'disable',
			x264Preset: 'fast',
		},
		{
			name: 'swangle-fallback',
			gl: 'swangle',
			concurrency: 1,
			hardwareAcceleration: 'disable',
			x264Preset: 'fast',
		},
	];
	return profiles;
};

// 若当前进程曾触发过自动回退，记住已验证可用的最低降级档位，避免后续导出重复踩坑
let degradedTierIndex = 0;
export const resetDegradedRenderTier = () => {
	degradedTierIndex = 0;
};

const walkFiles = (dir: string, out: string[] = []): string[] => {
	if (!existsSync(dir)) return out;
	for (const ent of readdirSync(dir, {withFileTypes: true})) {
		const full = path.join(dir, ent.name);
		if (ent.isDirectory()) walkFiles(full, out);
		else if (ent.isFile()) out.push(full);
	}
	return out;
};

const computeBundleHash = (): string => {
	const h = createHash('sha256');
	const codeDirs = ['src/video', 'src/shared', 'src/samples'];
	for (const relDir of codeDirs) {
		const files = walkFiles(path.join(ROOT, relDir)).sort();
		for (const file of files) {
			h.update(path.relative(ROOT, file).replace(/\\/g, '/'));
			h.update('\0');
			h.update(readFileSync(file));
			h.update('\0');
		}
	}
	// public/ 包含较大静态资源（模型、贴图、worker），按路径+大小+修改时间计算指纹
	for (const file of walkFiles(path.join(ROOT, 'public')).sort()) {
		const st = statSync(file);
		h.update(path.relative(ROOT, file).replace(/\\/g, '/'));
		h.update(`:${st.size}:${Math.trunc(st.mtimeMs)}\0`);
	}
	const pkgPath = path.join(ROOT, 'package.json');
	if (existsSync(pkgPath)) {
		h.update('package.json\0');
		h.update(readFileSync(pkgPath));
	}
	return h.digest('hex').slice(0, 16);
};

const pruneOldBundles = (keepHash: string) => {
	try {
		for (const ent of readdirSync(BUNDLE_CACHE_ROOT, {withFileTypes: true})) {
			if (ent.isDirectory() && ent.name !== keepHash) {
				rmSync(path.join(BUNDLE_CACHE_ROOT, ent.name), {recursive: true, force: true});
			}
		}
	} catch {
		/* 清理失败不影响主流程 */
	}
};

let serveUrlPromise: Promise<string> | null = null;
let cachedBundleHash = '';

const buildOrLoadBundle = async (): Promise<string> => {
	const hash = computeBundleHash();
	const targetDir = path.join(BUNDLE_CACHE_ROOT, hash);
	if (existsSync(path.join(targetDir, 'index.html'))) {
		cachedBundleHash = hash;
		return targetDir;
	}
	try {
		mkdirSync(BUNDLE_CACHE_ROOT, {recursive: true});
		const tmpDir = path.join(BUNDLE_CACHE_ROOT, `.tmp-${hash}-${process.pid}-${Date.now()}`);
		const bundled = await bundle({
			entryPoint: path.join(ROOT, 'src/video/index.ts'),
			publicDir: path.join(ROOT, 'public'),
			outDir: tmpDir,
		});
		if (!existsSync(path.join(bundled, 'index.html'))) {
			throw new Error('bundle output missing index.html');
		}
		try {
			if (!existsSync(targetDir)) {
				renameSync(bundled, targetDir);
			} else {
				rmSync(bundled, {recursive: true, force: true});
			}
			cachedBundleHash = hash;
			pruneOldBundles(hash);
			return targetDir;
		} catch {
			// Windows 上防病毒扫描可能短时锁定目录导致 rename 失败，直接使用临时产物目录
			cachedBundleHash = hash;
			return bundled;
		}
	} catch {
		// 磁盘缓存目录不可写时回退到 Remotion 默认打包路径
		const bundled = await bundle({
			entryPoint: path.join(ROOT, 'src/video/index.ts'),
			publicDir: path.join(ROOT, 'public'),
		});
		cachedBundleHash = hash;
		return bundled;
	}
};

const getServeUrl = () => {
	// 若本进程还没打过包，或者磁盘上的缓存被外部清理，则重新构建/加载
	const currentHash = computeBundleHash();
	if (serveUrlPromise && cachedBundleHash && cachedBundleHash !== currentHash) {
		serveUrlPromise = null;
	}
	serveUrlPromise ??= buildOrLoadBundle().catch((e) => {
		serveUrlPromise = null;
		throw e;
	});
	return serveUrlPromise;
};

// 服务启动后后台静默预热 Remotion 打包，首次点击导出无需等待打包
export const warmupRender = () => {
	void getServeUrl().catch(() => {});
};

type CachedBrowser = {
	key: string;
	instance: Awaited<ReturnType<typeof openBrowser>>;
	timer: ReturnType<typeof setTimeout> | null;
};

let cachedBrowser: CachedBrowser | null = null;

const closeCachedBrowser = async () => {
	const cur = cachedBrowser;
	cachedBrowser = null;
	if (!cur) return;
	if (cur.timer) clearTimeout(cur.timer);
	await cur.instance.close({silent: true}).catch(() => {});
};

const acquireBrowser = async (gl: RenderProfile['gl'], scale: number) => {
	const key = `${gl}:${scale}`;
	if (cachedBrowser) {
		if (cachedBrowser.key === key) {
			if (cachedBrowser.timer) {
				clearTimeout(cachedBrowser.timer);
				cachedBrowser.timer = null;
			}
			return cachedBrowser.instance;
		}
		await closeCachedBrowser();
	}
	const instance = await openBrowser('chrome', {
		chromiumOptions: {gl},
		forceDeviceScaleFactor: scale,
	});
	cachedBrowser = {key, instance, timer: null};
	return instance;
};

const releaseBrowserIdle = () => {
	if (!cachedBrowser) return;
	if (cachedBrowser.timer) clearTimeout(cachedBrowser.timer);
	cachedBrowser.timer = setTimeout(() => {
		void closeCachedBrowser();
	}, BROWSER_IDLE_MS);
	cachedBrowser.timer.unref();
};

export const closeRenderResources = async () => {
	await closeCachedBrowser();
	closeStandaloneTileProxy();
};

const jobs = new Map<string, Job>();
const jobControls = new Map<string, {canceled: boolean; cancel: () => void}>();
let running: Job | null = null;

class RenderCanceledError extends Error {
	constructor() {
		super('渲染已取消。');
		this.name = 'RenderCanceledError';
	}
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s，,。]+/g, '').slice(0, 24) || '路线';
const ASPECT_TAG: Record<keyof typeof ASPECTS, string> = {'9:16': '9x16', '3:4': '3x4', '16:9': '16x9'};
const stamp = () => {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, '0');
	return `${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

export const buildOutputFilename = (opts: {title: string; aspect: keyof typeof ASPECTS; fps?: number; scale?: number}): string => {
	const fpsTag = (opts.fps === 30 ? '_30fps' : '') + (opts.scale === 2 ? '_4K' : '');
	const aspectTag = ASPECT_TAG[opts.aspect] ?? '9x16';
	return `${safeName(opts.title)}_${aspectTag}${fpsTag}_${stamp()}.mp4`;
};

export const executeWithFallback = async <T,>(
	profiles: RenderProfile[],
	run: (profile: RenderProfile) => Promise<T>,
	onFallback?: (failed: RenderProfile, next: RenderProfile, err: unknown) => Promise<void> | void,
	shouldAbort?: (err: unknown) => boolean,
): Promise<{result: T; usedProfile: RenderProfile; usedIndex: number}> => {
	let lastErr: unknown;
	for (let i = 0; i < profiles.length; i++) {
		const profile = profiles[i];
		try {
			const result = await run(profile);
			return {result, usedProfile: profile, usedIndex: i};
		} catch (err) {
			lastErr = err;
			if (shouldAbort?.(err)) break;
			const next = profiles[i + 1];
			if (next) await onFallback?.(profile, next, err);
		}
	}
	throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
};

export const startRender = (rawConfig: VideoConfig, opts: {scale?: number; outputDir?: string; outputPath?: string} = {}): Job => {
	// 先做全部同步校验与目录准备，避免同步异常导致渲染锁永久占住
	const config = validateVideoConfig(rawConfig);
	if (running) {
		throw new Error(
			running.status === 'canceled' ? '上一个渲染任务正在取消清理，请稍候再试。' : '已有视频在渲染，完成后再开始下一个。',
		);
	}
	const scale = opts.scale ?? config.advanced?.resolution ?? 1;
	let output: string;
	if (opts.outputPath) {
		output = path.resolve(opts.outputPath);
		mkdirSync(path.dirname(output), {recursive: true});
	} else {
		const dir = opts.outputDir ?? OUTPUT_DIR;
		mkdirSync(dir, {recursive: true});
		output = path.join(dir, buildOutputFilename({title: config.texts.title1 + config.texts.title2, aspect: config.aspect, fps: config.fps, scale}));
	}
	const id = Math.random().toString(36).slice(2, 10);
	const job: Job = {id, status: 'bundling', progress: 0, startedAt: Date.now()};
	const {cancelSignal, cancel} = makeCancelSignal();
	const ctrl = {canceled: false, cancel};
	jobs.set(id, job);
	jobControls.set(id, ctrl);
	running = job;

	const checkCanceled = () => {
		if (ctrl.canceled) throw new RenderCanceledError();
	};

	(async () => {
		try {
			const [serveUrl, tileProxyBase] = await Promise.all([
				getServeUrl(),
				ensureTileProxyBase().catch(() => null),
			]);
			checkCanceled();
			job.status = 'rendering';

			const renderInputProps = tileProxyBase ? ({...config, __tileProxyBase: tileProxyBase} as VideoConfig) : config;
			const allProfiles = buildRenderProfiles({
				platform: process.platform,
				cpus: os.cpus().length || 4,
				totalMemBytes: os.totalmem(),
				scale,
				totalFrames: durationFrames(config),
				envConcurrency: process.env.CRS_RENDER_CONCURRENCY,
			});
			const startIdx = Math.min(degradedTierIndex, allProfiles.length - 1);
			const activeProfiles = allProfiles.slice(startIdx);

			const {usedIndex} = await executeWithFallback(
				activeProfiles,
				async (profile) => {
					checkCanceled();
					const chromiumOptions = {gl: profile.gl};
					const puppeteerInstance = await acquireBrowser(profile.gl, scale);
					checkCanceled();
					const composition = await selectComposition({
						serveUrl,
						id: 'TravelMap',
						inputProps: renderInputProps,
						chromiumOptions,
						puppeteerInstance,
					});
					checkCanceled();
					await renderMedia({
						composition,
						serveUrl,
						codec: 'h264',
						outputLocation: output,
						inputProps: renderInputProps,
						chromiumOptions,
						puppeteerInstance,
						cancelSignal,
						concurrency: profile.concurrency,
						hardwareAcceleration: profile.hardwareAcceleration,
						x264Preset: profile.x264Preset,
						imageFormat: 'jpeg',
						jpegQuality: 90,
						scale,
						timeoutInMilliseconds: 90000,
						onProgress: ({progress}) => {
							if (!ctrl.canceled) job.progress = progress;
						},
					});
				},
				async (failed, next, err) => {
					const msg = err instanceof Error ? err.message : String(err);
					console.warn(`[render] ${failed.name} (gl=${failed.gl}, c=${failed.concurrency}, hw=${failed.hardwareAcceleration}) 失败，自动回退到 ${next.name}：${msg}`);
					job.progress = 0;
					rmSync(output, {force: true});
					await closeCachedBrowser();
				},
				() => ctrl.canceled,
			);

			checkCanceled();
			if (usedIndex > 0) {
				degradedTierIndex = Math.max(degradedTierIndex, startIdx + usedIndex);
			}
			releaseBrowserIdle();
			job.status = 'done';
			job.progress = 1;
			job.output = output;
		} catch (e) {
			await closeCachedBrowser();
			if (ctrl.canceled || e instanceof RenderCanceledError) {
				rmSync(output, {force: true});
				job.status = 'canceled';
				delete job.error;
			} else {
				job.status = 'error';
				job.error = e instanceof Error ? e.message : String(e);
			}
		} finally {
			jobControls.delete(id);
			if (running === job) running = null;
		}
	})();
	return job;
};

export const cancelRender = (id: string): Job | null => {
	const job = jobs.get(id);
	if (!job) return null;
	if (job.status !== 'bundling' && job.status !== 'rendering') return job;
	const ctrl = jobControls.get(id);
	if (ctrl && !ctrl.canceled) {
		ctrl.canceled = true;
		job.status = 'canceled';
		try {
			ctrl.cancel();
		} catch {
			/* ignore */
		}
	}
	return job;
};

export const getJob = (id: string) => jobs.get(id);
export const hasActiveRender = () => Boolean(running);
