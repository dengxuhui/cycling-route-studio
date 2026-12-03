// 工作台状态：iGPSPORT 骑行活动 + 轻量打卡点 + 可自定义遥测开关 + 视频配置
import {DEFAULT_THEME, THEMES} from '../video/themes';
import {sampleConfig, SAMPLES} from '../samples';
import {defaultEn} from '../shared/names';
import {
	DEFAULT_ADVANCED,
	DEFAULT_SHOW,
	DEFAULT_TELEMETRY_SHOW,
	DEFAULT_TEXTS,
	DURATION_RANGE,
	DYNAMICS_DEFAULT,
	clampDuration,
	normalizeAdvanced,
	normalizeTelemetryShow,
	type Advanced,
	type Aspect,
	type ComponentToggles,
	type LngLat,
	type OutputFps,
	type PhotoMoment,
	type TelemetryToggles,
	type Texts,
	type VideoConfig,
} from '../video/config';
import type {IgpsportSession, RouteResult} from './api';

export type PointRole = 'start' | 'via' | 'end';

export type Checkpoint = {
	uid: string;
	role: PointRole;
	lngLat: LngLat;
	trackFraction?: number;
	landmark: boolean; // 是否弹地标卡
	name: string;
	en: string;
};

export type WorkbenchState = {
	sessionId?: string;
	rideId?: number;
	activityTitle: string;
	route: RouteResult | null;
	points: Checkpoint[];
	photos: PhotoMoment[];
	theme: string;
	aspect: Aspect;
	durationS: number;
	dynamics: number;
	fps: OutputFps;
	texts: Texts;
	show: ComponentToggles;
	telemetryShow: TelemetryToggles;
	advanced: Advanced;
};

export const uid = () => Math.random().toString(36).slice(2, 9);

export const makeCheckpoint = (role: PointRole, name: string, lngLat: LngLat, trackFraction?: number): Checkpoint => ({
	uid: uid(),
	role,
	lngLat,
	trackFraction,
	landmark: true,
	name,
	en: defaultEn(name),
});

export const toVideoConfig = (s: WorkbenchState): VideoConfig | null => {
	if (!s.route || s.route.coordinates.length < 2) return null;
	return {
		theme: s.theme,
		advanced: normalizeAdvanced(s.advanced),
		aspect: s.aspect,
		durationS: s.durationS,
		dynamics: s.dynamics,
		fps: s.fps,
		route: {
			coordinates: s.route.coordinates,
			distanceMeters: s.route.distanceMeters,
			source: s.route.source,
			elevation: s.route.elevation,
			telemetry: s.route.telemetry,
			summary: s.route.summary,
		},
		landmarks: s.points
			.filter((p) => p.landmark)
			.map((p) => ({
				name: p.name,
				en: p.en,
				lngLat: p.lngLat,
				role: p.role,
				...(p.trackFraction !== undefined ? {trackFraction: p.trackFraction} : {}),
			})),
		...(s.photos.length ? {photos: s.photos} : {}),
		texts: s.texts,
		show: s.show,
		telemetryShow: normalizeTelemetryShow(s.telemetryShow),
	};
};

// 从 iGPSPORT 会话构造工作台状态，保留用户的主题/画幅/遥测偏好
export const applyIgpsportSession = (prev: WorkbenchState, session: IgpsportSession): WorkbenchState => {
	const route = session.route;
	const sum = route.summary;
	const coords = route.coordinates;
	const startPt = makeCheckpoint('start', '起点', coords[0], 0);
	const endPt = makeCheckpoint('end', '终点', coords[coords.length - 1], 1);
	const km = (route.distanceMeters / 1000).toFixed(1);
	const rawTitle = (session.title || sum?.title || '户外骑行').trim();
	const datePart = sum?.startTime ? sum.startTime.slice(0, 10) : '';
	const gpsInfo = [sum?.device, datePart].filter(Boolean).join(' · ') || 'iGPSPORT';
	const viaParts = [`${km} km`];
	if (sum?.totalAscentM ?? route.elevation?.ascentMeters) {
		viaParts.push(`爬升 ${Math.round((sum?.totalAscentM ?? route.elevation?.ascentMeters)!)} m`);
	}
	if (sum?.avgHr) viaParts.push(`均心率 ${Math.round(sum.avgHr)} bpm`);

	// 默认时长按里程给出合理建议（12~25s），同时不超出范围
	const suggestedDuration = clampDuration(Math.round(Math.max(10, Math.min(24, route.distanceMeters / 3000))));

	return {
		...prev,
		sessionId: session.id,
		rideId: session.rideId ?? sum?.rideId,
		activityTitle: rawTitle,
		route,
		points: [startPt, endPt],
		photos: prev.sessionId === session.id ? prev.photos : [],
		durationS: prev.sessionId === session.id ? prev.durationS : suggestedDuration,
		texts: {
			...DEFAULT_TEXTS,
			title1: rawTitle.slice(0, 24),
			title2: ` ${km}KM`,
			gpsBadge: 'iGPSPORT',
			gpsInfo,
			via: viaParts.join(' · '),
		},
		// 轻量打卡点默认隐藏卡片与进度条，不打扰纯骑行数据展示
		show: {
			...prev.show,
			cards: false,
			stepper: false,
			dashboard: true,
			summary: true,
		},
		advanced: {
			...normalizeAdvanced(prev.advanced),
			cleanData: false,
		},
	};
};

