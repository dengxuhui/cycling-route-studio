// 单一事实来源：给定配置和帧号，纯函数算出相机、轨迹、车头、流光、地标和 HUD 数值。
// 地图层和 HUD 都只读这里，同一帧的数据完全一致，不存在“画面先走、轨迹后追”。
import * as turf from '@turf/turf';
import {Easing} from 'remotion';
import {FPS, normalizeAdvanced, type LabelAnchor, type LngLat, type VideoConfig} from './config';
import {getLayout, type Layout} from './layout';

type LineFeature = ReturnType<typeof turf.lineString>;
type LineCollection = ReturnType<typeof turf.featureCollection<LineFeature['geometry']>>;
type PointCollection = ReturnType<typeof turf.featureCollection<ReturnType<typeof turf.point>['geometry']>>;

export type Stop = {
	name: string;
	en: string;
	lngLat: LngLat;
	km: number;
	reachFrame: number;
	anchor: LabelAnchor;
};

export type CameraState = {
	center: LngLat;
	zoom: number;
	pitch: number;
	bearing: number;
	padding: {top: number; bottom: number; left: number; right: number};
};

export type FrameTelemetry = {
	heartRate: number | null;
	gradePct: number | null;
	elevationM: number | null;
	speedKmh: number | null;
	cadence: number | null;
	powerW: number | null;
	temperatureC: number | null;
	elapsedS: number | null;
};

export type PhotoScheduleItem = {
	photoId: string;
	trackFraction: number;
	startFrame: number;
	endFrame: number;
	indexInCluster: number;
	clusterSize: number;
};

export type PhotoMapCluster = {
	anchor: LngLat;
	photoIds: string[];
};

export type BikeAnimState = {
	pedalPhase: number; // 累计踩踏相位（弧度，随骑行速度/踏频确定性积分）
	wheelPhase: number; // 累计车轮转角（弧度，随骑行速度确定性积分）
	pedalRate: number; // 当前踩踏角速度（rad/s，0 表示静止或滑行）
	wheelRate: number; // 当前车轮角速度（rad/s）
	leanDeg: number; // 过弯倾角（度，右转正/左转负）
};

export type FrameState = {
	t: number;
	progress: number;
	pullProgress: number; // 收尾拉高进度 0–1
	km: number;
	head: LngLat;
	camera: CameraState;
	trace: LineFeature;
	climbTrace: LineCollection;
	flow: LineCollection;
	headFc: PointCollection;
	heading: number; // 车头朝向（度，从正北顺时针），3D 自行车用
	bikeAnim: BikeAnimState; // 3D 骑行小人逐帧动画状态（与真实骑行速度匹配）
	stopsFc: PointCollection;
	speedKmh: number;
	tripSeconds: number;
	telemetry: FrameTelemetry;
	activeStop: number; // 最近一个已到达地标的序号，-1 表示尚无
	summary: number; // 结尾总结卡出现进度 0–1
};

export type Timeline = ReturnType<typeof buildTimeline>;

// 片头 0.55s 起步，收尾拉高约 1.7s，再停留约 1.2s：穿行时长 = 总时长 - 3.45s
export const TRAVEL_OVERHEAD_S = 3.45;
const RAMP_IN = 0.18;
const RAMP_OUT = 0.2;
const AVG_SPEED_KMH = 36; // 模拟行车均速，用于 HUD 车速与行程时间
const PULSE_PERIOD_S = 1.1;
const FLOW_PERIOD_S = 1.6; // 流光走完已行进轨迹一次的时长
const TRAVEL_PITCH = 58;
const FINAL_PITCH = 32;
const LABEL_FADE = 18;
const CARD_LEAD = 0.12; // 起点卡片出现时刻（秒）

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const wrap180 = (d: number) => ((d + 540) % 360) - 180;
const smoothstep = (x: number) => x * x * (3 - 2 * x);
const introEase = Easing.bezier(0.5, 0, 0.15, 1);
const pullEase = Easing.inOut(Easing.cubic);
const burstEase = Easing.out(Easing.cubic);

const sampleSeries = (fractions: number[], arr: (number | null)[] | undefined, progress: number): number | null => {
	if (!arr || arr.length !== fractions.length || arr.length === 0) return null;
	const p = clamp01(progress);
	let lo = 0;
	let hi = fractions.length - 1;
	while (lo < hi) {
		const m = (lo + hi) >> 1;
		if (fractions[m] < p) lo = m + 1;
		else hi = m;
	}
	const i1 = lo;
	const i0 = Math.max(0, i1 - 1);
	const v0 = arr[i0];
	const v1 = arr[i1];
	if (v0 === null && v1 === null) return null;
	if (v0 === null) return v1;
	if (v1 === null) return v0;
	const span = fractions[i1] - fractions[i0];
	if (span <= 1e-6) return v1;
	const k = clamp01((p - fractions[i0]) / span);
	return lerp(v0, v1, k);
};

