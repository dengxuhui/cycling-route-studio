import {
	MAX_ROUTE_KM,
	type ActivitySummary,
	type ElevationProfile,
	type LngLat,
	type TelemetrySeries,
} from '../video/config';

export const distanceMeters = (a: LngLat, b: LngLat) => {
	const r = Math.PI / 180;
	const d = (b[1] - a[1]) * r;
	const l = (b[0] - a[0]) * r;
	const h = Math.sin(d / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(l / 2) ** 2;
	return 12742000 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
};

export const validPoint = (p: LngLat) =>
	Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 85;

export const cumulative = (pts: LngLat[]) => {
	const a = [0];
	for (let i = 1; i < pts.length; i++) a.push(a[i - 1] + distanceMeters(pts[i - 1], pts[i]));
	return a;
};

// 等序号抽样仅在超过保护阈值时使用，保留首末点，不对轨迹重新算路。
export const limitTrackPoints = (pts: LngLat[], max = 50000): LngLat[] =>
	pts.length <= max ? pts : Array.from({length: max}, (_, i) => pts[Math.round((i * (pts.length - 1)) / (max - 1))]);

export const trackAt = (pts: LngLat[], pct: number): LngLat => {
	const cum = cumulative(pts);
	const target = (cum[cum.length - 1] * Math.max(0, Math.min(100, pct))) / 100;
	let lo = 0;
	let hi = cum.length - 1;
	while (lo < hi) {
		const m = (lo + hi) >> 1;
		if (cum[m] < target) lo = m + 1;
		else hi = m;
	}
	return pts[lo];
};

export const interpolateAtDistance = (pts: LngLat[], cum: number[], targetM: number): LngLat => {
	const last = pts.length - 1;
	if (last <= 0 || targetM <= 0) return pts[0];
	if (targetM >= cum[last]) return pts[last];
	let lo = 1;
	let hi = last;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (cum[mid] < targetM) lo = mid + 1;
		else hi = mid;
	}
	const prevD = cum[lo - 1];
	const nextD = cum[lo];
	const seg = nextD - prevD;
	if (seg <= 1e-9) return pts[lo];
	const k = Math.max(0, Math.min(1, (targetM - prevD) / seg));
	return [
		pts[lo - 1][0] + (pts[lo][0] - pts[lo - 1][0]) * k,
		pts[lo - 1][1] + (pts[lo][1] - pts[lo - 1][1]) * k,
	];
};

export type PrivacyTrimBounds = {
	startM: number;
	endM: number;
	startFraction: number;
	endFraction: number;
	trimmed: boolean;
};

export const computePrivacyTrimBounds = (totalM: number, startM: number, endM: number): PrivacyTrimBounds => {
	const reqStart = typeof startM === 'number' && Number.isFinite(startM) ? Math.max(0, startM) : 0;
	const reqEnd = typeof endM === 'number' && Number.isFinite(endM) ? Math.max(0, endM) : 0;
	if (!Number.isFinite(totalM) || totalM <= 0 || (reqStart <= 0 && reqEnd <= 0)) {
		return {startM: 0, endM: 0, startFraction: 0, endFraction: 1, trimmed: false};
	}
	const minRemainM = totalM >= 500 ? 500 : totalM;
	const maxTrimTotal = Math.max(0, totalM - minRemainM);
	if (maxTrimTotal <= 1) {
		return {startM: 0, endM: 0, startFraction: 0, endFraction: 1, trimmed: false};
	}
	const sum = reqStart + reqEnd;
	const scale = sum > maxTrimTotal ? maxTrimTotal / sum : 1;
	const actualStartM = Math.floor(reqStart * scale);
	const actualEndM = Math.floor(reqEnd * scale);
	if (actualStartM <= 0 && actualEndM <= 0) {
		return {startM: 0, endM: 0, startFraction: 0, endFraction: 1, trimmed: false};
	}
	const startFraction = Math.max(0, Math.min(0.95, actualStartM / totalM));
	const endFraction = Math.max(startFraction + 1e-4, Math.min(1, (totalM - actualEndM) / totalM));
	return {startM: actualStartM, endM: actualEndM, startFraction, endFraction, trimmed: true};
};

export const mapFractionToTrimmed = (fraction: number, startFraction: number, endFraction: number): number | null => {
	const span = endFraction - startFraction;
	if (span <= 1e-6) return null;
	if (fraction < startFraction - 1e-4 || fraction > endFraction + 1e-4) return null;
	return Math.max(0, Math.min(1, (fraction - startFraction) / span));
};

