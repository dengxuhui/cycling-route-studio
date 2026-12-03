import {mkdtempSync, rmSync} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {createApp} from '../server/index';
import {buildRenderProfiles, executeWithFallback} from '../server/render';
import {resolveUpstreamTile, TileCache} from '../server/tileCache';
import {sampleConfig} from '../src/samples';
import {buildStyle} from '../src/video/mapStyle';
import {getTheme} from '../src/video/themes';
import {getTimeline} from '../src/video/timeline';

const GiB = 1024 ** 3;

describe('跨平台渲染配置与自动回退机制', () => {
	it('macOS 与 Windows 按硬件资源计算合理并发，并生成三级回退链', () => {
		const mac1080 = buildRenderProfiles({
			platform: 'darwin',
			cpus: 10,
			totalMemBytes: 16 * GiB,
			scale: 1,
			totalFrames: 360,
		});
		expect(mac1080.map((p) => p.name)).toEqual(['accelerated', 'angle-safe', 'swangle-fallback']);
		expect(mac1080[0]).toMatchObject({gl: 'angle', concurrency: 4, hardwareAcceleration: 'if-possible', x264Preset: 'fast'});
		expect(mac1080[1]).toMatchObject({gl: 'angle', concurrency: 1, hardwareAcceleration: 'disable'});
		expect(mac1080[2]).toMatchObject({gl: 'swangle', concurrency: 1, hardwareAcceleration: 'disable'});

		const mac4k = buildRenderProfiles({
			platform: 'darwin',
			cpus: 10,
			totalMemBytes: 16 * GiB,
			scale: 2,
			totalFrames: 360,
		});
		expect(mac4k[0].concurrency).toBe(2);

		const win1080 = buildRenderProfiles({
			platform: 'win32',
			cpus: 12,
			totalMemBytes: 32 * GiB,
			scale: 1,
			totalFrames: 360,
		});
		expect(win1080[0]).toMatchObject({gl: 'angle', concurrency: 3, hardwareAcceleration: 'if-possible'});

		const winLowMem = buildRenderProfiles({
			platform: 'win32',
			cpus: 8,
			totalMemBytes: 6 * GiB,
			scale: 1,
			totalFrames: 360,
		});
		expect(winLowMem[0].concurrency).toBe(1);

		const shortClip = buildRenderProfiles({
			platform: 'darwin',
			cpus: 12,
			totalMemBytes: 32 * GiB,
			scale: 1,
			totalFrames: 30,
		});
		expect(shortClip[0].concurrency).toBe(1);

		const envOverride = buildRenderProfiles({
			platform: 'win32',
			cpus: 4,
			totalMemBytes: 8 * GiB,
			scale: 2,
			totalFrames: 30,
			envConcurrency: '3',
		});
		expect(envOverride[0].concurrency).toBe(3);
	});

	it('加速档失败时按顺序回退到安全档与 swangle 兜底档', async () => {
		const profiles = buildRenderProfiles({
			platform: 'win32',
			cpus: 8,
			totalMemBytes: 16 * GiB,
			scale: 1,
			totalFrames: 180,
		});
		const tried: string[] = [];
		const fallbacks: string[] = [];

		const res = await executeWithFallback(
			profiles,
			async (p) => {
				tried.push(p.name);
				if (p.name !== 'swangle-fallback') throw new Error(`${p.name} boom`);
				return 'ok';
			},
			(failed, next) => {
				fallbacks.push(`${failed.name}->${next.name}`);
			},
		);

		expect(res.result).toBe('ok');
		expect(res.usedProfile.name).toBe('swangle-fallback');
		expect(res.usedIndex).toBe(2);
		expect(tried).toEqual(['accelerated', 'angle-safe', 'swangle-fallback']);
		expect(fallbacks).toEqual(['accelerated->angle-safe', 'angle-safe->swangle-fallback']);
	});

	it('用户主动取消时直接中止，不触发降级回退', async () => {
		const profiles = buildRenderProfiles({
			platform: 'darwin',
			cpus: 8,
			totalMemBytes: 16 * GiB,
			scale: 1,
			totalFrames: 180,
		});
		const tried: string[] = [];
		const fallbacks: string[] = [];

		await expect(
			executeWithFallback(
				profiles,
				async (p) => {
					tried.push(p.name);
					throw new Error('user canceled');
				},
				(failed, next) => {
					fallbacks.push(`${failed.name}->${next.name}`);
				},
				() => true,
			),
		).rejects.toThrow('user canceled');

		expect(tried).toEqual(['accelerated']);
		expect(fallbacks).toEqual([]);
	});

	it('POST /api/render/:id/cancel 对不存在任务返回 404', async () => {
		const app = await createApp({withUi: false});
		const server = app.listen(0, '127.0.0.1');
		await new Promise((r) => server.once('listening', r));
		const {port} = server.address() as {port: number};
		try {
			const status = await new Promise<number>((resolve, reject) => {
				const r = http.request(
					{host: '127.0.0.1', port, path: '/api/render/no-such-job/cancel', method: 'POST', headers: {Host: `127.0.0.1:${port}`}},
					(res) => {
						res.resume();
						resolve(res.statusCode ?? 0);
					},
				);
				r.on('error', reject);
				r.end();
			});
			expect(status).toBe(404);
		} finally {
			server.close();
		}
	});
});

