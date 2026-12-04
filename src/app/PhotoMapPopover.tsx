// 拖动照片位置进度条时显示的悬浮地图预览：
// 主视图为实时跟随当前坐标的 MapLibre 矢量底图（清晰展示路名/地名/水系），
// 右下角叠加全程路线缩略小图（SVG），同时实时显示当前里程、海拔、用时与隐私区状态。
import {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Map as MLMap, type GeoJSONSource, type StyleSpecification} from 'maplibre-gl';
import {cumulative, interpolateAtDistance, mapFractionToTrimmed, type PrivacyTrimBounds} from '../shared/track';
import type {LngLat, TelemetrySeries} from '../video/config';
import type {WorkbenchPhoto} from './state';

type Props = {
	photo: WorkbenchPhoto;
	fraction: number;
	routeCoords: LngLat[];
	distanceMeters: number;
	telemetry?: TelemetrySeries;
	otherPhotos: WorkbenchPhoto[];
	privacyBounds: PrivacyTrimBounds;
	anchorRect: {top: number; bottom: number; left: number; right: number; height: number; sideRight: number};
};

const CARD_W = 368;
const CARD_H = 342;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const sampleTel = (tel: TelemetrySeries | undefined, arr: (number | null)[] | undefined, f: number): number | null => {
	if (!tel || !arr || arr.length !== tel.fractions.length || arr.length === 0) return null;
	const p = clamp(f, 0, 1);
	let lo = 0;
	let hi = tel.fractions.length - 1;
	while (lo < hi) {
		const m = (lo + hi) >>> 1;
		if (tel.fractions[m] < p) lo = m + 1;
		else hi = m;
	}
	const i1 = lo;
	const i0 = Math.max(0, i1 - 1);
	const v0 = arr[i0];
	const v1 = arr[i1];
	if (v0 === null && v1 === null) return null;
	if (v0 === null) return v1;
	if (v1 === null) return v0;
	const span = tel.fractions[i1] - tel.fractions[i0];
	if (span <= 1e-6) return v1;
	const k = clamp((p - tel.fractions[i0]) / span, 0, 1);
	return v0 + (v1 - v0) * k;
};

const fmtElapsed = (sec: number): string => {
	const s = Math.max(0, Math.round(sec));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const r = s % 60;
	const p = (n: number) => String(n).padStart(2, '0');
	return h > 0 ? `${p(h)}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`;
};

const sliceCoords = (coords: LngLat[], cum: number[], f0: number, f1: number): LngLat[] => {
	const total = cum[cum.length - 1] || 1;
	const d0 = clamp(f0, 0, 1) * total;
	const d1 = clamp(f1, 0, 1) * total;
	if (d1 <= d0 + 1e-3) {
		const pt = interpolateAtDistance(coords, cum, d0);
		return [pt, pt];
	}
	const out: LngLat[] = [interpolateAtDistance(coords, cum, d0)];
	for (let i = 0; i < coords.length; i++) {
		if (cum[i] > d0 + 1e-3 && cum[i] < d1 - 1e-3) out.push(coords[i]);
	}
	out.push(interpolateAtDistance(coords, cum, d1));
	return out;
};