// 完整路线几何的稳定哈希，避免只改中间点时命中旧 Timeline 缓存或漏重建地图
export const routeGeometryHash = (coords: number[][]): string => {
	let h1 = 0x811c9dc5 >>> 0;
	let h2 = 0x9e3779b1 >>> 0;
	for (let i = 0; i < coords.length; i++) {
		const a = Math.round(coords[i][0] * 1e6) | 0;
		const b = Math.round(coords[i][1] * 1e6) | 0;
		h1 = Math.imul(h1 ^ a, 0x01000193) >>> 0;
		h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
		h2 = Math.imul(h2 ^ (a + i), 0x85ebca6b) >>> 0;
		h2 = Math.imul(h2 ^ (b - i), 0xc2b2ae35) >>> 0;
	}
	return `${coords.length}:${h1.toString(36)}-${h2.toString(36)}`;
};

// 按行进顺序在路线区间 [fromKm, toKm] 内寻找距离 pt 最近的投影点，
// 解决闭合环线/重复经过同一路段时终点被吸附回 km=0 的问题。
const projectInRange = (coords: LngLat[], cumKm: number[], pt: LngLat, cosLat: number, fromKm: number, toKm: number) => {
	const M = 111.32; // km per degree lat
	const toXY = (p: LngLat): [number, number] => [p[0] * M * cosLat, p[1] * M];
	const [px, py] = toXY(pt);
	let bestDist = Infinity;
	let bestKm = fromKm;
	let bestPt: LngLat = coords[0];

	for (let i = 0; i < coords.length - 1; i++) {
		const segStartKm = cumKm[i];
		const segEndKm = cumKm[i + 1];
		if (segEndKm < fromKm - 1e-6 || segStartKm > toKm + 1e-6) continue;
		const segLenKm = segEndKm - segStartKm;
		const a = coords[i];
		const b = coords[i + 1];
		const [ax, ay] = toXY(a);
		const [bx, by] = toXY(b);
		const dx = bx - ax;
		const dy = by - ay;
		const d2 = dx * dx + dy * dy;

		const uMin = segLenKm > 1e-9 ? clamp01((fromKm - segStartKm) / segLenKm) : 0;
		const uMax = segLenKm > 1e-9 ? clamp01((toKm - segStartKm) / segLenKm) : 1;
		let u = d2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / d2 : 0;
		u = Math.min(uMax, Math.max(uMin, u));

		const cx = ax + dx * u;
		const cy = ay + dy * u;
		const dist = Math.hypot(px - cx, py - cy);
		if (dist < bestDist) {
			bestDist = dist;
			bestKm = segStartKm + segLenKm * u;
			bestPt = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
		}
	}
	return {km: bestKm, lngLat: bestPt, distKm: bestDist};
};

// 帧域高斯平滑（按里程平滑不够：巡航约 2km/s，路口在 0.3s 内就过完）
export const gaussSmooth = (xs: number[], sigma: number) => {
	const r = Math.ceil(sigma * 3);
	const w = Array.from({length: 2 * r + 1}, (_, k) => Math.exp(-((k - r) ** 2) / (2 * sigma * sigma)));
	return xs.map((_, i) => {
		let s = 0;
		let sw = 0;
		for (let k = -r; k <= r; k++) {
			const j = Math.min(xs.length - 1, Math.max(0, i + k));
			s += xs[j] * w[k + r];
			sw += w[k + r];
		}
		return s / sw;
	});
};

// 按骑行速度（km/h）与可选真实踏频（rpm）计算 3D 骑行小人的踩踏与车轮角速度（rad/s）。
// motionGate ∈ [0, 1] 控制片头/片尾及照片停顿时的平滑启停；上限避开 30fps 频闪倒转。
export const computeBikeRates = (
	speedKmh: number,
	cadenceRpm: number | null,
	motionGate: number,
): {pedalRate: number; wheelRate: number} => {
	const gate = clamp01(motionGate);
	const v = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) : 0;
	if (gate <= 1e-4 || v <= 0.3) return {pedalRate: 0, wheelRate: 0};

	const wheelRate = Math.min(22, v * 0.38) * gate;
	const speedHz = Math.min(2.7, 0.45 + v * 0.044);

	let pedalHz = speedHz;
	if (typeof cadenceRpm === 'number' && Number.isFinite(cadenceRpm)) {
		if (cadenceRpm <= 1) {
			pedalHz = 0; // 有踏频传感器且为 0：下坡滑行，双腿保持平稳、车轮继续旋转
		} else {
			const cadenceHz = Math.max(0.55, Math.min(2.7, cadenceRpm / 60));
			pedalHz = speedHz * 0.65 + cadenceHz * 0.35;
		}
	}
	return {pedalRate: pedalHz * Math.PI * 2 * gate, wheelRate};
};

// 镜头动感 0–100 → 偏航跟随比例、偏航平滑强度、穿行缩放。50 对应已验证过的成片参数。
export const dynamicsParams = (dynamics: number) => {
	const s = clamp01(dynamics / 100);
	return {
		yawFollow: 0.1 + 0.7 * s,
		bearingSigma: 16 * (1.5 - s),
		travelZoom: 14.8 + 0.4 * (s - 0.5),
	};
};

