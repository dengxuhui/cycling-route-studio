// 本地地图瓦片与字体缓存代理：仅白名单代理 OpenFreeMap 矢量瓦片、字体 PBF 与 AWS DEM 地形瓦片。
// 预览与无头导出共享同一份内存 LRU + 磁盘缓存，多并发渲染时自动合并重复上游请求，零画质损耗。
import {createHash} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {readFile, rename, rm, writeFile} from 'node:fs/promises';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {createAudioRouter} from './audio';

const OMT_BASE = 'https://tiles.openfreemap.org/planet/20261101_080013_pt';
const DEM_BASE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const FONTS_BASE = 'https://tiles.openfreemap.org/fonts';

const TILE_CACHE_DIR = path.join(os.tmpdir(), 'cycling-route-studio-tile-cache');
const MAX_MEM_BYTES = 64 * 1024 * 1024;
const NEGATIVE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;

export type TileResponse = {
	status: number;
	contentType: string;
	body: Buffer;
	expiresAt?: number;
};

type FetchLike = typeof fetch;

const isValidTileIndex = (v: string, max: number) => /^\d+$/.test(v) && Number(v) >= 0 && Number(v) <= max;
const FONTSTACK_RE = /^[A-Za-z0-9 ,._-]{1,120}$/;
const RANGE_RE = /^\d{1,6}-\d{1,6}$/;

export const resolveUpstreamTile = (
	kind: 'omt' | 'dem' | 'fonts',
	params: {z?: string; x?: string; y?: string; fontstack?: string; range?: string},
): {cacheKey: string; url: string; fallbackType: string} | null => {
	if (kind === 'omt' || kind === 'dem') {
		const {z = '', x = '', y = ''} = params;
		if (!isValidTileIndex(z, 20)) return null;
		const maxCoord = 2 ** Number(z);
		if (!isValidTileIndex(x, maxCoord) || !isValidTileIndex(y, maxCoord)) return null;
		if (kind === 'omt') {
			return {
				cacheKey: `omt:${z}:${x}:${y}`,
				url: `${OMT_BASE}/${z}/${x}/${y}.pbf`,
				fallbackType: 'application/x-protobuf',
			};
		}
		return {
			cacheKey: `dem:${z}:${x}:${y}`,
			url: `${DEM_BASE}/${z}/${x}/${y}.png`,
			fallbackType: 'image/png',
		};
	}
	const {fontstack = '', range = ''} = params;
	if (!FONTSTACK_RE.test(fontstack) || !RANGE_RE.test(range)) return null;
	return {
		cacheKey: `fonts:${fontstack}:${range}`,
		url: `${FONTS_BASE}/${encodeURIComponent(fontstack)}/${range}.pbf`,
		fallbackType: 'application/x-protobuf',
	};
};

const encodeDiskEntry = (entry: TileResponse): Buffer => {
	const meta = Buffer.from(JSON.stringify({status: entry.status, contentType: entry.contentType}), 'utf8');
	const len = Buffer.alloc(4);
	len.writeUInt32BE(meta.byteLength, 0);
	return Buffer.concat([len, meta, entry.body]);
};

const decodeDiskEntry = (buf: Buffer): TileResponse | null => {
	if (buf.byteLength < 4) return null;
	const metaLen = buf.readUInt32BE(0);
	if (metaLen <= 0 || metaLen > 4096 || 4 + metaLen > buf.byteLength) return null;
	try {
		const meta = JSON.parse(buf.subarray(4, 4 + metaLen).toString('utf8')) as {status?: number; contentType?: string};
		if (typeof meta.status !== 'number' || typeof meta.contentType !== 'string') return null;
		return {
			status: meta.status,
			contentType: meta.contentType,
			body: buf.subarray(4 + metaLen),
		};
	} catch {
		return null;
	}
};

export class TileCache {
	private readonly dir: string;
	private readonly fetchImpl: FetchLike;
	private readonly mem = new Map<string, TileResponse>();
	private readonly inFlight = new Map<string, Promise<TileResponse>>();
	private memBytes = 0;

	constructor(opts: {dir?: string; fetchImpl?: FetchLike} = {}) {
		this.dir = opts.dir ?? TILE_CACHE_DIR;
		this.fetchImpl = opts.fetchImpl ?? fetch;
		try {
			mkdirSync(this.dir, {recursive: true});
		} catch {
			/* 磁盘不可写时仍可走内存缓存 */
		}
	}

	private diskPath(cacheKey: string): string {
		const hash = createHash('sha256').update(cacheKey).digest('hex');
		return path.join(this.dir, hash.slice(0, 2), `${hash}.bin`);
	}

	private putMem(cacheKey: string, entry: TileResponse) {
		const prev = this.mem.get(cacheKey);
		if (prev) {
			this.memBytes -= prev.body.byteLength;
			this.mem.delete(cacheKey);
		}
		if (entry.body.byteLength > MAX_MEM_BYTES / 4) return;
		this.mem.set(cacheKey, entry);
		this.memBytes += entry.body.byteLength;
		while (this.memBytes > MAX_MEM_BYTES && this.mem.size > 1) {
			const oldestKey = this.mem.keys().next().value;
			if (oldestKey === undefined) break;
			const oldest = this.mem.get(oldestKey);
			this.mem.delete(oldestKey);
			if (oldest) this.memBytes -= oldest.body.byteLength;
		}
	}

