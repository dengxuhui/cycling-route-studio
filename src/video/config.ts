// 视频配置：工作台编辑的就是这个对象，预览（Player）和渲染（renderer）都只吃它。
// 坐标一律 WGS-84 [lng, lat]，与 OpenStreetMap 底图一致。

export type LngLat = [number, number];
export type Aspect = '9:16' | '3:4' | '16:9';
export type LabelAnchor = 'bottom' | 'top' | 'left' | 'right';

export type Landmark = {
	name: string; // 地标卡与地图上的中文名
	en: string; // 地标卡英文名
	lngLat: LngLat;
	trackFraction?: number; // imported track: exact distance fraction, handles repeated coordinates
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
export type ElevationProfile = {ascentMeters: number; climbs: [number, number][]}; // fractional distance intervals
export const validElevationProfile = (v: unknown): v is ElevationProfile => {
 if (!v || typeof v !== "object") return false;
 const p = v as ElevationProfile;
 return Number.isFinite(p.ascentMeters) && p.ascentMeters >= 0 && p.ascentMeters <= 100000 && Array.isArray(p.climbs) && p.climbs.length <= 2500 && p.climbs.every((x,i) => Array.isArray(x) && x.length===2 && x.every(Number.isFinite) && x[0]>=0 && x[1]<=1 && x[0]<x[1] && (!i || x[0]>=p.climbs[i-1][1]));
};
export type Advanced = {routeStats: boolean; climbColors: boolean; dashboardScale: number; labelSize: number; labelDensity: number; cameraZoom: number; cameraPitch: number; cardSeconds: number; cleanData: boolean; resolution: 1 | 2; satelliteUrl: string; satelliteCredit: string; satellite: boolean};
export const DEFAULT_ADVANCED: Advanced = {routeStats: true, climbColors: true, dashboardScale: .75, labelSize: 1, labelDensity: 1, cameraZoom: 0, cameraPitch: 58, cardSeconds: 0, cleanData: false, resolution: 1, satelliteUrl: '', satelliteCredit: '', satellite: false};
export const validSatelliteUrl = (s: string) => /^https:\/\//i.test(s) && ['{z}', '{x}', '{y}'].every(k => s.includes(k)) && s.length <= 1000;
export const normalizeAdvanced = (raw?: { [K in keyof Advanced]?: unknown }): Advanced => {
 const num = (v: unknown, fallback: number, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
 const satelliteUrl = typeof raw?.satelliteUrl === 'string' && validSatelliteUrl(raw.satelliteUrl) ? raw.satelliteUrl : '';
 const satelliteCredit = typeof raw?.satelliteCredit === 'string' ? raw.satelliteCredit.trim().slice(0, 160) : '';
 return {routeStats: raw?.routeStats !== false, climbColors: raw?.climbColors !== false, dashboardScale: num(raw?.dashboardScale,.75,.55,1), labelSize: num(raw?.labelSize, 1, .7, 1.6), labelDensity: num(raw?.labelDensity, 1, .5, 2), cameraZoom: num(raw?.cameraZoom, 0, -4, 2), cameraPitch: num(raw?.cameraPitch, 58, 0, 65), cardSeconds: num(raw?.cardSeconds, 0, 0, 12), cleanData: raw?.cleanData === true, resolution: raw?.resolution === 2 ? 2 : 1, satelliteUrl, satelliteCredit, satellite: raw?.satellite === true && Boolean(satelliteUrl && satelliteCredit)};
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
	};
	landmarks: Landmark[]; // 按行进顺序；只包含“弹地标”的点
	texts: Texts;
	show: ComponentToggles;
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
	gpsBadge: 'GPS TRACKING',
	gpsInfo: 'SAT 12 · ±3m',
	via: '',
};

export const durationFrames = (c: Pick<VideoConfig, 'durationS' | 'fps'>) => Math.round(outFps(c) * c.durationS);
