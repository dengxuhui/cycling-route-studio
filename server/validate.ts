// 服务端运行时输入校验与路径边界检查
import {existsSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {
	ASPECTS,
	DURATION_RANGE,
	MAX_PHOTOS,
	MAX_ROUTE_POINTS,
	MAX_ROUTE_KM,
	normalizeAdvanced,
	normalizeTelemetryShow,
	validElevationProfile,
	isValidDuration,
	type ActivitySummary,
	type Aspect,
	type ComponentToggles,
	type Landmark,
	type LngLat,
	type OutputFps,
	type PhotoMoment,
	type TelemetrySeries,
	type Texts,
	type VideoConfig,
	type VideoMusic,
} from '../src/video/config';
import {DEFAULT_MUSIC_FADE_OUT_S, DEFAULT_MUSIC_VOLUME, isMusicPresetId} from '../src/video/music';
import {THEMES} from '../src/video/themes';
import {cumulative} from '../src/shared/track';
import {AUDIO_ID_RE} from './audio';

export class ValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ValidationError';
	}
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const validateLngLat = (v: unknown, label = '坐标'): LngLat => {
	if (!Array.isArray(v) || v.length !== 2 || !isFiniteNum(v[0]) || !isFiniteNum(v[1])) {
		throw new ValidationError(`${label}格式无效，需要 [经度, 纬度] 数值对。`);
	}
	const [lng, lat] = v;
	if (lng < -180 || lng > 180 || lat < -90 || lat > 90) {
		throw new ValidationError(`${label}超出有效经纬度范围。`);
	}
	return [lng, lat];
};

export const validateRoutePoints = (raw: unknown): LngLat[] => {
	if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_ROUTE_POINTS) {
		throw new ValidationError(`算路至少需要 2 个点，最多 ${MAX_ROUTE_POINTS} 个点（含起终点）。`);
	}
	return raw.map((pt, i) => validateLngLat(pt, `第 ${i + 1} 个路线点`));
};

const reqStr = (v: unknown, label: string, maxLen = 200): string => {
	if (typeof v !== 'string') throw new ValidationError(`${label}必须是字符串。`);
	return v.slice(0, maxLen);
};

const reqBool = (v: unknown, label: string): boolean => {
	if (typeof v !== 'boolean') throw new ValidationError(`${label}必须是布尔值。`);
	return v;
};

const validateNullableNumArray = (v: unknown, expectedLen: number, min: number, max: number): (number | null)[] | undefined => {
	if (v === undefined) return undefined;
	if (!Array.isArray(v) || v.length !== expectedLen) throw new ValidationError('遥测数据数组长度不匹配。');
	return v.map((x) => {
		if (x === null || x === undefined) return null;
		if (!isFiniteNum(x) || x < min || x > max) throw new ValidationError('遥测数据值超出合理范围。');
		return x;
	});
};

const validateTelemetry = (raw: unknown): TelemetrySeries | undefined => {
	if (raw === undefined) return undefined;
	if (!isObj(raw)) throw new ValidationError('遥测数据格式无效。');
	if (!Array.isArray(raw.fractions) || raw.fractions.length < 2 || raw.fractions.length > 5000) {
		throw new ValidationError('遥测采样点数量无效。');
	}
	const fractions = raw.fractions.map((f) => {
		if (!isFiniteNum(f) || f < 0 || f > 1) throw new ValidationError('遥测进度值无效。');
		return f;
	});
	const n = fractions.length;
	return {
		fractions,
		...(isFiniteNum(raw.startUnixS) && raw.startUnixS >= 0 && raw.startUnixS <= 4e9 ? {startUnixS: Math.round(raw.startUnixS)} : {}),
		...(raw.elevation !== undefined ? {elevation: validateNullableNumArray(raw.elevation, n, -500, 9000)} : {}),
		...(raw.grade !== undefined ? {grade: validateNullableNumArray(raw.grade, n, -50, 50)} : {}),
		...(raw.hr !== undefined ? {hr: validateNullableNumArray(raw.hr, n, 0, 260)} : {}),
		...(raw.speedKmh !== undefined ? {speedKmh: validateNullableNumArray(raw.speedKmh, n, 0, 200)} : {}),
		...(raw.cadence !== undefined ? {cadence: validateNullableNumArray(raw.cadence, n, 0, 300)} : {}),
		...(raw.power !== undefined ? {power: validateNullableNumArray(raw.power, n, 0, 4000)} : {}),
		...(raw.temperature !== undefined ? {temperature: validateNullableNumArray(raw.temperature, n, -50, 90)} : {}),
		...(raw.elapsedS !== undefined ? {elapsedS: validateNullableNumArray(raw.elapsedS, n, 0, 1000000)} : {}),
	};
};