const buildMiniMapStyle = (
	fullCoords: LngLat[],
	visibleCoords: LngLat[],
	traveledCoords: LngLat[],
	otherPts: LngLat[],
	startPt: LngLat,
	endPt: LngLat,
): StyleSpecification => {
	const origin = typeof window !== 'undefined' ? window.location.origin : '';
	const tilesUrl = origin ? `${origin}/api/tiles/omt/{z}/{x}/{y}.pbf` : 'https://tiles.openfreemap.org/planet/20261101_080013_pt/{z}/{x}/{y}.pbf';
	const glyphsUrl = origin ? `${origin}/api/tiles/fonts/{fontstack}/{range}.pbf` : 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
	const nameField = ['coalesce', ['get', 'name:zh-Hans'], ['get', 'name:zh'], ['get', 'name_zh'], ['get', 'name'], ''] as any;
	const classIn = (classes: string[]) => ['match', ['get', 'class'], classes, true, false] as any;

	return {
		version: 8,
		glyphs: glyphsUrl,
		sources: {
			omt: {type: 'vector', tiles: [tilesUrl], minzoom: 0, maxzoom: 14},
			'route-full': {
				type: 'geojson',
				data: {type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: fullCoords}},
			},
			'route-visible': {
				type: 'geojson',
				data: {type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: visibleCoords}},
			},
			'route-traveled': {
				type: 'geojson',
				data: {type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: traveledCoords}},
			},
			endpoints: {
				type: 'geojson',
				data: {
					type: 'FeatureCollection',
					features: [
						{type: 'Feature', properties: {role: 'start'}, geometry: {type: 'Point', coordinates: startPt}},
						{type: 'Feature', properties: {role: 'end'}, geometry: {type: 'Point', coordinates: endPt}},
					],
				},
			},
			'other-photos': {
				type: 'geojson',
				data: {
					type: 'FeatureCollection',
					features: otherPts.map((pt) => ({type: 'Feature', properties: {}, geometry: {type: 'Point', coordinates: pt}})),
				},
			},
		},
		layers: [
			{id: 'bg', type: 'background', paint: {'background-color': '#f5f6f8'}},
			{
				id: 'landuse',
				type: 'fill',
				source: 'omt',
				'source-layer': 'landuse',
				filter: classIn(['residential', 'commercial', 'retail']),
				paint: {'fill-color': '#eceef2', 'fill-opacity': 0.85},
			},
			{
				id: 'green',
				type: 'fill',
				source: 'omt',
				'source-layer': 'landcover',
				filter: classIn(['grass', 'wood', 'farmland']),
				paint: {'fill-color': '#dcecd7', 'fill-opacity': 0.85},
			},
			{id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: {'fill-color': '#d3e9cc', 'fill-opacity': 0.85}},
			{id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: {'fill-color': '#b7dcf5'}},
			{id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', paint: {'line-color': '#9ccbed', 'line-width': 1.6}},
			{
				id: 'building',
				type: 'fill',
				source: 'omt',
				'source-layer': 'building',
				minzoom: 13,
				paint: {'fill-color': '#dfe3ea', 'fill-opacity': 0.65},
			},
			{
				id: 'road-minor',
				type: 'line',
				source: 'omt',
				'source-layer': 'transportation',
				filter: classIn(['minor', 'service', 'track']),
				layout: {'line-cap': 'round', 'line-join': 'round'},
				paint: {'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 15, 3]},
			},
			{
				id: 'road-major',
				type: 'line',
				source: 'omt',
				'source-layer': 'transportation',
				filter: classIn(['primary', 'secondary', 'tertiary']),
				layout: {'line-cap': 'round', 'line-join': 'round'},
				paint: {'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.5, 15, 5]},
			},
			{
				id: 'road-highway',
				type: 'line',
				source: 'omt',
				'source-layer': 'transportation',
				filter: classIn(['trunk', 'motorway']),
				layout: {'line-cap': 'round', 'line-join': 'round'},
				paint: {'line-color': '#ffd899', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.8, 15, 5.5]},
			},
			// 隐私隐藏段底线（虚线灰）
			{
				id: 'route-full-dashed',
				type: 'line',
				source: 'route-full',
				layout: {'line-cap': 'round', 'line-join': 'round'},
				paint: {'line-color': '#9ea4b2', 'line-width': 3.5, 'line-dasharray': [1.6, 1.8], 'line-opacity': 0.85},
			},
			// 可见路段底线（浅橙 + 白色描边）
			{
				id: 'route-visible-case',
				type: 'line',
				source: 'route-visible',
				layout: {'line-cap': 'round', 'line-join': 'round'},
				paint: {'line-color': '#ffffff', 'line-width': 7, 'line-opacity': 0.9},
			},
			{
				id: 'route-visible-line',
				type: 'line',
				source: 'route-visible',
				layout: {'line-cap': 'round', 'line-join': 'round'},
				paint: {'line-color': '#ffae94', 'line-width': 4.2},
			},
			// 已行进到当前照片点位的高亮轨迹
			{
				id: 'route-traveled-line',
				type: 'line',
				source: 'route-traveled',
				layout: {'line-cap': 'round', 'line-join': 'round'},
				paint: {'line-color': '#ff4f23', 'line-width': 4.8},
			},
			// 起终点标记
			{
				id: 'endpoints-dot',
				type: 'circle',
				source: 'endpoints',
				paint: {
					'circle-radius': 5.5,
					'circle-color': ['match', ['get', 'role'], 'start', '#5fb333', '#0d0d2e'],
					'circle-stroke-color': '#ffffff',
					'circle-stroke-width': 2,
				},
			},
			// 其他已添加的照片位置点
			{
				id: 'other-photos-dot',
				type: 'circle',
				source: 'other-photos',
				paint: {
					'circle-radius': 4.5,
					'circle-color': '#ff8c66',
					'circle-stroke-color': '#ffffff',
					'circle-stroke-width': 1.8,
				},
			},
			// 地名、路名、山峰与水体标注
			{
				id: 'road-name',
				type: 'symbol',
				source: 'omt',
				'source-layer': 'transportation_name',
				minzoom: 12,
				layout: {
					'text-field': nameField,
					'text-font': ['Noto Sans Regular'],
					'symbol-placement': 'line',
					'symbol-spacing': 260,
					'text-size': 11.5,
					'text-max-angle': 30,
				},
				paint: {'text-color': '#495264', 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 1.6},
			},
			{
				id: 'water-name',
				type: 'symbol',
				source: 'omt',
				'source-layer': 'water_name',
				minzoom: 9,
				layout: {'text-field': nameField, 'text-font': ['Noto Sans Regular'], 'text-size': 11.5},
				paint: {'text-color': '#3b7ba8', 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.5},
			},
			{
				id: 'peak-name',
				type: 'symbol',
				source: 'omt',
				'source-layer': 'mountain_peak',
				minzoom: 11,
				layout: {'text-field': nameField, 'text-font': ['Noto Sans Regular'], 'text-size': 11.5},
				paint: {'text-color': '#6e5a3e', 'text-halo-color': 'rgba(255,255,255,0.92)', 'text-halo-width': 1.5},
			},
			{
				id: 'place-name',
				type: 'symbol',
				source: 'omt',
				'source-layer': 'place',
				minzoom: 7,
				filter: classIn(['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood', 'quarter']),
				layout: {
					'text-field': nameField,
					'text-font': ['Noto Sans Bold'],
					'text-size': ['interpolate', ['linear'], ['zoom'], 9, 11, 14, 13.5],
				},
				paint: {'text-color': '#1f2536', 'text-halo-color': 'rgba(255,255,255,0.96)', 'text-halo-width': 1.8},
			},
		],
	};
};

