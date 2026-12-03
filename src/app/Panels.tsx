// 左侧四个区：骑行数据 / 风格 / 画幅与镜头 / 文案
import {useEffect, useState} from 'react';
import type {Issue} from '../shared/health';
import {trackAt} from '../shared/track';
import {
	ASPECTS,
	DURATION_RANGE,
	DYNAMICS_DEFAULT,
	MAX_VIAS,
	customDuration,
	normalizeAdvanced,
	normalizeTelemetryShow,
	validSatelliteUrl,
	type Advanced,
	type Aspect,
	type ComponentToggles,
	type TelemetryToggles,
	type Texts,
} from '../video/config';
import {THEMES} from '../video/themes';
import {makeCheckpoint, type WorkbenchState} from './state';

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

export const Section: React.FC<{title: string; hint?: string; children: React.ReactNode}> = ({title, hint, children}) => (
	<section className="panel">
		<header className="panel-head">
			<h2>{title}</h2>
			{hint ? <span className="muted small">{hint}</span> : null}
		</header>
		{children}
	</section>
);

type TelemetryOption = {
	key: keyof TelemetryToggles;
	label: string;
	available: (s: WorkbenchState) => boolean;
};

const TELEMETRY_OPTIONS: TelemetryOption[] = [
	{key: 'speed', label: '实时速度 (km/h)', available: (s) => Boolean(s.route?.telemetry?.speedKmh)},
	{key: 'heartRate', label: '实时心率 (bpm)', available: (s) => Boolean(s.route?.telemetry?.hr)},
	{key: 'grade', label: '实时坡度 (%)', available: (s) => Boolean(s.route?.telemetry?.grade)},
	{key: 'elevation', label: '当前海拔 (m)', available: (s) => Boolean(s.route?.telemetry?.elevation)},
	{key: 'elevationProfile', label: '迷你海拔剖面图', available: (s) => Boolean(s.route?.telemetry?.elevation)},
	{key: 'power', label: '实时功率 (W)', available: (s) => Boolean(s.route?.telemetry?.power)},
	{key: 'cadence', label: '实时踏频 (rpm)', available: (s) => Boolean(s.route?.telemetry?.cadence)},
	{key: 'elapsedTime', label: '真实骑行用时', available: (s) => Boolean(s.route?.telemetry?.elapsedS)},
	{key: 'temperature', label: '设备温度 (°C)', available: (s) => Boolean(s.route?.telemetry?.temperature)},
	{key: 'distance', label: '实时里程 (km)', available: () => true},
	{key: 'progress', label: '完成进度 (%)', available: () => true},
	{key: 'coordinates', label: '实时经纬度', available: () => true},
];

