// 自建底图：OpenFreeMap 的 OpenMapTiles 矢量瓦片 + 主题配色（见 themes.ts）。
// 底图地名与自定义站名分开控制。底图文字使用碰撞避让与缩放分级，减少运镜时的拥挤。
import * as turf from '@turf/turf';
import type {LayerSpecification, RasterDEMSourceSpecification, StyleSpecification} from 'maplibre-gl';
import {alpha, resolveHeadKind, type Theme} from './themes';
import type {Timeline} from './timeline';
import {normalizeAdvanced, type Advanced} from './config';

// 锁定瓦片版本，保证重复渲染拿到同一份数据
const TILES = 'https://tiles.openfreemap.org/planet/20261101_080013_pt/{z}/{x}/{y}.pbf';
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
// 海拔：AWS Open Data 上的 Terrain Tiles（Mapzen terrarium 编码），免费、无需 Key
const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const LOOPBACK_BASE_RE = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/;

const resolveTileBase = (cfg: Timeline['cfg']): string | null => {
	const injected = (cfg as {__tileProxyBase?: unknown}).__tileProxyBase;
	if (typeof injected === 'string' && LOOPBACK_BASE_RE.test(injected)) return injected;
	const globalBase = (globalThis as {__CRS_TILE_BASE__?: unknown}).__CRS_TILE_BASE__;
	if (typeof globalBase === 'string' && LOOPBACK_BASE_RE.test(globalBase)) return globalBase;
	return null;
};

const makeDemSource = (url: string): RasterDEMSourceSpecification => ({
	type: 'raster-dem',
	tiles: [url],
	tileSize: 256,
	encoding: 'terrarium',
	maxzoom: 15,
	attribution: 'Terrain Tiles © Mapzen',
});

const byZoom = (pairs: number[]) => ['interpolate', ['exponential', 1.5], ['zoom'], ...pairs] as any;
const classIn = (classes: string[]) => ['match', ['get', 'class'], classes, true, false] as any;

// 地面网格：路线包围盒外扩 3km，约 240m 一格
const gridLines = (route: Timeline['route']) => {
	const [w, s, e, n] = turf.bbox(route);
	const pad = 0.03;
 const step = Math.max(.0025, (e-w)/300, (n-s)/300);
	const lines = [];
	for (let x = w - pad; x <= e + pad; x += step) lines.push(turf.lineString([[x, s - pad], [x, n + pad]]));
	for (let y = s - pad; y <= n + pad; y += step) lines.push(turf.lineString([[w - pad, y], [e + pad, y]]));
	return turf.featureCollection(lines);
};

export const BASE_LABEL_IDS = ['base-road-name', 'base-waterway-name', 'base-water-name', 'base-peak-name', 'base-place-name'] as const;

