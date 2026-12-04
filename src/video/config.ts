// 视频配置：工作台编辑的就是这个对象，预览（Player）和渲染（renderer）都只吃它。
// 坐标一律 WGS-84 [lng, lat]，与 OpenStreetMap 底图一致。
import type {VideoMusic} from './music';

export type {MusicPresetId, VideoMusic} from './music';

export type LngLat = [number, number];
export type Aspect = '9:16' | '3:4' | '16:9';
export type LabelAnchor = 'bottom' | 'top' | 'left' | 'right';

export type Landmark = {
	name: string; // 地标卡与地图上的中文名
	en: string; // 地标卡英文名
	lngLat: LngLat;
	trackFraction?: number; // 导入轨迹时的精确里程进度，避免折返重合坐标错位
	role?: 'start' | 'via' | 'end'; // 可选：区分起终点与途经点，避免重复经过同坐标时终点错位
};

export type ComponentToggles = {
	title: boolean; // 顶部大标题
	gpsBar: boolean; // 顶栏 GPS 小字
	stepper: boolean; // 站点进度条
	cards: boolean; // 地标卡
	mapLabels: boolean; // 地图上的站名
	baseLabels?: boolean; // 底图地名（旧配置默认开启）
	dashboard: boolean; // 底部仪表盘
	flow: boolean; // 轨迹流光
	summary: boolean; // 结尾总结卡
};

export type Texts = {
	title1: string; // 标题前半（白字）
	title2: string; // 标题后半（强调色）
	gpsBadge: string;
	gpsInfo: string;
	via: string; // 结尾总结卡的路线摘要
};

export const MAX_ROUTE_KM = 500;
export type ElevationProfile = {ascentMeters: number; climbs: [number, number][]}; // 按里程比例记录的爬坡区间
export const validElevationProfile = (v: unknown): v is ElevationProfile => {
	if (!v || typeof v !== 'object') return false;
	const p = v as ElevationProfile;
	return Number.isFinite(p.ascentMeters) && p.ascentMeters >= 0 && p.ascentMeters <= 100000 && Array.isArray(p.climbs) && p.climbs.length <= 2500 && p.climbs.every((x, i) => Array.isArray(x) && x.length === 2 && x.every(Number.isFinite) && x[0] >= 0 && x[1] <= 1 && x[0] < x[1] && (!i || x[0] >= p.climbs[i - 1][1]));
};

export type TelemetrySeries = {
	fractions: number[]; // 0..1 按距离归一化的采样位置，最多 1500 点
	startUnixS?: number; // FIT 起始绝对 UTC Unix 时间戳（秒），用于照片 EXIF 时间对齐
	elevation?: (number | null)[]; // 海拔 m
	grade?: (number | null)[]; // 平滑实时坡度 %
	hr?: (number | null)[]; // 心率 bpm
	speedKmh?: (number | null)[]; // 真实速度 km/h
	cadence?: (number | null)[]; // 踏频 rpm
	power?: (number | null)[]; // 功率 W
	temperature?: (number | null)[]; // 温度 °C
	elapsedS?: (number | null)[]; // 真实骑行经过秒数
};

export const MAX_PHOTOS = 12;
export type PhotoMatchBy = 'time' | 'gps' | 'manual';
export type PhotoMoment = {
	id: string;
	src: string; // data:image/(jpeg|png|webp);base64,...
	trackFraction: number; // 0..1 轨迹进度位置
	caption?: string; // 可选备注
	takenAt?: string; // 拍摄时刻如 "09:42"
	matchBy?: PhotoMatchBy;
};

export type ActivitySummary = {
	rideId?: number;
	title?: string;
	startTime?: string;
	device?: string;
	totalDistanceM?: number;
	movingTimeS?: number;
	totalAscentM?: number;
	avgSpeedKmh?: number;
	maxSpeedKmh?: number;
	avgHr?: number;
	maxHr?: number;
	avgPower?: number;
	maxPower?: number;
	np?: number;
	tss?: number;
	avgCadence?: number;
	maxCadence?: number;
	maxGrade?: number;
	minElevationM?: number;
	maxElevationM?: number;
};

export type TelemetryToggles = {
	speed: boolean;
	heartRate: boolean;
	grade: boolean;
	elevation: boolean;
	elevationProfile: boolean;
	power: boolean;
	cadence: boolean;
	elapsedTime: boolean;
	temperature: boolean;
	distance: boolean;
	progress: boolean;
	coordinates: boolean;
};