export const mapTrimmedToOriginalFraction = (trimmedFraction: number, startFraction: number, endFraction: number): number => {
	const t = Math.max(0, Math.min(1, trimmedFraction));
	return Math.max(0, Math.min(1, startFraction + t * (endFraction - startFraction)));
};

const sampleSeriesAt = (fractions: number[], arr: (number | null)[], targetF: number): number | null => {
	if (arr.length !== fractions.length || arr.length === 0) return null;
	let lo = 0;
	let hi = fractions.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (fractions[mid] < targetF) lo = mid + 1;
		else hi = mid;
	}
	const i1 = lo;
	const i0 = Math.max(0, i1 - 1);
	const v0 = arr[i0];
	const v1 = arr[i1];
	if (v0 === null && v1 === null) return null;
	if (v0 === null) return v1;
	if (v1 === null) return v0;
	const span = fractions[i1] - fractions[i0];
	if (span <= 1e-9) return v1;
	const k = Math.max(0, Math.min(1, (targetF - fractions[i0]) / span));
	return v0 + (v1 - v0) * k;
};

export type PrivacyRouteLike = {
	coordinates: LngLat[];
	distanceMeters: number;
	source: string;
	elevation?: ElevationProfile;
	telemetry?: TelemetrySeries;
	summary?: ActivitySummary;
};

export type PrivacyTrimResult<T extends PrivacyRouteLike> = {
	route: T;
	bounds: PrivacyTrimBounds;
};

