import {useEffect, useMemo, useRef, useState} from 'react';
import {AbsoluteFill, Audio, cancelRender, continueRender, delayRender, getRemotionEnvironment, spring, staticFile, useCurrentFrame} from 'remotion';
import {Map as MLMap, type GeoJSONSource} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {durationFrames, FPS, outFps, type HeadMarkerKind, type PhotoMoment, type VideoConfig} from './config';
import {Hud, SceneContext} from './Hud';
import {BIKE_LAYER_ID, createBikeLayer, loadBikeModel, type BikeLayer} from './bikeLayer';
import {BASE_LABEL_IDS, buildStyle} from './mapStyle';
import {DEFAULT_MUSIC_FADE_OUT_S, isMusicPresetId, MUSIC_PRESET_MAP, musicEnvelopeGain} from './music';
import {getTheme, resolveHeadKind} from './themes';
import {getTimeline, routeGeometryHash, type FrameState, type Timeline} from './timeline';
import type {Theme} from './themes';

type ApplyCache = {
	km: number;
	climbKey: string;
	flowEmpty: boolean;
	stopsKey: string;
};

const climbSig = (s: FrameState): string => {
	const feats = s.climbTrace.features;
	if (feats.length === 0) return '';
	let out = '';
	for (let i = 0; i < feats.length; i++) {
		const cs = feats[i].geometry.coordinates;
		const last = cs[cs.length - 1];
		out += `${cs.length}:${last ? `${last[0].toFixed(6)},${last[1].toFixed(6)}` : ''}|`;
	}
	return out;
};

const stopsSig = (s: FrameState): string => {
	const feats = s.stopsFc.features;
	if (feats.length === 0) return '';
	let out = '';
	for (let i = 0; i < feats.length; i++) {
		const p = feats[i].properties as {name?: string; lit?: number; lo?: number; br?: number; bo?: number} | null;
		out += `${p?.name ?? ''}:${p?.lit ?? 0}:${Math.round((p?.lo ?? 0) * 1000)}:${Math.round((p?.br ?? 0) * 10)}:${Math.round((p?.bo ?? 0) * 1000)}|`;
	}
	return out;
};

const applyFrame = (
	map: MLMap,
	s: FrameState,
	elevation?: number,
	bike?: BikeLayer | null,
	cache?: ApplyCache,
	hasHeadIcon?: boolean,
) => {
	bike?.setPose(s.head, s.heading, s.bikeAnim);
	const kmChanged = !cache || Math.abs(cache.km - s.km) > 1e-6;
	if (kmChanged) {
		(map.getSource('trace') as GeoJSONSource | undefined)?.setData(s.trace);
		const ck = climbSig(s);
		if (!cache || cache.climbKey !== ck) {
			(map.getSource('climb-trace') as GeoJSONSource | undefined)?.setData(s.climbTrace);
			if (cache) cache.climbKey = ck;
		}
		if (cache) cache.km = s.km;
	}
	const flowEmpty = s.flow.features.length === 0;
	if (!flowEmpty || !cache?.flowEmpty) {
		(map.getSource('flow') as GeoJSONSource | undefined)?.setData(s.flow);
		if (cache) cache.flowEmpty = flowEmpty;
	}
	// 3D 自行车主题没有 head GeoJSON 图层，跳过无意义的 Worker 序列化与切片
	if (!hasHeadIcon) {
		(map.getSource('head') as GeoJSONSource | undefined)?.setData(s.headFc);
	}
	const sk = stopsSig(s);
	if (!cache || cache.stopsKey !== sk) {
		(map.getSource('stops') as GeoJSONSource | undefined)?.setData(s.stopsFc);
		if (cache) cache.stopsKey = sk;
	}
	// jumpTo 无补间：相机严格落在本帧计算值上
	map.jumpTo(elevation === undefined ? s.camera : {...s.camera, elevation});
};

