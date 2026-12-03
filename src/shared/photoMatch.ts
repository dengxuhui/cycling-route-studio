// 照片与骑行轨迹点位匹配：时间优先（交叉校验 GPS）→ 无时间时 GPS 投影 → 无法定位（不自动乱放）
import type {ActivitySummary, LngLat, TelemetrySeries} from '../video/config';
import type {PhotoExif} from './exif';
import {cumulative} from './track';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

// 允许 ±3 分钟设备时钟偏差
export const TIME_TOLERANCE_S = 180;
// 仅凭 GPS 投影匹配时的最大距轨迹距离（米）
export const GPS_MATCH_MAX_M = 1000;
// 时间已匹配但同时存在 GPS 时的交叉校验距离上限（米）
export const GPS_TIME_CROSSCHECK_MAX_M = 3000;

const formatDistanceM = (distanceM: number): string =>
	distanceM >= 1000 ? `${(distanceM / 1000).toFixed(1)} km` : `${Math.round(distanceM)} m`;

// 解析 summary.startTime（如 "2026-03-15 08:30:00" 或 "2026-03-15 08:30:00 周日"）为本地时间戳 ms
const parseSummaryStartMs = (startTime?: string): number | null => {
	if (!startTime) return null;
	const m = startTime.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
	if (!m) return null;
	const [, y, mo, d, h, mi, s = '00'] = m;
	const pad = (x: string) => x.padStart(2, '0');
	const ms = Date.parse(`${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}`);
	return Number.isFinite(ms) ? ms : null;
};

// 将经纬度投影到折线轨迹上，返回最近点进度 (0..1) 与垂距（米）
const projectToRoute = (coords: LngLat[], pt: LngLat): {fraction: number; distanceM: number} => {
	const cum = cumulative(coords);
	const total = cum[cum.length - 1] || 1;
	const meanLat = coords.reduce((s, c) => s + c[1], 0) / coords.length;
	const cosLat = Math.cos((meanLat * Math.PI) / 180);
	const M = 111320;
	const toXY = (p: LngLat): [number, number] => [p[0] * M * cosLat, p[1] * M];
	const [px, py] = toXY(pt);

	let bestDist = Infinity;
	let bestD = 0;

	for (let i = 0; i < coords.length - 1; i++) {
		const [ax, ay] = toXY(coords[i]);
		const [bx, by] = toXY(coords[i + 1]);
		const dx = bx - ax;
		const dy = by - ay;
		const d2 = dx * dx + dy * dy;
		const u = d2 > 1e-6 ? clamp01(((px - ax) * dx + (py - ay) * dy) / d2) : 0;
		const cx = ax + dx * u;
		const cy = ay + dy * u;
		const dist = Math.hypot(px - cx, py - cy);
		if (dist < bestDist) {
			bestDist = dist;
			bestD = cum[i] + (cum[i + 1] - cum[i]) * u;
		}
	}
	return {fraction: clamp01(bestD / total), distanceM: bestDist};
};

// 在 telemetry.elapsedS 中二分查找 elapsedS 对应的距离进度 fraction
const matchByElapsed = (fractions: number[], elapsedS: (number | null)[], targetS: number): number | null => {
	const pts: {t: number; f: number}[] = [];
	for (let i = 0; i < fractions.length; i++) {
		const t = elapsedS[i];
		if (typeof t === 'number' && Number.isFinite(t)) pts.push({t, f: fractions[i]});
	}
	if (pts.length < 2) return null;
	const minT = pts[0].t;
	const maxT = pts[pts.length - 1].t;
	if (targetS < minT - TIME_TOLERANCE_S || targetS > maxT + TIME_TOLERANCE_S) return null;
	const clamped = Math.max(minT, Math.min(maxT, targetS));

	let lo = 0;
	let hi = pts.length - 1;
	while (lo < hi) {
		const m = (lo + hi) >> 1;
		if (pts[m].t < clamped) lo = m + 1;
		else hi = m;
	}
	const i1 = lo;
	const i0 = Math.max(0, i1 - 1);
	const span = pts[i1].t - pts[i0].t;
	if (span <= 1e-6) return clamp01(pts[i1].f);
	const k = clamp01((clamped - pts[i0].t) / span);
	return clamp01(pts[i0].f + (pts[i1].f - pts[i0].f) * k);
};

export type PhotoUnmatchedReason =
	| 'no-metadata'
	| 'time-out-of-range'
	| 'gps-too-far'
	| 'time-gps-mismatch';

export type PhotoMatchResult =
	| {
			matched: true;
			trackFraction: number;
			matchBy: 'time' | 'gps';
			takenAt?: string;
			distanceM?: number;
	  }
	| {
			matched: false;
			trackFraction: null;
			matchBy: 'unmatched';
			reason: PhotoUnmatchedReason;
			reasonText: string;
			takenAt?: string;
			distanceM?: number;
	  };

