// 本地服务：工作台页面（Vite 中间件）+ 接口。只监听 127.0.0.1，严格校验 Host/Origin，
// 禁止任何外部域名或跨站脚本访问本地接口与配置文件。
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import express, {type RequestHandler} from 'express';
import {createServer as createViteServer} from 'vite';
import {getIgpsportSession, getIgpsportSessionByRideId, getLatestIgpsportSession, importIgpsportActivity} from './igpsport';
import {getJob, OUTPUT_DIR, startRender} from './render';
import {isPathInside, validateVideoConfig, ValidationError} from './validate';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT_ROOT = path.join(ROOT, 'out');
const PORT = Number(process.env.PORT) || 5317;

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
	app.use(localSecurityGuard);
	app.use(express.json({limit: '32mb'}));

	app.get('/api/health', (_req, res) => res.json({ok: true, edition: 'cycling-route-studio-igpsport', outputDir: OUTPUT_DIR}));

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

	// 在 Finder 里定位成片；只允许输出目录内已存在的文件（防止符号链接与前缀绕过）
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
		execFile('open', ['-R', p], () => res.json({ok: true}));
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
	app.listen(PORT, '127.0.0.1', () => {
		const url = `http://127.0.0.1:${PORT}`;
		console.log(`路线地图工作台已启动：${url}`);
		if (!process.env.NO_OPEN) execFile('open', [url]);
	});
}
