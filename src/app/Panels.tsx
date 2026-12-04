// 左侧精简工作区：顶部紧凑骑行概览 + 4 个分页（数据 / 风格 / 镜头 / 文案）
import {useEffect, useMemo, useRef, useState} from 'react';
import {isHeicBuffer, parsePhotoExif} from '../shared/exif';
import type {Issue} from '../shared/health';
import {matchPhotoToRoute} from '../shared/photoMatch';
import {computePrivacyTrimBounds, mapFractionToTrimmed} from '../shared/track';
import {
	ASPECTS,
	DEFAULT_TELEMETRY_SHOW,
	DURATION_RANGE,
	DYNAMICS_DEFAULT,
	HEAD_STYLES,
	MAX_PHOTOS,
	PRIVACY_TRIM_MAX_M,
	PRIVACY_TRIM_PRESETS,
	customDuration,
	normalizeAdvanced,
	normalizeTelemetryShow,
	type Advanced,
	type Aspect,
	type ComponentToggles,
	type HeadStyle,
	type PhotoMatchBy,
	type TelemetryToggles,
	type Texts,
	type VideoMusic,
} from '../video/config';
import {DEFAULT_MUSIC_FADE_OUT_S, DEFAULT_MUSIC_VOLUME, MUSIC_PRESETS, MUSIC_PRESET_MAP, type MusicPresetId} from '../video/music';
import {resolveHeadKind, THEMES} from '../video/themes';
import {api} from './api';
import {PhotoMapPopover} from './PhotoMapPopover';
import {uid, type WorkbenchPhoto, type WorkbenchState} from './state';

type Update = (fn: (s: WorkbenchState) => WorkbenchState) => void;

const fmtTime = (sec?: number) => {
	if (!sec || !Number.isFinite(sec)) return '—';
	const s = Math.round(sec);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const r = s % 60;
	const p = (n: number) => String(n).padStart(2, '0');
	return h > 0 ? `${p(h)}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`;
};

export const Section: React.FC<{title: string; hint?: React.ReactNode; children: React.ReactNode}> = ({title, hint, children}) => (
	<section className="panel">
		<header className="panel-head">
			<h2>{title}</h2>
			{hint ? <div className="panel-hint muted small">{hint}</div> : null}
		</header>
		{children}
	</section>
);

