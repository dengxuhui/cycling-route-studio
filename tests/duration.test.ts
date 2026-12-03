import {describe, expect, it} from 'vitest';
import * as turf from '@turf/turf';
import {sampleConfig} from '../src/samples';
import {sanitize, sampleState, toVideoConfig} from '../src/app/state';
import {validateVideoConfig} from '../server/validate';
import {DURATION_RANGE, customDuration, durationFrames, type LngLat} from '../src/video/config';
import {getTimeline, indexedAlong} from '../src/video/timeline';

const base = sampleConfig('chengdu');
describe('6–180 秒自定义时长', () => {
	it('数字输入四舍五入并限制边界，空值和非数字恢复旧值', () => {
		expect(DURATION_RANGE.max).toBe(180);
		for (const [value, expected] of [['25', 25], ['0', 6], ['181', 180], ['23.6', 24], ['', 8.5], ['abc', 8.5], ['Infinity', 8.5]] as const) {
			expect(customDuration(value, 8.5)).toBe(expected);
		}
	});
	it('保留旧时长，旧存档非法数值被修正', () => {
		const s = sampleState('chengdu');
		expect(sanitize(s)).toBe(s);
		expect(sanitize({...s, durationS: 200}).durationS).toBe(180);
		expect(sanitize({...s, durationS: NaN}).durationS).toBe(DURATION_RANGE.default);
	});
	for (const seconds of [6, 8.5, 14, 22, 25, 60, 120, 180]) {
		it(`${seconds} 秒：工作台、API 与两种帧率一致`, () => {
			const cfg = toVideoConfig({...sampleState('chengdu'), durationS: seconds})!;
			for (const fps of [30, 60] as const) {
				const validated = validateVideoConfig({...cfg, fps});
				expect(validated.durationS).toBe(seconds);
				expect(validated.fps).toBe(fps);
				expect(durationFrames(validated)).toBe(seconds * fps);
			}
		});
	}
	it('服务端拒绝非法时长', () => {
		for (const value of [5.99, 180.01, NaN, Infinity, null, '25']) {
			expect(() => validateVideoConfig({...base, durationS: value})).toThrow('时长必须');
		}
	});
});

describe('长时间轴与原轨迹一致', () => {
	it('二分取点与原 Turf along 一致，包括重复点、端点', () => {
		const coords = base.route.coordinates as LngLat[];
		const points = [coords[0], ...coords, coords[coords.length - 1]];
		const line = turf.lineString(points);
		const cum = [0];
		for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + turf.distance(points[i - 1], points[i]));
		for (let i = 0; i <= 200; i++) {
			const km = cum.at(-1)! * i / 200;
			expect(turf.distance(indexedAlong(points, cum, km), turf.along(line, km))).toBeLessThan(0.000001);
		}
	});
	for (const seconds of [8.5, 22, 25, 60, 180]) {
		it(`${seconds} 秒：环线进度、运镜、地标及收尾正常`, () => {
			const a: LngLat = [104.06, 30.66];
			const b: LngLat = [104.18, 30.66];
			const c: LngLat = [104.18, 30.81];
			const d: LngLat = [104.06, 30.81];
			const coords = [a, b, c, d, a];
			const cfg = {...base, durationS: seconds, route: {coordinates: coords, distanceMeters: turf.length(turf.lineString(coords)) * 1000, source: 'test'}, landmarks: [
				{name: '起点', en: 'START', lngLat: a, role: 'start' as const},
				{name: '中点', en: 'VIA', lngLat: c, role: 'via' as const},
				{name: '终点', en: 'END', lngLat: a, role: 'end' as const},
			]};
			const tl = getTimeline(cfg);
			expect(tl.DURATION_FRAMES).toBe(seconds * 60);
			let prev = 0;
			for (let f = 0; f < tl.DURATION_FRAMES; f += 5) {
				const s = tl.getFrameState(f);
				expect(s.progress).toBeGreaterThanOrEqual(prev - 1e-10);
				expect([s.heading, s.camera.bearing, s.camera.zoom, ...s.camera.center].every(Number.isFinite)).toBe(true);
				if (s.km > 0.01) expect(turf.distance(s.head, s.trace.geometry.coordinates.at(-1)!)).toBeLessThan(0.0005);
				prev = s.progress;
			}
			const frames = tl.STOPS.map(s => s.reachFrame);
			expect(frames[0]).toBeLessThan(frames[1]);
			expect(frames[1]).toBeLessThan(frames[2]);
			expect(tl.getFrameState(frames[1]).activeStop).toBe(1);
			expect(tl.getFrameState(frames[2]).activeStop).toBe(2);
			const end = tl.getFrameState(tl.DURATION_FRAMES - 1);
			expect(end.progress).toBeCloseTo(1, 8);
			expect(end.summary).toBe(1);
			expect(tl.summaryStart).toBeLessThan(tl.DURATION_FRAMES);
		}, 30000);
	}
});
