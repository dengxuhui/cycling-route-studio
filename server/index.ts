// 本地服务：工作台页面（Vite 中间件）+ 接口。只监听 127.0.0.1，严格校验 Host/Origin，
// 禁止任何外部域名或跨站脚本访问本地接口与配置文件。
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync} from 'node:fs';
import {readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import express, {type RequestHandler} from 'express';
import {createServer as createViteServer} from 'vite';
import {ASPECTS, type Aspect} from '../src/video/config';
import {createAudioRouter, storeUploadedAudio} from './audio';
import {getIgpsportSession, getIgpsportSessionByRideId, getLatestIgpsportSession, importIgpsportActivity} from './igpsport';
import {buildOutputFilename, cancelRender, closeRenderResources, getJob, hasActiveRender, OUTPUT_DIR, startRender, warmupRender} from './render';
import {createTileCacheRouter, setActiveTileProxyBase} from './tileCache';
import {isPathInside, validateVideoConfig, ValidationError} from './validate';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT_ROOT = path.join(ROOT, 'out');
const PORT = Number(process.env.PORT) || 5317;
const MANAGED = process.env.CRS_MANAGED === '1';
const IDLE_TIMEOUT_MS = Number(process.env.CRS_IDLE_TIMEOUT_MS) || 10 * 60 * 1000;

let lastActivityAt = Date.now();
const touchActivity = () => {
	lastActivityAt = Date.now();
};

const execFileAsync = promisify(execFile);

const convertHeicToJpeg = async (raw: Buffer, maxEdge: number): Promise<Buffer> => {
	const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	const inPath = path.join(os.tmpdir(), `crs-photo-${stamp}.heic`);
	const outPath = path.join(os.tmpdir(), `crs-photo-${stamp}.jpg`);
	try {
		await writeFile(inPath, raw);
		if (process.platform === 'darwin') {
			await execFileAsync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '84', '-Z', String(maxEdge), inPath, '--out', outPath], {
				timeout: 15_000,
			});
		} else {
			await execFileAsync(
				'ffmpeg',
				['-y', '-i', inPath, '-vf', `scale='min(${maxEdge},iw)':'min(${maxEdge},ih)':force_original_aspect_ratio=decrease`, '-q:v', '4', outPath],
				{timeout: 15_000},
			);
		}
		return await readFile(outPath);
	} finally {
		await Promise.all([rm(inPath, {force: true}), rm(outPath, {force: true})]).catch(() => {});
	}
};

const openInFileManager = (filePath: string, cb: () => void) => {
	if (process.platform === 'darwin') {
		execFile('open', ['-R', filePath], cb);
	} else if (process.platform === 'win32') {
		execFile('explorer.exe', [`/select,${filePath}`], cb);
	} else {
		execFile('xdg-open', [path.dirname(filePath)], cb);
	}
};

const openInBrowser = (url: string) => {
	if (process.platform === 'darwin') {
		execFile('open', [url]);
	} else if (process.platform === 'win32') {
		execFile('cmd.exe', ['/c', 'start', '', url]);
	} else {
		execFile('xdg-open', [url]);
	}
};

const ensureMp4Path = (raw: string): string => {
	const resolved = path.resolve(raw.trim());
	return resolved.toLowerCase().endsWith('.mp4') ? resolved : `${resolved}.mp4`;
};