// ── 顶部紧凑骑行概览（常驻） ──
export const RideSummaryBar: React.FC<{s: WorkbenchState; issues: Issue[]}> = ({s, issues}) => {
	const route = s.route;
	const sum = route?.summary;
	const km = route ? (route.distanceMeters / 1000).toFixed(1) : '0.0';
	const ascent = sum?.totalAscentM ?? route?.elevation?.ascentMeters;
	const meta = [sum?.device || (s.rideId ? `#${s.rideId}` : route?.source), sum?.startTime?.slice(0, 16)].filter(Boolean).join(' · ');

	return (
		<div className="ride-summary-compact">
			<div className="ride-summary-top">
				<div className="ride-title" title={s.activityTitle || '未命名骑行'}>
					{s.activityTitle || '未命名骑行'}
				</div>
				{meta ? <span className="ride-meta muted small">{meta}</span> : null}
			</div>
			<div className="ride-kpis-compact">
				<span>
					<b>{km}</b> km
				</span>
				{sum?.movingTimeS ? (
					<span>
						<b>{fmtTime(sum.movingTimeS)}</b>
					</span>
				) : null}
				{sum?.avgSpeedKmh ? (
					<span>
						<b>{sum.avgSpeedKmh.toFixed(1)}</b> km/h
					</span>
				) : null}
				{ascent !== undefined ? (
					<span>
						↗ <b>{Math.round(ascent)}</b> m
					</span>
				) : null}
				{sum?.avgHr ? (
					<span>
						♥ <b>{Math.round(sum.avgHr)}</b> bpm
					</span>
				) : null}
				{sum?.avgPower ? (
					<span>
						⚡ <b>{Math.round(sum.avgPower)}</b> W
					</span>
				) : null}
			</div>
			{issues.length ? (
				<ul className="issues">
					{issues.map((it) => (
						<li key={it.code + it.message} className={it.level}>
							{it.message}
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
};

type TelemetryOption = {
	key: keyof TelemetryToggles;
	label: string;
	fullLabel: string;
	available: (s: WorkbenchState) => boolean;
};

const TELEMETRY_OPTIONS: TelemetryOption[] = [
	{key: 'speed', label: '实时速度', fullLabel: '实时速度 (km/h)', available: (s) => Boolean(s.route?.telemetry?.speedKmh)},
	{key: 'heartRate', label: '实时心率', fullLabel: '实时心率 (bpm)', available: (s) => Boolean(s.route?.telemetry?.hr)},
	{key: 'grade', label: '实时坡度', fullLabel: '实时坡度 (%)', available: (s) => Boolean(s.route?.telemetry?.grade)},
	{key: 'elevation', label: '当前海拔', fullLabel: '当前海拔 (m)', available: (s) => Boolean(s.route?.telemetry?.elevation)},
	{key: 'elevationProfile', label: '海拔剖面图', fullLabel: '迷你海拔剖面图', available: (s) => Boolean(s.route?.telemetry?.elevation)},
	{key: 'power', label: '实时功率', fullLabel: '实时功率 (W)', available: (s) => Boolean(s.route?.telemetry?.power)},
	{key: 'cadence', label: '实时踏频', fullLabel: '实时踏频 (rpm)', available: (s) => Boolean(s.route?.telemetry?.cadence)},
	{key: 'elapsedTime', label: '骑行用时', fullLabel: '真实骑行用时', available: (s) => Boolean(s.route?.telemetry?.elapsedS)},
	{key: 'temperature', label: '设备温度', fullLabel: '设备温度 (°C)', available: (s) => Boolean(s.route?.telemetry?.temperature)},
	{key: 'distance', label: '实时里程', fullLabel: '实时里程 (km)', available: () => true},
	{key: 'progress', label: '完成进度', fullLabel: '完成进度 (%)', available: () => true},
	{key: 'coordinates', label: '经纬度', fullLabel: '实时经纬度', available: () => true},
];

const MATCH_LABEL: Record<PhotoMatchBy | 'unmatched', string> = {
	time: '时间匹配',
	gps: '定位匹配',
	manual: '手动定位',
	unmatched: '无法定位',
};

const sortWorkbenchPhotos = (list: WorkbenchPhoto[]): WorkbenchPhoto[] =>
	[...list].sort((a, b) => {
		if (a.trackFraction === null && b.trackFraction === null) return 0;
		if (a.trackFraction === null) return -1;
		if (b.trackFraction === null) return 1;
		return a.trackFraction - b.trackFraction;
	});

const arrayBufferToBase64 = (buf: ArrayBuffer): string => {
	const u8 = new Uint8Array(buf);
	const chunks: string[] = [];
	const step = 0x8000;
	for (let i = 0; i < u8.length; i += step) {
		chunks.push(String.fromCharCode(...u8.subarray(i, i + step)));
	}
	return btoa(chunks.join(''));
};

const isSupportedPhotoFile = (f: File): boolean =>
	f.type.startsWith('image/') || /\.(heic|heif|jpe?g|png|webp)$/i.test(f.name);

const compressPhotoToDataUrl = (file: File, maxEdge = 1080): Promise<string> =>
	new Promise((resolve, reject) => {
		const url = URL.createObjectURL(file);
		const img = new Image();
		img.onload = () => {
			URL.revokeObjectURL(url);
			const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
			const w = Math.max(1, Math.round(img.naturalWidth * scale));
			const h = Math.max(1, Math.round(img.naturalHeight * scale));
			const canvas = document.createElement('canvas');
			canvas.width = w;
			canvas.height = h;
			const ctx = canvas.getContext('2d');
			if (!ctx) {
				reject(new Error('无法创建画布'));
				return;
			}
			ctx.drawImage(img, 0, 0, w, h);
			resolve(canvas.toDataURL('image/jpeg', 0.84));
		};
		img.onerror = () => {
			URL.revokeObjectURL(url);
			reject(new Error(`无法读取图片：${file.name}`));
		};
		img.src = url;
	});

const fmtMeters = (m: number): string => {
	if (m <= 0) return '不截断';
	return m >= 1000 ? `${(m / 1000).toFixed(m % 1000 === 0 ? 0 : 1)} km` : `${m} m`;
};

const fmtPresetMeters = (m: number): string => {
	if (m === 0) return '关闭';
	return m >= 1000 ? `${m / 1000}km` : `${m}m`;
};

// ── 类似 Strava 的起点/终点隐私截断控件 ──
const PrivacySection: React.FC<{s: WorkbenchState; update: Update}> = ({s, update}) => {
	const adv = normalizeAdvanced(s.advanced);
	const totalM = s.route?.distanceMeters ?? 0;
	const [draftStart, setDraftStart] = useState(adv.privacyStartM);
	const [draftEnd, setDraftEnd] = useState(adv.privacyEndM);

	useEffect(() => {
		setDraftStart(adv.privacyStartM);
		setDraftEnd(adv.privacyEndM);
	}, [adv.privacyStartM, adv.privacyEndM]);

	const commit = (nextStart: number, nextEnd: number) => {
		if (nextStart === adv.privacyStartM && nextEnd === adv.privacyEndM) return;
		update((st) => ({
			...st,
			advanced: {
				...normalizeAdvanced(st.advanced),
				privacyStartM: nextStart,
				privacyEndM: nextEnd,
			},
		}));
	};

	const applyPreset = (m: number) => {
		setDraftStart(m);
		setDraftEnd(m);
		commit(m, m);
	};

	const sliderMax = Math.max(
		500,
		Math.min(PRIVACY_TRIM_MAX_M, Math.floor(Math.max(0, totalM - 500) / 100) * 100),
	);
	const bounds = useMemo(() => computePrivacyTrimBounds(totalM, draftStart, draftEnd), [totalM, draftStart, draftEnd]);
	const visibleKm = Math.max(0, (totalM - bounds.startM - bounds.endM) / 1000);
	const activePreset = draftStart === draftEnd && (PRIVACY_TRIM_PRESETS as readonly number[]).includes(draftStart) ? draftStart : null;

	const hintText = bounds.trimmed
		? `起点 -${fmtMeters(bounds.startM)} · 终点 -${fmtMeters(bounds.endM)}`
		: '保护住址隐私';

	return (
		<Section
			title="隐私隐藏"
			hint={
				<span className="inline-actions">
					<span>{hintText}</span>
					{bounds.trimmed ? (
						<button type="button" className="link" onClick={() => applyPreset(0)}>
							关闭
						</button>
					) : null}
				</span>
			}
		>
			<div className="field">
				<span>隐藏起点与终点范围（类似 Strava 隐私区）</span>
				<div className="seg" role="radiogroup" aria-label="起终点隐私截断预设">
					{PRIVACY_TRIM_PRESETS.map((m) => (
						<button
							key={m}
							type="button"
							role="radio"
							aria-checked={activePreset === m}
							className={activePreset === m ? 'on' : ''}
							onClick={() => applyPreset(m)}
						>
							{fmtPresetMeters(m)}
						</button>
					))}
				</div>
			</div>

			<div className="grid2">
				<label className="field">
					<div className="field-head">
						<span>截断起点</span>
						<b className="num small">{fmtMeters(draftStart)}</b>
					</div>
					<input
						type="range"
						aria-label="截断起点距离"
						min={0}
						max={sliderMax}
						step={100}
						value={Math.min(draftStart, sliderMax)}
						onChange={(e) => setDraftStart(Number(e.target.value))}
						onPointerUp={(e) => commit(Number(e.currentTarget.value), draftEnd)}
						onKeyUp={(e) => commit(Number(e.currentTarget.value), draftEnd)}
						onBlur={(e) => commit(Number(e.currentTarget.value), draftEnd)}
					/>
				</label>
				<label className="field">
					<div className="field-head">
						<span>截断终点</span>
						<b className="num small">{fmtMeters(draftEnd)}</b>
					</div>
					<input
						type="range"
						aria-label="截断终点距离"
						min={0}
						max={sliderMax}
						step={100}
						value={Math.min(draftEnd, sliderMax)}
						onChange={(e) => setDraftEnd(Number(e.target.value))}
						onPointerUp={(e) => commit(draftStart, Number(e.currentTarget.value))}
						onKeyUp={(e) => commit(draftStart, Number(e.currentTarget.value))}
						onBlur={(e) => commit(draftStart, Number(e.currentTarget.value))}
					/>
				</label>
			</div>

			{bounds.trimmed ? (
				<div className="privacy-preview">
					<div className="privacy-bar" aria-hidden>
						<div className="privacy-bar-hidden" style={{width: `${bounds.startFraction * 100}%`}} />
						<div className="privacy-bar-visible" style={{width: `${(bounds.endFraction - bounds.startFraction) * 100}%`}} />
						<div className="privacy-bar-hidden" style={{width: `${(1 - bounds.endFraction) * 100}%`}} />
					</div>
					<p className="muted small" style={{margin: 0}}>
						视频仅展示中间 <b className="num">{visibleKm.toFixed(1)} km</b>，隐藏区坐标与照片均不写入视频。
					</p>
				</div>
			) : null}
		</Section>
	);
};

type PhotoDragState = {
	id: string;
	fraction: number;
	anchorRect: {top: number; bottom: number; left: number; right: number; height: number; sideRight: number};
};

// ── 分页 1：数据（实时叠加指标 + 隐私隐藏 + 沿途照片） ──
export const ActivityPanel: React.FC<{s: WorkbenchState; update: Update}> = ({s, update}) => {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [photoBusy, setPhotoBusy] = useState(false);
	const [photoErr, setPhotoErr] = useState('');
	const [photoDrag, setPhotoDrag] = useState<PhotoDragState | null>(null);
	const pointerDraggingRef = useRef(false);
	const latestDragRef = useRef<PhotoDragState | null>(null);
	latestDragRef.current = photoDrag;
	const kbdCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const route = s.route;
	const km = route ? route.distanceMeters / 1000 : 0;
	const adv = normalizeAdvanced(s.advanced);
	const privacyBounds = useMemo(
		() => computePrivacyTrimBounds(route?.distanceMeters ?? 0, adv.privacyStartM, adv.privacyEndM),
		[route?.distanceMeters, adv.privacyStartM, adv.privacyEndM],
	);
	const ts = normalizeTelemetryShow(s.telemetryShow);
	const availableOpts = TELEMETRY_OPTIONS.filter((opt) => opt.available(s));
	const unavailableOpts = TELEMETRY_OPTIONS.filter((opt) => !opt.available(s));
	const selectedCount = availableOpts.filter((opt) => ts[opt.key]).length;

	const measureAnchor = (el: HTMLElement): PhotoDragState['anchorRect'] => {
		const itemEl = (el.closest('.photo-item') as HTMLElement | null) ?? el;
		const r = itemEl.getBoundingClientRect();
		const sideEl = el.closest('.side') as HTMLElement | null;
		const sideRight = sideEl ? sideEl.getBoundingClientRect().right : r.right;
		return {top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, sideRight};
	};

	useEffect(() => {
		const finishPointerDrag = () => {
			if (!pointerDraggingRef.current) return;
			pointerDraggingRef.current = false;
			const cur = latestDragRef.current;
			setPhotoDrag(null);
			if (cur) {
				update((st) => ({
					...st,
					photos: st.photos.map((p) =>
						p.id === cur.id
							? {...p, trackFraction: cur.fraction, matchBy: 'manual', unmatchedReason: undefined}
							: p,
					),
				}));
			}
		};
		window.addEventListener('pointerup', finishPointerDrag);
		window.addEventListener('pointercancel', finishPointerDrag);
		return () => {
			window.removeEventListener('pointerup', finishPointerDrag);
			window.removeEventListener('pointercancel', finishPointerDrag);
			if (kbdCloseTimerRef.current) clearTimeout(kbdCloseTimerRef.current);
		};
	}, [update]);

	const toggleTelemetry = (key: keyof TelemetryToggles, checked: boolean) =>
		update((st) => ({
			...st,
			telemetryShow: {...normalizeTelemetryShow(st.telemetryShow), [key]: checked},
			...(checked && !st.show.dashboard ? {show: {...st.show, dashboard: true}} : {}),
		}));

	const selectAllAvailable = () =>
		update((st) => {
			const next = {...normalizeTelemetryShow(st.telemetryShow)};
			for (const opt of availableOpts) next[opt.key] = true;
			return {...st, telemetryShow: next, show: {...st.show, dashboard: true}};
		});

	const resetTelemetry = () =>
		update((st) => ({
			...st,
			telemetryShow: {...DEFAULT_TELEMETRY_SHOW},
		}));

	const handleFiles = async (files: FileList | null) => {
		if (!files || files.length === 0 || !route) return;
		const remain = Math.max(0, MAX_PHOTOS - s.photos.length);
		if (remain === 0) {
			setPhotoErr(`最多支持添加 ${MAX_PHOTOS} 张照片。`);
			return;
		}
		setPhotoBusy(true);
		setPhotoErr('');
		try {
			const list = Array.from(files)
				.filter(isSupportedPhotoFile)
				.slice(0, remain);
			const added: WorkbenchPhoto[] = [];
			for (let i = 0; i < list.length; i++) {
				const file = list[i];
				const buf = await file.arrayBuffer();
				const exif = parsePhotoExif(buf);
				const matched = matchPhotoToRoute(exif, route);
				const isHeic = isHeicBuffer(buf) || /\.(heic|heif)$/i.test(file.name);
				let src: string;
				if (isHeic) {
					const converted = await api.convertPhoto(arrayBufferToBase64(buf), 1080);
					src = converted.dataUrl;
				} else {
					src = await compressPhotoToDataUrl(file);
				}
				added.push({
					id: uid(),
					src,
					trackFraction: matched.matched ? matched.trackFraction : null,
					matchBy: matched.matchBy,
					...(matched.takenAt ? {takenAt: matched.takenAt} : {}),
					...(!matched.matched ? {unmatchedReason: matched.reasonText} : {}),
				});
			}
			if (added.length) {
				update((st) => ({
					...st,
					photos: sortWorkbenchPhotos([...st.photos, ...added]),
				}));
			}
		} catch (e) {
			setPhotoErr(e instanceof Error ? e.message : String(e));
		} finally {
			setPhotoBusy(false);
			if (fileInputRef.current) fileInputRef.current.value = '';
		}
	};

	const updatePhoto = (id: string, patch: Partial<WorkbenchPhoto>) =>
		update((st) => ({
			...st,
			photos: st.photos.map((p) => (p.id === id ? {...p, ...patch} : p)),
		}));

	const placePhotoManually = (id: string) => {
		const mid = privacyBounds.trimmed
			? (privacyBounds.startFraction + privacyBounds.endFraction) / 2
			: 0.5;
		update((st) => ({
			...st,
			photos: st.photos.map((p) =>
				p.id === id ? {...p, trackFraction: mid, matchBy: 'manual', unmatchedReason: undefined} : p,
			),
		}));
	};

	const removePhoto = (id: string) => {
		if (photoDrag?.id === id) setPhotoDrag(null);
		update((st) => ({
			...st,
			photos: st.photos.filter((p) => p.id !== id),
		}));
	};

	const unmatchedCount = s.photos.filter((p) => p.trackFraction === null).length;
	const placedCount = s.photos.length - unmatchedCount;

	return (
		<>
			<Section
				title="实时叠加数据"
				hint={
					<span className="inline-actions">
						<span>已选 {selectedCount} 项</span>
						<button type="button" className="link" onClick={selectAllAvailable}>
							全选
						</button>
						<button type="button" className="link" onClick={resetTelemetry}>
							默认
						</button>
					</span>
				}
			>
				<div className="chip-grid">
					{availableOpts.map((opt) => {
						const active = ts[opt.key];
						return (
							<button
								key={opt.key}
								type="button"
								aria-pressed={active}
								title={opt.fullLabel}
								className={`chip ${active ? 'on' : ''}`}
								onClick={() => toggleTelemetry(opt.key, !active)}
							>
								<i className="chip-dot" aria-hidden />
								<span>{opt.label}</span>
							</button>
						);
					})}
				</div>
				{unavailableOpts.length ? (
					<p className="muted small unavailable-note">
						本次记录未含：{unavailableOpts.map((o) => o.label).join('、')}
					</p>
				) : null}
			</Section>

			<PrivacySection s={s} update={update} />

			<Section
				title="沿途照片"
				hint={
					<span className="inline-actions">
						<span>
							{unmatchedCount ? `已定位 ${placedCount} · 待定位 ${unmatchedCount}` : `${s.photos.length}/${MAX_PHOTOS}`}
						</span>
						{s.photos.length ? (
							<button type="button" className="link" onClick={() => update((st) => ({...st, photos: []}))}>
								清空
							</button>
						) : null}
					</span>
				}
			>
				<input
					ref={fileInputRef}
					type="file"
					accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
					multiple
					style={{display: 'none'}}
					onChange={(e) => void handleFiles(e.target.files)}
				/>
				<button
					type="button"
					className="photo-drop"
					disabled={photoBusy || s.photos.length >= MAX_PHOTOS}
					onClick={() => fileInputRef.current?.click()}
					onDragOver={(e) => e.preventDefault()}
					onDrop={(e) => {
						e.preventDefault();
						void handleFiles(e.dataTransfer.files);
					}}
				>
					<b>{photoBusy ? '正在解析并转码照片…' : '+ 上传沿途照片（可多选或拖入）'}</b>
					<span className="muted small">支持 JPG / PNG / WebP / 苹果 HEIC，自动按拍摄时间与定位匹配点位</span>
				</button>
				{photoErr ? <p className="alert error inline">{photoErr}</p> : null}
				{unmatchedCount ? (
					<div className="alert warn inline photo-warn">
						<span>有 {unmatchedCount} 张照片无法定位位置，暂未加入视频。如需使用请手动设置位置。</span>
						<button
							type="button"
							className="link"
							onClick={() => update((st) => ({...st, photos: st.photos.filter((p) => p.trackFraction !== null)}))}
						>
							移除未定位
						</button>
					</div>
				) : null}
				{s.photos.length ? (
					<ul className="photo-list">
						{s.photos.map((p) => {
							if (p.trackFraction === null) {
								return (
									<li key={p.id} className="photo-item unmatched">
										<img src={p.src} alt="" className="photo-thumb" />
										<div className="photo-body">
											<div className="photo-meta">
												<span className="photo-badge unmatched">{MATCH_LABEL.unmatched}</span>
												<span className="muted small">未加入视频</span>
												<button type="button" className="photo-del" aria-label="移除照片" onClick={() => removePhoto(p.id)}>
													×
												</button>
											</div>
											<p className="photo-reason">{p.unmatchedReason ?? '无法自动定位照片位置'}</p>
											<div className="photo-unmatched-actions">
												<button type="button" className="photo-place-btn" onClick={() => placePhotoManually(p.id)}>
													手动设置位置
												</button>
												<button type="button" className="link" onClick={() => removePhoto(p.id)}>
													移除
												</button>
											</div>
										</div>
									</li>
								);
							}
							const activeFraction = photoDrag?.id === p.id ? photoDrag.fraction : p.trackFraction;
							const pct = Math.round(activeFraction * 100);
							const inPrivacy =
								privacyBounds.trimmed &&
								mapFractionToTrimmed(activeFraction, privacyBounds.startFraction, privacyBounds.endFraction) === null;
							return (
								<li key={p.id} className={`photo-item ${photoDrag?.id === p.id ? 'dragging' : ''} ${inPrivacy ? 'unmatched' : ''}`}>
									<img src={p.src} alt="" className="photo-thumb" />
									<div className="photo-body">
										<div className="photo-meta">
											<span className={`photo-badge ${inPrivacy ? 'unmatched' : p.matchBy}`}>
												{inPrivacy ? '隐藏区内' : MATCH_LABEL[p.matchBy]}
											</span>
											<span className="num small">
												{(km * activeFraction).toFixed(1)} km ({pct}%)
											</span>
											{p.takenAt ? <span className="muted small">{p.takenAt}</span> : null}
											<button type="button" className="photo-del" aria-label="移除照片" onClick={() => removePhoto(p.id)}>
												×
											</button>
										</div>
										<input
											type="text"
											className="photo-caption"
											placeholder="可选备注，如：垭口打卡"
											value={p.caption ?? ''}
											maxLength={60}
											onChange={(e) => updatePhoto(p.id, {caption: e.target.value})}
										/>
										<input
											type="range"
											aria-label="调整照片出现位置"
											min={1}
											max={99}
											step={0.2}
											value={Math.round(activeFraction * 1000) / 10}
											onPointerDown={(e) => {
												if (kbdCloseTimerRef.current) clearTimeout(kbdCloseTimerRef.current);
												pointerDraggingRef.current = true;
												setPhotoDrag({
													id: p.id,
													fraction: p.trackFraction ?? 0.5,
													anchorRect: measureAnchor(e.currentTarget),
												});
											}}
											onChange={(e) => {
												const nextFrac = Math.max(0.01, Math.min(0.99, Number(e.target.value) / 100));
												if (pointerDraggingRef.current) {
													setPhotoDrag((prev) =>
														prev && prev.id === p.id
															? {...prev, fraction: nextFrac}
															: {id: p.id, fraction: nextFrac, anchorRect: measureAnchor(e.currentTarget)},
													);
												} else {
													updatePhoto(p.id, {
														trackFraction: nextFrac,
														matchBy: 'manual',
														unmatchedReason: undefined,
													});
													setPhotoDrag({
														id: p.id,
														fraction: nextFrac,
														anchorRect: measureAnchor(e.currentTarget),
													});
													if (kbdCloseTimerRef.current) clearTimeout(kbdCloseTimerRef.current);
													kbdCloseTimerRef.current = setTimeout(() => {
														if (!pointerDraggingRef.current) setPhotoDrag(null);
													}, 1400);
												}
											}}
											onBlur={() => {
												if (!pointerDraggingRef.current) setPhotoDrag(null);
											}}
										/>
									</div>
								</li>
							);
						})}
					</ul>
				) : null}
			</Section>

			{photoDrag && route
				? (() => {
						const activePhoto = s.photos.find((p) => p.id === photoDrag.id);
						if (!activePhoto) return null;
						return (
							<PhotoMapPopover
								photo={activePhoto}
								fraction={photoDrag.fraction}
								routeCoords={route.coordinates}
								distanceMeters={route.distanceMeters}
								telemetry={route.telemetry}
								otherPhotos={s.photos}
								privacyBounds={privacyBounds}
								anchorRect={photoDrag.anchorRect}
							/>
						);
					})()
				: null}
		</>
	);
};

// ── 分页 2：风格 ──
const THEME_GROUPS = Object.values(THEMES).reduce<{name: string; themes: (typeof THEMES)[string][]}[]>((acc, t) => {
	const g = acc.find((x) => x.name === t.group);
	if (g) g.themes.push(t);
	else acc.push({name: t.group, themes: [t]});
	return acc;
}, []);

export const StylePanel: React.FC<{s: WorkbenchState; update: Update; renderingTheme?: string}> = ({s, update, renderingTheme}) => {
	const current = THEMES[s.theme];
	const adv = normalizeAdvanced(s.advanced);
	const headStyle: HeadStyle = adv.headStyle;
	const resolvedHead = current ? resolveHeadKind(current, headStyle) : 'dot';
	const headMeta = HEAD_STYLES.find((h) => h.id === headStyle) ?? HEAD_STYLES[0];
	const resolvedLabel = resolvedHead === 'bike' ? '骑行小人' : '光点';
	const setHeadStyle = (next: HeadStyle) =>
		update((st) => ({...st, advanced: {...normalizeAdvanced(st.advanced), headStyle: next}}));

	return (
		<>
			<Section title="行进标识" hint={headStyle === 'auto' ? `当前：${resolvedLabel}（自动）` : `当前：${resolvedLabel}`}>
				<div className="field">
					<div className="seg" role="radiogroup" aria-label="行进标识样式">
						{HEAD_STYLES.map((opt) => (
							<button
								key={opt.id}
								type="button"
								role="radio"
								aria-checked={headStyle === opt.id}
								className={headStyle === opt.id ? 'on' : ''}
								onClick={() => setHeadStyle(opt.id)}
							>
								{opt.label}
							</button>
						))}
					</div>
					<p className="muted small" style={{margin: '6px 0 0'}}>
						{headMeta.desc}
					</p>
				</div>
			</Section>
			<Section title="地图风格" hint={current ? `${current.label} · 共 ${Object.keys(THEMES).length} 套` : `${Object.keys(THEMES).length} 套`}>
				{current ? <p className="muted small theme-desc">{current.desc}</p> : null}
				<div role="radiogroup" aria-label="主题" className="theme-groups">
					{THEME_GROUPS.map((g) => (
						<div key={g.name} className="theme-group">
							<div className="theme-group-name">{g.name}</div>
							<div className="themes">
								{g.themes.map((t) => (
									<button
										key={t.id}
										type="button"
										role="radio"
										aria-checked={s.theme === t.id}
										title={t.desc}
										className={`theme ${s.theme === t.id ? 'on' : ''}`}
										onClick={() => update((st) => ({...st, theme: t.id}))}
									>
										<img src={`/themes/${t.id}.jpg`} alt="" loading="lazy" />
										{renderingTheme === t.id ? <span className="theme-badge">渲染中</span> : null}
										<span className="theme-name">
											<i style={{background: t.accent}} />
											{t.label}
										</span>
									</button>
								))}
							</div>
						</div>
					))}
				</div>
			</Section>
		</>
	);
};

// ── 分页 3：画幅、镜头与画面组件 ──
const TOGGLES: {key: keyof ComponentToggles; label: string}[] = [
	{key: 'title', label: '顶部标题'},
	{key: 'gpsBar', label: '顶栏信息'},
	{key: 'dashboard', label: '底部面板'},
	{key: 'flow', label: '轨迹流光'},
	{key: 'summary', label: '结尾总结'},
	{key: 'baseLabels', label: '底图地名'},
];

const DurationField: React.FC<{durationS: number; update: Update}> = ({durationS, update}) => {
	const [draft, setDraft] = useState(String(durationS));
	useEffect(() => setDraft(String(durationS)), [durationS]);
	const commit = () => {
		const next = draft === String(durationS) ? durationS : customDuration(draft, durationS);
		setDraft(String(next));
		if (next !== durationS) update((st) => ({...st, durationS: next}));
	};
	return (
		<div className="field">
			<div className="field-head">
				<span>动画时长</span>
				<label className="duration-inline" htmlFor="duration-custom">
					<input
						id="duration-custom"
						type="number"
						min={DURATION_RANGE.min}
						max={DURATION_RANGE.max}
						step={1}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
						onBlur={commit}
						onKeyDown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								e.currentTarget.blur();
							} else if (e.key === 'Escape') {
								e.preventDefault();
								setDraft(String(durationS));
							}
						}}
					/>
					<span className="muted small">秒</span>
				</label>
			</div>
			<input
				id="duration"
				aria-label="动画时长滑块"
				type="range"
				min={DURATION_RANGE.min}
				max={DURATION_RANGE.max}
				step={DURATION_RANGE.step}
				value={durationS}
				onChange={(e) => update((st) => ({...st, durationS: Number(e.target.value)}))}
			/>
		</div>
	);
};

export const FieldsPanel: React.FC<{s: WorkbenchState; update: Update}> = ({s, update}) => {
	const a = normalizeAdvanced(s.advanced);
	const setAdv = <K extends keyof Advanced,>(k: K, v: Advanced[K]) =>
		update((st) => ({...st, advanced: {...normalizeAdvanced(st.advanced), [k]: v}}));

	const range = (
		key: 'cameraZoom' | 'cameraPitch' | 'dashboardScale',
		label: string,
		min: number,
		max: number,
		step: number,
	) => (
		<label className="field" key={key}>
			<div className="field-head">
				<span>{label}</span>
				<b className="num small">
					{a[key]}
					{key === 'cameraPitch' ? '°' : ''}
				</b>
			</div>
			<input type="range" min={min} max={max} step={step} value={a[key]} onChange={(e) => setAdv(key, Number(e.target.value))} />
		</label>
	);

	return (
		<>
			<Section title="画幅与输出" hint={`${ASPECTS[s.aspect].width * a.resolution}×${ASPECTS[s.aspect].height * a.resolution}`}>
				<div className="field">
					<span>画幅比例</span>
					<div className="seg" role="radiogroup" aria-label="画幅">
						{(Object.keys(ASPECTS) as Aspect[]).map((asp) => (
							<button
								key={asp}
								type="button"
								role="radio"
								aria-checked={s.aspect === asp}
								className={s.aspect === asp ? 'on' : ''}
								onClick={() => update((st) => ({...st, aspect: asp}))}
							>
								{ASPECTS[asp].label}
							</button>
						))}
					</div>
				</div>
				<div className="grid2">
					<div className="field">
						<span>帧率</span>
						<div className="seg" role="radiogroup" aria-label="帧率">
							{([60, 30] as const).map((f) => (
								<button
									key={f}
									type="button"
									role="radio"
									aria-checked={s.fps === f}
									className={s.fps === f ? 'on' : ''}
									onClick={() => update((st) => ({...st, fps: f}))}
								>
									{f} 帧
								</button>
							))}
						</div>
					</div>
					<div className="field">
						<span>分辨率</span>
						<div className="seg">
							{([1, 2] as const).map((v) => (
								<button key={v} type="button" className={a.resolution === v ? 'on' : ''} onClick={() => setAdv('resolution', v)}>
									{v === 1 ? '1080P 高清' : '4K 超清'}
								</button>
							))}
						</div>
					</div>
				</div>
				<DurationField durationS={s.durationS} update={update} />
			</Section>

			<Section title="镜头与画面">
				<div className="grid2">
					<label className="field">
						<div className="field-head">
							<span>镜头动感</span>
							<span className="inline-actions">
								<b className="num small">{s.dynamics}</b>
								{s.dynamics !== DYNAMICS_DEFAULT ? (
									<button type="button" className="link" onClick={() => update((st) => ({...st, dynamics: DYNAMICS_DEFAULT}))}>
										重置
									</button>
								) : null}
							</span>
						</div>
						<input
							id="dynamics"
							type="range"
							min={0}
							max={100}
							step={5}
							value={s.dynamics}
							onChange={(e) => update((st) => ({...st, dynamics: Number(e.target.value)}))}
						/>
					</label>
					{range('cameraZoom', '镜头远近', -4, 2, 0.25)}
					{range('cameraPitch', '俯视角度', 0, 65, 1)}
					{range('dashboardScale', '面板缩放', 0.55, 1, 0.05)}
				</div>

				<div className="field">
					<span>画面组件</span>
					<div className="chip-grid">
						{TOGGLES.map((t) => {
							const on = Boolean(s.show[t.key]);
							return (
								<button
									key={t.key}
									id={`show-${t.key}`}
									type="button"
									aria-pressed={on}
									className={`chip ${on ? 'on' : ''}`}
									onClick={() => update((st) => ({...st, show: {...st.show, [t.key]: !on}}))}
								>
									<i className="chip-dot" aria-hidden />
									<span>{t.label}</span>
								</button>
							);
						})}
					</div>
				</div>

				<div className="check-stack">
					<label className="check">
						<input type="checkbox" checked={a.routeStats} onChange={(e) => setAdv('routeStats', e.target.checked)} />
						标题下方显示里程、爬升与均心率
					</label>
					<label className="check">
						<input type="checkbox" checked={a.climbColors} onChange={(e) => setAdv('climbColors', e.target.checked)} />
						爬坡路段蓝色高亮（坡度≥3%，≥300m）
					</label>
				</div>
			</Section>
		</>
	);
};

// ── 分页 4：文案 ──
export const TextsPanel: React.FC<{s: WorkbenchState; update: Update}> = ({s, update}) => {
	const setText = (k: keyof Texts, v: string) => update((st) => ({...st, texts: {...st.texts, [k]: v}}));
	return (
		<Section title="视频文案">
			<div className="grid2">
				<label className="field">
					<span>标题前半（主字）</span>
					<input id="t-title1" value={s.texts.title1} onChange={(e) => setText('title1', e.target.value)} />
				</label>
				<label className="field">
					<span>标题后半（强调色）</span>
					<input id="t-title2" value={s.texts.title2} onChange={(e) => setText('title2', e.target.value)} />
				</label>
			</div>
			<label className="field">
				<span>结尾摘要</span>
				<input id="t-via" value={s.texts.via} onChange={(e) => setText('via', e.target.value)} />
			</label>
			<div className="grid2">
				<label className="field">
					<span>顶栏标签</span>
					<input id="t-badge" value={s.texts.gpsBadge} onChange={(e) => setText('gpsBadge', e.target.value)} />
				</label>
				<label className="field">
					<span>顶栏副标（设备/日期）</span>
					<input id="t-info" value={s.texts.gpsInfo} onChange={(e) => setText('gpsInfo', e.target.value)} />
				</label>
			</div>
		</Section>
	);
};

// ── 分页 5：背景音乐（免版权预置 + 本地上传） ──
const probeAudioDuration = (file: File): Promise<number | undefined> =>
	new Promise((resolve) => {
		const url = URL.createObjectURL(file);
		const el = new Audio();
		let settled = false;
		const finish = (val?: number) => {
			if (settled) return;
			settled = true;
			URL.revokeObjectURL(url);
			el.src = '';
			resolve(val && Number.isFinite(val) && val > 0 ? Math.floor(val) : undefined);
		};
		const timer = setTimeout(() => finish(undefined), 3000);
		el.onloadedmetadata = () => {
			clearTimeout(timer);
			finish(el.duration);
		};
		el.onerror = () => {
			clearTimeout(timer);
			finish(undefined);
		};
		el.src = url;
	});

const isSupportedAudioFile = (f: File): boolean =>
	f.type.startsWith('audio/') || /\.(mp3|m4a|wav|ogg|flac|aac)$/i.test(f.name);

export const MusicPanel: React.FC<{s: WorkbenchState; update: Update}> = ({s, update}) => {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const auditionRef = useRef<HTMLAudioElement | null>(null);
	const [auditionKey, setAuditionKey] = useState<string | null>(null);
	const [uploading, setUploading] = useState(false);
	const [musicErr, setMusicErr] = useState('');

	const stopAudition = () => {
		if (auditionRef.current) {
			auditionRef.current.pause();
			auditionRef.current.src = '';
			auditionRef.current = null;
		}
		setAuditionKey(null);
	};

	useEffect(() => stopAudition, []);

	const currentVol = s.music?.volume ?? DEFAULT_MUSIC_VOLUME;
	const currentFade = s.music?.fadeOutS ?? DEFAULT_MUSIC_FADE_OUT_S;

	useEffect(() => {
		if (auditionRef.current) {
			auditionRef.current.volume = Math.max(0, Math.min(1, currentVol));
		}
	}, [currentVol]);

	const toggleAudition = (key: string, url: string, startS = 0) => {
		if (auditionKey === key) {
			stopAudition();
			return;
		}
		stopAudition();
		setMusicErr('');
		const audio = new Audio(url);
		audio.volume = Math.max(0, Math.min(1, currentVol));
		audio.loop = false;
		audio.onended = () => setAuditionKey(null);
		audio.onerror = () => {
			setAuditionKey(null);
			setMusicErr('音频试听加载失败，请重试或重新上传。');
		};
		auditionRef.current = audio;
		setAuditionKey(key);
		if (startS > 0) {
			audio.addEventListener(
				'loadedmetadata',
				() => {
					if (Number.isFinite(audio.duration) && startS < audio.duration) {
						audio.currentTime = startS;
					}
				},
				{once: true},
			);
		}
		void audio.play().catch(() => {
			setAuditionKey(null);
		});
	};

	const selectNone = () => {
		stopAudition();
		update((st) => ({...st, music: null}));
	};

	const selectPreset = (presetId: MusicPresetId) => {
		const preset = MUSIC_PRESET_MAP[presetId];
		update((st) => ({
			...st,
			music: {
				mode: 'preset',
				presetId,
				name: preset.name,
				volume: st.music?.volume ?? DEFAULT_MUSIC_VOLUME,
				startFromS: 0,
				fadeOutS: st.music?.fadeOutS ?? DEFAULT_MUSIC_FADE_OUT_S,
			},
		}));
	};

	const selectUploaded = (id: string, name: string) => {
		update((st) => ({
			...st,
			music: {
				mode: 'upload',
				uploadId: id,
				name,
				volume: st.music?.volume ?? DEFAULT_MUSIC_VOLUME,
				startFromS: 0,
				fadeOutS: st.music?.fadeOutS ?? DEFAULT_MUSIC_FADE_OUT_S,
			},
		}));
	};

	const updateMusic = (patch: Partial<VideoMusic>) =>
		update((st) => (st.music ? {...st, music: {...st.music, ...patch}} : st));

	const handleAudioFile = async (files: FileList | null) => {
		const file = files?.[0];
		if (!file) return;
		if (!isSupportedAudioFile(file)) {
			setMusicErr('不支持的音频格式，请上传 MP3、M4A、WAV、OGG 或 FLAC 文件。');
			return;
		}
		setUploading(true);
		setMusicErr('');
		try {
			const [uploaded, durationS] = await Promise.all([api.uploadAudio(file), probeAudioDuration(file)]);
			stopAudition();
			update((st) => ({
				...st,
				uploadedAudio: {id: uploaded.id, name: uploaded.name, durationS},
				music: {
					mode: 'upload',
					uploadId: uploaded.id,
					name: uploaded.name,
					volume: st.music?.volume ?? DEFAULT_MUSIC_VOLUME,
					startFromS: 0,
					fadeOutS: st.music?.fadeOutS ?? DEFAULT_MUSIC_FADE_OUT_S,
				},
			}));
		} catch (e) {
			setMusicErr(e instanceof Error ? e.message : String(e));
		} finally {
			setUploading(false);
			if (fileInputRef.current) fileInputRef.current.value = '';
		}
	};

	const removeUploaded = () => {
		if (auditionKey?.startsWith('upload:')) stopAudition();
		update((st) => ({
			...st,
			uploadedAudio: null,
			music: st.music?.mode === 'upload' ? null : st.music,
		}));
	};

	const activeLabel = !s.music
		? '无音乐'
		: s.music.mode === 'preset' && s.music.presetId
			? MUSIC_PRESET_MAP[s.music.presetId]?.name ?? '内置配乐'
			: s.music.name || s.uploadedAudio?.name || '自定义音乐';

	const maxStartS = (() => {
		if (!s.music) return 60;
		if (s.music.mode === 'preset' && s.music.presetId) {
			return Math.max(5, Math.floor((MUSIC_PRESET_MAP[s.music.presetId]?.durationS ?? 30) - 4));
		}
		if (s.uploadedAudio?.durationS) {
			return Math.max(5, Math.min(300, Math.floor(s.uploadedAudio.durationS - 3)));
		}
		return 180;
	})();

	return (
		<>
			<Section title="背景音乐" hint={activeLabel}>
				<div className="music-list">
					<button type="button" className={`music-card ${!s.music ? 'on' : ''}`} onClick={selectNone}>
						<div className="music-card-main">
							<div className="music-card-top">
								<b>无音乐（静音导出）</b>
								{!s.music ? <span className="music-tag active">当前</span> : null}
							</div>
							<span className="muted small">适合导出后在小红书、抖音直接选用平台热门配乐</span>
						</div>
					</button>
				</div>

				<div className="music-group-title">免版权精选（超长自动无缝循环）</div>
				<div className="music-list">
					{MUSIC_PRESETS.map((preset) => {
						const active = s.music?.mode === 'preset' && s.music.presetId === preset.id;
						const key = `preset:${preset.id}`;
						const playing = auditionKey === key;
						return (
							<div
								key={preset.id}
								role="button"
								tabIndex={0}
								className={`music-card ${active ? 'on' : ''}`}
								onClick={() => selectPreset(preset.id)}
								onKeyDown={(e) => {
									if (e.key === 'Enter' || e.key === ' ') {
										e.preventDefault();
										selectPreset(preset.id);
									}
								}}
							>
								<div className="music-card-main">
									<div className="music-card-top">
										<b>{preset.name}</b>
										<span className="music-tag">
											{preset.style} · {preset.bpm} BPM
										</span>
									</div>
									<span className="muted small">{preset.desc}</span>
								</div>
								<button
									type="button"
									className={`music-play-btn ${playing ? 'playing' : ''}`}
									aria-label={playing ? `停止试听 ${preset.name}` : `试听 ${preset.name}`}
									onClick={(e) => {
										e.stopPropagation();
										toggleAudition(key, `/${preset.file}`);
									}}
								>
									{playing ? '停止' : '试听'}
								</button>
							</div>
						);
					})}
				</div>

				<div className="music-group-title">本地音频上传</div>
				<input
					ref={fileInputRef}
					type="file"
					accept="audio/*,.mp3,.m4a,.wav,.ogg,.flac,.aac"
					style={{display: 'none'}}
					onChange={(e) => void handleAudioFile(e.target.files)}
				/>
				<button
					type="button"
					className="photo-drop"
					disabled={uploading}
					onClick={() => fileInputRef.current?.click()}
					onDragOver={(e) => e.preventDefault()}
					onDrop={(e) => {
						e.preventDefault();
						void handleAudioFile(e.dataTransfer.files);
					}}
				>
					<b>{uploading ? '正在载入音频…' : '+ 上传本地背景音乐（可拖入）'}</b>
					<span className="muted small">支持 MP3 / M4A / WAV / OGG / FLAC，仅在本地混音不上传外网</span>
				</button>
				{musicErr ? <p className="alert error inline">{musicErr}</p> : null}

				{s.uploadedAudio ? (
					<div
						role="button"
						tabIndex={0}
						className={`music-card ${s.music?.mode === 'upload' && s.music.uploadId === s.uploadedAudio.id ? 'on' : ''}`}
						onClick={() => selectUploaded(s.uploadedAudio!.id, s.uploadedAudio!.name)}
						onKeyDown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								selectUploaded(s.uploadedAudio!.id, s.uploadedAudio!.name);
							}
						}}
					>
						<div className="music-card-main">
							<div className="music-card-top">
								<b className="music-file-name" title={s.uploadedAudio.name}>
									{s.uploadedAudio.name}
								</b>
								<span className="music-tag">本地音频</span>
							</div>
							<span className="muted small">
								{s.uploadedAudio.durationS ? `时长 ${fmtTime(s.uploadedAudio.durationS)} · ` : ''}点击选用为视频配乐
							</span>
						</div>
						<div className="music-card-actions">
							<button
								type="button"
								className={`music-play-btn ${auditionKey === `upload:${s.uploadedAudio.id}` ? 'playing' : ''}`}
								onClick={(e) => {
									e.stopPropagation();
									toggleAudition(
										`upload:${s.uploadedAudio!.id}`,
										`/api/audio/${encodeURIComponent(s.uploadedAudio!.id)}`,
										s.music?.mode === 'upload' ? s.music.startFromS : 0,
									);
								}}
							>
								{auditionKey === `upload:${s.uploadedAudio.id}` ? '停止' : '试听'}
							</button>
							<button
								type="button"
								className="photo-del"
								aria-label="移除上传音乐"
								onClick={(e) => {
									e.stopPropagation();
									removeUploaded();
								}}
							>
								×
							</button>
						</div>
					</div>
				) : null}
			</Section>

			{s.music ? (
				<Section title="混音设置" hint="渲染成片自动混入音轨">
					<label className="field">
						<div className="field-head">
							<span>配乐音量</span>
							<b className="num small">{Math.round(currentVol * 100)}%</b>
						</div>
						<input
							type="range"
							min={0}
							max={100}
							step={5}
							value={Math.round(currentVol * 100)}
							onChange={(e) => updateMusic({volume: Number(e.target.value) / 100})}
						/>
					</label>
					<label className="field">
						<div className="field-head">
							<span>音乐起始位置</span>
							<b className="num small">{fmtTime(s.music.startFromS)}</b>
						</div>
						<input
							type="range"
							min={0}
							max={maxStartS}
							step={1}
							value={Math.min(maxStartS, Math.round(s.music.startFromS))}
							onChange={(e) => updateMusic({startFromS: Number(e.target.value)})}
						/>
						<span className="muted small">可跳过前奏，直接从高潮段落切入</span>
					</label>
					<label className="field">
						<div className="field-head">
							<span>结尾平滑淡出</span>
							<b className="num small">{currentFade.toFixed(1)} 秒</b>
						</div>
						<input
							type="range"
							min={0}
							max={4}
							step={0.5}
							value={currentFade}
							onChange={(e) => updateMusic({fadeOutS: Number(e.target.value)})}
						/>
					</label>
				</Section>
			) : null}
		</>
	);
};
