import {describe, expect, it} from 'vitest';
import {validateVideoConfig} from '../server/validate';
import {sampleState, toVideoConfig} from '../src/app/state';
import {sampleConfig} from '../src/samples';
import {isHeicBuffer, parseJpegExif, parsePhotoExif} from '../src/shared/exif';
import {matchPhotoToRoute} from '../src/shared/photoMatch';
import type {LngLat, TelemetrySeries} from '../src/video/config';
import {getTimeline} from '../src/video/timeline';

// 构造含 APP1 EXIF（DateTimeOriginal + OffsetTimeOriginal + GPS 经纬度）的最小合法 JPEG 二进制
const buildSampleExifJpeg = (opts: {dateTime: string; offset: string; lat: number; lng: number}): ArrayBuffer => {
	const bytes: number[] = [];
	const pushU16BE = (n: number) => bytes.push((n >> 8) & 0xff, n & 0xff);
	const pushU16LE = (n: number) => bytes.push(n & 0xff, (n >> 8) & 0xff);
	const pushU32LE = (n: number) => bytes.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff);
	const pushStr = (s: string) => {
		for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
		bytes.push(0);
	};

	// TIFF body (little-endian)
	const tiff: number[] = [];
	const tU16 = (n: number) => tiff.push(n & 0xff, (n >> 8) & 0xff);
	const tU32 = (n: number) => tiff.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff);
	const writeEntry = (tag: number, type: number, count: number, valueOrOffset: number) => {
		tU16(tag);
		tU16(type);
		tU32(count);
		tU32(valueOrOffset);
	};

	// Header: 'II', 42, IFD0 at offset 8
	tiff.push(0x49, 0x49);
	tU16(42);
	tU32(8);

	// IFD0 at 8: 2 entries (ExifIFDPointer, GPSInfoIFDPointer) -> size = 2 + 24 + 4 = 30 -> ends at 38
	const exifIfdOffset = 38;
	// Exif IFD: 2 entries (DateTimeOriginal, OffsetTimeOriginal) -> size = 2 + 24 + 4 = 30 -> ends at 68
	const gpsIfdOffset = 68;
	// GPS IFD: 4 entries (LatRef, Lat, LngRef, Lng) -> size = 2 + 48 + 4 = 54 -> ends at 122
	const dataStart = 122;

	const dateBytes = opts.dateTime.length + 1;
	const offsetBytes = opts.offset.length + 1;
	const dateOff = dataStart;
	const offStrOff = dateOff + dateBytes;
	const latOff = offStrOff + offsetBytes;
	const lngOff = latOff + 24;

	// IFD0
	tU16(2);
	writeEntry(0x8769, 4, 1, exifIfdOffset);
	writeEntry(0x8825, 4, 1, gpsIfdOffset);
	tU32(0);

	// Exif IFD
	tU16(2);
	writeEntry(0x9003, 2, dateBytes, dateOff);
	writeEntry(0x9011, 2, offsetBytes, offStrOff);
	tU32(0);

	// GPS IFD
	tU16(4);
	// LatRef ('N\0') inline in 4 bytes
	writeEntry(0x0001, 2, 2, (opts.lat >= 0 ? 'N' : 'S').charCodeAt(0));
	writeEntry(0x0002, 5, 3, latOff);
	writeEntry(0x0003, 2, 2, (opts.lng >= 0 ? 'E' : 'W').charCodeAt(0));
	writeEntry(0x0004, 5, 3, lngOff);
	tU32(0);

	// Data section
	for (const ch of opts.dateTime) tiff.push(ch.charCodeAt(0));
	tiff.push(0);
	for (const ch of opts.offset) tiff.push(ch.charCodeAt(0));
	tiff.push(0);

	const writeDms = (degVal: number) => {
		const abs = Math.abs(degVal);
		const d = Math.floor(abs);
		const mFloat = (abs - d) * 60;
		const m = Math.floor(mFloat);
		const s = Math.round((mFloat - m) * 60 * 100);
		tU32(d);
		tU32(1);
		tU32(m);
		tU32(1);
		tU32(s);
		tU32(100);
	};
	writeDms(opts.lat);
	writeDms(opts.lng);

	// Wrap in JPEG SOI + APP1 + EOI
	pushU16BE(0xffd8);
	pushU16BE(0xffe1);
	pushU16BE(2 + 6 + tiff.length);
	pushStr('Exif\0');
	for (const b of tiff) bytes.push(b);
	pushU16BE(0xffd9);
	// suppress unused helper warning
	void pushU16LE;
	void pushU32LE;
	return new Uint8Array(bytes).buffer;
};

