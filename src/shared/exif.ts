// 轻量无依赖照片 EXIF 解析（支持 JPEG 与苹果 HEIC/HEIF）：提取拍摄时间与 GPS 经纬度（WGS-84）
import type {LngLat} from '../video/config';

export type PhotoExif = {
	takenAtMs?: number;
	takenAtLabel?: string;
	takenAtDateLabel?: string;
	lngLat?: LngLat;
};

const readAscii = (v: DataView, offset: number, len: number): string => {
	let out = '';
	const end = Math.min(v.byteLength, offset + len);
	for (let i = offset; i < end; i++) {
		const c = v.getUint8(i);
		if (c === 0) break;
		out += String.fromCharCode(c);
	}
	return out.trim();
};

const readRational = (v: DataView, offset: number, le: boolean): number => {
	if (offset + 8 > v.byteLength) return NaN;
	const num = v.getUint32(offset, le);
	const den = v.getUint32(offset + 4, le);
	return den === 0 ? NaN : num / den;
};

const parseExifDate = (raw: string, offsetStr?: string): {ms: number; label: string; dateLabel: string} | null => {
	// 标准 EXIF 格式：YYYY:MM:DD HH:MM:SS
	const m = raw.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
	if (!m) return null;
	const [, y, mo, d, h, mi, s] = m;
	const tz = offsetStr && /^[+-]\d{2}:\d{2}$/.test(offsetStr) ? offsetStr : '';
	const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}${tz}`;
	const ms = Date.parse(iso);
	if (!Number.isFinite(ms)) return null;
	return {ms, label: `${h}:${mi}`, dateLabel: `${y}-${mo}-${d} ${h}:${mi}`};
};

const readTagValueOffset = (v: DataView, entry: number, tiffStart: number, le: boolean, byteLen: number): number =>
	byteLen <= 4 ? entry + 8 : tiffStart + v.getUint32(entry + 8, le);

const parseIfdEntries = (v: DataView, ifdOffset: number, tiffStart: number, le: boolean) => {
	const map = new Map<number, {type: number; count: number; entry: number}>();
	if (ifdOffset < 0 || ifdOffset + 2 > v.byteLength) return map;
	const count = v.getUint16(ifdOffset, le);
	for (let i = 0; i < count; i++) {
		const entry = ifdOffset + 2 + i * 12;
		if (entry + 12 > v.byteLength) break;
		const tag = v.getUint16(entry, le);
		const type = v.getUint16(entry + 2, le);
		const cnt = v.getUint32(entry + 4, le);
		map.set(tag, {type, count: cnt, entry});
	}
	return map;
};

const readStringTag = (v: DataView, tiffStart: number, le: boolean, tag?: {count: number; entry: number}): string | undefined => {
	if (!tag || tag.count <= 0) return undefined;
	const pos = readTagValueOffset(v, tag.entry, tiffStart, le, tag.count);
	return readAscii(v, pos, tag.count) || undefined;
};

const readDmsTag = (v: DataView, tiffStart: number, le: boolean, tag?: {count: number; entry: number}): number | undefined => {
	if (!tag || tag.count < 3) return undefined;
	const pos = readTagValueOffset(v, tag.entry, tiffStart, le, tag.count * 8);
	const deg = readRational(v, pos, le);
	const min = readRational(v, pos + 8, le);
	const sec = readRational(v, pos + 16, le);
	if (!Number.isFinite(deg) || !Number.isFinite(min) || !Number.isFinite(sec)) return undefined;
	return deg + min / 60 + sec / 3600;
};

const parseTiffExif = (v: DataView, tiffStart: number): PhotoExif | null => {
	if (tiffStart < 0 || tiffStart + 8 > v.byteLength) return null;
	const byteOrder = v.getUint16(tiffStart, false);
	const le = byteOrder === 0x4949; // 'II'
	if (!le && byteOrder !== 0x4d4d) return null; // 'MM'
	if (v.getUint16(tiffStart + 2, le) !== 42) return null;

	const ifd0Rel = v.getUint32(tiffStart + 4, le);
	const ifd0Offset = tiffStart + ifd0Rel;
	if (ifd0Offset + 2 > v.byteLength) return null;
	const ifd0 = parseIfdEntries(v, ifd0Offset, tiffStart, le);

	let dateStr = readStringTag(v, tiffStart, le, ifd0.get(0x0132)); // DateTime
	let offsetStr: string | undefined;

	// ExifIFDPointer (0x8769)
	const exifPtrTag = ifd0.get(0x8769);
	if (exifPtrTag) {
		const exifIfdOffset = tiffStart + v.getUint32(exifPtrTag.entry + 8, le);
		const exifIfd = parseIfdEntries(v, exifIfdOffset, tiffStart, le);
		dateStr =
			readStringTag(v, tiffStart, le, exifIfd.get(0x9003)) ?? // DateTimeOriginal
			readStringTag(v, tiffStart, le, exifIfd.get(0x9004)) ?? // DateTimeDigitized
			dateStr;
		offsetStr =
			readStringTag(v, tiffStart, le, exifIfd.get(0x9011)) ?? // OffsetTimeOriginal
			readStringTag(v, tiffStart, le, exifIfd.get(0x9010)); // OffsetTime
	}

	// GPSInfoIFDPointer (0x8825)
	let lngLat: LngLat | undefined;
	const gpsPtrTag = ifd0.get(0x8825);
	if (gpsPtrTag) {
		const gpsIfdOffset = tiffStart + v.getUint32(gpsPtrTag.entry + 8, le);
		const gpsIfd = parseIfdEntries(v, gpsIfdOffset, tiffStart, le);
		const latRef = readStringTag(v, tiffStart, le, gpsIfd.get(0x0001));
		const lat = readDmsTag(v, tiffStart, le, gpsIfd.get(0x0002));
		const lngRef = readStringTag(v, tiffStart, le, gpsIfd.get(0x0003));
		const lng = readDmsTag(v, tiffStart, le, gpsIfd.get(0x0004));
		if (lat !== undefined && lng !== undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
			const signedLat = latRef?.toUpperCase() === 'S' ? -lat : lat;
			const signedLng = lngRef?.toUpperCase() === 'W' ? -lng : lng;
			if (signedLat !== 0 || signedLng !== 0) {
				lngLat = [signedLng, signedLat];
			}
		}
	}

	const parsedDate = dateStr ? parseExifDate(dateStr, offsetStr) : null;
	return {
		...(parsedDate ? {takenAtMs: parsedDate.ms, takenAtLabel: parsedDate.label, takenAtDateLabel: parsedDate.dateLabel} : {}),
		...(lngLat ? {lngLat} : {}),
	};
};

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);

// 检测 ISOBMFF ftyp 盒是否为苹果 HEIC / HEIF 图片
export const isHeicBuffer = (buf: ArrayBuffer): boolean => {
	if (buf.byteLength < 16) return false;
	const v = new DataView(buf);
	if (readAscii(v, 4, 4) !== 'ftyp') return false;
	const boxSize = Math.min(buf.byteLength, v.getUint32(0, false));
	const major = readAscii(v, 8, 4).toLowerCase();
	if (HEIC_BRANDS.has(major)) return true;
	for (let p = 16; p + 4 <= boxSize; p += 4) {
		if (HEIC_BRANDS.has(readAscii(v, p, 4).toLowerCase())) return true;
	}
	return false;
};

export const parseJpegExif = (buf: ArrayBuffer): PhotoExif => {
	const v = new DataView(buf);
	if (v.byteLength < 12 || v.getUint16(0, false) !== 0xffd8) return {};

	let p = 2;
	while (p + 4 <= v.byteLength) {
		if (v.getUint8(p) !== 0xff) break;
		const marker = v.getUint8(p + 1);
		if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
		const segLen = v.getUint16(p + 2, false);
		if (segLen < 2 || p + 2 + segLen > v.byteLength) break;

		// APP1 ("Exif\0\0")
		if (marker === 0xe1 && segLen >= 16 && readAscii(v, p + 4, 6) === 'Exif') {
			return parseTiffExif(v, p + 10) ?? {};
		}

		p += 2 + segLen;
	}
	return {};
};

// 解析 HEIC/HEIF 容器内的 Exif 块：按 ISO/IEC 23008-12 标准查找 "Exif\0\0" 后的 TIFF 头
const parseHeicExif = (buf: ArrayBuffer): PhotoExif => {
	const u8 = new Uint8Array(buf);
	const v = new DataView(buf);
	const limit = u8.length - 14;
	for (let i = 0; i <= limit; i++) {
		if (
			u8[i] === 0x45 && // 'E'
			u8[i + 1] === 0x78 && // 'x'
			u8[i + 2] === 0x69 && // 'i'
			u8[i + 3] === 0x66 && // 'f'
			u8[i + 4] === 0x00 &&
			u8[i + 5] === 0x00
		) {
			const res = parseTiffExif(v, i + 6);
			if (res && (res.takenAtMs !== undefined || res.lngLat !== undefined)) return res;
		}
	}
	return {};
};

export const parsePhotoExif = (buf: ArrayBuffer): PhotoExif => {
	if (buf.byteLength < 12) return {};
	const v = new DataView(buf);
	if (v.getUint16(0, false) === 0xffd8) return parseJpegExif(buf);
	if (isHeicBuffer(buf)) return parseHeicExif(buf);
	return {};
};