// 类似 Strava 隐私区：无损截断路线起点/终点一段距离，同步裁剪坐标、爬坡高亮、遥测序列与统计汇总
export const trimRouteForPrivacy = <T extends PrivacyRouteLike>(
	route: T,
	startM: number,
	endM: number,
): PrivacyTrimResult<T> => {
	const coords = route.coordinates;
	if (coords.length < 2) {
		return {route, bounds: {startM: 0, endM: 0, startFraction: 0, endFraction: 1, trimmed: false}};
	}
	const cum = cumulative(coords);
	const geomTotalM = cum[cum.length - 1] || route.distanceMeters;
	const bounds = computePrivacyTrimBounds(geomTotalM, startM, endM);
	if (!bounds.trimmed) return {route, bounds};

	const {startFraction: f0, endFraction: f1} = bounds;
	const span = f1 - f0;
	const d0 = f0 * geomTotalM;
	const d1 = f1 * geomTotalM;

	const startPt = interpolateAtDistance(coords, cum, d0);
	const endPt = interpolateAtDistance(coords, cum, d1);
	const trimmedCoords: LngLat[] = [startPt];
	for (let i = 0; i < coords.length; i++) {
		if (cum[i] > d0 + 1e-3 && cum[i] < d1 - 1e-3) {
			const prev = trimmedCoords[trimmedCoords.length - 1];
			if (prev[0] !== coords[i][0] || prev[1] !== coords[i][1]) trimmedCoords.push(coords[i]);
		}
	}
	const lastKept = trimmedCoords[trimmedCoords.length - 1];
	if (lastKept[0] !== endPt[0] || lastKept[1] !== endPt[1]) {
		trimmedCoords.push(endPt);
	}
	if (trimmedCoords.length < 2) {
		return {route, bounds: {startM: 0, endM: 0, startFraction: 0, endFraction: 1, trimmed: false}};
	}

	const trimmedGeomM = Math.max(1, Math.round(cumulative(trimmedCoords).at(-1) ?? d1 - d0));

	// 裁剪遥测时间序列并重新归一化到 [0, 1]
	let trimmedTelemetry = route.telemetry;
	let trimmedElapsedTotal: number | undefined;
	if (route.telemetry && route.telemetry.fractions.length >= 2) {
		const tel = route.telemetry;
		const interiorIdx: number[] = [];
		for (let i = 0; i < tel.fractions.length; i++) {
			if (tel.fractions[i] > f0 + 1e-6 && tel.fractions[i] < f1 - 1e-6) {
				interiorIdx.push(i);
			}
		}
		const newFractions: number[] = [
			0,
			...interiorIdx.map((i) => Math.max(0, Math.min(1, Math.round(((tel.fractions[i] - f0) / span) * 100000) / 100000))),
			1,
		];
		const sliceSeries = (arr: (number | null)[] | undefined, roundFn?: (v: number) => number): (number | null)[] | undefined => {
			if (!arr || arr.length !== tel.fractions.length) return undefined;
			const vStart = sampleSeriesAt(tel.fractions, arr, f0);
			const vEnd = sampleSeriesAt(tel.fractions, arr, f1);
			const raw = [vStart, ...interiorIdx.map((i) => arr[i]), vEnd];
			return roundFn ? raw.map((v) => (v === null ? null : roundFn(v))) : raw;
		};

		const rawElapsed = sliceSeries(tel.elapsedS);
		let elapsedOffset = 0;
		let rebasedElapsed: (number | null)[] | undefined;
		if (rawElapsed) {
			const firstValid = rawElapsed.find((v): v is number => typeof v === 'number' && Number.isFinite(v));
			elapsedOffset = firstValid ?? 0;
			rebasedElapsed = rawElapsed.map((v) => (v === null ? null : Math.max(0, Math.round(v - elapsedOffset))));
			const lastValid = [...rebasedElapsed].reverse().find((v): v is number => typeof v === 'number' && Number.isFinite(v));
			if (lastValid !== undefined && lastValid > 0) trimmedElapsedTotal = lastValid;
		}

		const round1 = (v: number) => Math.round(v * 10) / 10;
		trimmedTelemetry = {
			fractions: newFractions,
			...(tel.startUnixS !== undefined ? {startUnixS: Math.round(tel.startUnixS + elapsedOffset)} : {}),
			...(sliceSeries(tel.elevation, round1) ? {elevation: sliceSeries(tel.elevation, round1)} : {}),
			...(sliceSeries(tel.grade, round1) ? {grade: sliceSeries(tel.grade, round1)} : {}),
			...(sliceSeries(tel.hr, Math.round) ? {hr: sliceSeries(tel.hr, Math.round)} : {}),
			...(sliceSeries(tel.speedKmh, round1) ? {speedKmh: sliceSeries(tel.speedKmh, round1)} : {}),
			...(sliceSeries(tel.cadence, Math.round) ? {cadence: sliceSeries(tel.cadence, Math.round)} : {}),
			...(sliceSeries(tel.power, Math.round) ? {power: sliceSeries(tel.power, Math.round)} : {}),
			...(sliceSeries(tel.temperature, Math.round) ? {temperature: sliceSeries(tel.temperature, Math.round)} : {}),
			...(rebasedElapsed ? {elapsedS: rebasedElapsed} : {}),
		};
	}

	// 裁剪海拔爬坡高亮区间与爬升值
	let trimmedElevation = route.elevation;
	if (route.elevation) {
		const clippedClimbs: [number, number][] = [];
		for (const [a, b] of route.elevation.climbs) {
			const lo = Math.max(a, f0);
			const hi = Math.min(b, f1);
			if (hi - lo > 1e-5) {
				const na = Math.max(0, Math.min(1, (lo - f0) / span));
				const nb = Math.max(0, Math.min(1, (hi - f0) / span));
				if (nb > na + 1e-6) {
					const prevEnd = clippedClimbs.at(-1)?.[1] ?? 0;
					const clampedA = Math.max(prevEnd, na);
					if (nb > clampedA + 1e-6) clippedClimbs.push([clampedA, nb]);
				}
			}
		}
		let nextAscent = Math.round(route.elevation.ascentMeters * span);
		if (trimmedTelemetry?.elevation) {
			const telCum = trimmedTelemetry.fractions.map((f) => f * trimmedGeomM);
			const recomputed = elevationProfile(telCum, trimmedTelemetry.elevation);
			if (recomputed) nextAscent = recomputed.ascentMeters;
		}
		trimmedElevation = {
			ascentMeters: Math.max(0, nextAscent),
			climbs: clippedClimbs,
		};
	}

	let trimmedSummary = route.summary;
	if (route.summary) {
		trimmedSummary = {
			...route.summary,
			totalDistanceM: trimmedGeomM,
			...(trimmedElapsedTotal !== undefined ? {movingTimeS: trimmedElapsedTotal} : {}),
			...(trimmedElevation ? {totalAscentM: trimmedElevation.ascentMeters} : {}),
		};
	}

	return {
		route: {
			...route,
			coordinates: trimmedCoords,
			distanceMeters: trimmedGeomM,
			...(trimmedElevation ? {elevation: trimmedElevation} : {}),
			...(trimmedTelemetry ? {telemetry: trimmedTelemetry} : {}),
			...(trimmedSummary ? {summary: trimmedSummary} : {}),
		},
		bounds,
	};
};

