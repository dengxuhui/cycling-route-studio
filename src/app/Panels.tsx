// 左侧精简工作区：顶部紧凑骑行概览 + 4 个分页（数据 / 风格 / 镜头 / 文案）
import {useEffect, useRef, useState} from 'react';
import {isHeicBuffer, parsePhotoExif} from '../shared/exif';
import type {Issue} from '../shared/health';
import {matchPhotoToRoute} from '../shared/photoMatch';
import {
	ASPECTS,
	DEFAULT_TELEMETRY_SHOW,
	DURATION_RANGE,
	DYNAMICS_DEFAULT,
	MAX_PHOTOS,
	customDuration,
	normalizeAdvanced,
	normalizeTelemetryShow,
	type Advanced,
	type Aspect,
	type ComponentToggles,
	type PhotoMatchBy,
	type PhotoMoment,
	type TelemetryToggles,
	type Texts,
} from '../video/config';
import {THEMES} from '../video/themes';
import {api} from './api';
import {uid, type WorkbenchState} from './state';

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

const MATCH_LABEL: Record<PhotoMatchBy, string> = {
	time: '时间匹配',
	gps: 'GPS 匹配',
	manual: '手动定位',
};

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

// ── 分页 1：数据（实时叠加指标 + 沿途照片） ──
export const ActivityPanel: React.FC<{s: WorkbenchState; update: Update}> = ({s, update}) => {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [photoBusy, setPhotoBusy] = useState(false);
	const [photoErr, setPhotoErr] = useState('');
	const route = s.route;
	const km = route ? route.distanceMeters / 1000 : 0;
	const ts = normalizeTelemetryShow(s.telemetryShow);
	const availableOpts = TELEMETRY_OPTIONS.filter((opt) => opt.available(s));
	const unavailableOpts = TELEMETRY_OPTIONS.filter((opt) => !opt.available(s));
	const selectedCount = availableOpts.filter((opt) => ts[opt.key]).length;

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
			const added: PhotoMoment[] = [];
			for (let i = 0; i < list.length; i++) {
				const file = list[i];
				const buf = await file.arrayBuffer();
				const exif = parsePhotoExif(buf);
				const fallbackFrac = Math.min(0.92, Math.max(0.08, (s.photos.length + i + 1) / (s.photos.length + list.length + 1)));
				const matched = matchPhotoToRoute(exif, route, fallbackFrac);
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
					trackFraction: matched.trackFraction,
					matchBy: matched.matchBy,
					...(matched.takenAt ? {takenAt: matched.takenAt} : {}),
				});
			}
			if (added.length) {
				update((st) => ({
					...st,
					photos: [...st.photos, ...added].sort((a, b) => a.trackFraction - b.trackFraction),
				}));
			}
		} catch (e) {
			setPhotoErr(e instanceof Error ? e.message : String(e));
		} finally {
			setPhotoBusy(false);
			if (fileInputRef.current) fileInputRef.current.value = '';
		}
	};

	const updatePhoto = (id: string, patch: Partial<PhotoMoment>) =>
		update((st) => ({
			...st,
			photos: st.photos.map((p) => (p.id === id ? {...p, ...patch} : p)),
		}));

	const removePhoto = (id: string) =>
		update((st) => ({
			...st,
			photos: st.photos.filter((p) => p.id !== id),
		}));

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

			<Section
				title="沿途照片"
				hint={
					<span className="inline-actions">
						<span>
							{s.photos.length}/{MAX_PHOTOS}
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
					<span className="muted small">支持 JPG / PNG / WebP / 苹果 HEIC，自动按时间与 GPS 匹配点位</span>
				</button>
				{photoErr ? <p className="alert error inline">{photoErr}</p> : null}
				{s.photos.length ? (
					<ul className="photo-list">
						{s.photos.map((p) => {
							const pct = Math.round(p.trackFraction * 100);
							return (
								<li key={p.id} className="photo-item">
									<img src={p.src} alt="" className="photo-thumb" />
									<div className="photo-body">
										<div className="photo-meta">
											<span className={`photo-badge ${p.matchBy ?? 'manual'}`}>{MATCH_LABEL[p.matchBy ?? 'manual']}</span>
											<span className="num small">
												{(km * p.trackFraction).toFixed(1)} km ({pct}%)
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
											min={2}
											max={96}
											value={pct}
											onChange={(e) => updatePhoto(p.id, {trackFraction: Number(e.target.value) / 100})}
										/>
									</div>
								</li>
							);
						})}
					</ul>
				) : null}
			</Section>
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
	return (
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
									{f}fps
								</button>
							))}
						</div>
					</div>
					<div className="field">
						<span>分辨率</span>
						<div className="seg">
							{([1, 2] as const).map((v) => (
								<button key={v} type="button" className={a.resolution === v ? 'on' : ''} onClick={() => setAdv('resolution', v)}>
									{v === 1 ? '1080p' : '4K'}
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
