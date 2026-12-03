import {existsSync, readFileSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {clearStoredAudios, detectAudioContentType} from '../server/audio';
import {createApp} from '../server/index';
import {validateVideoConfig} from '../server/validate';
import {sampleState, toVideoConfig} from '../src/app/state';
import {sampleConfig} from '../src/samples';
import {MUSIC_PRESETS, musicEnvelopeGain} from '../src/video/music';

describe('背景音乐预置、淡入淡出曲线与服务端校验', () => {
	it('内置 4 首无版权预置音频文件完整存在且为合法 MP3', () => {
		expect(MUSIC_PRESETS).toHaveLength(4);
		for (const preset of MUSIC_PRESETS) {
			const full = path.join(process.cwd(), 'public', preset.file);
			expect(existsSync(full)).toBe(true);
			const buf = readFileSync(full);
			expect(buf.length).toBeGreaterThan(100_000);
			expect(detectAudioContentType(buf)).toBe('audio/mpeg');
		}
	});

	it('音量包络在片头淡入、中段保持设定音量、片尾平滑淡出至 0', () => {
		const totalFrames = 600; // 10s @ 60fps
		const fps = 60;
		expect(musicEnvelopeGain(0, totalFrames, fps, 0.7, 1.5)).toBeCloseTo(0, 3);
		expect(musicEnvelopeGain(300, totalFrames, fps, 0.7, 1.5)).toBeCloseTo(0.7, 3);
		// 结尾淡出中段应低于满音量且高于 0
		const fading = musicEnvelopeGain(totalFrames - 45, totalFrames, fps, 0.7, 1.5);
		expect(fading).toBeGreaterThan(0.1);
		expect(fading).toBeLessThan(0.65);
		expect(musicEnvelopeGain(totalFrames - 1, totalFrames, fps, 0.7, 1.5)).toBeCloseTo(0, 3);
	});

	it('validateVideoConfig 正确校验预置与上传音乐，拦截非法字段', () => {
		const base = sampleConfig('chengdu');

		const validPreset = validateVideoConfig({
			...base,
			music: {mode: 'preset', presetId: 'chill', volume: 0.75, startFromS: 5, fadeOutS: 1.5},
		});
		expect(validPreset.music).toEqual({mode: 'preset', presetId: 'chill', volume: 0.75, startFromS: 5, fadeOutS: 1.5});

		const validUpload = validateVideoConfig({
			...base,
			music: {mode: 'upload', uploadId: '12345678-1234-1234-1234-123456789abc', name: '我的骑行歌.mp3', volume: 0.6, startFromS: 30},
		});
		expect(validUpload.music?.mode).toBe('upload');
		expect(validUpload.music?.fadeOutS).toBe(1.5);

		expect(() =>
			validateVideoConfig({...base, music: {mode: 'preset', presetId: 'unknown', volume: 0.7, startFromS: 0}}),
		).toThrow();
		expect(() =>
			validateVideoConfig({...base, music: {mode: 'upload', uploadId: '../../etc/passwd', volume: 0.7, startFromS: 0}}),
		).toThrow();
		expect(() =>
			validateVideoConfig({...base, music: {mode: 'preset', presetId: 'synth', volume: 2, startFromS: 0}}),
		).toThrow();
	});

	it('toVideoConfig 默认不带音乐，选中后透传 music 配置', () => {
		const st = sampleState('chengdu');
		expect(toVideoConfig(st)?.music).toBeUndefined();
		st.music = {mode: 'preset', presetId: 'indie', volume: 0.65, startFromS: 4, fadeOutS: 2};
		expect(toVideoConfig(st)?.music).toEqual(st.music);
	});

	it('本地上传音频接口校验魔数并支持 HTTP Range 流式读取与本地回环跨域', async () => {
		clearStoredAudios();
		const app = await createApp({withUi: false});
		const server = app.listen(0, '127.0.0.1');
		await new Promise((r) => server.once('listening', r));
		const {port} = server.address() as AddressInfo;
		const base = `http://127.0.0.1:${port}`;
		try {
			// 非法内容（文本）应拒绝
			const badRes = await fetch(`${base}/api/audio/upload`, {
				method: 'POST',
				headers: {'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('fake.mp3')},
				body: Buffer.from('not-an-audio-file-at-all'),
			});
			expect(badRes.status).toBe(400);

			// 合法 MP3（使用预置文件头 + 内容）应成功上传并支持 Range 请求
			const mp3Bytes = readFileSync(path.join(process.cwd(), 'public/music/chill.mp3')).subarray(0, 4096);
			const upRes = await fetch(`${base}/api/audio/upload`, {
				method: 'POST',
				headers: {'Content-Type': 'audio/mpeg', 'X-File-Name': encodeURIComponent('测试配乐.mp3')},
				body: mp3Bytes,
			});
			expect(upRes.status).toBe(200);
			const uploaded = (await upRes.json()) as {id: string; name: string; contentType: string; sizeBytes: number};
			expect(uploaded.name).toBe('测试配乐.mp3');
			expect(uploaded.contentType).toBe('audio/mpeg');
			expect(uploaded.sizeBytes).toBe(4096);

			// Range 请求返回 206 Partial Content，且允许来自 Remotion 渲染端口的本地回环跨域读取
			const rangeRes = await fetch(`${base}/api/audio/${uploaded.id}`, {
				headers: {
					Range: 'bytes=0-127',
					Origin: 'http://127.0.0.1:49152',
				},
			});
			expect(rangeRes.status).toBe(206);
			expect(rangeRes.headers.get('content-range')).toBe('bytes 0-127/4096');
			expect(rangeRes.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:49152');
			const chunk = Buffer.from(await rangeRes.arrayBuffer());
			expect(chunk.length).toBe(128);
			expect(chunk.equals(mp3Bytes.subarray(0, 128))).toBe(true);
		} finally {
			server.close();
			clearStoredAudios();
		}
	});
});