describe('沿途照片 EXIF 解析、点位匹配与服务端校验', () => {
	it('正确解析 JPEG EXIF 拍摄时间与 GPS 经纬度', () => {
		const buf = buildSampleExifJpeg({
			dateTime: '2026:03:15 09:30:00',
			offset: '+08:00',
			lat: 30.6576,
			lng: 104.0778,
		});
		const exif = parseJpegExif(buf);
		expect(exif.takenAtMs).toBe(Date.parse('2026-03-15T09:30:00+08:00'));
		expect(exif.takenAtLabel).toBe('09:30');
		expect(exif.lngLat?.[0]).toBeCloseTo(104.0778, 3);
		expect(exif.lngLat?.[1]).toBeCloseTo(30.6576, 3);
	});

	it('正确识别苹果 HEIC 容器并提取内置 EXIF 拍摄时间与 GPS', () => {
		// 复用上述合法 APP1 Exif\0\0 + TIFF 负载，封装进 ISOBMFF ftyp(heic) + mdat 盒
		const jpegBuf = new Uint8Array(
			buildSampleExifJpeg({
				dateTime: '2026:03:15 10:15:00',
				offset: '+08:00',
				lat: 30.6812,
				lng: 104.1195,
			}),
		);
		// 从 JPEG 中截出 "Exif\0\0..." 载荷（跳过 SOI 2B + APP1 marker/len 4B，去掉末尾 EOI 2B）
		const exifPayload = jpegBuf.slice(6, jpegBuf.length - 2);
		const ftyp = new Uint8Array([
			0, 0, 0, 24, // size 24
			0x66, 0x74, 0x79, 0x70, // 'ftyp'
			0x68, 0x65, 0x69, 0x63, // 'heic'
			0, 0, 0, 0, // minor_version
			0x6d, 0x69, 0x66, 0x31, // 'mif1'
			0x68, 0x65, 0x69, 0x63, // 'heic'
		]);
		const heic = new Uint8Array(ftyp.length + 12 + exifPayload.length);
		heic.set(ftyp, 0);
		heic.set([0, 0, 0, 0, 0x6d, 0x64, 0x61, 0x74, 0, 0, 0, 6], ftyp.length); // mdat + 4B exif offset
		heic.set(exifPayload, ftyp.length + 12);

		expect(isHeicBuffer(heic.buffer)).toBe(true);
		const exif = parsePhotoExif(heic.buffer);
		expect(exif.takenAtMs).toBe(Date.parse('2026-03-15T10:15:00+08:00'));
		expect(exif.takenAtLabel).toBe('10:15');
		expect(exif.lngLat?.[0]).toBeCloseTo(104.1195, 3);
		expect(exif.lngLat?.[1]).toBeCloseTo(30.6812, 3);
	});

	it('时间优先匹配能准确区分折返路线的去程与回程，缺失时间时按 GPS 兜底', () => {
		// 折返路线：A -> B -> A
		const coords: LngLat[] = [
			[104.06, 30.65],
			[104.08, 30.65],
			[104.1, 30.65],
			[104.08, 30.65],
			[104.06, 30.65],
		];
		const startUnixS = Math.floor(Date.parse('2026-03-15T08:00:00+08:00') / 1000);
		const telemetry: TelemetrySeries = {
			fractions: [0, 0.25, 0.5, 0.75, 1],
			startUnixS,
			elapsedS: [0, 900, 1800, 2700, 3600],
		};

		// 在回程（08:45，即 elapsedS=2700s -> fraction=0.75）拍摄，虽然坐标与去程重合，时间匹配应落到 0.75
		const byTime = matchPhotoToRoute(
			{takenAtMs: Date.parse('2026-03-15T08:45:00+08:00'), takenAtLabel: '08:45', lngLat: [104.08, 30.65]},
			{coordinates: coords, telemetry},
		);
		expect(byTime.matched).toBe(true);
		expect(byTime.matchBy).toBe('time');
		expect(byTime.trackFraction).toBeCloseTo(0.75, 2);

		// 无时间但有 GPS（距路线 <= 1km），投影到中点附近
		const byGps = matchPhotoToRoute({lngLat: [104.1, 30.6505]}, {coordinates: coords, telemetry});
		expect(byGps.matched).toBe(true);
		expect(byGps.matchBy).toBe('gps');
		expect(byGps.trackFraction).toBeCloseTo(0.5, 2);

		// GPS 距离过远（> 1km）且无时间，返回无法定位而非乱放位置
		const farGps = matchPhotoToRoute({lngLat: [105.0, 31.5]}, {coordinates: coords, telemetry});
		expect(farGps.matched).toBe(false);
		expect(farGps.matchBy).toBe('unmatched');
		expect(farGps.trackFraction).toBeNull();
		if (!farGps.matched) {
			expect(farGps.reason).toBe('gps-too-far');
		}
	});

	it('非本次骑行照片（时间超范围或时间与 GPS 冲突）及无元数据照片不会乱放位置，且不进入视频配置', () => {
		const coords: LngLat[] = [
			[104.06, 30.65],
			[104.08, 30.65],
			[104.1, 30.65],
		];
		const startUnixS = Math.floor(Date.parse('2026-03-15T08:00:00+08:00') / 1000);
		const telemetry: TelemetrySeries = {
			fractions: [0, 0.5, 1],
			startUnixS,
			elapsedS: [0, 1800, 3600],
		};

		// 1. 其他日期拍摄的照片，即使 GPS 就在路线正上方，也不应误走 GPS 匹配
		const otherDayNearRoute = matchPhotoToRoute(
			{
				takenAtMs: Date.parse('2026-03-10T08:30:00+08:00'),
				takenAtLabel: '08:30',
				takenAtDateLabel: '2026-03-10 08:30',
				lngLat: [104.08, 30.65],
			},
			{coordinates: coords, telemetry},
		);
		expect(otherDayNearRoute.matched).toBe(false);
		expect(otherDayNearRoute.trackFraction).toBeNull();
		if (!otherDayNearRoute.matched) {
			expect(otherDayNearRoute.reason).toBe('time-out-of-range');
			expect(otherDayNearRoute.reasonText).toContain('2026-03-10 08:30');
		}

		// 2. 时间恰好落在骑行窗口内，但 GPS 在很远的城市 -> 交叉校验拦下
		const timeMatchFarGps = matchPhotoToRoute(
			{
				takenAtMs: Date.parse('2026-03-15T08:30:00+08:00'),
				takenAtLabel: '08:30',
				lngLat: [116.397, 39.908],
			},
			{coordinates: coords, telemetry},
		);
		expect(timeMatchFarGps.matched).toBe(false);
		expect(timeMatchFarGps.trackFraction).toBeNull();
		if (!timeMatchFarGps.matched) {
			expect(timeMatchFarGps.reason).toBe('time-gps-mismatch');
		}

		// 3. 完全无 EXIF 时间和 GPS（如微信压缩图/截图） -> 无法定位
		const noMeta = matchPhotoToRoute({}, {coordinates: coords, telemetry});
		expect(noMeta.matched).toBe(false);
		expect(noMeta.trackFraction).toBeNull();
		if (!noMeta.matched) {
			expect(noMeta.reason).toBe('no-metadata');
		}

		// 4. toVideoConfig 自动过滤未定位照片（trackFraction === null），只保留已定位或用户手动设置位置的照片
		const st = sampleState('chengdu');
		st.photos = [
			{
				id: 'unmatched-1',
				src: 'data:image/jpeg;base64,/9j/4AAQ==',
				trackFraction: null,
				matchBy: 'unmatched',
				unmatchedReason: '照片缺少拍摄时间与 GPS 定位',
			},
			{
				id: 'placed-1',
				src: 'data:image/jpeg;base64,/9j/4AAQ==',
				trackFraction: 0.4,
				matchBy: 'manual',
			},
		];
		const videoCfg = toVideoConfig(st);
		expect(videoCfg?.photos).toHaveLength(1);
		expect(videoCfg?.photos?.[0].id).toBe('placed-1');
		expect(videoCfg?.photos?.[0].trackFraction).toBe(0.4);
	});

	it('validateVideoConfig 校验 photos 数组并拦截非法图片链接', () => {
		const base = sampleConfig('chengdu');
		const valid = validateVideoConfig({
			...base,
			photos: [
				{
					id: 'p1',
					src: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
					trackFraction: 0.42,
					caption: '垭口打卡',
					takenAt: '09:30',
					matchBy: 'time',
				},
			],
		});
		expect(valid.photos).toHaveLength(1);
		expect(valid.photos?.[0].caption).toBe('垭口打卡');

		expect(() =>
			validateVideoConfig({
				...base,
				photos: [{id: 'p2', src: 'https://evil.example/a.jpg', trackFraction: 0.5}],
			}),
		).toThrow();
	});

	it('到达照片点位时时间轴平滑停顿，结尾聚簇自动合并同位置多张照片', () => {
		const base = sampleConfig('chengdu');
		const cfg = {
			...base,
			durationS: 14,
			photos: [
				{id: 'a1', src: 'data:image/jpeg;base64,/9j/4AAQ==', trackFraction: 0.35},
				{id: 'a2', src: 'data:image/jpeg;base64,/9j/4AAQ==', trackFraction: 0.355}, // 同位置第二张
				{id: 'b1', src: 'data:image/jpeg;base64,/9j/4AAQ==', trackFraction: 0.78}, // 远端另一位置
			],
		};
		const tl = getTimeline(cfg);
		expect(tl.PHOTO_SCHEDULE).toHaveLength(3);
		// a1 与 a2 属于同一停顿点位（clusterSize = 2）
		expect(tl.PHOTO_SCHEDULE[0].clusterSize).toBe(2);
		expect(tl.PHOTO_SCHEDULE[1].clusterSize).toBe(2);
		expect(tl.PHOTO_SCHEDULE[2].clusterSize).toBe(1);

		// 在停顿窗口中段，progress 应保持静止在 ~0.35
		const midPause = Math.floor((tl.PHOTO_SCHEDULE[0].startFrame + tl.PHOTO_SCHEDULE[1].endFrame) / 2);
		const s1 = tl.getFrameState(midPause - 8);
		const s2 = tl.getFrameState(midPause + 8);
		expect(Math.abs(s2.progress - s1.progress)).toBeLessThan(0.001);
		expect(s1.progress).toBeCloseTo(0.35, 2);

		// 结尾地图悬浮小图聚簇：同位置的 a1/a2 合并为一个堆叠组，b1 独立成组
		expect(tl.PHOTO_MAP_CLUSTERS).toHaveLength(2);
		expect(tl.PHOTO_MAP_CLUSTERS[0].photoIds).toEqual(['a1', 'a2']);
		expect(tl.PHOTO_MAP_CLUSTERS[1].photoIds).toEqual(['b1']);
	});
});