describe('本地瓦片与字体缓存代理', () => {
	it('严格白名单校验参数，拒绝越界坐标与非法字体名', () => {
		expect(resolveUpstreamTile('omt', {z: '14', x: '12915', y: '6712'})?.url).toBe(
			'https://tiles.openfreemap.org/planet/20261101_080013_pt/14/12915/6712.pbf',
		);
		expect(resolveUpstreamTile('dem', {z: '12', x: '3228', y: '1678'})?.url).toBe(
			'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/3228/1678.png',
		);
		expect(resolveUpstreamTile('fonts', {fontstack: 'Noto Sans Bold', range: '0-255'})?.url).toBe(
			'https://tiles.openfreemap.org/fonts/Noto%20Sans%20Bold/0-255.pbf',
		);
		expect(resolveUpstreamTile('omt', {z: '25', x: '0', y: '0'})).toBeNull();
		expect(resolveUpstreamTile('omt', {z: '2', x: '99', y: '0'})).toBeNull();
		expect(resolveUpstreamTile('fonts', {fontstack: '../etc/passwd', range: '0-255'})).toBeNull();
		expect(resolveUpstreamTile('fonts', {fontstack: 'Noto Sans', range: 'abc'})).toBeNull();
	});

	it('并发请求自动合并去重，并持久化到磁盘供后续实例零网络命中', async () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), 'crs-tile-test-'));
		let fetches = 0;
		const payload = Buffer.from([1, 2, 3, 4, 5, 6]);
		const mockFetch: typeof fetch = async () => {
			fetches++;
			await new Promise((r) => setTimeout(r, 15));
			return new Response(payload, {status: 200, headers: {'content-type': 'application/x-protobuf'}});
		};
		try {
			const c1 = new TileCache({dir, fetchImpl: mockFetch});
			const results = await Promise.all([
				c1.get('omt:14:1:2', 'https://example.test/14/1/2.pbf', 'application/x-protobuf'),
				c1.get('omt:14:1:2', 'https://example.test/14/1/2.pbf', 'application/x-protobuf'),
				c1.get('omt:14:1:2', 'https://example.test/14/1/2.pbf', 'application/x-protobuf'),
			]);
			expect(fetches).toBe(1);
			for (const r of results) {
				expect(r.status).toBe(200);
				expect(Buffer.compare(r.body, payload)).toBe(0);
			}
			// 等待异步落盘完成后，用全新的 TileCache 实例验证磁盘命中
			await new Promise((r) => setTimeout(r, 50));
			const c2 = new TileCache({dir, fetchImpl: mockFetch});
			const diskHit = await c2.get('omt:14:1:2', 'https://example.test/14/1/2.pbf', 'application/x-protobuf');
			expect(fetches).toBe(1);
			expect(Buffer.compare(diskHit.body, payload)).toBe(0);
		} finally {
			rmSync(dir, {recursive: true, force: true});
		}
	});

	it('mapStyle 仅接受本机环回代理地址，否则回退到原始 HTTPS 上游', () => {
		const cfg = sampleConfig('chengdu');
		const tlDirect = getTimeline(cfg);
		const styleDirect = buildStyle(getTheme('terrain'), tlDirect);
		expect(styleDirect.glyphs).toBe('https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf');

		const tlLocal = {...tlDirect, cfg: {...tlDirect.cfg, __tileProxyBase: 'http://127.0.0.1:5317'} as typeof tlDirect.cfg};
		const styleLocal = buildStyle(getTheme('terrain'), tlLocal);
		expect(styleLocal.glyphs).toBe('http://127.0.0.1:5317/api/tiles/fonts/{fontstack}/{range}.pbf');
		expect((styleLocal.sources.omt as {tiles: string[]}).tiles[0]).toBe('http://127.0.0.1:5317/api/tiles/omt/{z}/{x}/{y}.pbf');
		expect((styleLocal.sources.dem as {tiles: string[]}).tiles[0]).toBe('http://127.0.0.1:5317/api/tiles/dem/{z}/{x}/{y}.png');

		const tlEvil = {...tlDirect, cfg: {...tlDirect.cfg, __tileProxyBase: 'https://evil.example'} as typeof tlDirect.cfg};
		const styleEvil = buildStyle(getTheme('day'), tlEvil);
		expect(styleEvil.glyphs).toBe('https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf');
	});

	it('/api/tiles 允许环回端口跨源读取（供无头渲染），但拒绝外部 Origin', async () => {
		const app = await createApp({withUi: false});
		const server = app.listen(0, '127.0.0.1');
		await new Promise((r) => server.once('listening', r));
		const {port} = server.address() as {port: number};
		const get = (reqPath: string, headers: Record<string, string>) =>
			new Promise<{status: number; acao?: string}>((resolve, reject) => {
				const r = http.request({host: '127.0.0.1', port, path: reqPath, method: 'GET', headers}, (res) => {
					res.resume();
					resolve({
						status: res.statusCode ?? 0,
						acao: typeof res.headers['access-control-allow-origin'] === 'string' ? res.headers['access-control-allow-origin'] : undefined,
					});
				});
				r.on('error', reject);
				r.end();
			});
		try {
			const evil = await get('/api/tiles/omt/99/0/0.pbf', {
				Host: `127.0.0.1:${port}`,
				Origin: 'https://evil.example',
			});
			expect(evil.status).toBe(403);

			// 合法环回 Origin（模拟 Remotion 渲染端口）通过安全校验，进入参数校验返回 400 并附带 CORS 头
			const loopback = await get('/api/tiles/omt/99/0/0.pbf', {
				Host: `127.0.0.1:${port}`,
				Origin: 'http://localhost:3999',
				'Sec-Fetch-Site': 'cross-site',
			});
			expect(loopback.status).toBe(400);
			expect(loopback.acao).toBe('http://localhost:3999');
		} finally {
			server.close();
		}
	});
});
