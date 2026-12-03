// 本地服务：工作台页面（Vite 中间件）+ 接口。只监听 127.0.0.1，严格校验 Host/Origin，
// 禁止任何外部域名或跨站脚本访问本地接口与配置文件。
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import express, {type RequestHandler} from 'express';
import {createServer as createViteServer} from 'vite';
import {getIgpsportSession, getIgpsportSessionByRideId, getLatestIgpsportSession, importIgpsportActivity} from './igpsport';
import {getJob, hasActiveRender, OUTPUT_DIR, startRender} from './render';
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

const isAllowedOrigin = (originHeader: string | undefined, hostHeader: string | undefined, reqPath: string): boolean => {
	if (!originHeader) return true;
	if (isExtensionApiPath(reqPath) && isTrustedExtensionOrigin(originHeader)) return true;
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
	if (!isAllowedOrigin(origin, host, req.path)) {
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
	}
	const fetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'].toLowerCase() : '';
	if (
		req.path.startsWith('/api/') &&
		fetchSite &&
		fetchSite !== 'same-origin' &&
		fetchSite !== 'none' &&
		!(isExtensionApiPath(req.path) && isTrustedExtensionOrigin(origin))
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

export const createApp = async (opts: {withUi?: boolean; allowCustomOutputDir?: boolean} = {}) => {
	const app = express();
	app.use((_req, _res, next) => {
		touchActivity();
		next();
	});
	app.use(localSecurityGuard);
	app.use(express.json({limit: '32mb'}));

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

	app.post('/api/render', (req, res) => {
		try {
			const config = validateVideoConfig(req.body?.config);
			const rawScale = req.body?.scale;
			const scale = rawScale === undefined ? (config.advanced?.resolution ?? 1) : Number(rawScale);
			if (!Number.isFinite(scale) || scale < 0.25 || scale > 2) {
				throw new ValidationError('scale 必须在 0.25 到 2 之间。');
			}
			let outDir: string | undefined;
			if (req.body?.outputDir !== undefined) {
				if (!opts.allowCustomOutputDir) {
					throw new ValidationError('生产模式不允许自定义输出目录。');
				}
				const candidate = path.resolve(ROOT, String(req.body.outputDir));
				if (!isPathInside(OUT_ROOT, candidate, true)) {
					throw new ValidationError('输出目录只能在项目 out/ 下。');
				}
				outDir = candidate;
			}
			const job = startRender(config, {scale, outputDir: outDir});
			res.json(job);
		} catch (e) {
			const status = e instanceof ValidationError ? 400 : 409;
			res.status(status).json({error: e instanceof Error ? e.message : String(e)});
		}
	});

	app.get('/api/render/:id', (req, res) => {
		const job = getJob(req.params.id);
		if (!job) res.status(404).json({error: '找不到这个渲染任务。'});
		else res.json(job);
	});

	// 在文件管理器里定位成片（兼容 macOS / Windows / Linux）；只允许输出目录内已存在的文件
	app.post('/api/reveal', (req, res) => {
		const rawPath = typeof req.body?.path === 'string' ? req.body.path : '';
		if (!rawPath) {
			res.status(400).json({error: '缺少文件路径。'});
			return;
		}
		const p = path.resolve(rawPath);
		if (!existsSync(p) || !isPathInside(OUTPUT_DIR, p, false)) {
			res.status(400).json({error: '只能打开输出目录里的文件。'});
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
		console.log(`路线地图工作台已启动：${url}`);
		if (!process.env.NO_OPEN) openInBrowser(url);
	});

	const shutdown = (reason: string) => {
		console.log(`正在关闭工作台服务（${reason}）…`);
		server.close(() => process.exit(0));
		setTimeout(() => process.exit(0), 2000).unref();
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