export const DEFAULT_TELEMETRY_SHOW: TelemetryToggles = {
	speed: true,
	heartRate: true,
	grade: true,
	elevation: true,
	elevationProfile: true,
	power: false,
	cadence: false,
	elapsedTime: true,
	temperature: false,
	distance: true,
	progress: false,
	coordinates: false,
};

export const normalizeTelemetryShow = (raw?: Partial<Record<keyof TelemetryToggles, unknown>>): TelemetryToggles => ({
	speed: typeof raw?.speed === 'boolean' ? raw.speed : DEFAULT_TELEMETRY_SHOW.speed,
	heartRate: typeof raw?.heartRate === 'boolean' ? raw.heartRate : DEFAULT_TELEMETRY_SHOW.heartRate,
	grade: typeof raw?.grade === 'boolean' ? raw.grade : DEFAULT_TELEMETRY_SHOW.grade,
	elevation: typeof raw?.elevation === 'boolean' ? raw.elevation : DEFAULT_TELEMETRY_SHOW.elevation,
	elevationProfile: typeof raw?.elevationProfile === 'boolean' ? raw.elevationProfile : DEFAULT_TELEMETRY_SHOW.elevationProfile,
	power: typeof raw?.power === 'boolean' ? raw.power : DEFAULT_TELEMETRY_SHOW.power,
	cadence: typeof raw?.cadence === 'boolean' ? raw.cadence : DEFAULT_TELEMETRY_SHOW.cadence,
	elapsedTime: typeof raw?.elapsedTime === 'boolean' ? raw.elapsedTime : DEFAULT_TELEMETRY_SHOW.elapsedTime,
	temperature: typeof raw?.temperature === 'boolean' ? raw.temperature : DEFAULT_TELEMETRY_SHOW.temperature,
	distance: typeof raw?.distance === 'boolean' ? raw.distance : DEFAULT_TELEMETRY_SHOW.distance,
	progress: typeof raw?.progress === 'boolean' ? raw.progress : DEFAULT_TELEMETRY_SHOW.progress,
	coordinates: typeof raw?.coordinates === 'boolean' ? raw.coordinates : DEFAULT_TELEMETRY_SHOW.coordinates,
});

export type HeadMarkerKind = 'dot' | 'bike';
export type HeadStyle = 'auto' | HeadMarkerKind;
export const HEAD_STYLES: {id: HeadStyle; label: string; desc: string}[] = [
	{id: 'auto', label: '跟随风格', desc: '微缩模型与绘本卡通默认用骑行小人，其余风格默认用光点'},
	{id: 'bike', label: '骑行小人', desc: '3D 公路车与骑行者，踩踏与车轮速度随真实骑行速度动态匹配'},
	{id: 'dot', label: '光点', desc: '简洁圆点光标，适合突出路线本身与复杂地形'},
];

export const PRIVACY_TRIM_MAX_M = 5000;
export const PRIVACY_TRIM_PRESETS = [0, 200, 500, 1000, 2000] as const;