// 移轴效果：上下两条带子做背景模糊，中间清晰，像微缩模型照片
const TiltShift: React.FC<{width: number; height: number}> = ({width, height}) => {
	const band = (top: boolean): React.CSSProperties => ({
		position: 'absolute',
		left: 0,
		width,
		height: height * 0.3,
		[top ? 'top' : 'bottom']: 0,
		backdropFilter: 'blur(7px) saturate(115%)',
		WebkitBackdropFilter: 'blur(7px) saturate(115%)',
		maskImage: `linear-gradient(${top ? '180deg' : '0deg'}, #000 25%, transparent 100%)`,
		WebkitMaskImage: `linear-gradient(${top ? '180deg' : '0deg'}, #000 25%, transparent 100%)`,
	});
	return (
		<>
			<div style={band(true)} />
			<div style={band(false)} />
		</>
	);
};

const STACK_OFFSETS: Record<number, {dx: number; dy: number; rot: number}[]> = {
	1: [{dx: 0, dy: 0, rot: 0}],
	2: [
		{dx: -14, dy: -6, rot: -9},
		{dx: 4, dy: 0, rot: 2},
	],
	3: [
		{dx: 16, dy: -7, rot: 10},
		{dx: -15, dy: -5, rot: -10},
		{dx: 0, dy: 0, rot: 0},
	],
	4: [
		{dx: -18, dy: -10, rot: -13},
		{dx: 17, dy: -8, rot: 11},
		{dx: -8, dy: -4, rot: -5},
		{dx: 2, dy: 0, rot: 1},
	],
};

