// iGPSPORT 骑行活动导入与内存会话存储：接收插件捕获的活动摘要与 .fit 数据，解析出轨迹与逐点遥测。
import {makeTrackFromRecords, parseFitTrack} from '../src/shared/track';
import type {ActivitySummary, ElevationProfile, LngLat, TelemetrySeries} from '../src/video/config';

export type ImportedRoute = {
	coordinates: LngLat[];
	distanceMeters: number;
	source: string;
	roads: string[];
	elevation?: ElevationProfile;
	telemetry?: TelemetrySeries;
	summary?: ActivitySummary;
};

export type IgpsportSession = {
	id: string;
	rideId?: number;
	title: string;
	createdAt: number;
	route: ImportedRoute;
};

const sessions = new Map<string, IgpsportSession>();
const rideIndex = new Map<number, string>();
let latestId: string | null = null;

const ALLOWED_FIT_HOSTS = [
	/\.aliyuncs\.com$/i,
	/\.igpsport\.com$/i,
	/\.igpsport\.cn$/i,
];

const isAllowedFitUrl = (raw: string): boolean => {
	try {
		const u = new URL(raw);
		if (u.protocol !== 'https:') return false;
		return ALLOWED_FIT_HOSTS.some((re) => re.test(u.hostname));
	} catch {
		return false;
	}
};

const num = (v: unknown): number | undefined => {
	if (typeof v === 'number' && Number.isFinite(v)) return v;
	if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
	return undefined;
};

const round1 = (v: number) => Math.round(v * 10) / 10;

// 从 iGPSPORT queryActivityDetail 返回的 data 提取标准 ActivitySummary
export const extractIgpsportSummary = (detail: Record<string, unknown> | undefined): ActivitySummary | undefined => {
	if (!detail || typeof detail !== 'object') return undefined;
	const avgSpeedMs = num(detail.avgMovingSpeed) ?? num(detail.avgSpeed);
	const maxSpeedMs = num(detail.maxSpeed);
	const deviceInfo = detail.deviceInfo && typeof detail.deviceInfo === 'object' ? (detail.deviceInfo as Record<string, unknown>) : undefined;
	const device =
		(typeof deviceInfo?.modelName === 'string' && deviceInfo.modelName.trim()) ||
		(typeof detail.modelName === 'string' && detail.modelName.trim()) ||
		(typeof detail.productName === 'string' && detail.productName.trim()) ||
		undefined;

	return {
		rideId: num(detail.rideId) ?? num(detail.activityId),
		title: typeof detail.title === 'string' && detail.title.trim() ? detail.title.trim().slice(0, 100) : undefined,
		startTime:
			(typeof detail.startTimeWithWeek === 'string' && detail.startTimeWithWeek.trim()) ||
			(typeof detail.startTime === 'string' && detail.startTime.trim()) ||
			undefined,
		device,
		totalDistanceM: num(detail.rideDistance),
		movingTimeS: num(detail.movingTime) ?? num(detail.recordTime) ?? num(detail.totalTime),
		totalAscentM: num(detail.totalAscent),
		avgSpeedKmh: avgSpeedMs !== undefined ? round1(avgSpeedMs * 3.6) : undefined,
		maxSpeedKmh: maxSpeedMs !== undefined ? round1(maxSpeedMs * 3.6) : undefined,
		avgHr: num(detail.avgHrm),
		maxHr: num(detail.maxHrm),
		avgPower: num(detail.avgPower),
		maxPower: num(detail.maxPower),
		np: num(detail.pwrNP),
		tss: num(detail.pwrTSS),
		avgCadence: num(detail.avgCad),
		maxCadence: num(detail.maxCad),
		maxGrade: num(detail.upslopeMaxGrade),
		minElevationM: num(detail.minAltitude),
		maxElevationM: num(detail.maxAltitude),
	};
};

export const importIgpsportActivity = async (payload: {
	fitBase64?: string;
	fitUrl?: string;
	detail?: Record<string, unknown>;
	rideId?: number;
	title?: string;
}): Promise<IgpsportSession> => {
	let buf: ArrayBuffer;
	if (typeof payload.fitBase64 === 'string' && payload.fitBase64.length > 0) {
		const raw = Buffer.from(payload.fitBase64, 'base64');
		if (raw.byteLength < 12 || raw.byteLength > 32 * 1024 * 1024) {
			throw new Error('FIT 数据大小异常。');
		}
		buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
	} else {
		const url =
			(typeof payload.fitUrl === 'string' && payload.fitUrl.trim()) ||
			(typeof payload.detail?.fitUrl === 'string' && payload.detail.fitUrl.trim()) ||
			'';
		if (!url || !isAllowedFitUrl(url)) {
			throw new Error('缺少有效的 FIT 数据或受信任的 iGPSPORT FIT 链接。');
		}
		const res = await fetch(url, {signal: AbortSignal.timeout(20000)});
		if (!res.ok) throw new Error(`拉取 iGPSPORT FIT 文件失败（HTTP ${res.status}）。`);
		buf = await res.arrayBuffer();
	}

	const summary = extractIgpsportSummary(payload.detail);
	const rideId = payload.rideId ?? summary?.rideId;
	const title =
		(typeof payload.title === 'string' && payload.title.trim()) ||
		summary?.title ||
		(rideId ? `iGPSPORT 骑行 #${rideId}` : 'iGPSPORT 骑行');

	const records = parseFitTrack(buf);
	const route = makeTrackFromRecords(records, 'iGPSPORT FIT', {...summary, rideId, title});

	const existingId = rideId !== undefined ? rideIndex.get(rideId) : undefined;
	const id = existingId ?? Math.random().toString(36).slice(2, 10);
	const session: IgpsportSession = {
		id,
		rideId,
		title,
		createdAt: Date.now(),
		route,
	};

	if (sessions.size >= 6 && !sessions.has(id)) {
		const oldest = sessions.keys().next().value;
		if (oldest) {
			const oldSess = sessions.get(oldest);
			if (oldSess?.rideId !== undefined && rideIndex.get(oldSess.rideId) === oldest) {
				rideIndex.delete(oldSess.rideId);
			}
			sessions.delete(oldest);
		}
	}
	sessions.set(id, session);
	if (rideId !== undefined) rideIndex.set(rideId, id);
	latestId = id;
	return session;
};

export const getIgpsportSession = (id: string): IgpsportSession | undefined => sessions.get(id);
export const getLatestIgpsportSession = (): IgpsportSession | undefined => (latestId ? sessions.get(latestId) : undefined);
export const getIgpsportSessionByRideId = (rideId: number): IgpsportSession | undefined => {
	const id = rideIndex.get(rideId);
	return id ? sessions.get(id) : undefined;
};