// 海拔先按50m距离重采样，再用3m滞回抑制小幅噪声。每200m判断平均坡度。
export const elevationProfile = (cum: number[], elevations: (number | null)[]): ElevationProfile | undefined => {
	const total = cum.at(-1) ?? 0;
	if (total < 1 || elevations.length !== cum.length) return undefined;
	const valid = cum.flatMap((d, i) => {
		const h = elevations[i];
		return typeof h === 'number' && Number.isFinite(h) && h >= -500 && h <= 9000 ? [{d, h}] : [];
	});
	if (
		valid.length < 2 ||
		valid[0].d > 100 ||
		total - valid.at(-1)!.d > 100 ||
		valid.some((v, i) => i > 0 && v.d - valid[i - 1].d > 500)
	) {
		return undefined;
	}
	let j = 0;
	const at = (d: number) => {
		while (j + 1 < valid.length - 1 && valid[j + 1].d < d) j++;
		const a = valid[j];
		const b = valid[j + 1];
		return a.h + (b.h - a.h) * Math.max(0, Math.min(1, (d - a.d) / Math.max(1e-9, b.d - a.d)));
	};
	const ds = Array.from({length: Math.ceil(total / 50) + 1}, (_, i) => Math.min(total, i * 50));
	const hs = ds.map(at);
	let ascent = 0;
	let base = hs[0];
	let peak = base;
	let rising = false;
	for (const h of hs) {
		if (rising) {
			if (h > peak) peak = h;
			else if (peak - h >= 3) {
				ascent += peak - base;
				rising = false;
				base = h;
				peak = h;
			}
		} else if (h < base) {
			base = h;
			peak = h;
		} else if (h - base >= 3) {
			rising = true;
			peak = h;
		}
	}
	if (rising) ascent += peak - base;
	const climbs: [number, number][] = [];
	let start: number | null = null;
	let end = 0;
	const flush = () => {
		if (start !== null && end - start >= 300) climbs.push([start / total, end / total]);
		start = null;
	};
	for (let i = 0; i < ds.length - 1; i += 4) {
		const k = Math.min(i + 4, ds.length - 1);
		const span = ds[k] - ds[i];
		if (span >= 100 && (hs[k] - hs[i]) / span >= 0.03) {
			if (start === null) start = ds[i];
			end = ds[k];
		} else flush();
	}
	flush();
	return {ascentMeters: Math.round(ascent), climbs};
};

export type TrackRecord = {
	coordinate: LngLat;
	elevation: number | null;
	hr?: number | null;
	speedKmh?: number | null;
	cadence?: number | null;
	power?: number | null;
	temperature?: number | null;
	timestampS?: number | null;
};

const round1 = (v: number) => Math.round(v * 10) / 10;

// 按累计距离计算平滑实时坡度（前后各 25m，共 ~50m 窗口），避免 GPS 高程抖动导致坡度乱跳
const computeSmoothedGrades = (cum: number[], elevations: (number | null)[]): (number | null)[] => {
	const n = cum.length;
	const cleanEle = elevations.map((h) => (typeof h === 'number' && Number.isFinite(h) && h >= -500 && h <= 8848 ? h : null));
	if (cleanEle.filter((x) => x !== null).length < 2) return cleanEle.map(() => null);

	// 线性填充零星缺失海拔，便于窗口求斜率
	const filled: number[] = new Array(n).fill(0);
	let lastIdx = -1;
	for (let i = 0; i < n; i++) {
		if (cleanEle[i] !== null) {
			if (lastIdx === -1) {
				for (let k = 0; k <= i; k++) filled[k] = cleanEle[i]!;
			} else {
				const h0 = cleanEle[lastIdx]!;
				const h1 = cleanEle[i]!;
				const d0 = cum[lastIdx];
				const dSpan = Math.max(1e-6, cum[i] - d0);
				for (let k = lastIdx + 1; k <= i; k++) {
					filled[k] = h0 + ((h1 - h0) * (cum[k] - d0)) / dSpan;
				}
			}
			lastIdx = i;
		}
	}
	if (lastIdx >= 0 && lastIdx < n - 1) {
		for (let k = lastIdx + 1; k < n; k++) filled[k] = cleanEle[lastIdx]!;
	}

	const HALF_WINDOW_M = 30;
	const rawGrades: number[] = new Array(n).fill(0);
	let lo = 0;
	let hi = 0;
	for (let i = 0; i < n; i++) {
		const d = cum[i];
		while (lo + 1 < i && d - cum[lo + 1] >= HALF_WINDOW_M) lo++;
		if (hi < i) hi = i;
		while (hi + 1 < n && cum[hi] - d < HALF_WINDOW_M) hi++;
		const a = lo === i && i > 0 ? i - 1 : lo;
		const b = hi === i && i + 1 < n ? i + 1 : hi;
		const span = cum[b] - cum[a];
		if (span >= 10) {
			const g = ((filled[b] - filled[a]) / span) * 100;
			rawGrades[i] = Math.max(-35, Math.min(35, g));
		} else {
			rawGrades[i] = i > 0 ? rawGrades[i - 1] : 0;
		}
	}

	// 再做一次 5 点移动平均，画面数字更顺滑
	return rawGrades.map((_, i) => {
		let sum = 0;
		let cnt = 0;
		for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
			sum += rawGrades[k];
			cnt++;
		}
		return round1(sum / cnt);
	});
};