export const matchPhotoToRoute = (
	exif: PhotoExif,
	route: {coordinates: LngLat[]; telemetry?: TelemetrySeries; summary?: ActivitySummary},
): PhotoMatchResult => {
	const startMs =
		typeof route.telemetry?.startUnixS === 'number'
			? route.telemetry.startUnixS * 1000
			: parseSummaryStartMs(route.summary?.startTime);

	const validElapsed = route.telemetry?.elapsedS
		? route.telemetry.elapsedS.filter((t): t is number => typeof t === 'number' && Number.isFinite(t)).length >= 2
		: false;
	const movingTimeS = route.summary?.movingTimeS;
	const hasMovingTime = typeof movingTimeS === 'number' && Number.isFinite(movingTimeS) && movingTimeS > 0;
	const hasTimeAxis = startMs !== null && (validElapsed || hasMovingTime);
	const hasTakenAt = typeof exif.takenAtMs === 'number' && Number.isFinite(exif.takenAtMs);

	// 1. 若照片有拍摄时间且路线有时间轴，优先按时间对齐；若时间明显不在本次骑行内，不再误走 GPS 匹配
	if (hasTakenAt && hasTimeAxis && startMs !== null) {
		const elapsedS = (exif.takenAtMs! - startMs) / 1000;
		let frac: number | null = null;
		if (validElapsed && route.telemetry?.elapsedS) {
			frac = matchByElapsed(route.telemetry.fractions, route.telemetry.elapsedS, elapsedS);
		} else if (hasMovingTime && movingTimeS !== undefined) {
			if (elapsedS >= -TIME_TOLERANCE_S && elapsedS <= movingTimeS + TIME_TOLERANCE_S) {
				frac = clamp01(elapsedS / movingTimeS);
			}
		}

		if (frac === null) {
			const timeHint = exif.takenAtDateLabel ?? exif.takenAtLabel;
			return {
				matched: false,
				trackFraction: null,
				matchBy: 'unmatched',
				reason: 'time-out-of-range',
				reasonText: timeHint ? `拍摄时间（${timeHint}）不在本次骑行内` : '拍摄时间不在本次骑行内',
				takenAt: exif.takenAtLabel,
			};
		}

		// 若照片同时携带 GPS，则交叉校验是否远离本次轨迹
		if (exif.lngLat && route.coordinates.length >= 2) {
			const hit = projectToRoute(route.coordinates, exif.lngLat);
			if (hit.distanceM > GPS_TIME_CROSSCHECK_MAX_M) {
				return {
					matched: false,
					trackFraction: null,
					matchBy: 'unmatched',
					reason: 'time-gps-mismatch',
					reasonText: `拍摄位置距路线 ${formatDistanceM(hit.distanceM)}，可能非本次骑行`,
					distanceM: Math.round(hit.distanceM),
					takenAt: exif.takenAtLabel,
				};
			}
			return {
				matched: true,
				trackFraction: Math.round(frac * 10000) / 10000,
				matchBy: 'time',
				distanceM: Math.round(hit.distanceM),
				takenAt: exif.takenAtLabel,
			};
		}

		return {
			matched: true,
			trackFraction: Math.round(frac * 10000) / 10000,
			matchBy: 'time',
			takenAt: exif.takenAtLabel,
		};
	}

	// 2. 照片无时间或路线无时间轴时，尝试用 EXIF GPS 经纬度投影到最近轨迹点
	if (exif.lngLat && route.coordinates.length >= 2) {
		const hit = projectToRoute(route.coordinates, exif.lngLat);
		if (hit.distanceM <= GPS_MATCH_MAX_M) {
			return {
				matched: true,
				trackFraction: Math.round(hit.fraction * 10000) / 10000,
				matchBy: 'gps',
				distanceM: Math.round(hit.distanceM),
				takenAt: exif.takenAtLabel,
			};
		}
		return {
			matched: false,
			trackFraction: null,
			matchBy: 'unmatched',
			reason: 'gps-too-far',
			reasonText: `拍摄位置距路线 ${formatDistanceM(hit.distanceM)}`,
			distanceM: Math.round(hit.distanceM),
			takenAt: exif.takenAtLabel,
		};
	}

	// 3. 既无法时间匹配也无 GPS，不自动猜测位置
	return {
		matched: false,
		trackFraction: null,
		matchBy: 'unmatched',
		reason: 'no-metadata',
		reasonText: hasTakenAt && !hasTimeAxis ? '路线缺少时间轴且照片无定位信息' : '照片缺少拍摄时间与定位信息',
		takenAt: exif.takenAtLabel,
	};
};
