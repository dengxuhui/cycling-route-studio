import {describe, expect, it} from 'vitest';
import {validateVideoConfig} from '../server/validate';
import {sampleState, toVideoConfig} from '../src/app/state';
import {sampleConfig} from '../src/samples';
import {
	computePrivacyTrimBounds,
	cumulative,
	distanceMeters,
	interpolateAtDistance,
	mapFractionToTrimmed,
	trimRouteForPrivacy,
} from '../src/shared/track';
import {buildBikeRig, solveLegKnee} from '../src/video/bikeLayer';
import {DEFAULT_ADVANCED, normalizeAdvanced, type LngLat, type TelemetrySeries} from '../src/video/config';
import {getTheme} from '../src/video/themes';
import {computeBikeRates, getTimeline} from '../src/video/timeline';

// 构造一条约 10 km 的笔直测试轨迹（向正东延伸，每段 ~100 m，共 101 点）
const makeLinearRoute = (km = 10) => {
	const count = 101;
	const lat = 30.65;
	const degPerKm = 1 / (111.32 * Math.cos((lat * Math.PI) / 180));
	const coordinates: LngLat[] = Array.from({length: count}, (_, i) => [104.0 + (i / (count - 1)) * km * degPerKm, lat]);
	const cum = cumulative(coordinates);
	const totalM = Math.round(cum[cum.length - 1]);
	const fractions = cum.map((d) => d / cum[cum.length - 1]);
	const telemetry: TelemetrySeries = {
		fractions,
		startUnixS: 1773532800,
		elevation: fractions.map((f) => Math.round((500 + f * 200) * 10) / 10),
		grade: fractions.map(() => 2.0),
		hr: fractions.map((f) => Math.round(130 + f * 30)),
		speedKmh: fractions.map((f) => (f < 0.5 ? 18 : 36)),
		cadence: fractions.map(() => 85),
		elapsedS: fractions.map((f) => Math.round(f * 1800)),
	};
	return {
		coordinates,
		distanceMeters: totalM,
		source: 'iGPSPORT FIT',
		roads: [] as string[],
		elevation: {ascentMeters: 200, climbs: [[0.02, 0.2], [0.4, 0.7], [0.88, 0.98]] as [number, number][]},
		telemetry,
		summary: {
			rideId: 12345,
			totalDistanceM: totalM,
			movingTimeS: 1800,
			totalAscentM: 200,
			avgSpeedKmh: 27,
		},
	};
};