const hasAny = (arr: (number | null)[]) => arr.some((v) => typeof v === 'number' && Number.isFinite(v));

const statsOf = (arr: (number | null)[]) => {
	let sum = 0;
	let cnt = 0;
	let min = Infinity;
	let max = -Infinity;
	for (const v of arr) {
		if (typeof v !== 'number' || !Number.isFinite(v)) continue;
		sum += v;
		cnt++;
		if (v < min) min = v;
		if (v > max) max = v;
	}
	return cnt ? {avg: sum / cnt, min, max, count: cnt} : null;
};

// 将逐点记录抽样压缩为 <= 1500 点的 TelemetrySeries，并补齐活动汇总统计
export const buildTelemetry = (
	records: TrackRecord[],
	cum: number[],
	baseSummary?: ActivitySummary,
): {telemetry?: TelemetrySeries; summary?: ActivitySummary} => {
	const total = cum.at(-1) ?? 0;
	if (records.length < 2 || total <= 0) return {summary: baseSummary};

	const rawEle = records.map((r) =>
		typeof r.elevation === 'number' && Number.isFinite(r.elevation) && r.elevation >= -500 && r.elevation <= 8848
			? round1(r.elevation)
			: null,
	);
	const rawGrade = computeSmoothedGrades(cum, rawEle);
	const rawHr = records.map((r) => (typeof r.hr === 'number' && Number.isFinite(r.hr) && r.hr > 0 && r.hr < 250 ? Math.round(r.hr) : null));
	const rawSpeed = records.map((r) =>
		typeof r.speedKmh === 'number' && Number.isFinite(r.speedKmh) && r.speedKmh >= 0 && r.speedKmh < 150 ? round1(r.speedKmh) : null,
	);
	const rawCad = records.map((r) =>
		typeof r.cadence === 'number' && Number.isFinite(r.cadence) && r.cadence >= 0 && r.cadence < 250 ? Math.round(r.cadence) : null,
	);
	const rawPwr = records.map((r) =>
		typeof r.power === 'number' && Number.isFinite(r.power) && r.power >= 0 && r.power < 3000 ? Math.round(r.power) : null,
	);
	const rawTemp = records.map((r) =>
		typeof r.temperature === 'number' && Number.isFinite(r.temperature) && r.temperature > -40 && r.temperature < 80
			? Math.round(r.temperature)
			: null,
	);

	// 真实经过秒数 + FIT 绝对起始 Unix 时间戳（FIT epoch = 1989-12-31T00:00:00Z = 631065600）
	const FIT_EPOCH_OFFSET = 631065600;
	const firstTs = records.find((r) => typeof r.timestampS === 'number' && Number.isFinite(r.timestampS))?.timestampS ?? null;
	const startUnixS = firstTs !== null && firstTs >= 0 ? Math.round(firstTs + FIT_EPOCH_OFFSET) : undefined;
	const rawElapsed = records.map((r) =>
		firstTs !== null && typeof r.timestampS === 'number' && Number.isFinite(r.timestampS)
			? Math.max(0, Math.round(r.timestampS - firstTs))
			: null,
	);

	// 若 FIT 中没有速度字段，基于距离差与时间差推算实时速度
	const finalSpeed = hasAny(rawSpeed)
		? rawSpeed
		: records.map((_, i) => {
				if (i === 0 || rawElapsed[i] === null || rawElapsed[i - 1] === null) return null;
				const dt = rawElapsed[i]! - rawElapsed[i - 1]!;
				if (dt <= 0 || dt > 30) return null;
				const spd = ((cum[i] - cum[i - 1]) / dt) * 3.6;
				return spd >= 0 && spd < 150 ? round1(spd) : null;
			});

	const MAX_SAMPLES = 1200;
	const n = records.length;
	const indices =
		n <= MAX_SAMPLES
			? Array.from({length: n}, (_, i) => i)
			: Array.from({length: MAX_SAMPLES}, (_, i) => Math.round((i * (n - 1)) / (MAX_SAMPLES - 1)));

	const pick = (arr: (number | null)[]) => (hasAny(arr) ? indices.map((i) => arr[i]) : undefined);
	const telemetry: TelemetrySeries = {
		fractions: indices.map((i) => Math.round((cum[i] / total) * 100000) / 100000),
		...(startUnixS !== undefined ? {startUnixS} : {}),
		...(pick(rawEle) ? {elevation: pick(rawEle)} : {}),
		...(pick(rawGrade) ? {grade: pick(rawGrade)} : {}),
		...(pick(rawHr) ? {hr: pick(rawHr)} : {}),
		...(pick(finalSpeed) ? {speedKmh: pick(finalSpeed)} : {}),
		...(pick(rawCad) ? {cadence: pick(rawCad)} : {}),
		...(pick(rawPwr) ? {power: pick(rawPwr)} : {}),
		...(pick(rawTemp) ? {temperature: pick(rawTemp)} : {}),
		...(pick(rawElapsed) ? {elapsedS: pick(rawElapsed)} : {}),
	};

	const hasMetrics = Boolean(
		telemetry.elevation ||
			telemetry.grade ||
			telemetry.hr ||
			telemetry.speedKmh ||
			telemetry.cadence ||
			telemetry.power ||
			telemetry.temperature ||
			telemetry.elapsedS,
	);

	const hrStats = statsOf(rawHr);
	const spdStats = statsOf(finalSpeed);
	const pwrStats = statsOf(rawPwr);
	const cadStats = statsOf(rawCad);
	const eleStats = statsOf(rawEle);
	const gradeStats = statsOf(rawGrade);
	const lastElapsed = [...rawElapsed].reverse().find((v) => v !== null) ?? undefined;

	const summary: ActivitySummary = {
		...baseSummary,
		totalDistanceM: baseSummary?.totalDistanceM ?? Math.round(total),
		movingTimeS: baseSummary?.movingTimeS ?? lastElapsed,
		avgSpeedKmh: baseSummary?.avgSpeedKmh ?? (spdStats ? round1(spdStats.avg) : undefined),
		maxSpeedKmh: baseSummary?.maxSpeedKmh ?? (spdStats ? round1(spdStats.max) : undefined),
		avgHr: baseSummary?.avgHr ?? (hrStats ? Math.round(hrStats.avg) : undefined),
		maxHr: baseSummary?.maxHr ?? (hrStats ? Math.round(hrStats.max) : undefined),
		avgPower: baseSummary?.avgPower ?? (pwrStats ? Math.round(pwrStats.avg) : undefined),
		maxPower: baseSummary?.maxPower ?? (pwrStats ? Math.round(pwrStats.max) : undefined),
		avgCadence: baseSummary?.avgCadence ?? (cadStats ? Math.round(cadStats.avg) : undefined),
		maxCadence: baseSummary?.maxCadence ?? (cadStats ? Math.round(cadStats.max) : undefined),
		maxGrade: baseSummary?.maxGrade ?? (gradeStats ? round1(gradeStats.max) : undefined),
		minElevationM: baseSummary?.minElevationM ?? (eleStats ? Math.round(eleStats.min) : undefined),
		maxElevationM: baseSummary?.maxElevationM ?? (eleStats ? Math.round(eleStats.max) : undefined),
	};

	return {telemetry: hasMetrics ? telemetry : undefined, summary};
};