// ── 骑行数据与叠加指标 ──
export const ActivityPanel: React.FC<{s: WorkbenchState; update: Update; issues: Issue[]}> = ({s, update, issues}) => {
	const [pct, setPct] = useState(50);
	const [markName, setMarkName] = useState('');
	const route = s.route;
	const sum = route?.summary;
	const km = route ? (route.distanceMeters / 1000).toFixed(1) : '0.0';
	const ascent = sum?.totalAscentM ?? route?.elevation?.ascentMeters;
	const ts = normalizeTelemetryShow(s.telemetryShow);
	const vias = s.points.filter((p) => p.role === 'via');

	const toggleTelemetry = (key: keyof TelemetryToggles, checked: boolean) =>
		update((st) => ({
			...st,
			telemetryShow: {...normalizeTelemetryShow(st.telemetryShow), [key]: checked},
		}));

	const addCheckpoint = () => {
		if (!route || !markName.trim() || vias.length >= MAX_VIAS) return;
		const name = markName.trim().slice(0, 60);
		const pt = makeCheckpoint('via', name, trackAt(route.coordinates, pct), pct / 100);
		update((st) => {
			const start = st.points[0] ?? makeCheckpoint('start', '起点', route.coordinates[0], 0);
			const end = st.points[st.points.length - 1] ?? makeCheckpoint('end', '终点', route.coordinates[route.coordinates.length - 1], 1);
			const nextVias = [...st.points.slice(1, -1), pt].sort((a, b) => (a.trackFraction ?? 0) - (b.trackFraction ?? 0));
			return {
				...st,
				points: [start, ...nextVias, end],
				show: {...st.show, cards: true, mapLabels: true},
			};
		});
		setMarkName('');
	};

	const removeCheckpoint = (uid: string) =>
		update((st) => ({
			...st,
			points: st.points.filter((p) => p.uid !== uid),
		}));

	return (
		<Section title="骑行数据" hint={sum?.device || (s.rideId ? `#${s.rideId}` : route?.source)}>
			<div className="ride-summary-box">
				<div className="ride-title">{s.activityTitle || '未命名骑行'}</div>
				{sum?.startTime ? <div className="muted small">{sum.startTime}</div> : null}
				<div className="ride-kpis">
					<div>
						<span className="muted small">总里程</span>
						<b>{km} km</b>
					</div>
					<div>
						<span className="muted small">用时</span>
						<b>{fmtTime(sum?.movingTimeS)}</b>
					</div>
					<div>
						<span className="muted small">均速</span>
						<b>{sum?.avgSpeedKmh ? `${sum.avgSpeedKmh.toFixed(1)} km/h` : '—'}</b>
					</div>
					<div>
						<span className="muted small">累计爬升</span>
						<b>{ascent !== undefined ? `${Math.round(ascent)} m` : '—'}</b>
					</div>
					{sum?.avgHr ? (
						<div>
							<span className="muted small">均/最大心率</span>
							<b>
								{Math.round(sum.avgHr)}/{Math.round(sum.maxHr ?? sum.avgHr)} bpm
							</b>
						</div>
					) : null}
					{sum?.avgPower ? (
						<div>
							<span className="muted small">均功率</span>
							<b>{Math.round(sum.avgPower)} W</b>
						</div>
					) : null}
				</div>
			</div>

			<div className="field">
				<span>实时叠加数据（按记录自由勾选）</span>
				<div className="toggles">
					{TELEMETRY_OPTIONS.map((opt) => {
						const ok = opt.available(s);
						return (
							<label key={opt.key} className={`toggle ${ok ? '' : 'disabled'}`} title={ok ? opt.label : '本次骑行记录不含此项数据'}>
								<input
									type="checkbox"
									checked={ok && ts[opt.key]}
									disabled={!ok}
									onChange={(e) => toggleTelemetry(opt.key, e.target.checked)}
								/>
								<span>
									{opt.label}
									{!ok ? <em className="muted"> · 无</em> : null}
								</span>
							</label>
						);
					})}
				</div>
			</div>

			<details className="checkpoints-details">
				<summary>轨迹打卡点（可选，{vias.length} 个）</summary>
				<div className="checkpoints-body">
					<p className="muted small">按里程位置给爬坡顶、折返点或补给点加名字；添加后会自动开启地标卡。</p>
					<div className="checkpoint-add">
						<input
							type="range"
							min={2}
							max={98}
							value={pct}
							onChange={(e) => setPct(Number(e.target.value))}
							aria-label="打卡点里程百分比"
						/>
						<div className="checkpoint-row">
							<span className="num small">{((Number(km) * pct) / 100).toFixed(1)} km ({pct}%)</span>
							<input
								type="text"
								placeholder="如：垭口 / 折返点"
								value={markName}
								onChange={(e) => setMarkName(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === 'Enter') {
										e.preventDefault();
										addCheckpoint();
									}
								}}
							/>
							<button type="button" className="btn ghost small" disabled={!markName.trim() || vias.length >= MAX_VIAS} onClick={addCheckpoint}>
								添加
							</button>
						</div>
					</div>
					{vias.length ? (
						<ul className="checkpoint-list">
							{vias.map((p) => (
								<li key={p.uid}>
									<span>
										<b>{p.name}</b>
										<em className="muted small"> · {Math.round((p.trackFraction ?? 0) * 100)}%</em>
									</span>
									<button type="button" className="link" onClick={() => removeCheckpoint(p.uid)}>
										移除
									</button>
								</li>
							))}
						</ul>
					) : null}
				</div>
			</details>

			{issues.length ? (
				<ul className="issues">
					{issues.map((it) => (
						<li key={it.code + it.message} className={it.level}>
							{it.message}
						</li>
					))}
				</ul>
			) : null}
		</Section>
	);
};

// ── 风格 ──
const THEME_GROUPS = Object.values(THEMES).reduce<{name: string; themes: (typeof THEMES)[string][]}[]>((acc, t) => {
	const g = acc.find((x) => x.name === t.group);
	if (g) g.themes.push(t);
	else acc.push({name: t.group, themes: [t]});
	return acc;
}, []);

export const StylePanel: React.FC<{s: WorkbenchState; update: Update; renderingTheme?: string}> = ({s, update, renderingTheme}) => {
	const current = THEMES[s.theme];
	return (
		<Section title="风格" hint={`${Object.keys(THEMES).length} 套`}>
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
			{current ? <p className="muted small theme-desc">{current.desc}</p> : null}
		</Section>
	);
};