export type Advanced = {routeStats: boolean; climbColors: boolean; dashboardScale: number; labelSize: number; labelDensity: number; cameraZoom: number; cameraPitch: number; cardSeconds: number; cleanData: boolean; resolution: 1 | 2; satelliteUrl: string; satelliteCredit: string; satellite: boolean; headStyle: HeadStyle; privacyStartM: number; privacyEndM: number};
export const DEFAULT_ADVANCED: Advanced = {routeStats: true, climbColors: true, dashboardScale: .75, labelSize: 1, labelDensity: 1, cameraZoom: 0, cameraPitch: 58, cardSeconds: 0, cleanData: false, resolution: 1, satelliteUrl: '', satelliteCredit: '', satellite: false, headStyle: 'auto', privacyStartM: 0, privacyEndM: 0};
export const validSatelliteUrl = (s: string) => /^https:\/\//i.test(s) && ['{z}', '{x}', '{y}'].every(k => s.includes(k)) && s.length <= 1000;
export const normalizeAdvanced = (raw?: { [K in keyof Advanced]?: unknown }): Advanced => {
	const num = (v: unknown, fallback: number, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
	const satelliteUrl = typeof raw?.satelliteUrl === 'string' && validSatelliteUrl(raw.satelliteUrl) ? raw.satelliteUrl : '';
	const satelliteCredit = typeof raw?.satelliteCredit === 'string' ? raw.satelliteCredit.trim().slice(0, 160) : '';
	const headStyle: HeadStyle = raw?.headStyle === 'dot' || raw?.headStyle === 'bike' ? raw.headStyle : 'auto';
	return {routeStats: raw?.routeStats !== false, climbColors: raw?.climbColors !== false, dashboardScale: num(raw?.dashboardScale, .75, .55, 1), labelSize: num(raw?.labelSize, 1, .7, 1.6), labelDensity: num(raw?.labelDensity, 1, .5, 2), cameraZoom: num(raw?.cameraZoom, 0, -4, 2), cameraPitch: num(raw?.cameraPitch, 58, 0, 65), cardSeconds: num(raw?.cardSeconds, 0, 0, 12), cleanData: raw?.cleanData === true, resolution: raw?.resolution === 2 ? 2 : 1, satelliteUrl, satelliteCredit, satellite: raw?.satellite === true && Boolean(satelliteUrl && satelliteCredit), headStyle, privacyStartM: Math.round(num(raw?.privacyStartM, 0, 0, PRIVACY_TRIM_MAX_M)), privacyEndM: Math.round(num(raw?.privacyEndM, 0, 0, PRIVACY_TRIM_MAX_M))};
};
export type VideoConfig = {
	advanced?: Advanced;
	theme: string;
	aspect: Aspect;
	durationS: number;
	dynamics: number; // 镜头动感 0–100
	route: {
		coordinates: number[][];
		distanceMeters: number;
		source: string;
		elevation?: ElevationProfile;
		telemetry?: TelemetrySeries;
		summary?: ActivitySummary;
	};
	landmarks: Landmark[]; // 按行进顺序；只包含“弹地标”的点
	photos?: PhotoMoment[]; // 沿途照片点位（按轨迹进度触发展示）
	music?: VideoMusic; // 可选背景音乐（预置无版权曲目或本地上传音频）
	texts: Texts;
	show: ComponentToggles;
	telemetryShow?: TelemetryToggles;
	fps?: OutputFps; // 成片帧率，默认 60
};

export type OutputFps = 30 | 60;

export const ASPECTS: Record<Aspect, {width: number; height: number; label: string}> = {
	'9:16': {width: 1080, height: 1920, label: '9:16 竖屏'},
	'3:4': {width: 1080, height: 1440, label: '3:4 竖图'},
	'16:9': {width: 1920, height: 1080, label: '16:9 横屏'},
};

export const MAX_VIAS = 10;
export const MAX_ROUTE_POINTS = MAX_VIAS + 2;

export const DURATION_RANGE = {min: 6, max: 180, step: 0.5, default: 8.5};
// 保留旧示例与存档的半秒时长；自定义数字输入以整数秒为步长。
export const isValidDuration = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value) && value >= DURATION_RANGE.min && value <= DURATION_RANGE.max;
export const clampDuration = (value: number) => Math.max(DURATION_RANGE.min, Math.min(DURATION_RANGE.max, value));
export const customDuration = (value: string, fallback: number): number => {
	if (!value.trim() || !Number.isFinite(Number(value))) return fallback;
	return clampDuration(Math.round(Number(value)));
};
export const DYNAMICS_DEFAULT = 50;
// 时间轴固定按 60 帧算（镜头平滑、动画节奏都按它调过）。出 30fps 时隔一帧取一帧，画面节奏不变。
export const FPS = 60;
export const outFps = (c: Pick<VideoConfig, 'fps'>): OutputFps => (c.fps === 30 ? 30 : 60);

export const DEFAULT_SHOW: ComponentToggles = {
	title: true,
	gpsBar: true,
	stepper: true,
	cards: true,
	mapLabels: true,
	baseLabels: true,
	dashboard: true,
	flow: true,
	summary: true,
};

export const DEFAULT_TEXTS: Texts = {
	title1: '',
	title2: '',
	gpsBadge: '骑行轨迹',
	gpsInfo: '卫星定位 · 实时记录',
	via: '',
};

export const durationFrames = (c: Pick<VideoConfig, 'durationS' | 'fps'>) => Math.round(outFps(c) * c.durationS);