const optNum = (v: unknown, min: number, max: number): number | undefined =>
	isFiniteNum(v) && v >= min && v <= max ? v : undefined;

const validateSummary = (raw: unknown): ActivitySummary | undefined => {
	if (raw === undefined) return undefined;
	if (!isObj(raw)) return undefined;
	return {
		...(optNum(raw.rideId, 0, 1e15) !== undefined ? {rideId: optNum(raw.rideId, 0, 1e15)} : {}),
		...(typeof raw.title === 'string' ? {title: raw.title.slice(0, 120)} : {}),
		...(typeof raw.startTime === 'string' ? {startTime: raw.startTime.slice(0, 80)} : {}),
		...(typeof raw.device === 'string' ? {device: raw.device.slice(0, 60)} : {}),
		...(optNum(raw.totalDistanceM, 0, MAX_ROUTE_KM * 1000 * 1.2) !== undefined ? {totalDistanceM: optNum(raw.totalDistanceM, 0, MAX_ROUTE_KM * 1000 * 1.2)} : {}),
		...(optNum(raw.movingTimeS, 0, 1000000) !== undefined ? {movingTimeS: optNum(raw.movingTimeS, 0, 1000000)} : {}),
		...(optNum(raw.totalAscentM, 0, 100000) !== undefined ? {totalAscentM: optNum(raw.totalAscentM, 0, 100000)} : {}),
		...(optNum(raw.avgSpeedKmh, 0, 200) !== undefined ? {avgSpeedKmh: optNum(raw.avgSpeedKmh, 0, 200)} : {}),
		...(optNum(raw.maxSpeedKmh, 0, 200) !== undefined ? {maxSpeedKmh: optNum(raw.maxSpeedKmh, 0, 200)} : {}),
		...(optNum(raw.avgHr, 0, 260) !== undefined ? {avgHr: optNum(raw.avgHr, 0, 260)} : {}),
		...(optNum(raw.maxHr, 0, 260) !== undefined ? {maxHr: optNum(raw.maxHr, 0, 260)} : {}),
		...(optNum(raw.avgPower, 0, 4000) !== undefined ? {avgPower: optNum(raw.avgPower, 0, 4000)} : {}),
		...(optNum(raw.maxPower, 0, 4000) !== undefined ? {maxPower: optNum(raw.maxPower, 0, 4000)} : {}),
		...(optNum(raw.np, 0, 4000) !== undefined ? {np: optNum(raw.np, 0, 4000)} : {}),
		...(optNum(raw.tss, 0, 5000) !== undefined ? {tss: optNum(raw.tss, 0, 5000)} : {}),
		...(optNum(raw.avgCadence, 0, 300) !== undefined ? {avgCadence: optNum(raw.avgCadence, 0, 300)} : {}),
		...(optNum(raw.maxCadence, 0, 300) !== undefined ? {maxCadence: optNum(raw.maxCadence, 0, 300)} : {}),
		...(optNum(raw.maxGrade, -50, 50) !== undefined ? {maxGrade: optNum(raw.maxGrade, -50, 50)} : {}),
		...(optNum(raw.minElevationM, -500, 9000) !== undefined ? {minElevationM: optNum(raw.minElevationM, -500, 9000)} : {}),
		...(optNum(raw.maxElevationM, -500, 9000) !== undefined ? {maxElevationM: optNum(raw.maxElevationM, -500, 9000)} : {}),
	};
};