// 全程路线缩略 SVG 小图（0ms 立即可用，并作为右下角全局方位指示器）
const RouteOverviewSvg: React.FC<{
	coords: LngLat[];
	cum: number[];
	fraction: number;
	otherFractions: number[];
	privacyBounds: PrivacyTrimBounds;
	size: number;
	className?: string;
}> = ({coords, cum, fraction, otherFractions, privacyBounds, size, className}) => {
	const proj = useMemo(() => {
		const step = Math.max(1, Math.floor(coords.length / 260));
		const sampled: LngLat[] = [];
		for (let i = 0; i < coords.length; i += step) sampled.push(coords[i]);
		if (sampled[sampled.length - 1] !== coords[coords.length - 1]) sampled.push(coords[coords.length - 1]);

		const meanLat = sampled.reduce((s, c) => s + c[1], 0) / Math.max(1, sampled.length);
		const cosLat = Math.cos((meanLat * Math.PI) / 180);
		let minX = Infinity;
		let maxX = -Infinity;
		let minY = Infinity;
		let maxY = -Infinity;
		for (const [lng, lat] of sampled) {
			const x = lng * cosLat;
			const y = -lat;
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
		}
		const pad = 10;
		const spanX = Math.max(1e-6, maxX - minX);
		const spanY = Math.max(1e-6, maxY - minY);
		const inner = size - pad * 2;
		const scale = Math.min(inner / spanX, inner / spanY);
		const offX = pad + (inner - spanX * scale) / 2;
		const offY = pad + (inner - spanY * scale) / 2;
		const toPt = ([lng, lat]: LngLat): [number, number] => [offX + (lng * cosLat - minX) * scale, offY + (-lat - minY) * scale];
		const toPolyline = (pts: LngLat[]) => pts.map((c) => toPt(c).map((n) => n.toFixed(1)).join(',')).join(' ');
		return {toPt, toPolyline, sampled};
	}, [coords, size]);

	const totalM = cum[cum.length - 1] || 1;
	const fullPoints = useMemo(() => proj.toPolyline(proj.sampled), [proj]);
	const visibleCoords = useMemo(() => {
		const raw = privacyBounds.trimmed ? sliceCoords(coords, cum, privacyBounds.startFraction, privacyBounds.endFraction) : coords;
		const step = Math.max(1, Math.floor(raw.length / 220));
		const res = raw.filter((_, i) => i % step === 0 || i === raw.length - 1);
		return proj.toPolyline(res);
	}, [coords, cum, privacyBounds, proj]);

	const traveledCoords = useMemo(() => {
		const raw = sliceCoords(coords, cum, privacyBounds.trimmed ? privacyBounds.startFraction : 0, Math.max(privacyBounds.startFraction, fraction));
		const step = Math.max(1, Math.floor(raw.length / 180));
		const res = raw.filter((_, i) => i % step === 0 || i === raw.length - 1);
		return proj.toPolyline(res);
	}, [coords, cum, fraction, privacyBounds.trimmed, privacyBounds.startFraction, proj]);

	const curPt = proj.toPt(interpolateAtDistance(coords, cum, clamp(fraction, 0, 1) * totalM));
	const startPt = proj.toPt(interpolateAtDistance(coords, cum, privacyBounds.startFraction * totalM));
	const endPt = proj.toPt(interpolateAtDistance(coords, cum, privacyBounds.endFraction * totalM));
	const otherPts = otherFractions.map((f) => proj.toPt(interpolateAtDistance(coords, cum, clamp(f, 0, 1) * totalM)));

	return (
		<svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className={className} aria-hidden>
			<polyline points={fullPoints} fill="none" stroke="#b9bfcc" strokeWidth={2} strokeDasharray={privacyBounds.trimmed ? '2.5 2.5' : undefined} strokeLinecap="round" strokeLinejoin="round" />
			<polyline points={visibleCoords} fill="none" stroke="#ffb39b" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
			<polyline points={traveledCoords} fill="none" stroke="#ff4f23" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
			{otherPts.map(([x, y], i) => (
				<circle key={i} cx={x} cy={y} r={2.3} fill="#ff8c66" stroke="#fff" strokeWidth={1} />
			))}
			<circle cx={startPt[0]} cy={startPt[1]} r={3} fill="#5fb333" stroke="#fff" strokeWidth={1.2} />
			<circle cx={endPt[0]} cy={endPt[1]} r={3} fill="#0d0d2e" stroke="#fff" strokeWidth={1.2} />
			<circle cx={curPt[0]} cy={curPt[1]} r={6.5} fill="rgba(255,79,35,0.25)" />
			<circle cx={curPt[0]} cy={curPt[1]} r={3.8} fill="#ff4f23" stroke="#fff" strokeWidth={1.6} />
		</svg>
	);
};