// 起终点离得很近（环线）时，起点→终点方向没有意义，改用正北朝上
export const baseBearingFor = (coords: LngLat[], cosLat: number) => {
	const start = coords[0];
	const end = coords[coords.length - 1];
	const m = (a: LngLat, b: LngLat) => Math.hypot((a[0] - b[0]) * 111320 * cosLat, (a[1] - b[1]) * 111320);
	let far = 0;
	for (const c of coords) far = Math.max(far, m(start, c));
	if (m(start, end) < far * 0.35) return 0;
	return turf.bearing(turf.point(start), turf.point(end));
};

// 地图站名方位：在收尾全景的朝向下，找最近的邻居，把文字放到背离邻居的一侧
export const autoAnchors = (pts: LngLat[], bearingDeg: number, cosLat: number, spanM: number): LabelAnchor[] => {
	const b = (bearingDeg * Math.PI) / 180;
	const xy = pts.map(([lng, lat]) => {
		const e = lng * 111320 * cosLat;
		const n = lat * 111320;
		return {x: e * Math.cos(b) - n * Math.sin(b), y: e * Math.sin(b) + n * Math.cos(b)};
	});
	return xy.map((p, i) => {
		let best = -1;
		let bd = Infinity;
		xy.forEach((q, j) => {
			if (j === i) return;
			const d = Math.hypot(q.x - p.x, q.y - p.y);
			if (d < bd) {
				bd = d;
				best = j;
			}
		});
		if (best < 0 || bd > spanM * 0.3) return 'bottom';
		const dx = xy[best].x - p.x;
		const dy = xy[best].y - p.y;
		if (Math.abs(dy) > Math.abs(dx)) return dx >= 0 ? 'right' : 'left'; // 邻居在上下方：文字放左右
		return dy >= 0 ? 'top' : 'bottom'; // 邻居在左右方：邻居偏上则文字放下方
	});
};

// 已有累计里程可直接二分定位线段；180 秒 / 60fps 不必为每次取点扫描整条路线。
// 保留 Turf 的球面插值方式和原有轨迹几何。
export const indexedAlong = (coords: LngLat[], cumKm: number[], distance: number): LngLat => {
	const last = coords.length - 1;
	if (distance <= 0) return coords[0];
	if (distance >= cumKm[last]) return coords[last];
	let lo = 1;
	let hi = last;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (cumKm[mid] < distance) lo = mid + 1;
		else hi = mid;
	}
	if (distance === cumKm[lo]) return coords[lo];
	return turf.along(turf.lineString([coords[lo - 1], coords[lo]]), distance - cumKm[lo - 1]).geometry.coordinates as LngLat;
};