// 结尾全景时在地图对应坐标悬浮展示照片小图，同位置多张呈错开扇形堆叠
const FinalePhotoPins: React.FC<{
	tl: Timeline;
	theme: Theme;
	state: FrameState;
	frame: number;
	pinCoords: {x: number; y: number}[];
}> = ({tl, theme: t, state, frame, pinCoords}) => {
	const photos = tl.cfg.photos;
	if (!photos || photos.length === 0 || state.pullProgress < 0.42 || pinCoords.length === 0) return null;

	const photoMap = new Map<string, PhotoMoment>(photos.map((p) => [p.id, p]));
	const appearBase = Math.max(0, tl.summaryStart - 22);
	const cardW = 118;
	const cardH = 88;

	return (
		<div style={{position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden'}}>
			{tl.PHOTO_MAP_CLUSTERS.map((cl, idx) => {
				const pt = pinCoords[idx];
				if (!pt) return null;
				const items = cl.photoIds.map((id) => photoMap.get(id)).filter((x): x is PhotoMoment => Boolean(x));
				if (items.length === 0) return null;

				const local = Math.max(0, frame - (appearBase + idx * 4));
				const pop = spring({frame: local, fps: FPS, config: {damping: 13, stiffness: 170, mass: 0.7}});
				const alphaIn = Math.min(1, Math.max(0, (state.pullProgress - 0.42) / 0.25)) * Math.min(1, pop * 1.4);
				if (alphaIn <= 0.01) return null;

				// 最多展示 4 层错开堆叠（最先拍的放最顶层）
				const visible = items.slice(0, 4).reverse();
				const offsets = STACK_OFFSETS[visible.length] ?? STACK_OFFSETS[4];

				return (
					<div
						key={cl.photoIds[0]}
						style={{
							position: 'absolute',
							left: pt.x,
							top: pt.y,
							opacity: alphaIn,
							transform: `translate(-50%, -100%) scale(${0.65 + 0.35 * pop})`,
							transformOrigin: '50% 100%',
						}}
					>
						<div style={{position: 'relative', width: cardW, height: cardH + 16}}>
							{visible.map((photo, layerIdx) => {
								const off = offsets[layerIdx] ?? {dx: 0, dy: 0, rot: 0};
								return (
									<div
										key={photo.id}
										style={{
											position: 'absolute',
											left: 0,
											top: 0,
											width: cardW,
											height: cardH,
											borderRadius: 10,
											overflow: 'hidden',
											border: '3px solid #fff',
											background: '#111',
											boxShadow: '0 8px 22px rgba(0,0,0,0.48)',
											transform: `translate(${off.dx}px, ${off.dy}px) rotate(${off.rot}deg)`,
											boxSizing: 'border-box',
										}}
									>
										<img src={photo.src} alt="" style={{width: '100%', height: '100%', objectFit: 'cover', display: 'block'}} />
									</div>
								);
							})}
							{items.length > 1 ? (
								<div
									style={{
										position: 'absolute',
										top: -8,
										right: -8,
										minWidth: 26,
										height: 26,
										padding: '0 7px',
										borderRadius: 999,
										background: t.accent,
										color: '#fff',
										border: '2px solid #fff',
										boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
										fontFamily: 'Menlo, "SF Mono", Consolas, monospace',
										fontSize: 13,
										fontWeight: 800,
										display: 'flex',
										alignItems: 'center',
										justifyContent: 'center',
										boxSizing: 'border-box',
									}}
								>
									{items.length}
								</div>
							) : null}
							{/* 底部定位细针与坐标圆点 */}
							<div
								style={{
									position: 'absolute',
									left: '50%',
									bottom: 5,
									width: 2,
									height: 12,
									marginLeft: -1,
									background: '#fff',
									boxShadow: '0 2px 6px rgba(0,0,0,0.45)',
								}}
							/>
							<div
								style={{
									position: 'absolute',
									left: '50%',
									bottom: 0,
									width: 10,
									height: 10,
									marginLeft: -5,
									borderRadius: 5,
									background: t.accent,
									border: '2px solid #fff',
									boxShadow: `0 0 10px ${t.accent}`,
									boxSizing: 'border-box',
								}}
							/>
						</div>
					</div>
				);
			})}
		</div>
	);
};

// 地图层。路线或画幅变化时由父组件换 key 重建；换主题只换样式，不重建地图。
const MapLayer: React.FC<{theme: Theme; tl: Timeline; state: FrameState; frame: number}> = ({theme, tl, state, frame}) => {
	const containerRef = useRef<HTMLDivElement>(null);
	const [map, setMap] = useState<MLMap | null>(null);
	const [pinCoords, setPinCoords] = useState<{x: number; y: number}[]>([]);
	// 地形主题：镜头中心高度固定成起点的地面高度。跟着地面逐帧变会让画面上下抖，
	// 因为海拔在瓦片里是分块采样的，相邻两帧取到的高度会跳。
	const elevation = useRef<number | undefined>(undefined);
	const headKind = resolveHeadKind(theme, tl.cfg.advanced?.headStyle);
	const themeRef = useRef(theme);
	themeRef.current = theme;
	const headKindRef = useRef<HeadMarkerKind>(headKind);
	headKindRef.current = headKind;
	const stateRef = useRef(state);
	stateRef.current = state;
	const bikeRef = useRef<BikeLayer | null>(null);
	const applyCacheRef = useRef<ApplyCache>({km: -1, climbKey: '__init__', flowEmpty: false, stopsKey: '__init__'});
	const resetApplyCache = () => {
		applyCacheRef.current = {km: -1, climbKey: '__init__', flowEmpty: false, stopsKey: '__init__'};
	};
	// 需要 3D 骑行小人就加图层（或按主题热切换模型配色），不需要就拿掉。图层放在站名下面
	const syncBike = (m: MLMap, t: Theme, kind: HeadMarkerKind, model?: Awaited<ReturnType<typeof loadBikeModel>>) => {
		const has = Boolean(m.getLayer(BIKE_LAYER_ID));
		if (kind === 'bike') {
			if (!has && model) {
				bikeRef.current = createBikeLayer(model, t);
				m.addLayer(bikeRef.current, m.getLayer('stop-label') ? 'stop-label' : undefined);
			} else if (has) {
				if (model) bikeRef.current?.setModel(model, t);
				if (m.getLayer('stop-label')) m.moveLayer(BIKE_LAYER_ID, 'stop-label');
			}
		} else {
			if (has) m.removeLayer(BIKE_LAYER_ID);
			bikeRef.current = null;
		}
	};
	// 地形主题：地图画完一轮后取起点地面高度，之后每帧固定用它
	const fixElevation = (m: MLMap, t: Theme, kind: HeadMarkerKind) => {
		elevation.current = t.terrain ? (m.queryTerrainElevation(tl.route.geometry.coordinates[0] as [number, number]) ?? 0) : undefined;
		applyFrame(m, stateRef.current, elevation.current, bikeRef.current, undefined, kind === 'bike');
	};
	const [loadHandle] = useState(() => delayRender('加载地图引擎', {timeoutInMilliseconds: 90000}));

	useEffect(() => {
		if (!containerRef.current) return;
		let cancelled = false;
		const s0 = state;
		const initTheme = theme;
		const initHeadKind = headKind;
		const isRendering = getRemotionEnvironment().isRendering;
		const instance = new MLMap({
			container: containerRef.current,
			style: buildStyle(initTheme, tl),
			...s0.camera,
			interactive: false,
			attributionControl: false,
			fadeDuration: 0,
			maxPitch: 70,
			centerClampedToGround: !initTheme.terrain,
			// 渲染时 2× 超采样，细路网在运动中不闪烁；工作台预览用 1× 并限制瓦片缓存大小以控内存
			pixelRatio: isRendering ? 2 : 1,
			...(isRendering ? {} : {maxTileCacheSize: 48, maxTileCacheZoomLevels: 3}),
			refreshExpiredTiles: false,
			localIdeographFontFamily: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
			// preserveDrawingBuffer 仅无头渲染截图需要；预览关闭可省一倍 GPU 帧缓冲
			canvasContextAttributes: {preserveDrawingBuffer: isRendering, antialias: true},
		});
		let settled = false;
		const finishLoad = () => {
			if (cancelled || settled) return;
			settled = true;
			setMap(instance);
			continueRender(loadHandle);
		};
		const onSecondIdle = () => finishLoad();
		const onFirstIdle = () => {
			if (cancelled) return;
			const curTheme = themeRef.current;
			if (!curTheme.terrain) {
				finishLoad();
				return;
			}
			fixElevation(instance, curTheme, headKindRef.current);
			instance.once('idle', onSecondIdle);
		};
		instance.on('load', async () => {
			try {
				// 渲染时必须等模型加载完、加进地图，再放行第一帧
				if (initHeadKind === 'bike') {
					const model = await loadBikeModel(initTheme);
					if (cancelled) {
						model.dispose();
						return;
					}
					if (headKindRef.current === 'bike') syncBike(instance, themeRef.current, headKindRef.current, model);
					else model.dispose();
				}
				if (cancelled) return;
				applyFrame(instance, stateRef.current, undefined, bikeRef.current, undefined, headKindRef.current === 'bike');
				instance.once('idle', onFirstIdle);
			} catch (err) {
				if (cancelled) return;
				if (isRendering) {
					cancelRender(err instanceof Error ? err : new Error(`3D 自行车模型加载失败：${String(err)}`));
				} else {
					console.error('3D 自行车模型加载失败：', err);
					applyFrame(instance, stateRef.current, undefined, null);
					finishLoad();
				}
			}
		});
		let removed = false;
		const destroyMap = () => {
			if (removed || isRendering) return;
			removed = true;
			instance.remove();
		};
		const onPageHide = () => destroyMap();
		if (!isRendering) window.addEventListener('pagehide', onPageHide);
		return () => {
			cancelled = true;
			if (!isRendering) window.removeEventListener('pagehide', onPageHide);
			instance.off('idle', onFirstIdle);
			instance.off('idle', onSecondIdle);
			if (!settled) continueRender(loadHandle);
			// 渲染时不调用 remove()：会干扰 Remotion 的渲染生命周期。
			// 工作台预览里换画幅/路线或刷新页面会重建地图，必须立即释放旧的 WebGL 上下文。
			destroyMap();
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [loadHandle]);

	// 换主题或行进标识：在同一个地图上换样式，使用版本号与清理函数隔离快速切换时的旧异步回调。
	const [restyling, setRestyling] = useState(false);
	const shownStyleRef = useRef({theme, headKind});
	const styleSeq = useRef(0);
	useEffect(() => {
		if (!map) return;
		const prev = shownStyleRef.current;
		if (prev.theme === theme && prev.headKind === headKind) return;
		const themeChanged = prev.theme !== theme;
		shownStyleRef.current = {theme, headKind};
		const seq = ++styleSeq.current;
		let active = true;

		if (themeChanged) {
			map.setCenterClampedToGround(!theme.terrain);
			elevation.current = undefined;
		}
		resetApplyCache();
		map.setStyle(buildStyle(theme, tl), {diff: true});
		syncBike(map, theme, headKind);
		if (headKind === 'bike') {
			loadBikeModel(theme)
				.then((model) => {
					if (!active || seq !== styleSeq.current || themeRef.current !== theme || headKindRef.current !== headKind) {
						model.dispose();
						return;
					}
					syncBike(map, theme, headKind, model);
					applyFrame(map, stateRef.current, elevation.current, bikeRef.current, undefined, true);
					map.triggerRepaint();
				})
				.catch((err) => {
					if (!active || seq !== styleSeq.current) return;
					console.error('3D 自行车模型加载失败：', err);
				});
		}
		applyFrame(map, stateRef.current, themeChanged ? undefined : elevation.current, bikeRef.current, undefined, headKind === 'bike');
		if (themeChanged) setRestyling(Boolean(theme.terrain));
		const onIdle = () => {
			if (!active || seq !== styleSeq.current) return;
			fixElevation(map, theme, headKind);
			setRestyling(false);
		};
		map.once('idle', onIdle);
		return () => {
			active = false;
			map.off('idle', onIdle);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [map, theme, headKind]);

	// 底图地名单独切换，不重建 WebGL 地图或重新计算时间轴。
	const baseLabels = tl.cfg.show.baseLabels !== false;
	useEffect(() => {
		if (!map) return;
		for (const id of BASE_LABEL_IDS) {
			if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', baseLabels ? 'visible' : 'none');
		}
	}, [map, theme, baseLabels]);

	useEffect(() => {
		if (!map) return;
		applyFrame(map, state, elevation.current, bikeRef.current, applyCacheRef.current, headKindRef.current === 'bike');
		if (state.pullProgress >= 0.42 && tl.PHOTO_MAP_CLUSTERS.length > 0) {
			const next = tl.PHOTO_MAP_CLUSTERS.map((cl) => {
				const p = map.project(cl.anchor);
				return {x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10};
			});
			setPinCoords((prev) => {
				if (
					prev.length === next.length &&
					prev.every((pt, i) => Math.abs(pt.x - next[i].x) < 0.2 && Math.abs(pt.y - next[i].y) < 0.2)
				) {
					return prev;
				}
				return next;
			});
		} else {
			setPinCoords((prev) => (prev.length ? [] : prev));
		}
		// 只在渲染时等瓦片、GeoJSON 轨迹和相机全部画完才放行截图。
		// 预览（Player）里不能这样做：连续播放时地图几乎不会进入 idle，每帧登记的
		// delayRender 句柄和 idle 监听会以 60 个/秒堆积，几分钟后一次性触发，整页卡死数十秒。
		if (!getRemotionEnvironment().isRendering) return;
		const handle = delayRender(`渲染地图第 ${frame} 帧`, {timeoutInMilliseconds: 60000});
		let done = false;
		const onIdle = () => {
			if (done) return;
			done = true;
			continueRender(handle);
		};
		map.once('idle', onIdle);
		map.triggerRepaint();
		return () => {
			map.off('idle', onIdle);
			if (!done) {
				done = true;
				continueRender(handle);
			}
		};
	}, [map, frame, state, tl.PHOTO_MAP_CLUSTERS]);

	return (
		<>
			<div ref={containerRef} style={{position: 'absolute', width: tl.layout.width, height: tl.layout.height}} />
			{theme.tiltShift ? <TiltShift width={tl.layout.width} height={tl.layout.height} /> : null}
			<FinalePhotoPins tl={tl} theme={theme} state={state} frame={frame} pinCoords={pinCoords} />
			{/* 只在工作台预览里提示：换主题、画幅或路线时地图要重建，加载瓦片需要一两秒 */}
			{(!map || restyling) && !getRemotionEnvironment().isRendering ? (
				<AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', background: 'rgba(0,0,0,0.35)'}}>
					<div style={{padding: '18px 36px', borderRadius: 999, background: 'rgba(0,0,0,0.7)', color: '#fff', fontSize: tl.layout.width / 28, fontFamily: '"PingFang SC", sans-serif'}}>
						地图加载中…
					</div>
				</AbsoluteFill>
			) : null}
		</>
	);
};

// 背景音乐轨：支持内置无版权预置与本地上传音频，超长自动无缝循环并带开头轻淡入与结尾淡出
const BackgroundMusic: React.FC<{cfg: VideoConfig; apiBase?: string}> = ({cfg, apiBase}) => {
	const music = cfg.music;
	if (!music || music.volume <= 0) return null;

	let src: string | null = null;
	if (music.mode === 'preset' && isMusicPresetId(music.presetId)) {
		src = staticFile(MUSIC_PRESET_MAP[music.presetId].file);
	} else if (music.mode === 'upload' && music.uploadId) {
		const base = apiBase && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(apiBase) ? apiBase : '';
		src = `${base}/api/audio/${encodeURIComponent(music.uploadId)}`;
	}
	if (!src) return null;

	const compFps = outFps(cfg);
	const totalFrames = durationFrames(cfg);
	const trimBefore = Math.max(0, Math.round((music.startFromS || 0) * compFps));
	const fadeOutS = music.fadeOutS ?? DEFAULT_MUSIC_FADE_OUT_S;
	const baseVol = music.volume;

	return (
		<Audio
			key={`${src}:${trimBefore}`}
			src={src}
			trimBefore={trimBefore}
			loop
			loopVolumeCurveBehavior="extend"
			volume={(f) => musicEnvelopeGain(f, totalFrames, compFps, baseVol, fadeOutS)}
		/>
	);
};

export const TravelMap: React.FC<VideoConfig> = (cfg) => {
	// 换算成 60 帧时间轴上的帧号：30fps 时第 n 帧取时间轴第 2n 帧
	const frame = useCurrentFrame() * (FPS / outFps(cfg));
	const theme = getTheme(cfg.theme);
	const cached = getTimeline(cfg);
	const tileProxyBase = (cfg as {__tileProxyBase?: string}).__tileProxyBase;
	// 时间轴按路线几何缓存，缓存里的 cfg 是第一次建它时的配置。文案、组件开关、遥测开关与照片不参与缓存键，
	// 必须换成当前配置，否则修改不生效，来回切开关还会命中旧缓存、“回退”。
	const tl = useMemo(
		() => ({
			...cached,
			cfg: {
				...cached.cfg,
				texts: cfg.texts,
				show: cfg.show,
				telemetryShow: cfg.telemetryShow,
				photos: cfg.photos,
				advanced: cfg.advanced,
				...(tileProxyBase ? {__tileProxyBase: tileProxyBase} : {}),
			},
		}),
		[cached, cfg.texts, cfg.show, cfg.telemetryShow, cfg.photos, cfg.advanced, tileProxyBase],
	);
	const state = useMemo(() => cached.getFrameState(frame), [cached, frame]);
	const ctx = useMemo(() => ({theme, tl}), [theme, tl]);
	// 只有画幅、路线完整几何变化才重建地图；换主题在原地图上换样式，拖时长、镜头滑块都不重建
	const mapKey = `${cfg.aspect}|${cfg.route.distanceMeters}|${routeGeometryHash(cfg.route.coordinates)}|${JSON.stringify([cfg.advanced?.labelSize,cfg.advanced?.labelDensity,cfg.advanced?.satellite,cfg.advanced?.satelliteUrl,cfg.advanced?.satelliteCredit])}`;

	return (
		<SceneContext.Provider value={ctx}>
			<AbsoluteFill style={{backgroundColor: theme.bg}}>
				<MapLayer key={mapKey} theme={theme} tl={tl} state={state} frame={frame} />
				<Hud state={state} frame={frame} />
				<BackgroundMusic cfg={cfg} apiBase={tileProxyBase} />
			</AbsoluteFill>
		</SceneContext.Provider>
	);
};
