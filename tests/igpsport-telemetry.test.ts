import {describe, expect, it} from 'vitest';
import type {AddressInfo} from 'node:net';
import {createApp} from '../server/index';
import {makeTrackFromRecords, parseFitTrack} from '../src/shared/track';
import {sampleConfig} from '../src/samples';
import {DEFAULT_TELEMETRY_SHOW} from '../src/video/config';
import {buildDashboardItems} from '../src/video/Hud';
import {getTheme} from '../src/video/themes';
import {getTimeline} from '../src/video/timeline';

// 构造最小合法二进制 FIT 文件（含经纬度、海拔、心率、踏频、速度、功率、温度、时间戳）
const buildSampleFit = (points: {lat: number; lng: number; alt: number; hr: number; cad: number; speedMs: number; power: number; temp: number; ts: number}[]) => {
	// Definition message for global 20 (record), little endian, 9 fields
	const fields: [number, number, number][] = [
		[253, 4, 134], // timestamp uint32 (base 6)
		[0, 4, 133], // position_lat sint32 (base 5)
		[1, 4, 133], // position_long sint32 (base 5)
		[2, 2, 132], // altitude uint16 (base 4)
		[3, 1, 2], // heart_rate uint8 (base 2)
		[4, 1, 2], // cadence uint8 (base 2)
		[6, 2, 132], // speed uint16 (base 4)
		[7, 2, 132], // power uint16 (base 4)
		[13, 1, 1], // temperature sint8 (base 1)
	];
	const defLen = 6 + fields.length * 3;
	const recLen = 1 + fields.reduce((s, f) => s + f[1], 0);
	const dataSize = defLen + points.length * recLen;
	const headerSize = 14;
	const buf = new ArrayBuffer(headerSize + dataSize + 2);
	const v = new DataView(buf);
	const u8 = new Uint8Array(buf);

	// 14-byte FIT header
	v.setUint8(0, headerSize);
	v.setUint8(1, 0x10);
	v.setUint16(2, 2132, true);
	v.setUint32(4, dataSize, true);
	u8.set([0x2e, 0x46, 0x49, 0x54], 8); // ".FIT"

	let p = headerSize;
	// Definition header: local 0, def bit (0x40)
	v.setUint8(p++, 0x40);
	v.setUint8(p++, 0); // reserved
	v.setUint8(p++, 0); // little endian
	v.setUint16(p, 20, true);
	p += 2;
	v.setUint8(p++, fields.length);
	for (const [id, size, type] of fields) {
		v.setUint8(p++, id);
		v.setUint8(p++, size);
		v.setUint8(p++, type);
	}

	const toSemi = (deg: number) => Math.round((deg * 2147483648) / 180);
	for (const pt of points) {
		v.setUint8(p++, 0x00); // data record local 0
		v.setUint32(p, pt.ts, true);
		p += 4;
		v.setInt32(p, toSemi(pt.lat), true);
		p += 4;
		v.setInt32(p, toSemi(pt.lng), true);
		p += 4;
		v.setUint16(p, Math.round((pt.alt + 500) * 5), true);
		p += 2;
		v.setUint8(p++, pt.hr);
		v.setUint8(p++, pt.cad);
		v.setUint16(p, Math.round(pt.speedMs * 1000), true);
		p += 2;
		v.setUint16(p, pt.power, true);
		p += 2;
		v.setInt8(p++, pt.temp);
	}

	return buf;
};