const buildTimeline = (cfg: VideoConfig) => {
	const L: Layout = getLayout(cfg.aspect);
	const coords = cfg.route.coordinates as LngLat[];
	const route = turf.lineString(coords);
	const cumKm: number[] = [0];
	for (let i = 1; i < coords.length; i++) {
		cumKm.push(cumKm[i - 1] + turf.distance(coords[i - 1], coords[i]));
	}
	const ROUTE_KM = cumKm[cumKm.length - 1] || turf.length(route);
	const START = coords[0];
	const END = coords[coords.length - 1];
	const meanLat = coords.reduce((s, c) => s + c[1], 0) / coords.length;
	const COS_LAT = Math.cos((meanLat * Math.PI) / 180);
	const DURATION_FRAMES = Math.round(FPS * cfg.durationS);
	const advanced = normalizeAdvanced(cfg.advanced);
 const dyn = dynamicsParams(cfg.dynamics);
 const travelZoom = Math.max(3, Math.min(19, dyn.travelZoom + advanced.cameraZoom - Math.max(0, Math.log2(ROUTE_KM / 80))));
	const travelSeconds = Math.max(2, cfg.durationS - TRAVEL_OVERHEAD_S);

	const T = {
		introEnd: 1.05,
		travelStart: 0.55,
		travelEnd: 0.55 + travelSeconds,
		pullStart: 0.15 + travelSeconds,
		pullEnd: 1.85 + travelSeconds,
	};

	// 梯形速度曲线：sin² 平滑加速 → 匀速巡航 → sin² 平滑减速。
	// 若存在沿途照片，则在照片点位插入平滑停顿区间（同位置多张合并停顿），总时长保持不变。
	const rampArea = (x: number) => x / 2 - Math.sin(Math.PI * x) / (2 * Math.PI);
	const PROFILE_AREA = 1 - RAMP_IN / 2 - RAMP_OUT / 2;
	const baseProgress = (u: number) => {
		const uc = clamp01(u);
		let area: number;
		if (uc < RAMP_IN) {
			area = RAMP_IN * rampArea(uc / RAMP_IN);
		} else if (uc <= 1 - RAMP_OUT) {
			area = RAMP_IN / 2 + (uc - RAMP_IN);
		} else {
			const x = (uc - (1 - RAMP_OUT)) / RAMP_OUT;
			area = RAMP_IN / 2 + (1 - RAMP_IN - RAMP_OUT) + RAMP_OUT * (0.5 - rampArea(1 - x));
		}
		return area / PROFILE_AREA;
	};
	const invertBaseProgress = (target: number) => {
		const f = clamp01(target);
		let lo = 0;
		let hi = 1;
		for (let i = 0; i < 24; i++) {
			const m = (lo + hi) * 0.5;
			if (baseProgress(m) < f) lo = m;
			else hi = m;
		}
		return (lo + hi) * 0.5;
	};

	// 按里程进度合并相近照片为停顿点位（2.5% 以内视为同点位）
	const sortedPhotos = [...(cfg.photos ?? [])].sort((a, b) => a.trackFraction - b.trackFraction);
	type PauseCluster = {fraction: number; u: number; photos: typeof sortedPhotos; holdS: number; startS: number; endS: number};
	const pauseClusters: PauseCluster[] = [];
	for (const p of sortedPhotos) {
		const f = Math.max(0.02, Math.min(0.97, p.trackFraction));
		const prev = pauseClusters.at(-1);
		if (prev && f - prev.fraction <= 0.025) {
			prev.photos.push(p);
		} else {
			pauseClusters.push({fraction: f, u: invertBaseProgress(f), photos: [p], holdS: 0, startS: 0, endS: 0});
		}
	}
	const rawPauseTotal = pauseClusters.reduce((s, c) => {
		const desired = 1.15 + Math.min(2, c.photos.length - 1) * 0.75;
		c.holdS = desired;
		return s + desired;
	}, 0);
	const maxPauseBudget = travelSeconds * 0.48;
	const pauseScale = rawPauseTotal > maxPauseBudget && rawPauseTotal > 0 ? maxPauseBudget / rawPauseTotal : 1;
	let totalPauseS = 0;
	for (const c of pauseClusters) {
		c.holdS *= pauseScale;
		totalPauseS += c.holdS;
	}
	const movingSeconds = Math.max(1.2, travelSeconds - totalPauseS);
	let accPause = 0;
	for (const c of pauseClusters) {
		c.startS = c.u * movingSeconds + accPause;
		c.endS = c.startS + c.holdS;
		accPause += c.holdS;
	}

	const motionAt = (t: number): {u: number; paused: boolean} => {
		if (t <= T.travelStart) return {u: 0, paused: false};
		if (t >= T.travelEnd) return {u: 1, paused: false};
		const tau = t - T.travelStart;
		if (pauseClusters.length === 0) return {u: clamp01(tau / travelSeconds), paused: false};
		let passed = 0;
		for (const c of pauseClusters) {
			if (tau < c.startS) return {u: clamp01((tau - passed) / movingSeconds), paused: false};
			if (tau <= c.endS) return {u: c.u, paused: true};
			passed += c.holdS;
		}
		return {u: clamp01((tau - passed) / movingSeconds), paused: false};
	};

	const travelProgress = (t: number) => baseProgress(motionAt(t).u);
	const travelVelocity = (t: number) => {
		if (t <= T.travelStart || t >= T.travelEnd) return 0;
		const {u, paused} = motionAt(t);
		if (paused) return 0;
		let v = 1;
		if (u < RAMP_IN) v = Math.sin((Math.PI / 2) * (u / RAMP_IN)) ** 2;
		else if (u > 1 - RAMP_OUT) v = Math.sin((Math.PI / 2) * ((1 - u) / RAMP_OUT)) ** 2;
		return v / PROFILE_AREA; // 相对均速的倍数
	};
	const along = (km: number) => indexedAlong(coords, cumKm, km);
 const sliceAlong = (a:number,b:number):LineFeature => {
  const lower=(k:number)=>{let lo=0,hi=cumKm.length;while(lo<hi){const m=(lo+hi)>>1;if(cumKm[m]<k)lo=m+1;else hi=m;}return lo;};
  const start=lower(a),end=lower(b);
  return turf.lineString([along(a),...coords.slice(start,end),along(b)]);
 };

 const climbSegments=advanced.climbColors?(cfg.route.elevation?.climbs??[]).map(([a,b])=>({start:a*ROUTE_KM,end:b*ROUTE_KM,feature:sliceAlong(a*ROUTE_KM,b*ROUTE_KM)})):[];

	// 平滑航向：前后约 ±0.5km 的路段方向向量做三角加权平均
	const smoothHeading = (km: number) => {
		let sx = 0;
		let sy = 0;
		for (let k = -8; k <= 8; k++) {
			const a = along(km + k * 0.06 - 0.03);
			const b = along(km + k * 0.06 + 0.03);
			const w = 1 - Math.abs(k) / 9;
			sx += (b[0] - a[0]) * COS_LAT * w;
			sy += (b[1] - a[1]) * w;
		}
		return (Math.atan2(sx, sy) * 180) / Math.PI;
	};
	const BASE_BEARING = baseBearingFor(coords, COS_LAT);

	// 相机轨迹：预计算每帧原始值 → 帧域高斯卷积。镜头走圆弧，车头在拐角处轻微偏离中心，但画面不甩。
	const CAM_PATH = (() => {
		const kms = Array.from({length: DURATION_FRAMES}, (_, f) => travelProgress(f / FPS) * ROUTE_KM);
		const pts = kms.map(along);
		let prev = 0;
		const yaw = kms.map((km) => {
			// 展开角度，避免 ±180 跳变参与平均
			const d = wrap180(smoothHeading(km) - BASE_BEARING);
			prev = prev + wrap180(d - prev);
			return BASE_BEARING + dyn.yawFollow * prev;
		});
		return {
			lng: gaussSmooth(pts.map((p) => p[0]), 7),
			lat: gaussSmooth(pts.map((p) => p[1]), 7),
			bearing: gaussSmooth(gaussSmooth(yaw, dyn.bearingSigma), dyn.bearingSigma),
		};
	})();

	// 3D 自行车的车头朝向：看前后约 120m 的路段，再在帧域里平滑约 0.25 秒，路口转弯是一段弧，不跳
	const HEAD_YAW = (() => {
		let prev = 0;
		const raw = Array.from({length: DURATION_FRAMES}, (_, f) => {
			const km = travelProgress(f / FPS) * ROUTE_KM;
			const a = along(km - 0.06);
			const b = along(km + 0.06);
			const h = (Math.atan2((b[0] - a[0]) * COS_LAT, b[1] - a[1]) * 180) / Math.PI;
			prev = prev + wrap180(h - prev);
			return prev;
		});
		return gaussSmooth(raw, 8);
	})();

	// 3D 骑行小人逐帧动画：基于真实骑行速度与踏频确定性积分相位，保证任意抽帧与 Remotion 渲染一致
	const BIKE_ANIM: BikeAnimState[] = (() => {
		const tel = cfg.route.telemetry;
		const rawLeans: number[] = new Array(DURATION_FRAMES).fill(0);
		const pedalRates: number[] = new Array(DURATION_FRAMES).fill(0);
		const wheelRates: number[] = new Array(DURATION_FRAMES).fill(0);

		for (let f = 0; f < DURATION_FRAMES; f++) {
			const t = f / FPS;
			const prog = travelProgress(t);
			const vel = travelVelocity(t);
			const gate = smoothstep(clamp01(vel / 0.28));
			const realSpd = tel ? sampleSeries(tel.fractions, tel.speedKmh, prog) : null;
			const realCad = tel ? sampleSeries(tel.fractions, tel.cadence, prog) : null;
			const speed = realSpd !== null ? realSpd : AVG_SPEED_KMH * vel;
			const {pedalRate, wheelRate} = computeBikeRates(speed, realCad, gate);
			pedalRates[f] = pedalRate;
			wheelRates[f] = wheelRate;

			const dYaw = f > 0 ? wrap180(HEAD_YAW[f] - HEAD_YAW[f - 1]) * FPS : 0;
			const speedFactor = 0.4 + 0.6 * clamp01(speed / 25);
			rawLeans[f] = Math.max(-14, Math.min(14, dYaw * 0.14 * gate * speedFactor));
		}

		const smoothLeans = gaussSmooth(rawLeans, 6);
		let pedalPhase = 0.65; // 起步姿态微错开，静止时自然呈一高一低
		let wheelPhase = 0;
		const states: BikeAnimState[] = new Array(DURATION_FRAMES);
		for (let f = 0; f < DURATION_FRAMES; f++) {
			if (f > 0) {
				pedalPhase += pedalRates[f] / FPS;
				wheelPhase += wheelRates[f] / FPS;
			}
			states[f] = {
				pedalPhase,
				wheelPhase,
				pedalRate: pedalRates[f],
				wheelRate: wheelRates[f],
				leanDeg: smoothLeans[f],
			};
		}
		return states;
	})();

	// 收尾全景：按 BASE_BEARING 旋转后的包围盒，放进安全区内的取景框
	const {fitCamera, spanM} = (() => {
		const b = (BASE_BEARING * Math.PI) / 180;
		const M = 111320;
		const pts = coords.map(([lng, lat]) => {
			const e = (lng - START[0]) * M * COS_LAT;
			const n = (lat - START[1]) * M;
			return {up: e * Math.sin(b) + n * Math.cos(b), right: e * Math.cos(b) - n * Math.sin(b)};
		});
		const ups = pts.map((p) => p.up);
		const rights = pts.map((p) => p.right);
		const [u0, u1, r0, r1] = [Math.min(...ups), Math.max(...ups), Math.min(...rights), Math.max(...rights)];
		const boxW = L.width - L.fit.left - L.fit.right;
		const boxH = (L.height - L.fit.top - L.fit.bottom) * Math.cos((Math.min(FINAL_PITCH, advanced.cameraPitch) * Math.PI) / 180);
		const mPerPx = Math.max((r1 - r0) / boxW, (u1 - u0) / boxH, 0.5);
		const zoom = Math.log2((78271.517 * COS_LAT) / mPerPx) - 0.08;
		const uc = (u0 + u1) / 2;
		const rc = (r0 + r1) / 2;
		const e = uc * Math.sin(b) + rc * Math.cos(b);
		const n = uc * Math.cos(b) - rc * Math.sin(b);
		const center: LngLat = [START[0] + e / (M * COS_LAT), START[1] + n / M];
		return {fitCamera: {center, zoom}, spanM: Math.hypot(u1 - u0, r1 - r0)};
	})();

	// 按行进顺序将地标投影到路线：起终点直接锚定在 0 / ROUTE_KM（兼容重复经过起终点的 8 字形环线），
	// 途经点从上一个地标的里程向前搜索，保持行进顺序不回跳。
	const nMarks = cfg.landmarks.length;
	let cursorKm = 0;
	const snapped = cfg.landmarks.map((s, i) => {
		if (typeof s.trackFraction === 'number' && s.trackFraction >= 0 && s.trackFraction <= 1) {const km=s.trackFraction*ROUTE_KM;cursorKm=Math.max(cursorKm,km);return {s,km,lngLat:along(km)};}
		const distToStart = turf.distance(s.lngLat, START);
		const distToEnd = turf.distance(s.lngLat, END);
		const isStart = s.role === 'start' || (!s.role && i === 0 && distToStart < 0.25);
		const isEnd = s.role === 'end' || (!s.role && i === nMarks - 1 && nMarks > 1 && distToEnd < 0.25);

		if (isStart && distToStart < 0.25) {
			return {s, km: 0, lngLat: START};
		}
		if (isEnd && distToEnd < 0.25) {
			cursorKm = ROUTE_KM;
			return {s, km: ROUTE_KM, lngLat: END};
		}

		let hit = projectInRange(coords, cumKm, s.lngLat, COS_LAT, cursorKm, ROUTE_KM);
		if (hit.distKm > 0.5 && cursorKm > 0) {
			const globalHit = projectInRange(coords, cumKm, s.lngLat, COS_LAT, 0, ROUTE_KM);
			if (globalHit.distKm + 0.2 < hit.distKm) hit = globalHit;
		}
		cursorKm = Math.max(cursorKm, hit.km);
		return {s, km: hit.km, lngLat: hit.lngLat};
	});
	snapped.sort((a, b) => a.km - b.km);
	const anchors = autoAnchors(
		snapped.map((x) => x.lngLat),
		BASE_BEARING,
		COS_LAT,
		spanM,
	);
	const STOPS: Stop[] = snapped.map((x, i) => {
		let reachFrame = 0;
		while (reachFrame < DURATION_FRAMES - 1 && travelProgress(reachFrame / FPS) * ROUTE_KM < x.km - 0.005) {
			reachFrame++;
		}
		return {name: x.s.name, en: x.s.en, lngLat: x.lngLat, km: x.km, reachFrame, anchor: anchors[i]};
	});
	if (STOPS.length > 0 && STOPS[0].km < 0.05) STOPS[0].reachFrame = Math.round(CARD_LEAD * FPS); // 起点卡片随片头出现

	const summaryStart = Math.round((T.pullEnd - 0.35) * FPS);

	// 照片停顿展示窗口：与对应点位停顿帧同步，同点位多张顺序轮播
	const PHOTO_SCHEDULE: PhotoScheduleItem[] = [];
	const photoLimitFrame = Math.max(0, summaryStart - 6);
	for (const c of pauseClusters) {
		const winStart = Math.max(0, Math.round((T.travelStart + c.startS) * FPS) - 6);
		const winEnd = Math.min(photoLimitFrame, Math.round((T.travelStart + c.endS) * FPS) + 14);
		const span = winEnd - winStart;
		if (span < 12) continue;
		const k = c.photos.length;
		for (let i = 0; i < k; i++) {
			const sF = Math.round(winStart + (span * i) / k);
			const eF = Math.round(winStart + (span * (i + 1)) / k);
			if (eF - sF >= 8) {
				PHOTO_SCHEDULE.push({
					photoId: c.photos[i].id,
					trackFraction: c.photos[i].trackFraction,
					startFrame: sF,
					endFrame: eF,
					indexInCluster: i,
					clusterSize: k,
				});
			}
		}
	}

	// 结尾全景地图悬浮小图聚簇：按空间距离聚合相近照片（同位置多张错开堆叠）
	const PHOTO_MAP_CLUSTERS: PhotoMapCluster[] = [];
	const clusterDistM = Math.max(120, spanM * 0.085);
	const distMeters = (a: LngLat, b: LngLat) => Math.hypot((a[0] - b[0]) * 111320 * COS_LAT, (a[1] - b[1]) * 111320);
	for (const p of sortedPhotos) {
		const pt = along(clamp01(p.trackFraction) * ROUTE_KM);
		const hit = PHOTO_MAP_CLUSTERS.find((cl) => distMeters(cl.anchor, pt) <= clusterDistM);
		if (hit) hit.photoIds.push(p.id);
		else PHOTO_MAP_CLUSTERS.push({anchor: pt, photoIds: [p.id]});
	}

	// 流光：一段亮光从起点沿已行进轨迹跑到车头，循环往复；长度随全程按比例取
	const FLOW_LEN = Math.max(0.25, ROUTE_KM * 0.05);
	const flowAt = (t: number, km: number) => {
		const lines: LineFeature[] = [];
		if (!cfg.show.flow || km < FLOW_LEN * 0.6) return turf.featureCollection(lines);
		for (const offset of [0, 0.5]) {
			const p = ((((t - T.travelStart) / FLOW_PERIOD_S + offset) % 1) + 1) % 1;
			const end = p * (km + FLOW_LEN * 0.5);
			const a = Math.max(0, end - FLOW_LEN);
			const b = Math.min(km, end);
			if (b - a > 0.02) lines.push(sliceAlong(a,b));
		}
		return turf.featureCollection(lines);
	};

	const getFrameState = (frame: number): FrameState => {
		const t = frame / FPS;
		const progress = travelProgress(t);
		const km = progress * ROUTE_KM;
		const head = along(km);

		const ik = introEase(clamp01(t / T.introEnd));
		const pk = pullEase(clamp01((t - T.pullStart) / (T.pullEnd - T.pullStart)));

		const fi = Math.min(DURATION_FRAMES - 1, Math.max(0, frame));
		const chase = CAM_PATH.bearing[fi];
		const bearing = lerp(lerp(BASE_BEARING - 55, chase, ik), BASE_BEARING, pk);
		const zoom = lerp(lerp(travelZoom - 1, travelZoom, ik), fitCamera.zoom, pk);
		const pitch = lerp(lerp(Math.min(18,advanced.cameraPitch), advanced.cameraPitch, ik), Math.min(FINAL_PITCH, advanced.cameraPitch), pk);
		const cam: LngLat = [CAM_PATH.lng[fi], CAM_PATH.lat[fi]];
		const center: LngLat = [lerp(cam[0], fitCamera.center[0], pk), lerp(cam[1], fitCamera.center[1], pk)];
		const padding = {
			top: lerp(L.travel.top, L.fit.top, pk),
			bottom: lerp(0, L.fit.bottom, pk),
			left: lerp(L.travel.left, L.fit.left, pk),
			right: lerp(0, L.fit.right, pk),
		};

		const trace = sliceAlong(0, Math.max(0.001, km));
  const climbTrace=turf.featureCollection(climbSegments.flatMap(({start,end,feature})=>km<=start+.001?[]:km>=end?[feature]:[sliceAlong(start,km)])) as LineCollection;

		// 车头呼吸波纹：两圈错相位，半径与透明度都由帧号决定
		const phase = (t / PULSE_PERIOD_S) % 1;
		const ring = (p: number) => ({rr: 16 + 54 * p, ro: 0.75 * (1 - p) ** 1.6});
		const headFc = turf.featureCollection([
			turf.point(head, {kind: 'ring', ...ring(phase)}),
			turf.point(head, {kind: 'ring', ...ring((phase + 0.5) % 1)}),
			turf.point(head, {kind: 'core', rr: 0, ro: 1, hd: HEAD_YAW[fi]}),
		]) as PointCollection;

		let activeStop = -1;
		STOPS.forEach((st, i) => {
			if (frame >= st.reachFrame) activeStop = i;
		});
		// 地图站名：穿行时只显示下一站（相邻地标近、镜头会转向，全显示会叠字）；
		// 刚到达的站文字淡出；拉高后段（镜头基本转回基准朝向）所有站一起淡入。
		const allIn = smoothstep(clamp01((pk - 0.6) / 0.35));
		const stopsFc = turf.featureCollection(
			STOPS.map((s, i) => {
				const since = (frame - s.reachFrame) / FPS;
				const reached = since >= 0;
				const burst = reached ? clamp01(since / 0.9) : 1;
				let lo = 0;
				if (i === activeStop + 1) lo = activeStop < 0 ? 1 : clamp01((frame - STOPS[activeStop].reachFrame) / LABEL_FADE);
				else if (i === activeStop) lo = 1 - clamp01((frame - s.reachFrame) / LABEL_FADE);
				lo = cfg.show.mapLabels ? Math.max(lo, allIn) : 0;
				return turf.point(s.lngLat, {
					name: s.name,
					anchor: s.anchor,
					lit: reached ? 1 : 0,
					lo,
					br: 10 + 80 * burstEase(burst),
					bo: reached ? 0.9 * (1 - burst) : 0,
				});
			}),
		) as PointCollection;

		const tel = cfg.route.telemetry;
		const frameTelemetry: FrameTelemetry = tel
			? {
					heartRate: sampleSeries(tel.fractions, tel.hr, progress),
					gradePct: sampleSeries(tel.fractions, tel.grade, progress),
					elevationM: sampleSeries(tel.fractions, tel.elevation, progress),
					speedKmh: sampleSeries(tel.fractions, tel.speedKmh, progress),
					cadence: sampleSeries(tel.fractions, tel.cadence, progress),
					powerW: sampleSeries(tel.fractions, tel.power, progress),
					temperatureC: sampleSeries(tel.fractions, tel.temperature, progress),
					elapsedS: sampleSeries(tel.fractions, tel.elapsedS, progress),
				}
			: {
					heartRate: null,
					gradePct: null,
					elevationM: null,
					speedKmh: null,
					cadence: null,
					powerW: null,
					temperatureC: null,
					elapsedS: null,
				};

		const realSpeed = frameTelemetry.speedKmh;
		const realElapsed = frameTelemetry.elapsedS;

		return {
			t,
			progress,
			pullProgress: pk,
			km,
			head,
			camera: {center, zoom, pitch, bearing, padding},
			trace,
			climbTrace,
			flow: flowAt(t, km) as LineCollection,
			headFc,
			heading: HEAD_YAW[fi],
			bikeAnim: BIKE_ANIM[fi],
			stopsFc,
			speedKmh: realSpeed !== null ? realSpeed : AVG_SPEED_KMH * travelVelocity(t),
			tripSeconds: realElapsed !== null ? realElapsed : (km / AVG_SPEED_KMH) * 3600,
			telemetry: frameTelemetry,
			activeStop,
			summary: clamp01((frame - summaryStart) / (0.5 * FPS)),
		};
	};

	const lastRealElapsed = cfg.route.telemetry?.elapsedS
		? [...cfg.route.telemetry.elapsedS].reverse().find((v) => typeof v === 'number')
		: undefined;
	const tripSecondsTotal = cfg.route.summary?.movingTimeS ?? lastRealElapsed ?? (ROUTE_KM / AVG_SPEED_KMH) * 3600;

	const frameForFraction = (fraction: number): number => {
		const target = clamp01(fraction);
		let lo = 0;
		let hi = DURATION_FRAMES - 1;
		while (lo < hi) {
			const m = (lo + hi) >> 1;
			if (travelProgress(m / FPS) < target) lo = m + 1;
			else hi = m;
		}
		return lo;
	};

	// 缓存里的 cfg 不保留大体积照片 Base64，由 TravelMap 渲染时注入最新 cfg.photos
	const slimCfg: VideoConfig = cfg.photos?.length
		? {...cfg, photos: cfg.photos.map(({src: _src, ...rest}) => ({...rest, src: ''}))}
		: cfg;

	return {
		cfg: slimCfg,
		layout: L,
		route,
		ROUTE_KM,
		STOPS,
		PHOTO_SCHEDULE,
		PHOTO_MAP_CLUSTERS,
		DURATION_FRAMES,
		summaryStart,
		travelSeconds,
		tripSecondsTotal,
		frameForFraction,
		getFrameState,
	};
};