export const makeTrackFromRecords = (records: TrackRecord[], source: string, baseSummary?: ActivitySummary) => {
	const clean: TrackRecord[] = [];
	for (const rec of records) {
		if (!validPoint(rec.coordinate)) continue;
		const prev = clean.at(-1);
		if (prev && prev.coordinate[0] === rec.coordinate[0] && prev.coordinate[1] === rec.coordinate[1]) continue;
		clean.push(rec);
	}
	if (clean.length < 2) throw new Error('轨迹没有足够的有效 GPS 坐标。');
	const coords = clean.map((r) => r.coordinate);
	const cum = cumulative(coords);
	const distance = cum[cum.length - 1];
	if (distance < 500 || distance > MAX_ROUTE_KM * 1000) {
		throw new Error(`轨迹长度须在 0.5–${MAX_ROUTE_KM} 公里之间；请分段处理。`);
	}
	const elevation = elevationProfile(cum, clean.map((r) => r.elevation));
	const {telemetry, summary} = buildTelemetry(clean, cum, {
		...baseSummary,
		totalAscentM: baseSummary?.totalAscentM ?? elevation?.ascentMeters,
	});
	return {
		// 海拔、爬坡段与遥测均已基于全量原始点算完；渲染轨迹抽样至 ≤3000 点，视觉无损且大幅降低 MapLibre Worker 内存
		coordinates: limitTrackPoints(coords, 3000),
		distanceMeters: Math.round(distance),
		source,
		roads: [] as string[],
		...(elevation ? {elevation} : {}),
		...(telemetry ? {telemetry} : {}),
		...(summary ? {summary} : {}),
	};
};