export const PhotoMapPopover: React.FC<Props> = ({
	photo,
	fraction,
	routeCoords,
	distanceMeters,
	telemetry,
	otherPhotos,
	privacyBounds,
	anchorRect,
}) => {
	const mapContainerRef = useRef<HTMLDivElement>(null);
	const mapRef = useRef<MLMap | null>(null);
	const mapReadyRef = useRef(false);
	const [mapFallback, setMapFallback] = useState(false);

	const cum = useMemo(() => cumulative(routeCoords), [routeCoords]);
	const geomTotalM = cum[cum.length - 1] || 1;
	const targetLngLat = useMemo(
		() => interpolateAtDistance(routeCoords, cum, clamp(fraction, 0, 1) * geomTotalM),
		[routeCoords, cum, fraction, geomTotalM],
	);

	// 根据路线尺度自适应缩放：短城市骑行放大到街道级，长距离拉练兼顾地标与路网
	const zoom = useMemo(() => {
		const km = distanceMeters / 1000;
		if (km <= 8) return 14.3;
		if (km <= 25) return 13.7;
		if (km <= 60) return 13.1;
		return 12.5;
	}, [distanceMeters]);

	const visibleCoords = useMemo(
		() => (privacyBounds.trimmed ? sliceCoords(routeCoords, cum, privacyBounds.startFraction, privacyBounds.endFraction) : routeCoords),
		[routeCoords, cum, privacyBounds],
	);

	const traveledCoords = useMemo(
		() =>
			sliceCoords(
				routeCoords,
				cum,
				privacyBounds.trimmed ? privacyBounds.startFraction : 0,
				Math.max(privacyBounds.trimmed ? privacyBounds.startFraction : 0, clamp(fraction, 0, 1)),
			),
		[routeCoords, cum, fraction, privacyBounds],
	);

	const otherFractions = useMemo(
		() =>
			otherPhotos
				.filter((p) => p.id !== photo.id && p.trackFraction !== null)
				.map((p) => p.trackFraction as number),
		[otherPhotos, photo.id],
	);

	const otherPts = useMemo(
		() => otherFractions.map((f) => interpolateAtDistance(routeCoords, cum, clamp(f, 0, 1) * geomTotalM)),
		[otherFractions, routeCoords, cum, geomTotalM],
	);

	// 挂载单次轻量 MapLibre 实例，拖动结束卸载时立即释放 WebGL 上下文
	useEffect(() => {
		const el = mapContainerRef.current;
		if (!el || routeCoords.length < 2) return;
		let disposed = false;
		let instance: MLMap | null = null;
		try {
			const startPt = interpolateAtDistance(routeCoords, cum, privacyBounds.startFraction * geomTotalM);
			const endPt = interpolateAtDistance(routeCoords, cum, privacyBounds.endFraction * geomTotalM);
			instance = new MLMap({
				container: el,
				style: buildMiniMapStyle(routeCoords, visibleCoords, traveledCoords, otherPts, startPt, endPt),
				center: targetLngLat,
				zoom,
				interactive: false,
				attributionControl: false,
				fadeDuration: 0,
				pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
				maxTileCacheSize: 32,
				maxTileCacheZoomLevels: 2,
				refreshExpiredTiles: false,
				localIdeographFontFamily: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
			});
			mapRef.current = instance;
			instance.on('load', () => {
				if (disposed) return;
				mapReadyRef.current = true;
			});
			instance.on('error', () => {
				// 忽略零星瓦片加载波动，不中断预览
			});
		} catch {
			setMapFallback(true);
		}
		return () => {
			disposed = true;
			mapReadyRef.current = false;
			mapRef.current = null;
			instance?.remove();
		};
		// 仅在浮层挂载与路线变化时重建，拖动期间通过 jumpTo + setData 实时更新
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [routeCoords]);

	// 拖动滑块时实时跟随目标坐标并更新已行进高亮线
	useEffect(() => {
		const m = mapRef.current;
		if (!m) return;
		m.jumpTo({center: targetLngLat, zoom});
		if (mapReadyRef.current) {
			const src = m.getSource('route-traveled') as GeoJSONSource | undefined;
			src?.setData({type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: traveledCoords}});
		}
	}, [targetLngLat, zoom, traveledCoords]);

	const km = (distanceMeters / 1000) * fraction;
	const pct = Math.round(fraction * 100);
	const eleM = sampleTel(telemetry, telemetry?.elevation, fraction);
	const spdKmh = sampleTel(telemetry, telemetry?.speedKmh, fraction);
	const elapsedS = sampleTel(telemetry, telemetry?.elapsedS, fraction);
	const inPrivacyZone =
		privacyBounds.trimmed && mapFractionToTrimmed(fraction, privacyBounds.startFraction, privacyBounds.endFraction) === null;

	// 计算浮层屏幕坐标：优先紧贴左侧边栏右侧悬浮，窄屏时自动居中避让
	const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
	const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
	const fitsRight = anchorRect.sideRight + 14 + CARD_W + 12 <= vw;
	const left = fitsRight
		? anchorRect.sideRight + 14
		: clamp(anchorRect.left + (anchorRect.right - anchorRect.left) / 2 - CARD_W / 2, 12, Math.max(12, vw - CARD_W - 12));
	const top = fitsRight
		? clamp(anchorRect.top + anchorRect.height / 2 - CARD_H / 2, 16, Math.max(16, vh - CARD_H - 16))
		: anchorRect.top > CARD_H + 24
			? anchorRect.top - CARD_H - 12
			: clamp(anchorRect.bottom + 12, 16, Math.max(16, vh - CARD_H - 16));

	const content = (
		<div
			className="photo-map-popover"
			role="status"
			aria-live="polite"
			style={{left, top, width: CARD_W}}
		>
			<div className="photo-map-head">
				<img src={photo.src} alt="" className="photo-map-thumb" />
				<div className="photo-map-info">
					<div className="photo-map-title-row">
						<b className="num">
							{km.toFixed(1)} km <span className="muted">({pct}%)</span>
						</b>
						{inPrivacyZone ? (
							<span className="photo-badge unmatched">隐私隐藏区内</span>
						) : photo.caption ? (
							<span className="photo-map-cap muted small">{photo.caption}</span>
						) : null}
					</div>
					<div className="photo-map-sub num small muted">
						{elapsedS !== null ? <span>{fmtElapsed(elapsedS)}</span> : null}
						{eleM !== null ? <span>海拔 {Math.round(eleM)}m</span> : null}
						{spdKmh !== null ? <span>{spdKmh.toFixed(1)} km/h</span> : null}
						<span>
							{targetLngLat[1].toFixed(4)}°{targetLngLat[1] >= 0 ? 'N' : 'S'}, {targetLngLat[0].toFixed(4)}°
							{targetLngLat[0] >= 0 ? 'E' : 'W'}
						</span>
					</div>
				</div>
			</div>

			<div className="photo-map-canvas-wrap">
				{!mapFallback ? (
					<div ref={mapContainerRef} className="photo-map-canvas" />
				) : (
					<div className="photo-map-fallback">
						<RouteOverviewSvg
							coords={routeCoords}
							cum={cum}
							fraction={fraction}
							otherFractions={otherFractions}
							privacyBounds={privacyBounds}
							size={220}
						/>
					</div>
				)}

				{/* 居中准星与照片气泡标记：始终精准指向当前拖动坐标 */}
				{!mapFallback ? (
					<div className="photo-map-pin" aria-hidden>
						<div className="photo-map-pin-bubble">
							<img src={photo.src} alt="" />
						</div>
						<div className="photo-map-pin-stem" />
						<div className="photo-map-pin-dot" />
					</div>
				) : null}

				{/* 右下角全程路线缩略小图，提供全局方位感 */}
				{!mapFallback ? (
					<div className="photo-map-inset" aria-hidden>
						<RouteOverviewSvg
							coords={routeCoords}
							cum={cum}
							fraction={fraction}
							otherFractions={otherFractions}
							privacyBounds={privacyBounds}
							size={86}
						/>
					</div>
				) : null}
			</div>

			<div className="photo-map-foot muted small">
				<span>{inPrivacyZone ? '当前处于起终点隐私隐藏区内，视频将跳过此照片' : '拖动滑块精确定位，松开即生效'}</span>
			</div>
		</div>
	);

	return typeof document !== 'undefined' ? createPortal(content, document.body) : null;
};