describe('类似 Strava 的起点/终点隐私截断', () => {
	it('normalizeAdvanced 正确归一化并钳位 privacyStartM / privacyEndM', () => {
		expect(normalizeAdvanced().privacyStartM).toBe(0);
		expect(normalizeAdvanced().privacyEndM).toBe(0);
		expect(normalizeAdvanced({privacyStartM: 500, privacyEndM: 1200})).toMatchObject({
			privacyStartM: 500,
			privacyEndM: 1200,
		});
		expect(normalizeAdvanced({privacyStartM: -100, privacyEndM: 99999})).toMatchObject({
			privacyStartM: 0,
			privacyEndM: 5000,
		});
	});

	it('无损截断起点与终点坐标、遥测与爬坡段，并保持服务端校验合法', () => {
		const route = makeLinearRoute(10);
		const origStart = route.coordinates[0];
		const origEnd = route.coordinates[route.coordinates.length - 1];

		const res = trimRouteForPrivacy(route, 1000, 1500);
		expect(res.bounds.trimmed).toBe(true);
		expect(res.bounds.startM).toBe(1000);
		expect(res.bounds.endM).toBe(1500);

		// 新起终点必须离原始起终点约 1000m / 1500m，不泄露原始住址
		expect(distanceMeters(origStart, res.route.coordinates[0])).toBeCloseTo(1000, -1);
		expect(distanceMeters(origEnd, res.route.coordinates[res.route.coordinates.length - 1])).toBeCloseTo(1500, -1);
		expect(res.route.distanceMeters).toBeGreaterThan(7300);
		expect(res.route.distanceMeters).toBeLessThan(7700);

		// 遥测进度重新归一化到 [0, 1]，且 elapsedS 从 0 开始、startUnixS 后移
		expect(res.route.telemetry?.fractions[0]).toBe(0);
		expect(res.route.telemetry?.fractions.at(-1)).toBe(1);
		expect(res.route.telemetry?.elapsedS?.[0]).toBe(0);
		expect(res.route.telemetry?.startUnixS).toBeGreaterThan(route.telemetry.startUnixS!);

		// 爬坡段正确裁剪：原 [0.88, 0.98] 完全在末尾 15% 隐藏区内，应被剔除；[0.02, 0.2] 应被截短保留后半
		const climbs = res.route.elevation?.climbs ?? [];
		expect(climbs.length).toBe(2);
		expect(climbs[0][0]).toBeCloseTo(0, 3);
		expect(climbs[0][1]).toBeCloseTo((0.2 - 0.1) / 0.75, 2);

		// 输出直接满足服务端 validateVideoConfig
		const baseCfg = sampleConfig('chengdu');
		const validated = validateVideoConfig({
			...baseCfg,
			advanced: {...DEFAULT_ADVANCED, privacyStartM: 1000, privacyEndM: 1500},
			route: {
				coordinates: res.route.coordinates,
				distanceMeters: res.route.distanceMeters,
				source: res.route.source,
				elevation: res.route.elevation,
				telemetry: res.route.telemetry,
				summary: res.route.summary,
			},
		});
		expect(validated.route.distanceMeters).toBe(res.route.distanceMeters);
	});

	it('短路线截断过多时自动等比缩减，始终保留合法最短里程', () => {
		const bounds = computePrivacyTrimBounds(1200, 1000, 1000);
		expect(bounds.trimmed).toBe(true);
		expect(1200 - bounds.startM - bounds.endM).toBeGreaterThanOrEqual(500);
		expect(bounds.startFraction).toBeLessThan(bounds.endFraction);
	});

	it('toVideoConfig 过滤隐藏区照片、重映射可见照片并更新起终点地标坐标', () => {
		const route = makeLinearRoute(10);
		const st = sampleState('chengdu');
		st.route = route;
		st.points = [
			{uid: 's', role: 'start', lngLat: route.coordinates[0], trackFraction: 0, landmark: true, name: '起点', en: ''},
			{uid: 'e', role: 'end', lngLat: route.coordinates[route.coordinates.length - 1], trackFraction: 1, landmark: true, name: '终点', en: ''},
		];
		st.advanced = {...DEFAULT_ADVANCED, privacyStartM: 1000, privacyEndM: 1000}; // 隐藏头尾各 10%
		st.photos = [
			{id: 'home-start', src: 'data:image/jpeg;base64,/9j/4AAQ==', trackFraction: 0.04, matchBy: 'time'},
			{id: 'mid-view', src: 'data:image/jpeg;base64,/9j/4AAQ==', trackFraction: 0.5, matchBy: 'time'},
			{id: 'home-end', src: 'data:image/jpeg;base64,/9j/4AAQ==', trackFraction: 0.96, matchBy: 'time'},
		];

		const cfg = toVideoConfig(st)!;
		expect(cfg.photos?.map((p) => p.id)).toEqual(['mid-view']);
		expect(cfg.photos?.[0].trackFraction).toBeCloseTo(0.5, 2);
		// 起终点地标不再包含原始住址坐标
		expect(cfg.landmarks[0].lngLat).toEqual(cfg.route.coordinates[0]);
		expect(cfg.landmarks[1].lngLat).toEqual(cfg.route.coordinates[cfg.route.coordinates.length - 1]);
		expect(distanceMeters(route.coordinates[0], cfg.landmarks[0].lngLat)).toBeGreaterThan(950);
		expect(mapFractionToTrimmed(0.04, 0.1, 0.9)).toBeNull();
	});
});