export const makeTrack = (pts: LngLat[], source: string, heights?: (number | null)[]) => {
	const clean: LngLat[] = [];
	const elevations: (number | null)[] = [];
	pts.forEach((p, i) => {
		if (!validPoint(p)) return;
		const prev = clean.at(-1);
		if (prev && prev[0] === p[0] && prev[1] === p[1]) return;
		clean.push(p);
		elevations.push(heights?.[i] ?? null);
	});
	if (clean.length < 2) throw new Error('文件没有足够的有效 GPS 坐标。');
	const cum = cumulative(clean);
	const distance = cum[cum.length - 1];
	if (distance < 500 || distance > MAX_ROUTE_KM * 1000) {
		throw new Error(`轨迹长度须在 0.5–${MAX_ROUTE_KM} 公里之间；请分段处理。`);
	}
	const elevation = elevationProfile(cum, elevations);
	return {
		coordinates: limitTrackPoints(clean),
		distanceMeters: Math.round(distance),
		source,
		roads: [] as string[],
		...(elevation ? {elevation} : {}),
	};
};

export const parseGpxTrack = (text: string): TrackRecord[] => {
	const doc = new DOMParser().parseFromString(text, 'application/xml');
	if (doc.getElementsByTagName('parsererror').length) throw new Error('GPX XML 格式错误。');
	const tracks = Array.from(doc.getElementsByTagNameNS('*', 'trkseg'));
	const routes = Array.from(doc.getElementsByTagNameNS('*', 'rte'));
	const segments = tracks.length ? tracks : routes;
	const nonempty = segments
		.map((s) => Array.from(s.getElementsByTagNameNS('*', tracks.length ? 'trkpt' : 'rtept')))
		.filter((a) => a.length);
	if (nonempty.length !== 1) throw new Error('请先将 GPX 的多段轨迹合并或分别导出，避免跨断点画直线。');
	return nonempty[0]
		.filter((p) => p.hasAttribute('lon') && p.hasAttribute('lat'))
		.map((p) => {
			const h = p.getElementsByTagNameNS('*', 'ele')[0]?.textContent;
			const hrNode = p.getElementsByTagNameNS('*', 'hr')[0]?.textContent;
			const cadNode = p.getElementsByTagNameNS('*', 'cad')[0]?.textContent;
			const timeNode = p.getElementsByTagNameNS('*', 'time')[0]?.textContent;
			const ts = timeNode ? Date.parse(timeNode) / 1000 : null;
			return {
				coordinate: [Number(p.getAttribute('lon')), Number(p.getAttribute('lat'))] as LngLat,
				elevation: h?.trim() ? Number(h) : null,
				hr: hrNode?.trim() ? Number(hrNode) : null,
				cadence: cadNode?.trim() ? Number(cadNode) : null,
				timestampS: ts && Number.isFinite(ts) ? ts : null,
			};
		});
};

export const parseGpx = (text: string): LngLat[] => parseGpxTrack(text).map((p) => p.coordinate);