// 内置示例仅用于无插件数据时的本地预览体验
export const sampleState = (id = 'chengdu'): WorkbenchState => {
	const sample = SAMPLES.find((x) => x.id === id) ?? SAMPLES[0];
	const cfg = sampleConfig(sample.id);
	const n = cfg.landmarks.length;
	const points: Checkpoint[] = cfg.landmarks.map((l, i) => ({
		uid: uid(),
		role: i === 0 ? 'start' : i === n - 1 ? 'end' : 'via',
		lngLat: l.lngLat,
		landmark: true,
		name: l.name,
		en: l.en,
	}));
	return {
		activityTitle: `${sample.label}（示例）`,
		route: {
			coordinates: cfg.route.coordinates as LngLat[],
			distanceMeters: cfg.route.distanceMeters,
			source: cfg.route.source,
			roads: [],
		},
		points,
		photos: [],
		theme: cfg.theme,
		aspect: '9:16',
		durationS: cfg.durationS,
		dynamics: DYNAMICS_DEFAULT,
		fps: 60,
		texts: {...DEFAULT_TEXTS, ...cfg.texts},
		show: {...DEFAULT_SHOW},
		telemetryShow: {...DEFAULT_TELEMETRY_SHOW},
		advanced: {...DEFAULT_ADVANCED},
	};
};

type SavedPrefs = Pick<WorkbenchState, 'theme' | 'aspect' | 'durationS' | 'dynamics' | 'fps' | 'show' | 'telemetryShow' | 'advanced'>;

const PREFS_KEY = 'cycling-route-studio/prefs/v2';

export const loadPrefs = (): SavedPrefs => {
	try {
		const raw = localStorage.getItem(PREFS_KEY);
		if (raw) {
			const p = JSON.parse(raw) as Partial<SavedPrefs>;
			return {
				theme: p.theme && Object.hasOwn(THEMES, p.theme) ? p.theme : DEFAULT_THEME,
				aspect: p.aspect === '3:4' || p.aspect === '16:9' ? p.aspect : '9:16',
				durationS: typeof p.durationS === 'number' && Number.isFinite(p.durationS) ? clampDuration(p.durationS) : 14,
				dynamics: typeof p.dynamics === 'number' && Number.isFinite(p.dynamics) ? Math.max(0, Math.min(100, p.dynamics)) : DYNAMICS_DEFAULT,
				fps: p.fps === 30 ? 30 : 60,
				show: {...DEFAULT_SHOW, cards: false, stepper: false, ...p.show},
				telemetryShow: normalizeTelemetryShow(p.telemetryShow),
				advanced: normalizeAdvanced(p.advanced),
			};
		}
	} catch {
		/* ignore */
	}
	return {
		theme: DEFAULT_THEME,
		aspect: '9:16',
		durationS: 14,
		dynamics: DYNAMICS_DEFAULT,
		fps: 60,
		show: {...DEFAULT_SHOW, cards: false, stepper: false},
		telemetryShow: {...DEFAULT_TELEMETRY_SHOW},
		advanced: {...DEFAULT_ADVANCED},
	};
};

export const savePrefs = (s: WorkbenchState) => {
	try {
		const prefs: SavedPrefs = {
			theme: s.theme,
			aspect: s.aspect,
			durationS: s.durationS,
			dynamics: s.dynamics,
			fps: s.fps,
			show: s.show,
			telemetryShow: s.telemetryShow,
			advanced: s.advanced,
		};
		localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
	} catch {
		/* ignore */
	}
};

export const emptyWorkbenchState = (): WorkbenchState => ({
	activityTitle: '',
	route: null,
	points: [],
	photos: [],
	texts: {...DEFAULT_TEXTS},
	...loadPrefs(),
});
