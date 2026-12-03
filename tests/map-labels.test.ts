import {describe, expect, it, vi} from 'vitest';
import {MAX_ROUTE_POINTS, MAX_VIAS, type LngLat} from '../src/video/config';
import {validateRoutePoints, validateVideoConfig} from '../server/validate';
import {fetchRoute} from '../server/routing';
import {sampleConfig} from '../src/samples';
import {baseLabelLayers, BASE_LABEL_IDS} from '../src/video/mapStyle';
import {THEMES} from '../src/video/themes';

const pts: LngLat[] = Array.from({length: 12}, (_, i) => [103.5 + i * 0.003, 30.6]);

describe('10 个途经点', () => {
	it('前后端共用 10 个途经点、12 个总点，拒绝 13 个', () => {
		expect(MAX_VIAS).toBe(10);
		expect(MAX_ROUTE_POINTS).toBe(12);
		for (const n of [2, 7, 10, 11, 12]) expect(validateRoutePoints(pts.slice(0, n))).toEqual(pts.slice(0, n));
		expect(() => validateRoutePoints([...pts, pts[0]])).toThrow('最多 12');
		expect(() => validateRoutePoints([pts[0]])).toThrow();
	});
	it('算路请求保留全部 12 个点及顺序（模拟服务响应）', async () => {
		const mock = vi.fn(async (_url: string) => new Response(JSON.stringify({code: 'Ok', routes: [{distance: 4000, geometry: {coordinates: pts}, legs: []}]})));
		vi.stubGlobal('fetch', mock);
		try {
			const result = await fetchRoute(validateRoutePoints(pts));
			expect(result.coordinates).toEqual(pts);
			expect(mock.mock.calls[0][0]).toContain(pts.map(p => p.map(n => n.toFixed(6)).join(',')).join(';'));
		} finally { vi.unstubAllGlobals(); }
	});
	it('渲染可接收全部 12 个地标并保留 180 秒/60fps', () => {
		const cfg = {...sampleConfig('chengdu'), durationS: 180, fps: 60, landmarks: pts.map((lngLat, i) => ({name: `站点${i}`, en: `P${i}`, lngLat, role: i === 0 ? 'start' : i === 11 ? 'end' : 'via'}))};
		const result = validateVideoConfig(cfg);
		expect(result.landmarks).toHaveLength(12);
		expect(result.durationS).toBe(180);
		expect(result.fps).toBe(60);
	});
});

describe('底图地名', () => {
	it('旧配置默认开启，开关独立于地标站名', () => {
		const cfg = sampleConfig('chengdu');
		const {baseLabels: _, ...oldShow} = cfg.show;
		expect(validateVideoConfig({...cfg, show: oldShow}).show.baseLabels).toBe(true);
		for (const baseLabels of [false, true]) for (const mapLabels of [false, true]) {
			const show = validateVideoConfig({...cfg, show: {...oldShow, baseLabels, mapLabels}}).show;
			expect(show.baseLabels).toBe(baseLabels);
			expect(show.mapLabels).toBe(mapLabels);
		}
		expect(() => validateVideoConfig({...cfg, show: {...oldShow, baseLabels: 'yes'}})).toThrow();
	});
	it('12 套风格使用相同的底图标注图层，开关正确，碰撞避让开启', () => {
		for (const t of Object.values(THEMES)) for (const enabled of [true, false]) {
			const layers = baseLabelLayers(t, enabled);
			expect(layers.map(l => l.id)).toEqual([...BASE_LABEL_IDS]);
			for (const l of layers) {
				if (l.type !== 'symbol') throw new Error('expected symbol');
				expect(l.layout?.visibility).toBe(enabled ? 'visible' : 'none');
				expect(l.layout?.['text-allow-overlap']).toBe(false);
			}
		}
	});
});