export const validateVideoConfig = (raw: unknown): VideoConfig => {
	if (!isObj(raw)) throw new ValidationError('缺少视频配置对象。');

	const theme = reqStr(raw.theme, '主题', 40);
	if (!Object.hasOwn(THEMES, theme)) throw new ValidationError(`不支持的主题：${theme}`);

	const aspect = reqStr(raw.aspect, '画幅', 16) as Aspect;
	if (!Object.hasOwn(ASPECTS, aspect)) throw new ValidationError(`不支持的画幅：${aspect}`);

	if (!isValidDuration(raw.durationS)) {
		throw new ValidationError(`时长必须在 ${DURATION_RANGE.min}–${DURATION_RANGE.max} 秒之间。`);
	}
	if (!isFiniteNum(raw.dynamics) || raw.dynamics < 0 || raw.dynamics > 100) {
		throw new ValidationError('镜头动感必须在 0–100 之间。');
	}

	let fps: OutputFps | undefined;
	if (raw.fps !== undefined) {
		if (raw.fps !== 30 && raw.fps !== 60) throw new ValidationError('帧率只支持 30 或 60。');
		fps = raw.fps;
	}

	if (!isObj(raw.route)) throw new ValidationError('缺少路线数据。');
	if (!Array.isArray(raw.route.coordinates) || raw.route.coordinates.length < 2 || raw.route.coordinates.length > 50_000) {
		throw new ValidationError('路线坐标点数量无效（需 2–50000 个点）。');
	}
	const coordinates = raw.route.coordinates.map((c, i) => validateLngLat(c, `路线点 #${i}`));
	if (!isFiniteNum(raw.route.distanceMeters) || raw.route.distanceMeters <= 0 || raw.route.distanceMeters > MAX_ROUTE_KM * 1000) {
		throw new ValidationError(`路线长度必须在 0–${MAX_ROUTE_KM} 公里之间。`);
	}
	const actual = cumulative(coordinates).at(-1) ?? 0;
 if (actual > MAX_ROUTE_KM * 1000 * 1.05 || actual <= 0) throw new ValidationError('路线几何长度无效或超过保护上限。');
 const source = reqStr(raw.route.source, '路线来源', 80);
	if (raw.route.elevation !== undefined && !validElevationProfile(raw.route.elevation)) throw new ValidationError('海拔数据格式无效。');
	const elevation = validElevationProfile(raw.route.elevation) ? raw.route.elevation : undefined;
	const telemetry = validateTelemetry(raw.route.telemetry);
	const summary = validateSummary(raw.route.summary);

	if (!Array.isArray(raw.landmarks) || raw.landmarks.length > 20) {
		throw new ValidationError('地标列表无效（最多 20 个）。');
	}
	const landmarks: Landmark[] = raw.landmarks.map((item, i) => {
		if (!isObj(item)) throw new ValidationError(`地标 #${i + 1} 格式无效。`);
		let role: Landmark['role'];
		if (item.role !== undefined) {
			if (item.role !== 'start' && item.role !== 'via' && item.role !== 'end') {
				throw new ValidationError(`地标 #${i + 1} 角色无效。`);
			}
			role = item.role;
		}
		return {
			name: reqStr(item.name, `地标 #${i + 1} 名称`, 80),
			en: reqStr(item.en, `地标 #${i + 1} 英文名`, 120),
			lngLat: validateLngLat(item.lngLat, `地标 #${i + 1} 坐标`),
			...(role ? {role} : {}),
 ...(isFiniteNum(item.trackFraction) && item.trackFraction >= 0 && item.trackFraction <= 1 ? {trackFraction:item.trackFraction} : {}),
		};
	});

	if (!isObj(raw.texts)) throw new ValidationError('缺少文案配置。');
	const texts: Texts = {
		title1: reqStr(raw.texts.title1, '标题前半', 80),
		title2: reqStr(raw.texts.title2, '标题后半', 80),
		gpsBadge: reqStr(raw.texts.gpsBadge, '顶栏标签', 60),
		gpsInfo: reqStr(raw.texts.gpsInfo, '顶栏副标', 80),
		via: reqStr(raw.texts.via, '路线摘要', 200),
	};

	if (!isObj(raw.show)) throw new ValidationError('缺少画面组件开关配置。');
	const show: ComponentToggles = {
		title: reqBool(raw.show.title, '顶部标题开关'),
		gpsBar: reqBool(raw.show.gpsBar, '顶栏信息开关'),
		stepper: reqBool(raw.show.stepper, '进度条开关'),
		cards: reqBool(raw.show.cards, '地标卡片开关'),
		mapLabels: reqBool(raw.show.mapLabels, '站名标注开关'),
		baseLabels: raw.show.baseLabels === undefined ? true : reqBool(raw.show.baseLabels, '底图地名开关'),
		dashboard: reqBool(raw.show.dashboard, '底部面板开关'),
		flow: reqBool(raw.show.flow, '轨迹流光开关'),
		summary: reqBool(raw.show.summary, '结尾总结开关'),
	};

	let photos: PhotoMoment[] | undefined;
	if (raw.photos !== undefined) {
		if (!Array.isArray(raw.photos) || raw.photos.length > MAX_PHOTOS) {
			throw new ValidationError(`照片数量无效（最多 ${MAX_PHOTOS} 张）。`);
		}
		photos = raw.photos.map((item, i) => {
			if (!isObj(item)) throw new ValidationError(`照片 #${i + 1} 格式无效。`);
			const src = typeof item.src === 'string' ? item.src : '';
			if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(src) || src.length > 3 * 1024 * 1024) {
				throw new ValidationError(`照片 #${i + 1} 图片格式或体积无效。`);
			}
			if (!isFiniteNum(item.trackFraction) || item.trackFraction < 0 || item.trackFraction > 1) {
				throw new ValidationError(`照片 #${i + 1} 点位进度无效。`);
			}
			const matchBy = item.matchBy === 'time' || item.matchBy === 'gps' || item.matchBy === 'manual' ? item.matchBy : undefined;
			return {
				id: reqStr(item.id, `照片 #${i + 1} ID`, 40),
				src,
				trackFraction: item.trackFraction,
				...(typeof item.caption === 'string' && item.caption.trim() ? {caption: item.caption.trim().slice(0, 60)} : {}),
				...(typeof item.takenAt === 'string' && item.takenAt.trim() ? {takenAt: item.takenAt.trim().slice(0, 20)} : {}),
				...(matchBy ? {matchBy} : {}),
			};
		});
	}

	let music: VideoMusic | undefined;
	if (raw.music !== undefined && raw.music !== null) {
		if (!isObj(raw.music)) throw new ValidationError('背景音乐配置格式无效。');
		const mode = raw.music.mode;
		if (mode !== 'preset' && mode !== 'upload') {
			throw new ValidationError('背景音乐来源类型无效。');
		}
		const volume = raw.music.volume === undefined ? DEFAULT_MUSIC_VOLUME : raw.music.volume;
		if (!isFiniteNum(volume) || volume < 0 || volume > 1) {
			throw new ValidationError('背景音乐音量必须在 0 到 1 之间。');
		}
		const startFromS = raw.music.startFromS === undefined ? 0 : raw.music.startFromS;
		if (!isFiniteNum(startFromS) || startFromS < 0 || startFromS > 600) {
			throw new ValidationError('背景音乐起始时间无效（需在 0–600 秒之间）。');
		}
		const fadeOutS = raw.music.fadeOutS === undefined ? DEFAULT_MUSIC_FADE_OUT_S : raw.music.fadeOutS;
		if (!isFiniteNum(fadeOutS) || fadeOutS < 0 || fadeOutS > 5) {
			throw new ValidationError('背景音乐淡出时长必须在 0 到 5 秒之间。');
		}
		const name = typeof raw.music.name === 'string' && raw.music.name.trim() ? raw.music.name.trim().slice(0, 80) : undefined;
		if (mode === 'preset') {
			if (!isMusicPresetId(raw.music.presetId)) {
				throw new ValidationError('不支持的内置背景音乐曲目。');
			}
			music = {mode: 'preset', presetId: raw.music.presetId, volume, startFromS, fadeOutS, ...(name ? {name} : {})};
		} else {
			if (typeof raw.music.uploadId !== 'string' || !AUDIO_ID_RE.test(raw.music.uploadId)) {
				throw new ValidationError('上传的背景音乐标识无效。');
			}
			music = {mode: 'upload', uploadId: raw.music.uploadId, volume, startFromS, fadeOutS, ...(name ? {name} : {})};
		}
	}

	return {
		theme,
		advanced: normalizeAdvanced(isObj(raw.advanced) ? raw.advanced : undefined),
		aspect,
		durationS: raw.durationS,
		dynamics: raw.dynamics,
		fps,
		route: {
			coordinates,
			distanceMeters: raw.route.distanceMeters,
			source,
			elevation,
			...(telemetry ? {telemetry} : {}),
			...(summary ? {summary} : {}),
		},
		landmarks,
		...(photos && photos.length ? {photos} : {}),
		...(music ? {music} : {}),
		texts,
		show,
		...(raw.telemetryShow !== undefined && isObj(raw.telemetryShow)
			? {telemetryShow: normalizeTelemetryShow(raw.telemetryShow)}
			: {}),
	};
};

// 解析尚未完全创建路径的真实祖先路径，防止通过符号链接逃逸目录边界
const resolveRealOrNearest = (target: string): string => {
	const abs = path.resolve(target);
	const tail: string[] = [];
	let cur = abs;
	while (!existsSync(cur)) {
		const parent = path.dirname(cur);
		if (parent === cur) break;
		tail.unshift(path.basename(cur));
		cur = parent;
	}
	const realBase = existsSync(cur) ? realpathSync(cur) : cur;
	return tail.length ? path.join(realBase, ...tail) : realBase;
};

// 严格判断 target 是否位于 baseDir 之内（允许等于 baseDir 仅当 allowEqual=true）
export const isPathInside = (baseDir: string, target: string, allowEqual = false): boolean => {
	const realBase = resolveRealOrNearest(baseDir);
	const realTarget = resolveRealOrNearest(target);
	const rel = path.relative(realBase, realTarget);
	if (rel === '') return allowEqual;
	return !rel.startsWith('..') && !path.isAbsolute(rel);
};