// 优先中文，缺失时使用 OSM 本地名称。无名称的要素不绘字。
export const baseLabelLayers = (t: Theme, visible: boolean, advanced?: Advanced): LayerSpecification[] => {
	const name = ['coalesce', ['get', 'name:zh-Hans'], ['get', 'name:zh'], ['get', 'name_zh'], ['get', 'name'], ''] as any;
	const shared = {
		'text-field': name,
		'text-font': ['Noto Sans Regular'],
		'text-allow-overlap': false,
		'text-ignore-placement': false,
		'text-padding': 6,
		visibility: visible ? 'visible' as const : 'none' as const,
	};
	const paint = {
		'text-color': advanced?.satellite ? '#ffffff' : t.text ?? '#ffffff',
		'text-opacity': 0.86,
		'text-halo-color': advanced?.satellite ? '#1a1a1a' : `rgba(${t.bgRgb},0.96)`,
		'text-halo-width': 1.8,
	};
	const layers: LayerSpecification[] = [
		{id: BASE_LABEL_IDS[0], type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 12,
			filter: classIn(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'track']),
			layout: {...shared, 'symbol-placement': 'line', 'symbol-spacing': 420, 'text-size': byZoom([12, 15, 15, 19, 17, 23]), 'text-max-angle': 30}, paint},
		{id: BASE_LABEL_IDS[1], type: 'symbol', source: 'omt', 'source-layer': 'waterway', minzoom: 12,
			layout: {...shared, 'symbol-placement': 'line', 'symbol-spacing': 420, 'text-size': byZoom([12, 16, 16, 22])}, paint},
		{id: BASE_LABEL_IDS[2], type: 'symbol', source: 'omt', 'source-layer': 'water_name', minzoom: 9,
			filter: ['==', ['geometry-type'], 'Point'],
			layout: {...shared, 'text-size': byZoom([9, 17, 15, 23])}, paint},
		{id: BASE_LABEL_IDS[3], type: 'symbol', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 12,
			layout: {...shared, 'text-size': byZoom([12, 16, 15, 21]), 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99]}, paint},
		{id: BASE_LABEL_IDS[4], type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 7,
			filter: classIn(['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood', 'quarter', 'isolated_dwelling']),
			layout: {...shared, 'text-font': ['Noto Sans Bold'], 'text-size': byZoom([7, 17, 12, 21, 15, 27]), 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99]}, paint},
 ];
 const a = normalizeAdvanced(advanced);
 return layers.map(layer => {
  if(layer.type !== 'symbol')return layer;
  const layout = layer.layout ?? {}; const size = layout['text-size'];
  // 直接缩放字号断点，保持 zoom 插值位于表达式最外层
  const scaled = Array.isArray(size) ? size.map((v,i)=>i>=4&&i%2===0&&typeof v==='number'?v*a.labelSize:v) : size;
  return {...layer, minzoom:Math.max(0,(layer.minzoom??0)-Math.log2(a.labelDensity)*2), layout:{...layout,'text-size':scaled as any,'text-padding':6/a.labelDensity,...(layout['symbol-spacing']?{'symbol-spacing':420/a.labelDensity}:{})}};
 });
};