// ── 字段 ──
const TOGGLES: {key: keyof ComponentToggles; label: string}[] = [
	{key: 'title', label: '顶部标题'},
	{key: 'gpsBar', label: '顶栏信息'},
	{key: 'dashboard', label: '底部数据面板'},
	{key: 'flow', label: '轨迹流光'},
	{key: 'summary', label: '结尾总结卡'},
	{key: 'baseLabels', label: '底图地名'},
	{key: 'cards', label: '打卡地标卡'},
	{key: 'stepper', label: '打卡进度条'},
	{key: 'mapLabels', label: '地图打卡名'},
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
			<span>
				时长 <b className="num">{durationS.toFixed(1)} 秒</b>
			</span>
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
			<label className="duration-number" htmlFor="duration-custom">
				<span>自定义时长</span>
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
				<span>秒</span>
			</label>
		</div>
	);
};

const AdvancedFields: React.FC<{s: WorkbenchState; update: Update}> = ({s, update}) => {
	const a = normalizeAdvanced(s.advanced);
	const set = <K extends keyof Advanced,>(k: K, v: Advanced[K]) =>
		update((st) => ({...st, advanced: {...normalizeAdvanced(st.advanced), [k]: v}}));
	const [url, setUrl] = useState(a.satelliteUrl);
	const [credit, setCredit] = useState(a.satelliteCredit);
	useEffect(() => {
		setUrl(a.satelliteUrl);
		setCredit(a.satelliteCredit);
	}, [a.satelliteUrl, a.satelliteCredit]);
	const range = (
		key: 'labelSize' | 'labelDensity' | 'cameraZoom' | 'cameraPitch' | 'cardSeconds' | 'dashboardScale',
		label: string,
		min: number,
		max: number,
		step: number,
	) => (
		<label className="field" key={key}>
			<span>
				{label}{' '}
				<b className="num">
					{a[key]}
					{key === 'cardSeconds' ? (a[key] === 0 ? '（自动）' : ' 秒') : key === 'cameraPitch' ? '°' : ''}
				</b>
			</span>
			<input type="range" min={min} max={max} step={step} value={a[key]} onChange={(e) => set(key, Number(e.target.value))} />
		</label>
	);

	return (
		<>
			<div className="field">
				<span>输出分辨率</span>
				<div className="seg">
					{([1, 2] as const).map((v) => (
						<button key={v} type="button" className={a.resolution === v ? 'on' : ''} onClick={() => set('resolution', v)}>
							{v === 1 ? '1080p' : '2× / 4K'}
						</button>
					))}
				</div>
				<span className="muted small">
					成片 {ASPECTS[s.aspect].width * a.resolution}×{ASPECTS[s.aspect].height * a.resolution}
				</span>
			</div>
			{range('cameraZoom', '镜头远近（缩放偏移）', -4, 2, 0.25)}
			{range('cameraPitch', '镜头俯视角度', 0, 65, 1)}
			{range('dashboardScale', '底部面板缩放', 0.55, 1, 0.05)}
			<label className="check">
				<input type="checkbox" checked={a.routeStats} onChange={(e) => set('routeStats', e.target.checked)} />
				标题显示里程、爬升与均心率
			</label>
			<label className="check">
				<input type="checkbox" checked={a.climbColors} onChange={(e) => set('climbColors', e.target.checked)} />
				爬坡路段蓝色高亮（平均坡度≥3%，连续≥300m）
			</label>
			<details className="checkpoints-details">
				<summary>更多底图与高级参数</summary>
				<div className="checkpoints-body">
					{range('labelSize', '底图地名字号', 0.7, 1.6, 0.1)}
					{range('labelDensity', '底图地名密度', 0.5, 2, 0.1)}
					{range('cardSeconds', '打卡地标停留上限（0自动）', 0, 12, 0.5)}
					<div className="field">
						<span>卫星影像底图（自备 XYZ 服务）</span>
						<input type="text" placeholder="https://…/{z}/{x}/{y}.jpg" value={url} onChange={(e) => setUrl(e.target.value)} />
						<input type="text" placeholder="数据提供方及署名" value={credit} onChange={(e) => setCredit(e.target.value)} />
						<button
							type="button"
							className="btn ghost small"
							disabled={!validSatelliteUrl(url) || !credit.trim()}
							onClick={() =>
								update((st) => ({
									...st,
									advanced: {...normalizeAdvanced(st.advanced), satelliteUrl: url, satelliteCredit: credit.trim().slice(0, 160), satellite: true},
								}))
							}
						>
							应用卫星底图
						</button>
						<label className="check">
							<input
								type="checkbox"
								checked={a.satellite}
								disabled={!a.satelliteUrl || !a.satelliteCredit}
								onChange={(e) => set('satellite', e.target.checked)}
							/>
							启用卫星影像
						</label>
					</div>
				</div>
			</details>
		</>
	);
};

