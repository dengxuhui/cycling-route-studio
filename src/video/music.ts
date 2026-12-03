// 内置无版权骑行背景音乐目录与音量淡入淡出曲线
export type MusicPresetId = 'chill' | 'synth' | 'indie' | 'cinematic';

export type MusicPreset = {
	id: MusicPresetId;
	name: string;
	style: string;
	bpm: number;
	durationS: number;
	desc: string;
	file: string; // 相对 public/ 的路径
};

export const MUSIC_PRESETS: readonly MusicPreset[] = [
	{
		id: 'chill',
		name: '晴风律动',
		style: '轻快电子',
		bpm: 118,
		durationS: 32.5,
		desc: '清爽前进感，适合日常拉练与城市环线',
		file: 'music/chill.mp3',
	},
	{
		id: 'synth',
		name: '霓虹破风',
		style: '夜骑合成器',
		bpm: 128,
		durationS: 30,
		desc: '节拍强劲带科技感，适合夜骑刷圈与高心率冲刺',
		file: 'music/synth.mp3',
	},
	{
		id: 'indie',
		name: '公路漫游',
		style: '公路吉他',
		bpm: 108,
		durationS: 35.6,
		desc: '松弛温暖的木吉他律动，适合周末郊游与沿途打卡',
		file: 'music/indie.mp3',
	},
	{
		id: 'cinematic',
		name: '山巅远行',
		style: '史诗氛围',
		bpm: 96,
		durationS: 40,
		desc: '开阔渐强，适合大爬坡、高海拔垭口与百公里长距离',
		file: 'music/cinematic.mp3',
	},
] as const;

export const MUSIC_PRESET_MAP: Record<MusicPresetId, MusicPreset> = Object.fromEntries(
	MUSIC_PRESETS.map((p) => [p.id, p]),
) as Record<MusicPresetId, MusicPreset>;

export const isMusicPresetId = (v: unknown): v is MusicPresetId =>
	typeof v === 'string' && Object.hasOwn(MUSIC_PRESET_MAP, v);

export type VideoMusic = {
	mode: 'preset' | 'upload';
	presetId?: MusicPresetId;
	uploadId?: string;
	name?: string; // 展示名称（上传文件名或预置曲名）
	volume: number; // 0..1，默认 0.7
	startFromS: number; // 音频截取起始秒数，默认 0
	fadeOutS?: number; // 结尾淡出秒数，默认 1.5
};

export const DEFAULT_MUSIC_VOLUME = 0.7;
export const DEFAULT_MUSIC_FADE_OUT_S = 1.5;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

// 计算指定帧的背景音乐实时音量（含开头 0.35s 轻淡入与结尾平滑淡出）
export const musicEnvelopeGain = (
	frame: number,
	totalFrames: number,
	fps: number,
	baseVolume: number,
	fadeOutS = DEFAULT_MUSIC_FADE_OUT_S,
	fadeInS = 0.35,
): number => {
	const vol = clamp01(baseVolume);
	if (vol <= 0 || totalFrames <= 0) return 0;
	const safeFps = Math.max(1, fps);
	const inFrames = Math.min(totalFrames * 0.25, Math.max(0, fadeInS * safeFps));
	const outFrames = Math.min(totalFrames * 0.45, Math.max(0, fadeOutS * safeFps));
	const fadeIn = inFrames > 0 ? clamp01(frame / inFrames) : 1;
	const remain = Math.max(0, totalFrames - 1 - frame);
	const fadeOut = outFrames > 0 ? clamp01(remain / outFrames) : 1;
	// 余弦缓动淡出，人耳听感更自然
	const smoothOut = 0.5 - 0.5 * Math.cos(Math.PI * fadeOut);
	return vol * fadeIn * smoothOut;
};