export const buildStyle = (t: Theme, tl: Timeline): StyleSpecification => {
	const advanced = normalizeAdvanced(tl.cfg.advanced);
	const has3DHead = resolveHeadKind(t, advanced.headStyle) === 'bike';
 const lit = ['==', ['get', 'lit'], 1] as any;
	const text = t.text ?? '#ffffff';
	const off = has3DHead ? 3.6 : 0.9; // 有 3D 自行车时站名推开一个车身，骑到站不压字
	const layers: LayerSpecification[] = [
		{id: 'bg', type: 'background', paint: {'background-color': t.bg}},
		// 地形：先按海拔铺底色，后面的绿地、水面盖在上面
		...(t.terrain
			? [
					{
						id: 'relief',
						type: 'color-relief',
						source: 'dem',
						paint: {'color-relief-color': ['interpolate', ['linear'], ['elevation'], ...t.terrain.relief.flat()]},
					} as LayerSpecification,
				]
			: []),
		{
			id: 'residential',
			type: 'fill',
			source: 'omt',
			'source-layer': 'landuse',
			filter: classIn(['residential', 'commercial', 'retail']),
			paint: {'fill-color': t.residential, 'fill-opacity': 0.8},
		},
		{
			id: 'green',
			type: 'fill',
			source: 'omt',
			'source-layer': 'landcover',
			filter: classIn(['grass', 'wood', 'farmland']),
			paint: {'fill-color': t.green, 'fill-opacity': 0.9},
		},
		{id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: {'fill-color': t.green, 'fill-opacity': 0.9}},
		{id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: {'fill-color': t.water}},
		{
			id: 'water-edge',
			type: 'line',
			source: 'omt',
			'source-layer': 'water',
			paint: {'line-color': t.waterEdge, 'line-width': 1.2, 'line-opacity': 0.8},
		},
		{
			id: 'waterway',
			type: 'line',
			source: 'omt',
			'source-layer': 'waterway',
			paint: {'line-color': t.waterway, 'line-width': byZoom([12, 0.8, 16, 3])},
		},
	];
	if (t.terrain) {
		layers.push({
			id: 'hillshade',
			type: 'hillshade',
			source: 'dem-shade',
			paint: {
				'hillshade-shadow-color': t.terrain.shadow,
				'hillshade-highlight-color': t.terrain.highlight,
				'hillshade-accent-color': t.terrain.shadow,
				'hillshade-exaggeration': 0.55,
			},
		});
	}
	if (t.grid) {
		layers.push({id: 'grid', type: 'line', source: 'grid', paint: {'line-color': t.grid, 'line-width': 1.2, 'line-opacity': 0.75}});
	}
	layers.push(
		{
			id: 'road-minor',
			type: 'line',
			source: 'omt',
			'source-layer': 'transportation',
			filter: classIn(['minor', 'service', 'track']),
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {'line-color': t.roadMinor, 'line-width': byZoom([13, 0.4, 15, 1.2, 17, 3])},
		},
		{
			id: 'rail',
			type: 'line',
			source: 'omt',
			'source-layer': 'transportation',
			filter: classIn(['rail', 'transit']),
			paint: {'line-color': t.rail, 'line-width': byZoom([12, 0.6, 16, 1.6]), 'line-dasharray': [3, 2]},
		},
	);
	// 主干道：卡通、地形画实心描边；霓虹主题画柔光
	if (t.roadCase) {
		layers.push({
			id: 'road-major-case',
			type: 'line',
			source: 'omt',
			'source-layer': 'transportation',
			filter: classIn(['primary', 'secondary', 'tertiary', 'trunk', 'motorway']),
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {'line-color': t.roadCase, 'line-width': byZoom([12, 2, 15, 5, 17, 11])},
		});
	} else if (!t.flat) {
		layers.push({
			id: 'road-major-glow',
			type: 'line',
			source: 'omt',
			'source-layer': 'transportation',
			filter: classIn(['primary', 'secondary', 'tertiary', 'trunk', 'motorway']),
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {'line-color': t.roadGlow, 'line-width': byZoom([12, 2, 15, 7, 17, 16]), 'line-blur': 4, 'line-opacity': 0.7},
		});
	}
	layers.push(
		{
			id: 'road-major',
			type: 'line',
			source: 'omt',
			'source-layer': 'transportation',
			filter: classIn(['primary', 'secondary', 'tertiary']),
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {'line-color': t.roadMajor, 'line-width': t.roadCase ? byZoom([12, 1.2, 15, 3.4, 17, 8]) : byZoom([12, 0.7, 15, 2, 17, 5])},
		},
		{
			id: 'road-highway',
			type: 'line',
			source: 'omt',
			'source-layer': 'transportation',
			filter: classIn(['trunk', 'motorway']),
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {'line-color': t.highway, 'line-width': t.roadCase ? byZoom([11, 1.4, 15, 3.8, 17, 9]) : byZoom([11, 1, 15, 3, 17, 7])},
		},
	);
	const height = ['*', ['coalesce', ['get', 'render_height'], 10], t.buildingScale ?? 1] as any;
	const base = ['*', ['coalesce', ['get', 'render_min_height'], 0], t.buildingScale ?? 1] as any;
	if (t.buildingOutline) {
		layers.push({
			id: 'building-outline',
			type: 'line',
			source: 'omt',
			'source-layer': 'building',
			minzoom: 13,
			paint: {'line-color': t.buildingOutline, 'line-width': 1, 'line-opacity': 0.55},
		});
	}
	layers.push(
		{
			id: 'buildings',
			type: 'fill-extrusion',
			source: 'omt',
			'source-layer': 'building',
			minzoom: 13,
			paint: {
				'fill-extrusion-color': [
					'interpolate',
					['linear'],
					['coalesce', ['get', 'render_height'], 10],
					0,
					t.building[0],
					60,
					t.building[1],
					180,
					t.building[2],
				],
				'fill-extrusion-height': height,
				'fill-extrusion-base': base,
				'fill-extrusion-opacity': t.buildingOpacity,
			},
		},
		...(advanced.satellite ? [{id:'satellite-imagery',type:'raster' as const,source:'satellite',paint:{'raster-opacity':1}}] : []),
 ...baseLabelLayers(t, tl.cfg.show.baseLabels !== false, advanced),
		// ── 路线：未行进的虚线底线 + 轨迹（霓虹三层发光；卡通、地形是描边实线）──
		{
			id: 'route-ghost',
			type: 'line',
			source: 'route-full',
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {
				'line-color': t.traceCase ?? t.trace[1],
				'line-opacity': t.flat ? 0.55 : 0.32,
				'line-width': 3,
				'line-dasharray': [1.2, 1.6],
			},
		},
	);
	if (t.traceCase) {
		layers.push({
			id: 'trace-case',
			type: 'line',
			source: 'trace',
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {'line-color': t.traceCase, 'line-width': 13},
		});
	}
	if (!t.flat) {
		layers.push(
		{
			id: 'trace-halo',
			type: 'line',
			source: 'trace',
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {'line-color': t.halo, 'line-width': 34, 'line-blur': 22, 'line-opacity': 0.32},
		},
		{
			id: 'trace-glow',
			type: 'line',
			source: 'trace',
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {'line-color': t.trace[1], 'line-width': 13, 'line-blur': 5, 'line-opacity': 0.7},
		},
		);
	}
	layers.push(
		{
			id: 'trace-core',
			type: 'line',
			source: 'trace',
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {
				'line-width': t.flat ? 7.5 : 4.5,
				'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, t.trace[0], 0.55, t.trace[1], 0.92, t.trace[2], 1, t.trace[3]],
			},
		},
	);
	// ── 流光：沿已行进轨迹循环奔跑的亮段，尾部渐隐 ──
	if (!t.flat) {
		layers.push({
			id: 'flow-glow',
			type: 'line',
			source: 'flow',
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {
				'line-width': 16,
				'line-blur': 8,
				'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, alpha(t.trace[2], 0), 1, alpha(t.trace[2], 0.9)],
			},
		});
	}
	layers.push(
		{
			id: 'flow-core',
			type: 'line',
			source: 'flow',
			layout: {'line-cap': 'round', 'line-join': 'round'},
			paint: {
				'line-width': 5,
				'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, 'rgba(255,255,255,0)', 0.7, alpha(t.trace[3], 0.8), 1, '#ffffff'],
			},
		},
  {id:'climb-trace-case',type:'line',source:'climb-trace',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':'#153b68','line-width':t.flat?11:8}},
  {id:'climb-trace-core',type:'line',source:'climb-trace',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':'#35a7ff','line-width':t.flat?7.5:4.5}},
		// ── 地标：到达时点亮 + 冲击波 ──
		{
			id: 'stop-burst',
			type: 'circle',
			source: 'stops',
			paint: {
				'circle-radius': ['get', 'br'],
				'circle-color': 'rgba(0,0,0,0)',
				'circle-stroke-color': t.accent,
				'circle-stroke-width': 3,
				'circle-stroke-opacity': ['get', 'bo'],
				'circle-pitch-alignment': 'map',
			},
		},
		{
			id: 'stop-dot',
			type: 'circle',
			source: 'stops',
			paint: {
				'circle-radius': 8,
				'circle-color': ['case', lit, t.accent, t.stopIdle],
				'circle-stroke-color': ['case', lit, '#ffffff', alpha(t.trace[1], 0.6)],
				'circle-stroke-width': 2.5,
				'circle-pitch-alignment': 'map',
			},
		},
		{
			id: 'stop-label',
			type: 'symbol',
			source: 'stops',
			layout: {
				'text-field': ['get', 'name'],
				'text-font': ['Noto Sans Bold'],
				'text-size': 30,
				'text-anchor': ['get', 'anchor'],
				// 有 3D 自行车的主题把站名推远一点，骑到站时不盖住字
				'text-offset': [
					'match',
					['get', 'anchor'],
					'left',
					['literal', [off, 0]],
					'right',
					['literal', [-off, 0]],
					'top',
					['literal', [0, off]],
					['literal', [0, -off]],
				],
				'text-allow-overlap': true,
				'text-ignore-placement': true,
			},
			paint: {
				'text-color': ['case', lit, text, `rgba(${t.ink},0.75)`],
				'text-opacity': ['get', 'lo'],
				'text-halo-color': `rgba(${t.bgRgb},0.9)`,
				'text-halo-width': 2.5,
			},
		},
	);
	// ── 车头：贴地呼吸波纹 + 发光核心。使用 3D 骑行小人时由 TravelMap 加的 3D 图层来画（bikeLayer.ts）──
	if (!has3DHead) {
		layers.push({
			id: 'head-ring',
			type: 'circle',
			source: 'head',
			filter: ['==', ['get', 'kind'], 'ring'],
			paint: {
				'circle-radius': ['get', 'rr'],
				'circle-color': alpha(t.head, 0.08),
				'circle-stroke-color': t.head,
				'circle-stroke-width': 2.5,
				'circle-stroke-opacity': ['get', 'ro'],
				'circle-opacity': ['get', 'ro'],
				'circle-pitch-alignment': 'map',
			},
		});
		if (!t.flat) {
			layers.push({
				id: 'head-glow',
				type: 'circle',
				source: 'head',
				filter: ['==', ['get', 'kind'], 'core'],
				paint: {'circle-radius': 26, 'circle-color': t.head, 'circle-opacity': 0.45, 'circle-blur': 1},
			});
		}
		layers.push({
			id: 'head-core',
			type: 'circle',
			source: 'head',
			filter: ['==', ['get', 'kind'], 'core'],
			paint: {'circle-radius': 8, 'circle-color': '#ffffff', 'circle-stroke-color': t.head, 'circle-stroke-width': 3.5},
		});
	}

	// 使用 3D 骑行小人时：站名放到最上面，3D 图层插在它下面，骑到站前不会盖住字
	if (has3DHead) {
		const i = layers.findIndex((l) => l.id === 'stop-label');
		layers.push(...layers.splice(i, 1));
	}

	const tileBase = resolveTileBase(tl.cfg);
	const tilesUrl = tileBase ? `${tileBase}/api/tiles/omt/{z}/{x}/{y}.pbf` : TILES;
	const demSource = makeDemSource(tileBase ? `${tileBase}/api/tiles/dem/{z}/{x}/{y}.png` : DEM);
	const glyphsUrl = tileBase ? `${tileBase}/api/tiles/fonts/{fontstack}/{range}.pbf` : GLYPHS;

	return {
		version: 8,
		glyphs: glyphsUrl,
		sources: {
			omt: {
				type: 'vector',
				tiles: [tilesUrl],
				minzoom: 0,
				maxzoom: 14,
				attribution: '© OpenMapTiles © OpenStreetMap contributors',
			},
			...(advanced.satellite ? {satellite:{type:'raster' as const,tiles:[advanced.satelliteUrl],tileSize:256,maxzoom:19,attribution:advanced.satelliteCredit}} : {}),
			grid: {type: 'geojson', data: gridLines(tl.route)},
			'route-full': {type: 'geojson', data: tl.route},
			trace: {type: 'geojson', data: tl.route, lineMetrics: true},
   'climb-trace': {type:'geojson',data:{type:'FeatureCollection',features:[]}},
			flow: {type: 'geojson', data: {type: 'FeatureCollection', features: []}, lineMetrics: true},
			head: {type: 'geojson', data: {type: 'FeatureCollection', features: []}},
			stops: {type: 'geojson', data: {type: 'FeatureCollection', features: []}},
			// 地形和山体阴影分用两个源，是 MapLibre 推荐的做法，阴影不受地形采样精度影响
			...(t.terrain ? {dem: demSource, 'dem-shade': demSource} : {}),
		},
		...(t.terrain ? {terrain: {source: 'dem', exaggeration: t.terrain.exaggeration}} : {}),
		sky: {
			'sky-color': t.sky.sky,
			'horizon-color': t.sky.horizon,
			'fog-color': t.sky.fog,
			'sky-horizon-blend': 0.6,
			'horizon-fog-blend': 0.7,
			// 浅色主题的雾是米白色，铺到地面会发灰，只留在远处
			'fog-ground-blend': t.flat ? 0.88 : 0.55,
			'atmosphere-blend': 0,
		},
		light: {anchor: 'map', position: [1.4, 210, 35], color: t.light, intensity: t.lightIntensity ?? 0.32},
		layers,
	};
};