// FIT activity: local definitions, native record 20.
// Extracts lat/lng, elevation, heart rate, speed, cadence, power, temperature and timestamp.
// Handles little/big endian, developer-field payloads and compressed timestamp headers.
export const parseFitTrack = (buf: ArrayBuffer): TrackRecord[] => {
	const v = new DataView(buf);
	if (v.byteLength < 12) throw new Error('FIT 文件太短。');
	const hs = v.getUint8(0);
	if (hs < 12 || hs > v.byteLength || String.fromCharCode(...new Uint8Array(buf, 8, 4)) !== '.FIT') {
		throw new Error('不是有效 FIT 文件。');
	}
	const end = hs + v.getUint32(4, true);
	if (end > v.byteLength) throw new Error('FIT 数据不完整。');

	type Def = {global: number; le: boolean; fields: {id: number; size: number; type: number}[]; dev: number};
	const defs = new Map<number, Def>();
	const pts: TrackRecord[] = [];
	let p = hs;
	let lastTs: number | null = null;
	const need = (n: number) => {
		if (p + n > end) throw new Error('FIT 记录截断。');
	};

	while (p < end) {
		need(1);
		const h = v.getUint8(p++);
		const compressed = Boolean(h & 128);
		const local = compressed ? (h >> 5) & 3 : h & 15;

		if (!compressed && (h & 64)) {
			need(5);
			p++;
			const le = v.getUint8(p++) === 0;
			const global = v.getUint16(p, le);
			p += 2;
			const count = v.getUint8(p++);
			need(count * 3);
			const fields = [];
			for (let i = 0; i < count; i++) {
				fields.push({id: v.getUint8(p), size: v.getUint8(p + 1), type: v.getUint8(p + 2)});
				p += 3;
			}
			let dev = 0;
			if (h & 32) {
				need(1);
				const n = v.getUint8(p++);
				need(n * 3);
				for (let i = 0; i < n; i++) {
					dev += v.getUint8(p + 1);
					p += 3;
				}
			}
			defs.set(local, {global, le, fields, dev});
		} else {
			const d = defs.get(local);
			if (!d) throw new Error('FIT 缺少消息定义。');

			let lat: number | undefined;
			let lng: number | undefined;
			let alt: number | null = null;
			let enhancedAlt: number | null = null;
			let hr: number | null = null;
			let cadence: number | null = null;
			let speedKmh: number | null = null;
			let enhancedSpeedKmh: number | null = null;
			let power: number | null = null;
			let temperature: number | null = null;
			let ts: number | null = null;

			if (compressed && lastTs !== null) {
				const offset = h & 31;
				ts = (lastTs & ~31) + offset;
				if (offset < (lastTs & 31)) ts += 32;
				lastTs = ts;
			}

			for (const f of d.fields) {
				if (compressed && f.id === 253 && f.size === 4) continue;
				need(f.size);
				const baseType = f.type & 31;

				if (f.id === 253 && f.size === 4 && baseType === 6) {
					const n = v.getUint32(p, d.le);
					if (n !== 0xffffffff) {
						ts = n;
						lastTs = n;
					}
				} else if (d.global === 20) {
					if (f.size === 4 && baseType === 5 && (f.id === 0 || f.id === 1)) {
						const n = v.getInt32(p, d.le);
						if (n !== 0x7fffffff) {
							if (f.id === 0) lat = (n * 180) / 2147483648;
							else lng = (n * 180) / 2147483648;
						}
					} else if (f.id === 2 && f.size === 2 && baseType === 4) {
						const n = v.getUint16(p, d.le);
						if (n !== 0xffff) alt = n / 5 - 500;
					} else if (f.id === 78 && f.size === 4 && baseType === 6) {
						const n = v.getUint32(p, d.le);
						if (n !== 0xffffffff) enhancedAlt = n / 5 - 500;
					} else if (f.id === 3 && f.size === 1 && baseType === 2) {
						const n = v.getUint8(p);
						if (n !== 0xff) hr = n;
					} else if (f.id === 4 && f.size === 1 && baseType === 2) {
						const n = v.getUint8(p);
						if (n !== 0xff) cadence = n;
					} else if (f.id === 6 && f.size === 2 && baseType === 4) {
						const n = v.getUint16(p, d.le);
						if (n !== 0xffff) speedKmh = (n / 1000) * 3.6;
					} else if (f.id === 73 && f.size === 4 && baseType === 6) {
						const n = v.getUint32(p, d.le);
						if (n !== 0xffffffff) enhancedSpeedKmh = (n / 1000) * 3.6;
					} else if (f.id === 7 && f.size === 2 && baseType === 4) {
						const n = v.getUint16(p, d.le);
						if (n !== 0xffff) power = n;
					} else if (f.id === 13 && f.size === 1 && baseType === 1) {
						const n = v.getInt8(p);
						if (n !== 0x7f) temperature = n;
					}
				}
				p += f.size;
			}
			need(d.dev);
			p += d.dev;
			if (lat !== undefined && lng !== undefined) {
				pts.push({
					coordinate: [lng, lat],
					elevation: enhancedAlt ?? alt,
					hr,
					cadence,
					speedKmh: enhancedSpeedKmh ?? speedKmh,
					power,
					temperature,
					timestampS: ts,
				});
			}
		}
	}
	return pts;
};

export const parseFit = (buf: ArrayBuffer): LngLat[] => parseFitTrack(buf).map((p) => p.coordinate);
