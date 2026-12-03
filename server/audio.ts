// 本地上传音频缓存与 Range 流式分发：仅本地回环访问，供工作台预览与 Remotion 无头混音共享
import {randomUUID} from 'node:crypto';
import express, {type Request, type Response} from 'express';

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_STORED_AUDIOS = 8;
export const AUDIO_ID_RE = /^[a-f0-9-]{8,64}$/i;

export type StoredAudio = {
	id: string;
	name: string;
	contentType: string;
	buffer: Buffer;
	createdAt: number;
};

const audioStore = new Map<string, StoredAudio>();

export const detectAudioContentType = (buf: Buffer): string | null => {
	if (buf.length < 12) return null;
	// MP3 (ID3 tag)
	if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return 'audio/mpeg';
	// WAV (RIFF....WAVE)
	if (
		buf[0] === 0x52 &&
		buf[1] === 0x49 &&
		buf[2] === 0x46 &&
		buf[3] === 0x46 &&
		buf[8] === 0x57 &&
		buf[9] === 0x41 &&
		buf[10] === 0x56 &&
		buf[11] === 0x45
	) {
		return 'audio/wav';
	}
	// M4A / MP4 (ISOBMFF ftyp)
	if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) return 'audio/mp4';
	// OGG (OggS)
	if (buf[0] === 0x4f && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53) return 'audio/ogg';
	// FLAC (fLaC)
	if (buf[0] === 0x66 && buf[1] === 0x4c && buf[2] === 0x61 && buf[3] === 0x43) return 'audio/flac';
	// Raw ADTS AAC frame sync (0xFFF0 / 0xFFF1 / 0xFFF8 / 0xFFF9)
	if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return 'audio/aac';
	// Raw MP3 frame sync (0xFFE0+)
	if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'audio/mpeg';
	return null;
};

const cleanAudioName = (raw?: string): string => {
	const s = (raw ?? '')
		.replace(/^.*[\\/]/, '')
		.replace(/[\r\n\0]/g, '')
		.trim()
		.slice(0, 80);
	return s || '自定义背景音乐';
};

export const storeUploadedAudio = (buffer: Buffer, rawName?: string): Omit<StoredAudio, 'buffer'> => {
	if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
		throw new Error('音频文件为空或损坏。');
	}
	if (buffer.length > MAX_AUDIO_BYTES) {
		throw new Error('音频文件过大（上限 25 MB）。');
	}
	const contentType = detectAudioContentType(buffer);
	if (!contentType) {
		throw new Error('不支持的音频格式，请上传 MP3、M4A、WAV、OGG 或 FLAC 文件。');
	}
	const id = randomUUID();
	const entry: StoredAudio = {
		id,
		name: cleanAudioName(rawName),
		contentType,
		buffer,
		createdAt: Date.now(),
	};
	audioStore.set(id, entry);
	while (audioStore.size > MAX_STORED_AUDIOS) {
		const oldest = audioStore.keys().next().value;
		if (!oldest) break;
		audioStore.delete(oldest);
	}
	return {id: entry.id, name: entry.name, contentType: entry.contentType, createdAt: entry.createdAt};
};

export const getStoredAudio = (id: string): StoredAudio | undefined => {
	if (!AUDIO_ID_RE.test(id)) return undefined;
	return audioStore.get(id);
};

export const clearStoredAudios = () => {
	audioStore.clear();
};

export const sendStoredAudio = (id: string, req: Request, res: Response) => {
	const entry = getStoredAudio(id);
	if (!entry) {
		res.status(404).json({error: '找不到该上传音频，请重新上传。'});
		return;
	}
	const total = entry.buffer.length;
	res.setHeader('Content-Type', entry.contentType);
	res.setHeader('Accept-Ranges', 'bytes');
	res.setHeader('Cache-Control', 'private, max-age=3600');

	const rangeHeader = req.headers.range;
	if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
		const m = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
		if (!m || (!m[1] && !m[2])) {
			res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
			return;
		}
		let start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
		let end = m[2] && m[1] ? Number(m[2]) : total - 1;
		if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
			res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
			return;
		}
		end = Math.min(end, total - 1);
		const chunk = entry.buffer.subarray(start, end + 1);
		res.status(206);
		res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
		res.setHeader('Content-Length', String(chunk.length));
		if (req.method === 'HEAD') res.end();
		else res.end(chunk);
		return;
	}

	res.status(200);
	res.setHeader('Content-Length', String(total));
	if (req.method === 'HEAD') res.end();
	else res.end(entry.buffer);
};

export const createAudioRouter = () => {
	const router = express.Router();
	router.get('/:id', (req, res) => sendStoredAudio(req.params.id, req, res));
	router.head('/:id', (req, res) => sendStoredAudio(req.params.id, req, res));
	return router;
};