const pickSavePathNative = async (defaultName: string, defaultDir: string): Promise<string | null> => {
	mkdirSync(defaultDir, {recursive: true});
	const safeName = (path.basename(defaultName).replace(/[\\/:*?"<>|]/g, '').trim() || '路线视频.mp4');
	const fileName = safeName.toLowerCase().endsWith('.mp4') ? safeName : `${safeName}.mp4`;

	if (process.platform === 'darwin') {
		const script = [
			'on run argv',
			'  set defaultName to item 1 of argv',
			'  set defaultDir to POSIX file (item 2 of argv)',
			'  activate',
			'  set chosen to choose file name with prompt "选择视频导出位置" default name defaultName default location defaultDir',
			'  return POSIX path of chosen',
			'end run',
		].join('\n');
		try {
			const {stdout} = await execFileAsync('osascript', ['-e', script, '--', fileName, defaultDir], {timeout: 5 * 60 * 1000});
			const out = stdout.trim();
			return out ? ensureMp4Path(out) : null;
		} catch (e) {
			const err = e as {stderr?: string; message?: string};
			const detail = `${err.stderr ?? ''} ${err.message ?? ''}`;
			if (detail.includes('-128') || detail.toLowerCase().includes('user canceled')) return null;
			throw new Error('无法打开系统保存对话框。');
		}
	}

	if (process.platform === 'win32') {
		const ps = [
			'Add-Type -AssemblyName System.Windows.Forms',
			'$d = New-Object System.Windows.Forms.SaveFileDialog',
			'$d.Title = "选择视频导出位置"',
			'$d.InitialDirectory = $env:CRS_DEFAULT_DIR',
			'$d.FileName = $env:CRS_DEFAULT_NAME',
			'$d.Filter = "MP4 Video (*.mp4)|*.mp4"',
			'$d.DefaultExt = "mp4"',
			'$d.AddExtension = $true',
			'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }',
		].join('; ');
		const {stdout} = await execFileAsync('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], {
			timeout: 5 * 60 * 1000,
			env: {...process.env, CRS_DEFAULT_DIR: defaultDir, CRS_DEFAULT_NAME: fileName},
		});
		const out = stdout.trim();
		return out ? ensureMp4Path(out) : null;
	}

	try {
		const {stdout} = await execFileAsync(
			'zenity',
			['--file-selection', '--save', '--confirm-overwrite', '--title=选择视频导出位置', `--filename=${path.join(defaultDir, fileName)}`],
			{timeout: 5 * 60 * 1000},
		);
		const out = stdout.trim();
		return out ? ensureMp4Path(out) : null;
	} catch (e) {
		const err = e as {code?: number | string};
		if (err.code === 1) return null;
		return ensureMp4Path(path.join(defaultDir, fileName));
	}
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const isAllowedHost = (hostHeader?: string): boolean => {
	if (!hostHeader) return false;
	try {
		const u = new URL(`http://${hostHeader}`);
		return LOOPBACK_HOSTS.has(u.hostname.toLowerCase()) && u.host.toLowerCase() === hostHeader.trim().toLowerCase();
	} catch {
		return false;
	}
};

const isTrustedExtensionOrigin = (originHeader: string | undefined): boolean => {
	if (!originHeader) return false;
	return originHeader.startsWith('chrome-extension://') || originHeader === 'https://app.igpsport.cn';
};

const isExtensionApiPath = (reqPath: string): boolean =>
	reqPath === '/api/health' || reqPath.startsWith('/api/igpsport/');

const isTileCachePath = (reqPath: string, method: string): boolean =>
	(reqPath.startsWith('/api/tiles/') || reqPath.startsWith('/api/audio/')) &&
	(method === 'GET' || method === 'HEAD' || method === 'OPTIONS');

const isLoopbackOrigin = (originHeader: string | undefined): boolean => {
	if (!originHeader) return false;
	try {
		const u = new URL(originHeader);
		return (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
	} catch {
		return false;
	}
};

const isAllowedOrigin = (originHeader: string | undefined, hostHeader: string | undefined, reqPath: string, method: string): boolean => {
	if (!originHeader) return true;
	if (isExtensionApiPath(reqPath) && isTrustedExtensionOrigin(originHeader)) return true;
	if (isTileCachePath(reqPath, method) && isLoopbackOrigin(originHeader)) return true;
	if (!hostHeader) return false;
	try {
		const u = new URL(originHeader);
		if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
		if (!LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return false;
		return u.host.toLowerCase() === hostHeader.trim().toLowerCase();
	} catch {
		return false;
	}
};

const BLOCKED_PATH_RE = /(^|\/)(\.git|\.env($|\.)|config\.local\.json$|server(\/|$))/i;

const localSecurityGuard: RequestHandler = (req, res, next) => {
	const host = req.headers.host;
	if (!isAllowedHost(host)) {
		res.status(403).json({error: '拒绝访问：仅允许通过本地回环地址访问工作台。'});
		return;
	}
	const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
	if (!isAllowedOrigin(origin, host, req.path, req.method)) {
		res.status(403).json({error: '拒绝跨源请求。'});
		return;
	}
	if (origin && isExtensionApiPath(req.path) && isTrustedExtensionOrigin(origin)) {
		res.setHeader('Access-Control-Allow-Origin', origin);
		res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
		res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
		if (req.method === 'OPTIONS') {
			res.status(204).end();
			return;
		}
	} else if (origin && isTileCachePath(req.path, req.method) && isLoopbackOrigin(origin)) {
		res.setHeader('Access-Control-Allow-Origin', origin);
		res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
		res.setHeader('Access-Control-Allow-Headers', 'Range');
		res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
		if (req.method === 'OPTIONS') {
			res.status(204).end();
			return;
		}
	}
	const fetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'].toLowerCase() : '';
	if (
		req.path.startsWith('/api/') &&
		fetchSite &&
		fetchSite !== 'same-origin' &&
		fetchSite !== 'none' &&
		!(isExtensionApiPath(req.path) && isTrustedExtensionOrigin(origin)) &&
		!(isTileCachePath(req.path, req.method) && (!origin || isLoopbackOrigin(origin)))
	) {
		res.status(403).json({error: '拒绝跨站 API 请求。'});
		return;
	}
	let decodedPath = req.path;
	try {
		decodedPath = decodeURIComponent(req.path);
	} catch {
		res.status(400).json({error: '无效的请求路径。'});
		return;
	}
	if (decodedPath.includes('..') || BLOCKED_PATH_RE.test(decodedPath)) {
		res.status(404).end();
		return;
	}
	next();
};

const SAVE_TOKEN_TTL_MS = 30 * 60 * 1000;

export const createApp = async (
	opts: {
		withUi?: boolean;
		allowCustomOutputDir?: boolean;
		pickSavePath?: (defaultName: string, defaultDir: string) => Promise<string | null>;
	} = {},
) => {
	const app = express();
	const approvedSaveTokens = new Map<string, {path: string; createdAt: number}>();
	const renderedOutputs = new Set<string>();
	const pickSavePath = opts.pickSavePath ?? pickSavePathNative;

	const pruneSaveTokens = () => {
		const now = Date.now();
		for (const [k, v] of approvedSaveTokens) {
			if (now - v.createdAt > SAVE_TOKEN_TTL_MS) approvedSaveTokens.delete(k);
		}
	};
	app.use((_req, _res, next) => {
		touchActivity();
		next();
	});
	app.use(localSecurityGuard);
	app.use(express.json({limit: '32mb'}));
	app.use('/api/tiles', createTileCacheRouter());

	app.get('/api/health', (_req, res) =>
		res.json({ok: true, edition: 'cycling-route-studio-igpsport', outputDir: OUTPUT_DIR, managed: MANAGED, pid: process.pid}),
	);

	app.get('/api/config', (_req, res) => {
		res.json({outputDir: OUTPUT_DIR});
	});

	app.post('/api/igpsport/import', async (req, res) => {
		try {
			const session = await importIgpsportActivity({
				fitBase64: typeof req.body?.fitBase64 === 'string' ? req.body.fitBase64 : undefined,
				fitUrl: typeof req.body?.fitUrl === 'string' ? req.body.fitUrl : undefined,
				detail: req.body?.detail && typeof req.body.detail === 'object' ? req.body.detail : undefined,
				rideId: typeof req.body?.rideId === 'number' ? req.body.rideId : undefined,
				title: typeof req.body?.title === 'string' ? req.body.title : undefined,
			});
			res.json({
				sessionId: session.id,
				rideId: session.rideId,
				title: session.title,
				distanceMeters: session.route.distanceMeters,
			});
		} catch (e) {
			res.status(400).json({error: e instanceof Error ? e.message : String(e)});
		}
	});

	app.get('/api/igpsport/latest', (_req, res) => {
		const session = getLatestIgpsportSession();
		if (!session) res.status(404).json({error: '尚未从 iGPSPORT 导入骑行数据。'});
		else res.json(session);
	});

	app.get('/api/igpsport/session/:id', (req, res) => {
		const raw = req.params.id;
		const session = getIgpsportSession(raw) ?? (/^\d+$/.test(raw) ? getIgpsportSessionByRideId(Number(raw)) : undefined);
		if (!session) res.status(404).json({error: '找不到对应的骑行活动会话，请回到 iGPSPORT 页面重新点击「制作骑行视频」。'});
		else res.json(session);
	});

	// 本地上传背景音乐：校验魔数与体积后存入本地会话缓存，供预览与无头混音通过 Range 流式读取
	app.post('/api/audio/upload', express.raw({type: () => true, limit: '26mb'}), (req, res) => {
		try {
			const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
			const rawHeader = typeof req.headers['x-file-name'] === 'string' ? req.headers['x-file-name'] : '';
			let fileName = '';
			try {
				fileName = rawHeader ? decodeURIComponent(rawHeader) : '';
			} catch {
				fileName = rawHeader;
			}
			const stored = storeUploadedAudio(buf, fileName);
			res.json({id: stored.id, name: stored.name, contentType: stored.contentType, sizeBytes: buf.length});
		} catch (e) {
			res.status(400).json({error: e instanceof Error ? e.message : '音频上传失败。'});
		}
	});
	app.use('/api/audio', createAudioRouter());

	// 将苹果 HEIC/HEIF 照片转为压缩 JPEG DataURL（macOS 使用系统原生 sips，其他平台使用 ffmpeg）
	app.post('/api/photo/convert', async (req, res) => {
		try {
			const b64 = typeof req.body?.base64 === 'string' ? req.body.base64 : '';
			if (!b64 || b64.length > 30 * 1024 * 1024) {
				res.status(400).json({error: '图片数据为空或体积过大。'});
				return;
			}
			const raw = Buffer.from(b64, 'base64');
			if (raw.byteLength < 16 || raw.byteLength > 25 * 1024 * 1024) {
				res.status(400).json({error: '图片二进制大小无效。'});
				return;
			}
			const rawEdge = Number(req.body?.maxEdge);
			const maxEdge = Number.isFinite(rawEdge) ? Math.max(256, Math.min(2048, Math.round(rawEdge))) : 1080;
			const jpg = await convertHeicToJpeg(raw, maxEdge);
			res.json({dataUrl: `data:image/jpeg;base64,${jpg.toString('base64')}`});
		} catch (e) {
			res.status(400).json({error: e instanceof Error ? `HEIC 转码失败：${e.message}` : 'HEIC 转码失败。'});
		}
	});

	// 弹出系统保存对话框，默认定位到系统下载目录；选中后颁发一次性 saveToken 供 /api/render 使用
	app.post('/api/pick-save-path', async (req, res) => {
		try {
			const title = typeof req.body?.title === 'string' ? req.body.title : '';
			const rawAspect = typeof req.body?.aspect === 'string' && Object.hasOwn(ASPECTS, req.body.aspect) ? (req.body.aspect as Aspect) : '9:16';
			const fps = req.body?.fps === 30 || req.body?.fps === 60 ? req.body.fps : undefined;
			const rawScale = Number(req.body?.scale);
			const scale = Number.isFinite(rawScale) ? rawScale : undefined;
			const defaultName = buildOutputFilename({title, aspect: rawAspect, fps, scale});
			const chosen = await pickSavePath(defaultName, OUTPUT_DIR);
			if (!chosen) {
				res.json({canceled: true});
				return;
			}
			pruneSaveTokens();
			const saveToken = randomUUID();
			approvedSaveTokens.set(saveToken, {path: ensureMp4Path(chosen), createdAt: Date.now()});
			res.json({canceled: false, saveToken});
		} catch (e) {
			res.status(500).json({error: e instanceof Error ? e.message : '选择保存位置失败。'});
		}
	});

	app.post('/api/render', (req, res) => {
		try {
			const config = validateVideoConfig(req.body?.config);
			const rawScale = req.body?.scale;
			const scale = rawScale === undefined ? (config.advanced?.resolution ?? 1) : Number(rawScale);
			if (!Number.isFinite(scale) || scale < 0.25 || scale > 2) {
				throw new ValidationError('缩放倍率必须在 0.25 到 2 之间。');
			}
			let outDir: string | undefined;
			let outPath: string | undefined;
			if (req.body?.saveToken !== undefined) {
				pruneSaveTokens();
				const token = typeof req.body.saveToken === 'string' ? req.body.saveToken : '';
				const entry = approvedSaveTokens.get(token);
				if (!entry) {
					throw new ValidationError('保存位置已失效，请重新选择导出位置。');
				}
				approvedSaveTokens.delete(token);
				outPath = entry.path;
			} else if (req.body?.outputDir !== undefined) {
				if (!opts.allowCustomOutputDir) {
					throw new ValidationError('生产模式不允许自定义输出目录。');
				}
				const candidate = path.resolve(ROOT, String(req.body.outputDir));
				if (!isPathInside(OUT_ROOT, candidate, true)) {
					throw new ValidationError('输出目录只能在项目 out/ 下。');
				}
				outDir = candidate;
			}
			const job = startRender(config, {scale, outputDir: outDir, outputPath: outPath});
			if (outPath) renderedOutputs.add(path.resolve(outPath));
			res.json(job);
		} catch (e) {
			const status = e instanceof ValidationError ? 400 : 409;
			res.status(status).json({error: e instanceof Error ? e.message : String(e)});
		}
	});

	app.get('/api/render/:id', (req, res) => {
		const job = getJob(req.params.id);
		if (!job) {
			res.status(404).json({error: '找不到这个渲染任务。'});
			return;
		}
		if (job.output) renderedOutputs.add(path.resolve(job.output));
		res.json(job);
	});

	app.post('/api/render/:id/cancel', (req, res) => {
		const job = cancelRender(req.params.id);
		if (!job) {
			res.status(404).json({error: '找不到这个渲染任务。'});
			return;
		}
		res.json(job);
	});

	// 在文件管理器里定位成片（兼容 macOS / Windows / Linux）；只允许输出目录内或本次导出已生成的文件
	app.post('/api/reveal', (req, res) => {
		const rawPath = typeof req.body?.path === 'string' ? req.body.path : '';
		if (!rawPath) {
			res.status(400).json({error: '缺少文件路径。'});
			return;
		}
		const p = path.resolve(rawPath);
		if (!existsSync(p) || (!isPathInside(OUTPUT_DIR, p, false) && !renderedOutputs.has(p))) {
			res.status(400).json({error: '只能打开已导出的视频文件。'});
			return;
		}
		openInFileManager(p, () => res.json({ok: true}));
	});

	if (opts.withUi !== false) {
		const vite = await createViteServer({
			root: ROOT,
			server: {
				middlewareMode: true,
				fs: {
					deny: ['.env', '.env.*', '**/config.local.json', '**/server/**', '**/.git/**'],
				},
			},
			appType: 'spa',
			// 3D 小车只在卡通、微缩风格才用到。启动时就打包好 three.js，否则第一次切到这两套风格时
			// Vite 才发现新依赖，会重新打包并整页刷新
			optimizeDeps: {include: ['three', 'three/examples/jsm/loaders/GLTFLoader.js']},
		});
		app.use(vite.middlewares);
	}
	return app;
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const app = await createApp();
	const server = app.listen(PORT, '127.0.0.1', () => {
		const url = `http://127.0.0.1:${PORT}`;
		setActiveTileProxyBase(url);
		console.log(`路线地图工作台已启动：${url}`);
		if (!process.env.NO_OPEN) openInBrowser(url);
		// 延迟 1.5s 在后台静默预热 Remotion 打包，优先保障工作台页面首屏响应
		setTimeout(() => warmupRender(), 1500).unref();
	});

	const shutdown = (reason: string) => {
		console.log(`正在关闭工作台服务（${reason}）…`);
		setActiveTileProxyBase(null);
		void closeRenderResources().finally(() => {
			server.close(() => process.exit(0));
		});
		setTimeout(() => process.exit(0), 2500).unref();
	};

	process.on('SIGINT', () => shutdown('SIGINT'));
	process.on('SIGTERM', () => shutdown('SIGTERM'));

	if (MANAGED && IDLE_TIMEOUT_MS > 0) {
		setInterval(() => {
			if (!hasActiveRender() && Date.now() - lastActivityAt >= IDLE_TIMEOUT_MS) {
				shutdown(`空闲超过 ${Math.round(IDLE_TIMEOUT_MS / 60000)} 分钟自动退出`);
			}
		}, 30_000).unref();
	}
}