export const FieldsPanel: React.FC<{s: WorkbenchState; update: Update}> = ({s, update}) => (
	<Section title="画幅与镜头">
		<div className="field">
			<span>画幅</span>
			<div className="seg" role="radiogroup" aria-label="画幅">
				{(Object.keys(ASPECTS) as Aspect[]).map((a) => (
					<button key={a} type="button" role="radio" aria-checked={s.aspect === a} className={s.aspect === a ? 'on' : ''} onClick={() => update((st) => ({...st, aspect: a}))}>
						{ASPECTS[a].label}
					</button>
				))}
			</div>
		</div>
		<div className="field">
			<span>帧率</span>
			<div className="seg" role="radiogroup" aria-label="帧率">
				{([60, 30] as const).map((f) => (
					<button key={f} type="button" role="radio" aria-checked={s.fps === f} className={s.fps === f ? 'on' : ''} onClick={() => update((st) => ({...st, fps: f}))}>
						{f === 60 ? '60fps 顺滑' : '30fps 更快'}
					</button>
				))}
			</div>
		</div>
		<DurationField durationS={s.durationS} update={update} />
		<label className="field">
			<span>
				镜头动感 <b className="num">{s.dynamics}</b>
				{s.dynamics !== DYNAMICS_DEFAULT ? (
					<button type="button" className="link" onClick={() => update((st) => ({...st, dynamics: DYNAMICS_DEFAULT}))}>
						恢复默认
					</button>
				) : (
					<span className="muted small">默认</span>
				)}
			</span>
			<input id="dynamics" type="range" min={0} max={100} step={5} value={s.dynamics} onChange={(e) => update((st) => ({...st, dynamics: Number(e.target.value)}))} />
		</label>
		<AdvancedFields s={s} update={update} />
		<div className="field">
			<span>画面组件</span>
			<div className="toggles">
				{TOGGLES.map((t) => (
					<label key={t.key} className="toggle">
						<input
							id={`show-${t.key}`}
							type="checkbox"
							checked={Boolean(s.show[t.key])}
							onChange={(e) => update((st) => ({...st, show: {...st.show, [t.key]: e.target.checked}}))}
						/>
						<span>{t.label}</span>
					</label>
				))}
			</div>
		</div>
	</Section>
);

// ── 文案 ──
export const TextsPanel: React.FC<{s: WorkbenchState; update: Update}> = ({s, update}) => {
	const setText = (k: keyof Texts, v: string) => update((st) => ({...st, texts: {...st.texts, [k]: v}}));
	const marks = s.points.filter((p) => p.landmark);
	return (
		<Section title="文案">
			<div className="grid2">
				<label className="field">
					<span>标题前半（主字）</span>
					<input id="t-title1" value={s.texts.title1} onChange={(e) => setText('title1', e.target.value)} />
				</label>
				<label className="field">
					<span>标题后半（强调色）</span>
					<input id="t-title2" value={s.texts.title2} onChange={(e) => setText('title2', e.target.value)} />
				</label>
				<label className="field">
					<span>顶栏标签</span>
					<input id="t-badge" value={s.texts.gpsBadge} onChange={(e) => setText('gpsBadge', e.target.value)} />
				</label>
				<label className="field">
					<span>顶栏副标（设备/日期）</span>
					<input id="t-info" value={s.texts.gpsInfo} onChange={(e) => setText('gpsInfo', e.target.value)} />
				</label>
			</div>
			{marks.length && (s.show.cards || s.show.stepper || s.show.mapLabels) ? (
				<div className="field">
					<span>打卡点名称（中文 / 英文）</span>
					<div className="marks">
						{marks.map((p) => (
							<div key={p.uid} className="mark">
								<input
									aria-label="打卡点中文名"
									value={p.name}
									onChange={(e) => update((st) => ({...st, points: st.points.map((x) => (x.uid === p.uid ? {...x, name: e.target.value} : x))}))}
								/>
								<input
									aria-label="打卡点英文名"
									value={p.en}
									onChange={(e) => update((st) => ({...st, points: st.points.map((x) => (x.uid === p.uid ? {...x, en: e.target.value} : x))}))}
								/>
							</div>
						))}
					</div>
				</div>
			) : null}
			<label className="field">
				<span>结尾摘要</span>
				<input id="t-via" value={s.texts.via} onChange={(e) => setText('via', e.target.value)} />
			</label>
		</Section>
	);
};