describe('3D 骑行小人速度匹配动画与骨骼运动学', () => {
	it('computeBikeRates 随骑行速度单调变化，支持停顿归零与下坡滑行', () => {
		expect(computeBikeRates(30, null, 0)).toEqual({pedalRate: 0, wheelRate: 0});
		expect(computeBikeRates(0, null, 1)).toEqual({pedalRate: 0, wheelRate: 0});

		const slow = computeBikeRates(10, null, 1);
		const cruise = computeBikeRates(28, null, 1);
		const fast = computeBikeRates(48, null, 1);
		expect(slow.wheelRate).toBeGreaterThan(0);
		expect(cruise.wheelRate).toBeGreaterThan(slow.wheelRate);
		expect(fast.wheelRate).toBeGreaterThan(cruise.wheelRate);
		expect(cruise.pedalRate).toBeGreaterThan(slow.pedalRate);
		expect(fast.pedalRate).toBeGreaterThan(cruise.pedalRate);

		// 极高速度上限封顶，防止 30fps 轮辐频闪倒转
		const extreme = computeBikeRates(90, null, 1);
		expect(extreme.wheelRate).toBeLessThanOrEqual(22);

		// 踏频传感器为 0 且车速 > 0 -> 下坡滑行（停踩但车轮继续转）
		const coasting = computeBikeRates(38, 0, 1);
		expect(coasting.pedalRate).toBe(0);
		expect(coasting.wheelRate).toBeGreaterThan(10);
	});

	it('时间轴按真实速度确定性积分动画相位，高速路段推进更快且照片停顿时静止', () => {
		const base = sampleConfig('chengdu');
		const buildWithSpeed = (spd: number) => ({
			...base,
			durationS: 12,
			route: {
				...base.route,
				telemetry: {
					fractions: [0, 0.5, 1],
					speedKmh: [spd, spd, spd],
				},
			},
		});

		const tlSlow = getTimeline(buildWithSpeed(12));
		const tlFast = getTimeline(buildWithSpeed(42));
		const midFrame = Math.floor(tlSlow.DURATION_FRAMES * 0.5);

		const sSlow = tlSlow.getFrameState(midFrame);
		const sFast = tlFast.getFrameState(midFrame);
		expect(sFast.bikeAnim.wheelPhase).toBeGreaterThan(sSlow.bikeAnim.wheelPhase * 2);
		expect(sFast.bikeAnim.pedalPhase).toBeGreaterThan(sSlow.bikeAnim.pedalPhase * 1.5);

		// 任意乱序抽帧结果完全确定一致
		expect(tlFast.getFrameState(midFrame).bikeAnim).toEqual(sFast.bikeAnim);

		// 照片停顿窗口内双腿与车轮平稳静止
		const withPhoto = {
			...buildWithSpeed(30),
			photos: [{id: 'p1', src: 'data:image/jpeg;base64,/9j/4AAQ==', trackFraction: 0.45}],
		};
		const tlPhoto = getTimeline(withPhoto);
		const slot = tlPhoto.PHOTO_SCHEDULE[0];
		const midPause = Math.floor((slot.startFrame + slot.endFrame) / 2);
		const p1 = tlPhoto.getFrameState(midPause - 5).bikeAnim;
		const p2 = tlPhoto.getFrameState(midPause + 5).bikeAnim;
		expect(p2.pedalRate).toBe(0);
		expect(p2.wheelRate).toBe(0);
		expect(p2.pedalPhase).toBeCloseTo(p1.pedalPhase, 5);
		expect(p2.wheelPhase).toBeCloseTo(p1.wheelPhase, 5);
	});

	it('2 骨解析 IK 保持腿部骨长不变、膝盖始终朝前弯曲，且 BikeRig 可完整驱动与释放', () => {
		const hipY = -0.135;
		const hipZ = 0.625;
		for (let i = 0; i < 16; i++) {
			const phase = (i / 16) * Math.PI * 2;
			const ankleY = -0.04 + 0.092 * Math.sin(phase) - 0.012 * Math.cos(phase);
			const ankleZ = 0.2 + 0.092 * Math.cos(phase) + 0.026;
			const [kneeY, kneeZ] = solveLegKnee(hipY, hipZ, ankleY, ankleZ, 0.275, 0.265);

			expect(Math.hypot(kneeY - hipY, kneeZ - hipZ)).toBeCloseTo(0.275, 3);
			expect(Math.hypot(ankleY - kneeY, ankleZ - kneeZ)).toBeCloseTo(0.265, 3);
			// 膝盖始终位于髋-踝连线的前方 (+Y)
			const midY = (hipY + ankleY) / 2;
			expect(kneeY).toBeGreaterThan(midY);
		}

		const rig = buildBikeRig(getTheme('toon'));
		rig.applyAnim({pedalPhase: 1.8, wheelPhase: 4.2, pedalRate: 11, wheelRate: 14, leanDeg: 7.5});
		expect(rig.rearWheel.rotation.x).toBeCloseTo(-4.2, 5);
		expect(rig.frontWheel.rotation.x).toBeCloseTo(-4.2, 5);
		expect(rig.chainring.rotation.x).toBeCloseTo(-1.8, 5);
		expect(rig.leanGroup.rotation.y).toBeCloseTo((7.5 * Math.PI) / 180, 5);
		rig.dispose();
	});
});

describe('照片悬浮地图坐标插值', () => {
	it('interpolateAtDistance 按精确累计里程在线段间平滑插值', () => {
		const pts: LngLat[] = [
			[104.0, 30.65],
			[104.02, 30.65],
			[104.04, 30.65],
		];
		const cum = cumulative(pts);
		const total = cum[cum.length - 1];
		expect(interpolateAtDistance(pts, cum, 0)).toEqual(pts[0]);
		expect(interpolateAtDistance(pts, cum, total)).toEqual(pts[2]);
		const mid = interpolateAtDistance(pts, cum, total * 0.25);
		expect(mid[0]).toBeCloseTo(104.01, 4);
		expect(mid[1]).toBeCloseTo(30.65, 4);
	});
});