describe('FIT 遥测解析与时间轴插值', () => {
	const pts = Array.from({length: 60}, (_, i) => ({
		lat: 30.65 + i * 0.0004,
		lng: 104.06 + i * 0.0002,
		alt: 500 + i * 2.5, // ~5% 连续爬坡
		hr: 135 + Math.round(i * 0.5),
		cad: 88 + (i % 6),
		speedMs: 8.5, // 30.6 km/h
		power: 210 + i * 2,
		temp: 22,
		ts: 1000000 + i * 5,
	}));
	const fitBuf = buildSampleFit(pts);

	it('完整提取心率、坡度、速度、踏频、功率、温度与真实用时', () => {
		const records = parseFitTrack(fitBuf);
		expect(records).toHaveLength(60);
		expect(records[0].hr).toBe(135);
		expect(records[0].power).toBe(210);
		expect(records[0].temperature).toBe(22);

		const track = makeTrackFromRecords(records, 'iGPSPORT FIT');
		expect(track.telemetry).toBeDefined();
		expect(track.telemetry!.hr?.[0]).toBe(135);
		expect(track.telemetry!.hr?.at(-1)).toBe(165);
		expect(track.telemetry!.grade?.some((g) => g !== null && g > 3)).toBe(true);
		expect(track.telemetry!.speedKmh?.[10]).toBeCloseTo(30.6, 1);
		expect(track.summary?.avgHr).toBeGreaterThan(140);
		expect(track.summary?.maxHr).toBe(165);
	});

	it('时间轴按帧插值真实遥测数据并覆盖模拟车速', () => {
		const records = parseFitTrack(fitBuf);
		const track = makeTrackFromRecords(records, 'iGPSPORT FIT');
		const cfg = {
			...sampleConfig('chengdu'),
			route: {
				coordinates: track.coordinates,
				distanceMeters: track.distanceMeters,
				source: track.source,
				elevation: track.elevation,
				telemetry: track.telemetry,
				summary: track.summary,
			},
			landmarks: [],
		};
		const tl = getTimeline(cfg);
		const mid = tl.getFrameState(Math.floor(tl.DURATION_FRAMES / 2));
		expect(mid.telemetry.heartRate).toBeGreaterThan(140);
		expect(mid.telemetry.gradePct).toBeGreaterThan(2);
		expect(mid.speedKmh).toBeCloseTo(30.6, 0);
		expect(mid.tripSeconds).toBeGreaterThan(50);
	});

	it('切换 telemetryShow 开关时底部仪表盘指标列表实时变化（含遥测与无遥测模式）', () => {
		const records = parseFitTrack(fitBuf);
		const track = makeTrackFromRecords(records, 'iGPSPORT FIT');
		const baseCfg = {
			...sampleConfig('chengdu'),
			route: {
				coordinates: track.coordinates,
				distanceMeters: track.distanceMeters,
				source: track.source,
				elevation: track.elevation,
				telemetry: track.telemetry,
				summary: track.summary,
			},
			landmarks: [],
		};
		const cached = getTimeline(baseCfg);
		const mid = cached.getFrameState(Math.floor(cached.DURATION_FRAMES / 2));
		const theme = getTheme(baseCfg.theme);

		// 模拟 TravelMap 合并最新 telemetryShow 到缓存时间轴
		const withPower = buildDashboardItems(
			{...cached, cfg: {...cached.cfg, telemetryShow: {...DEFAULT_TELEMETRY_SHOW, power: true, heartRate: false, elevationProfile: false}}},
			mid,
			theme,
		);
		expect(withPower.items.some((x) => x.key === 'power')).toBe(true);
		expect(withPower.items.some((x) => x.key === 'hr')).toBe(false);
		expect(withPower.showEleProfile).toBe(false);
		expect(withPower.items.find((x) => x.key === 'power')?.label).toBe('功率');
		expect(withPower.items.find((x) => x.key === 'speed')?.label).toBe('速度');

		// 无遥测数据的内置示例路线也应响应里程/进度/经纬度开关
		const sampleCfg = sampleConfig('chengdu');
		const sampleTl = getTimeline(sampleCfg);
		const sampleMid = sampleTl.getFrameState(Math.floor(sampleTl.DURATION_FRAMES / 2));
		const withCoords = buildDashboardItems(
			{...sampleTl, cfg: {...sampleTl.cfg, telemetryShow: {...DEFAULT_TELEMETRY_SHOW, distance: true, progress: false, coordinates: true}}},
			sampleMid,
			theme,
		);
		expect(withCoords.items.map((x) => x.key)).toEqual(['speed', 'dist', 'coord']);
		expect(withCoords.items.map((x) => x.label)).toEqual(['速度', '里程', '经纬']);
	});
});

describe('iGPSPORT 导入接口与扩展跨域白名单', () => {
	it('支持 chrome-extension 导入 FIT 并拉取会话，同时拦截恶意 Origin', async () => {
		const app = await createApp({withUi: false});
		const server = app.listen(0, '127.0.0.1');
		await new Promise((r) => server.once('listening', r));
		const {port} = server.address() as AddressInfo;
		const base = `http://127.0.0.1:${port}`;
		try {
			const pts = Array.from({length: 30}, (_, i) => ({
				lat: 30.65 + i * 0.0005,
				lng: 104.06 + i * 0.0003,
				alt: 500 + i * 2,
				hr: 150,
				cad: 92,
				speedMs: 9.0,
				power: 220,
				temp: 20,
				ts: 2000000 + i * 5,
			}));
			const fitBase64 = Buffer.from(buildSampleFit(pts)).toString('base64');

			// 恶意站点应被拦截
			const evilRes = await fetch(`${base}/api/igpsport/import`, {
				method: 'POST',
				headers: {'Content-Type': 'application/json', Origin: 'https://evil.example'},
				body: JSON.stringify({fitBase64}),
			});
			expect(evilRes.status).toBe(403);

			// Chrome 扩展应被允许
			const okRes = await fetch(`${base}/api/igpsport/import`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Origin: 'chrome-extension://abcdefghijklmnop',
					'Sec-Fetch-Site': 'cross-site',
				},
				body: JSON.stringify({
					rideId: 60031913,
					fitBase64,
					detail: {title: '周末拉练', avgHrm: 151, maxHrm: 168, avgSpeed: 8.742, totalAscent: 287},
				}),
			});
			expect(okRes.status).toBe(200);
			const imported = (await okRes.json()) as {sessionId: string; rideId: number; title: string};
			expect(imported.rideId).toBe(60031913);
			expect(imported.title).toBe('周末拉练');

			const sessRes = await fetch(`${base}/api/igpsport/session/${imported.sessionId}`);
			expect(sessRes.status).toBe(200);
			const sess = (await sessRes.json()) as {route: {telemetry?: {hr?: number[]}; summary?: {avgHr?: number}}};
			expect(sess.route.telemetry?.hr?.[0]).toBe(150);
			expect(sess.route.summary?.avgHr).toBe(151);
		} finally {
			server.close();
		}
	});
});