const telemetryMotionSig = (tel?: VideoConfig['route']['telemetry']): string => {
	if (!tel) return '';
	let h = 0x811c9dc5 >>> 0;
	const mix = (arr?: (number | null)[]) => {
		if (!arr) return;
		h = Math.imul(h ^ arr.length, 0x01000193) >>> 0;
		const step = Math.max(1, Math.floor(arr.length / 64));
		for (let i = 0; i < arr.length; i += step) {
			const v = arr[i];
			const n = v === null || !Number.isFinite(v) ? -1 : Math.round(v * 10);
			h = Math.imul(h ^ n, 0x01000193) >>> 0;
		}
	};
	mix(tel.speedKmh);
	mix(tel.cadence);
	return `${tel.fractions.length}:${h.toString(36)}`;
};

// 按完整几何哈希和关键配置缓存，避免 Player 每帧重建同时防止中间点改动误命中旧缓存
const cache = new Map<string, Timeline>();
export const getTimeline = (cfg: VideoConfig): Timeline => {
	const key = JSON.stringify([
		cfg.aspect,
		cfg.durationS,
		cfg.dynamics,
		cfg.advanced?.cameraZoom ?? 0,
		cfg.advanced?.cameraPitch ?? 58,
		routeGeometryHash(cfg.route.coordinates),
		cfg.route.distanceMeters,
		cfg.route.elevation,
		Boolean(cfg.route.telemetry),
		telemetryMotionSig(cfg.route.telemetry),
		cfg.route.summary?.rideId ?? 0,
		cfg.advanced?.climbColors !== false,
		cfg.advanced?.cardSeconds ?? 0,
		cfg.landmarks,
		(cfg.photos ?? []).map((p) => `${p.id}:${Math.round(p.trackFraction * 1000)}`),
		cfg.show.flow,
		cfg.show.mapLabels,
	]);
	let tl = cache.get(key);
	if (!tl) {
		if (cache.size >= 4) {
			const oldest = cache.keys().next().value;
			if (oldest !== undefined) cache.delete(oldest);
		}
		tl = buildTimeline(cfg);
		cache.set(key, tl);
	}
	return tl;
};