	private async readDisk(cacheKey: string): Promise<TileResponse | null> {
		try {
			const raw = await readFile(this.diskPath(cacheKey));
			return decodeDiskEntry(raw);
		} catch {
			return null;
		}
	}

	private async writeDisk(cacheKey: string, entry: TileResponse): Promise<void> {
		const target = this.diskPath(cacheKey);
		const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
		try {
			mkdirSync(path.dirname(target), {recursive: true});
			await writeFile(tmp, encodeDiskEntry(entry));
			await rename(tmp, target);
		} catch {
			await rm(tmp, {force: true}).catch(() => {});
		}
	}

	async get(cacheKey: string, url: string, fallbackType: string): Promise<TileResponse> {
		const now = Date.now();
		const memHit = this.mem.get(cacheKey);
		if (memHit) {
			if (!memHit.expiresAt || memHit.expiresAt > now) {
				// 刷新 LRU 位置
				this.mem.delete(cacheKey);
				this.mem.set(cacheKey, memHit);
				return memHit;
			}
			this.memBytes -= memHit.body.byteLength;
			this.mem.delete(cacheKey);
		}

		const pending = this.inFlight.get(cacheKey);
		if (pending) return pending;

		const task = (async (): Promise<TileResponse> => {
			const diskHit = await this.readDisk(cacheKey);
			if (diskHit) {
				this.putMem(cacheKey, diskHit);
				return diskHit;
			}
			const res = await this.fetchImpl(url, {signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)});
			const body = Buffer.from(await res.arrayBuffer());
			const contentType = res.headers.get('content-type') || fallbackType;
			if (res.status === 200) {
				const entry: TileResponse = {status: 200, contentType, body};
				this.putMem(cacheKey, entry);
				void this.writeDisk(cacheKey, entry);
				return entry;
			}
			if (res.status === 204 || res.status === 404) {
				const entry: TileResponse = {
					status: res.status,
					contentType,
					body: Buffer.alloc(0),
					expiresAt: Date.now() + NEGATIVE_TTL_MS,
				};
				this.putMem(cacheKey, entry);
				return entry;
			}
			return {status: res.status, contentType, body};
		})();

		this.inFlight.set(cacheKey, task);
		try {
			return await task;
		} finally {
			this.inFlight.delete(cacheKey);
		}
	}
}

export const sharedTileCache = new TileCache();

const sendTile = async (
	cache: TileCache,
	resolved: ReturnType<typeof resolveUpstreamTile>,
	res: express.Response,
) => {
	if (!resolved) {
		res.status(400).end();
		return;
	}
	try {
		const entry = await cache.get(resolved.cacheKey, resolved.url, resolved.fallbackType);
		if (entry.status === 200) {
			res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
			res.setHeader('Content-Type', entry.contentType);
			res.status(200).send(entry.body);
			return;
		}
		if (entry.status === 204) {
			res.setHeader('Cache-Control', 'public, max-age=300');
			res.status(204).end();
			return;
		}
		res.status(entry.status).end();
	} catch {
		res.status(502).end();
	}
};

export const createTileCacheRouter = (cache: TileCache = sharedTileCache) => {
	const router = express.Router();
	router.get('/omt/:z/:x/:y.pbf', (req, res) => {
		void sendTile(cache, resolveUpstreamTile('omt', req.params), res);
	});
	router.get('/dem/:z/:x/:y.png', (req, res) => {
		void sendTile(cache, resolveUpstreamTile('dem', req.params), res);
	});
	router.get('/fonts/:fontstack/:range.pbf', (req, res) => {
		void sendTile(cache, resolveUpstreamTile('fonts', req.params), res);
	});
	return router;
};

let activeTileProxyBase: string | null = null;
let standaloneServer: http.Server | null = null;
let standaloneBasePromise: Promise<string> | null = null;

export const setActiveTileProxyBase = (baseUrl: string | null) => {
	activeTileProxyBase = baseUrl ? baseUrl.replace(/\/+$/, '') : null;
};

// 返回可用的本机瓦片缓存基址（工作台已监听时直接复用主服务，否则按需启动一个轻量环回代理）
export const ensureTileProxyBase = async (): Promise<string> => {
	if (activeTileProxyBase) return activeTileProxyBase;
	if (!standaloneBasePromise) {
		standaloneBasePromise = new Promise<string>((resolve, reject) => {
			const app = express();
			app.use((req, res, next) => {
				const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
				if (origin) {
					try {
						const u = new URL(origin);
						if (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]') {
							res.setHeader('Access-Control-Allow-Origin', origin);
							res.setHeader('Access-Control-Allow-Headers', 'Range');
							res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
						}
					} catch {
						/* ignore */
					}
				}
				next();
			});
			app.use('/api/tiles', createTileCacheRouter(sharedTileCache));
			app.use('/api/audio', createAudioRouter());
			const srv = app.listen(0, '127.0.0.1', () => {
				const {port} = srv.address() as AddressInfo;
				standaloneServer = srv;
				resolve(`http://127.0.0.1:${port}`);
			});
			srv.on('error', (err) => {
				standaloneBasePromise = null;
				reject(err);
			});
			srv.unref();
		});
	}
	return standaloneBasePromise;
};

export const closeStandaloneTileProxy = () => {
	if (standaloneServer) {
		standaloneServer.close();
		standaloneServer = null;
		standaloneBasePromise = null;
	}
};
