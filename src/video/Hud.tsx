// 安全区 HUD。所有数值来自同一帧的 FrameState，与地图同步；颜色来自主题，坐标来自画幅布局，
// 文字和显隐来自工作台配置。
import {createContext, useContext, useMemo} from 'react';
import {interpolate, spring} from 'remotion';
import {FPS, normalizeAdvanced, normalizeTelemetryShow} from './config';
import {alpha, type Theme} from './themes';
import type {FrameState, Timeline} from './timeline';

export const SceneContext = createContext<{theme: Theme; tl: Timeline} | null>(null);
const useScene = () => {
	const ctx = useContext(SceneContext);
	if (!ctx) throw new Error('缺少画面上下文 SceneContext');
	return ctx;
};

const CN = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
const NUM = '"DIN Alternate", "Avenir Next Condensed", "Arial Narrow", sans-serif';
const MONO = 'Menlo, "SF Mono", Consolas, monospace';
const CARD_OUT = 7; // 地标卡退场帧数

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const pad2 = (n: number) => String(Math.floor(n)).padStart(2, '0');
const fmtDuration = (totalSeconds: number) => {
	const s = Math.max(0, Math.round(totalSeconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const sec = s % 60;
	return h > 0 ? `${pad2(h)}:${pad2(m)}:${pad2(sec)}` : `${pad2(m)}:${pad2(sec)}`;
};

// 主文字色和发光：浅色主题（卡通、地形）用深色字，不发光
const fg = (t: Theme) => t.text ?? '#fff';
const glow = (t: Theme, css: string) => (t.flat ? undefined : css);

const hrColor = (hr: number, t: Theme) => {
	if (hr >= 175) return '#ff3b5c';
	if (hr >= 160) return '#ff7a33';
	if (hr >= 145) return '#f5b82e';
	if (hr >= 125) return '#38d996';
	return fg(t);
};

const gradeColor = (g: number, t: Theme) => {
	if (g >= 6) return '#ff4d5a';
	if (g >= 3) return '#ff9436';
	if (g >= 1) return '#f5c842';
	if (g <= -3) return '#42c4ff';
	return fg(t);
};

// 纸张纹理：静态噪点，叠在画面上不随帧变化
const PAPER = `url("data:image/svg+xml;utf8,${encodeURIComponent(
	'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" seed="7"/><feColorMatrix values="0 0 0 0 0.45  0 0 0 0 0.33  0 0 0 0 0.2  0 0 0 0.55 0"/></filter><rect width="100%" height="100%" filter="url(#n)"/></svg>',
)}")`;

const glass = (t: Theme): React.CSSProperties => ({
	background: `linear-gradient(135deg, rgba(${t.glass[0]},0.62), rgba(${t.glass[1]},0.55))`,
	border: `1px solid ${alpha(t.accent, 0.28)}`,
	backdropFilter: 'blur(18px) saturate(140%)',
	WebkitBackdropFilter: 'blur(18px) saturate(140%)',
	boxShadow: t.shadow ?? '0 12px 40px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.08)',
});

const Grade: React.FC = () => {
	const {theme: t, tl} = useScene();
	const L = tl.layout;
	const c = (a: number) => `rgba(${t.bgRgb},${a})`;
	return (
		<>
			<div
				style={{
					position: 'absolute',
					inset: 0,
					background: `linear-gradient(180deg, ${c(0.97)} 0px, ${c(0.82)} ${L.topFadeEnd * 0.4}px, ${c(0.25)} ${L.topFadeEnd * 0.8}px, ${c(0)} ${L.topFadeEnd}px)`,
				}}
			/>
			<div
				style={{
					position: 'absolute',
					inset: 0,
					background: `linear-gradient(0deg, ${c(0.95)} 0px, ${c(0.75)} ${L.bottomFadeStart * 0.46}px, ${c(0)} ${L.bottomFadeStart}px)`,
				}}
			/>
			{L.leftFade ? (
				<div style={{position: 'absolute', inset: 0, background: `linear-gradient(90deg, ${c(0.9)} 0px, ${c(0.6)} 560px, ${c(0)} 980px)`}} />
			) : null}
			<div
				style={{
					position: 'absolute',
					inset: 0,
					background: `radial-gradient(ellipse 85% 60% at 50% 58%, rgba(0,0,0,0) 55%, rgba(0,0,0,${t.vignette ?? 0.55}) 100%)`,
				}}
			/>
			{t.paper ? <div style={{position: 'absolute', inset: 0, backgroundImage: PAPER, mixBlendMode: 'multiply', opacity: 0.5}} /> : null}
		</>
	);
};

const TopBar: React.FC<{state: FrameState; frame: number}> = ({state, frame}) => {
	const {theme: t, tl} = useScene();
	const {texts, show} = tl.cfg;
	const L = tl.layout;
	if (!show.title && !show.gpsBar && !show.stepper) return null;
	const width = L.contentRight - L.side * 2;
	const blink = Math.floor(state.t * 2) % 2 === 0 ? 1 : 0.35;
	const enter = spring({frame, fps: FPS, config: {damping: 200}, durationInFrames: 24});
	const tc = `${pad2(Math.floor(state.t / 60))}:${pad2(Math.floor(state.t % 60))}.${pad2((state.t % 1) * 100)}`;
	// 标题按宽度自动缩字号，长标题也不会冲出安全区
	const chars = [...(texts.title1 + texts.title2)].reduce((n, ch) => n + (/[ -ÿ]/.test(ch) ? 0.55 : 1), 0);
	const titleSize = Math.min(62, Math.floor(width / Math.max(1, chars * 1.06)));
	const ascent = tl.cfg.route.summary?.totalAscentM ?? tl.cfg.route.elevation?.ascentMeters;
	return (
		<div style={{position: 'absolute', top: L.topY, left: L.side, width, opacity: enter, display: 'flex', flexDirection: 'column', gap: 14}}>
			{show.gpsBar && !tl.cfg.advanced?.cleanData ? (
				<div style={{display: 'flex', alignItems: 'center', gap: 14, fontFamily: CN, fontSize: 19, letterSpacing: 1}}>
					<div
						style={{
							display: 'flex',
							alignItems: 'center',
							gap: 10,
							padding: '6px 14px',
							borderRadius: 6,
							background: alpha(t.accent, 0.1),
							border: `1px solid ${alpha(t.accent, 0.45)}`,
							color: t.accent,
							fontWeight: 700,
						}}
					>
						<span style={{width: 10, height: 10, borderRadius: 5, background: t.accent, opacity: blink, boxShadow: glow(t, `0 0 10px ${t.accent}`)}} />
						{texts.gpsBadge}
					</div>
					<span style={{color: `rgba(${t.ink},0.6)`}}>{texts.gpsInfo}</span>
					<span style={{marginLeft: 'auto', fontFamily: MONO, letterSpacing: 1.5, color: `rgba(${t.ink},0.75)`}}>{tc}</span>
				</div>
			) : null}
			{show.title && (texts.title1 || texts.title2) ? (
				<div
					style={{
						fontFamily: CN,
						fontSize: titleSize,
						fontWeight: 800,
						color: fg(t),
						letterSpacing: 3,
						lineHeight: 1.1,
						whiteSpace: 'nowrap',
						textShadow: glow(t, `0 0 24px ${alpha(t.accent, 0.35)}`),
					}}
				>
					{texts.title1}
					<span style={{color: t.accent}}>{texts.title2}</span>
				</div>
			) : null}
			{show.title && tl.cfg.advanced?.routeStats !== false ? (
				<div style={{fontFamily: CN, fontSize: 24, fontWeight: 600, color: fg(t), display: 'flex', gap: 20, flexWrap: 'wrap', marginTop: -5}}>
					<span>全程 {tl.ROUTE_KM.toFixed(1)} km</span>
					{ascent !== undefined ? <span>累计爬升 {Math.round(ascent)} m</span> : null}
					{tl.cfg.route.summary?.avgHr ? <span>均心率 {Math.round(tl.cfg.route.summary.avgHr)} bpm</span> : null}
					{tl.cfg.advanced?.climbColors !== false && Boolean(tl.cfg.route.elevation?.climbs.length) ? (
						<span style={{display: 'flex', alignItems: 'center', gap: 8, fontSize: 19}}>
							<span style={{width: 24, height: 5, background: '#35a7ff', borderRadius: 3}} />
							爬坡路段
						</span>
					) : null}
				</div>
			) : null}
			{show.stepper && tl.STOPS.length >= 2 ? <Stepper state={state} width={width} /> : null}
		</div>
	);
};

// 节点等距排布（相邻地标距离近时文字不叠），填充按真实里程在节点间分段插值
const Stepper: React.FC<{state: FrameState; width: number}> = ({state, width}) => {
	const {theme: t, tl} = useScene();
	const {STOPS, ROUTE_KM} = tl;
	const xs = STOPS.map((_, i) => (i / (STOPS.length - 1)) * width);
	const kms = STOPS.map((s) => s.km);
	kms[kms.length - 1] = Math.max(kms[kms.length - 1], ROUTE_KM);
	for (let i = 1; i < kms.length; i++) kms[i] = Math.max(kms[i], kms[i - 1] + 1e-6);
	const fill = interpolate(state.km, kms, xs, {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	const slot = width / Math.max(1, STOPS.length - 1);
	const dense = STOPS.length > 7;
	const labelW = Math.min(150, slot * (dense ? 1.25 : 1) - 8);
	return (
		<div style={{position: 'relative', marginTop: 2, width, height: dense ? 54 : 34, fontFamily: CN}}>
			<div style={{position: 'absolute', top: 6, left: 0, right: 0, height: 2, background: `rgba(${t.ink},0.22)`}} />
			<div style={{position: 'absolute', top: 6, left: 0, height: 2, width: fill, background: t.accent, boxShadow: glow(t, `0 0 10px ${t.accent}`)}} />
			{STOPS.map((s, i) => {
				const x = xs[i];
				const lit = i <= state.activeStop;
				const align = i === 0 ? 'left' : i === STOPS.length - 1 ? 'right' : 'center';
				return (
					<div key={`${s.name}-${i}`}>
						<div
							style={{
								position: 'absolute',
								top: 1,
								left: x - 6,
								width: 12,
								height: 12,
								borderRadius: 6,
								background: lit ? t.accent : t.stopIdle,
								border: `2px solid ${lit ? '#fff' : alpha(t.accent, 0.5)}`,
								boxSizing: 'border-box',
							}}
						/>
						<div
							style={{
								position: 'absolute',
								top: 16 + (dense && i % 2 ? 20 : 0),
								left: align === 'left' ? 0 : align === 'right' ? undefined : x - labelW / 2,
								right: align === 'right' ? 0 : undefined,
								width: labelW,
								textAlign: align,
								fontSize: dense ? 15 : 17,
								fontWeight: 600,
								whiteSpace: 'nowrap',
								overflow: 'hidden',
								textOverflow: 'ellipsis',
								color: lit ? fg(t) : `rgba(${t.ink},0.5)`,
							}}
						>
							{s.name}
						</div>
					</div>
				);
			})}
		</div>
	);
};

const LandmarkCard: React.FC<{state: FrameState; frame: number}> = ({state, frame}) => {
	const {theme: t, tl} = useScene();
	const {STOPS, layout: L} = tl;
	if (!tl.cfg.show.cards || (tl.cfg.show.summary && state.summary >= 1)) return null;
	return (
		<>
			{STOPS.map((s, i) => {
				const popStart = i === 0 ? s.reachFrame : s.reachFrame + CARD_OUT;
				if (frame < popStart) return null;
				const next = STOPS[i + 1];
				const pop = spring({frame: frame - popStart, fps: FPS, config: {damping: 12, stiffness: 170, mass: 0.7}});
				const limit = tl.cfg.advanced?.cardSeconds ?? 0;
				const timed = limit > 0 ? clamp01((frame - popStart - limit * FPS) / CARD_OUT) : 0;
				const out = Math.max(timed, next ? clamp01((frame - next.reachFrame) / CARD_OUT) : tl.cfg.show.summary ? state.summary : 0);
				if (out >= 1) return null;
				const isEnd = i === STOPS.length - 1;
				const label = i === 0 ? '起点' : isEnd ? '终点' : '途经打卡';
				return (
					<div
						key={`${s.name}-${i}`}
						style={{
							...glass(t),
							position: 'absolute',
							top: L.cardY + (tl.cfg.show.title && tl.cfg.advanced?.routeStats !== false ? 48 : 0),
							left: L.side,
							minWidth: 500,
							maxWidth: L.contentRight - L.side - 20,
							padding: '20px 30px 20px 32px',
							borderRadius: 18,
							opacity: Math.min(1, pop * 1.4) * (1 - out),
							transform: `translateY(${(1 - pop) * 28 - out * 18}px) scale(${0.86 + 0.14 * pop})`,
							transformOrigin: 'left top',
							overflow: 'hidden',
						}}
					>
						<div style={{position: 'absolute', left: 0, top: 0, bottom: 0, width: 5, background: t.accent, boxShadow: glow(t, `0 0 16px ${t.accent}`)}} />
						<div style={{display: 'flex', justifyContent: 'space-between', fontFamily: CN, fontSize: 18, fontWeight: 700, letterSpacing: 1.5, color: t.accent}}>
							<span>{label}</span>
							<span style={{fontFamily: MONO, color: `rgba(${t.ink},0.6)`}}>
								{pad2(i + 1)}/{pad2(STOPS.length)}
							</span>
						</div>
						<div
							style={{
								marginTop: 8,
								fontFamily: CN,
								fontSize: 50,
								fontWeight: 800,
								lineHeight: 1.15,
								color: fg(t),
								letterSpacing: 2,
								whiteSpace: 'nowrap',
								overflow: 'hidden',
								textOverflow: 'ellipsis',
							}}
						>
							{s.name}
						</div>
						{s.en ? <div style={{marginTop: 2, fontFamily: NUM, fontSize: 21, color: `rgba(${t.ink},0.65)`, letterSpacing: 3}}>{s.en}</div> : null}
						<div style={{marginTop: 6, fontFamily: CN, fontSize: 17, color: `rgba(${t.ink},0.7)`}}>
							{!tl.cfg.advanced?.cleanData
								? `${s.lngLat[0] >= 0 ? '东经' : '西经'} ${Math.abs(s.lngLat[0]).toFixed(5)}° · ${s.lngLat[1] >= 0 ? '北纬' : '南纬'} ${Math.abs(s.lngLat[1]).toFixed(5)}° · `
								: null}
							{s.km.toFixed(1)} km
						</div>
					</div>
				);
			})}
		</>
	);
};

// 结尾总结卡：优先展示真实骑行统计（里程、用时、均速、爬升、均心率、均功率等）
const SummaryCard: React.FC<{frame: number}> = ({frame}) => {
	const {theme: t, tl} = useScene();
	const L = tl.layout;
	if (!tl.cfg.show.summary || frame < tl.summaryStart) return null;
	const local = frame - tl.summaryStart;
	const pop = spring({frame: local, fps: FPS, config: {damping: 14, stiffness: 160, mass: 0.8}});
	const sum = tl.cfg.route.summary;
	const hasReal = Boolean(sum || tl.cfg.route.telemetry);
	const items: {label: string; value: string; unit?: string}[] = [
		{label: '总里程', value: tl.ROUTE_KM.toFixed(1), unit: 'km'},
	];
	if (hasReal) {
		if (sum?.movingTimeS) items.push({label: '骑行用时', value: fmtDuration(sum.movingTimeS)});
		if (sum?.avgSpeedKmh) items.push({label: '平均速度', value: sum.avgSpeedKmh.toFixed(1), unit: 'km/h'});
		const ascent = sum?.totalAscentM ?? tl.cfg.route.elevation?.ascentMeters;
		if (ascent !== undefined) items.push({label: '累计爬升', value: String(Math.round(ascent)), unit: 'm'});
		if (sum?.avgHr) items.push({label: '平均/最大心率', value: `${Math.round(sum.avgHr)}/${Math.round(sum.maxHr ?? sum.avgHr)}`, unit: 'bpm'});
		if (sum?.avgPower) items.push({label: '平均功率', value: String(Math.round(sum.avgPower)), unit: 'W'});
		else if (sum?.maxGrade) items.push({label: '最大坡度', value: sum.maxGrade.toFixed(1), unit: '%'});
	} else {
		items.push({label: '途经地标', value: String(tl.STOPS.length), unit: '站'});
		if (tl.cfg.route.elevation) items.push({label: '估算爬升', value: String(tl.cfg.route.elevation.ascentMeters), unit: 'm'});
		if (!tl.cfg.advanced?.cleanData) {
			const mm = tl.tripSecondsTotal / 60;
			items.push({label: '模拟车程', value: `约 ${Math.max(1, Math.round(mm))}`, unit: '分钟'});
		}
	}
	const cols = items.length <= 3 ? items.length : 3;
	return (
		<div
			style={{
				...glass(t),
				position: 'absolute',
				top: L.cardY + (tl.cfg.show.title && tl.cfg.advanced?.routeStats !== false ? 48 : 0),
				left: L.side,
				width: L.panelW,
				boxSizing: 'border-box',
				padding: '18px 28px 20px',
				borderRadius: 18,
				opacity: Math.min(1, pop * 1.5),
				transform: `translateY(${(1 - pop) * 26}px) scale(${0.9 + 0.1 * pop})`,
				transformOrigin: 'left top',
			}}
		>
			<div style={{display: 'flex', justifyContent: 'space-between', fontFamily: CN, fontSize: 18, fontWeight: 700, letterSpacing: 1.5, color: t.accent}}>
				<span>骑行完成</span>
				<span style={{fontWeight: 500, color: `rgba(${t.ink},0.6)`}}>{sum?.device ? sum.device : sum?.startTime ? sum.startTime.slice(0, 10) : ''}</span>
			</div>
			<div style={{marginTop: 12, display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: '14px 16px'}}>
				{items.slice(0, 6).map((it, i) => {
					const k = spring({frame: local - 6 - i * 4, fps: FPS, config: {damping: 13, stiffness: 180, mass: 0.6}});
					return (
						<div key={it.label} style={{opacity: Math.min(1, k * 1.4), transform: `translateY(${(1 - k) * 16}px)`}}>
							<div style={{fontFamily: CN, fontSize: 16, color: `rgba(${t.ink},0.6)`}}>{it.label}</div>
							<div
								style={{
									fontFamily: NUM,
									fontSize: items.length > 3 ? 42 : 52,
									lineHeight: 1.08,
									color: i === 0 ? t.accent : fg(t),
									textShadow: i === 0 ? glow(t, `0 0 18px ${alpha(t.accent, 0.5)}`) : undefined,
								}}
							>
								{it.value}
								{it.unit ? <span style={{fontFamily: CN, fontSize: 17, marginLeft: 5, color: `rgba(${t.ink},0.65)`}}>{it.unit}</span> : null}
							</div>
						</div>
					);
				})}
			</div>
			{tl.cfg.texts.via ? (
				<div style={{marginTop: 10, fontFamily: CN, fontSize: 18, color: `rgba(${t.ink},0.7)`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>
					{tl.cfg.texts.via}
				</div>
			) : null}
		</div>
	);
};

const Metric: React.FC<{
	label: string;
	value: string;
	unit?: string;
	color?: string;
	accent?: boolean;
	compact?: boolean;
	align?: 'left' | 'right';
}> = ({label, value, unit, color, accent, compact, align = 'left'}) => {
	const {theme: t} = useScene();
	const valColor = color ?? (accent ? t.accent : fg(t));
	return (
		<div style={{textAlign: align}}>
			<div style={{fontFamily: CN, fontWeight: 600, fontSize: compact ? 14 : 16, letterSpacing: 1, color: `rgba(${t.ink},0.62)`}}>{label}</div>
			<div
				style={{
					marginTop: compact ? 2 : 4,
					fontFamily: NUM,
					fontSize: compact ? 34 : 40,
					lineHeight: 1.02,
					color: valColor,
					textShadow: accent || color ? glow(t, `0 0 14px ${alpha(valColor, 0.45)}`) : undefined,
					whiteSpace: 'nowrap',
				}}
			>
				{value}
				{unit ? <span style={{fontFamily: CN, fontSize: compact ? 14 : 16, marginLeft: 5, color: `rgba(${t.ink},0.62)`}}>{unit}</span> : null}
			</div>
		</div>
	);
};

// 迷你海拔剖面图：随骑行进度同步推进高亮与光标点
const MiniElevationChart: React.FC<{
	fractions: number[];
	elevations: (number | null)[];
	progress: number;
	currentEle: number | null;
	width: number;
	theme: Theme;
}> = ({fractions, elevations, progress, currentEle, width, theme: t}) => {
	const height = 46;
	const {polyPoints, areaPath, minE, maxE, curX, curY} = useMemo(() => {
		const pts: {f: number; e: number}[] = [];
		const step = Math.max(1, Math.floor(fractions.length / 160));
		for (let i = 0; i < fractions.length; i += step) {
			const e = elevations[i];
			if (typeof e === 'number' && Number.isFinite(e)) pts.push({f: fractions[i], e});
		}
		const lastIdx = fractions.length - 1;
		if (lastIdx > 0 && typeof elevations[lastIdx] === 'number' && pts.at(-1)?.f !== fractions[lastIdx]) {
			pts.push({f: fractions[lastIdx], e: elevations[lastIdx]!});
		}
		if (pts.length < 2) return {polyPoints: '', areaPath: '', minE: 0, maxE: 0, curX: 0, curY: height};
		let min = Infinity;
		let max = -Infinity;
		for (const p of pts) {
			if (p.e < min) min = p.e;
			if (p.e > max) max = p.e;
		}
		const span = Math.max(15, max - min);
		const padY = 6;
		const toX = (f: number) => f * width;
		const toY = (e: number) => height - padY - ((e - min) / span) * (height - padY * 2);
		const coords = pts.map((p) => `${toX(p.f).toFixed(1)},${toY(p.e).toFixed(1)}`);
		const path = `M 0,${height} L ${coords.join(' L ')} L ${width},${height} Z`;
		const cEle = currentEle ?? pts[0].e;
		return {
			polyPoints: coords.join(' '),
			areaPath: path,
			minE: Math.round(min),
			maxE: Math.round(max),
			curX: clamp01(progress) * width,
			curY: toY(cEle),
		};
	}, [fractions, elevations, width, progress, currentEle]);

	if (!polyPoints) return null;
	const clipId = `ele-clip-${Math.round(width)}`;
	return (
		<div style={{position: 'relative', marginTop: 10, height: height + 4}}>
			<svg width={width} height={height} style={{display: 'block', overflow: 'visible'}}>
				<defs>
					<clipPath id={clipId}>
						<rect x={0} y={0} width={curX} height={height} />
					</clipPath>
				</defs>
				{/* 未骑行底色 */}
				<path d={areaPath} fill={`rgba(${t.ink},0.08)`} />
				<polyline points={polyPoints} fill="none" stroke={`rgba(${t.ink},0.28)`} strokeWidth={1.6} />
				{/* 已骑行高亮区 */}
				<g clipPath={`url(#${clipId})`}>
					<path d={areaPath} fill={alpha(t.accent, 0.28)} />
					<polyline points={polyPoints} fill="none" stroke={t.accent} strokeWidth={2.4} />
				</g>
				{/* 当前位置光标 */}
				<line x1={curX} y1={curY} x2={curX} y2={height} stroke={alpha(t.accent, 0.55)} strokeWidth={1.2} strokeDasharray="3 2" />
				<circle cx={curX} cy={curY} r={4.5} fill={t.accent} stroke="#fff" strokeWidth={1.8} />
			</svg>
			<div
				style={{
					position: 'absolute',
					right: 0,
					top: 0,
					fontFamily: MONO,
					fontSize: 11,
					color: `rgba(${t.ink},0.45)`,
					pointerEvents: 'none',
				}}
			>
				{minE}–{maxE}m
			</div>
		</div>
	);
};

// 地图数据署名：许可要求，始终显示，不受组件开关控制
const Attribution: React.FC<{frame: number; panelHeight: number}> = ({frame, panelHeight}) => {
	const {theme: t, tl} = useScene();
	const L = tl.layout;
	const enter = spring({frame: frame - 6, fps: FPS, config: {damping: 200}, durationInFrames: 24});
	const scale = normalizeAdvanced(tl.cfg.advanced).dashboardScale;
	const bottomEdge = L.panelY + L.panelH;
	const top = tl.cfg.show.dashboard ? bottomEdge - panelHeight * scale - 28 : bottomEdge - 18;
	return (
		<div style={{position: 'absolute', top, left: L.side, fontFamily: CN, fontSize: 13, color: `rgba(${t.ink},0.42)`, opacity: Math.max(0.6, enter)}}>
			地图数据 © OpenStreetMap 贡献者 · OpenMapTiles · OpenFreeMap{t.terrain ? ' · 地形数据 © Mapzen' : ''}
			{tl.cfg.advanced?.satellite ? ` · ${tl.cfg.advanced.satelliteCredit}` : ''}
		</div>
	);
};

type MetricItem = {
	key: string;
	label: string;
	value: string;
	unit?: string;
	color?: string;
	accent?: boolean;
};

export const buildDashboardItems = (tl: Timeline, state: FrameState, t: Theme): {items: MetricItem[]; showEleProfile: boolean; showElapsed: boolean} => {
	const tel = tl.cfg.route.telemetry;
	const ft = state.telemetry;
	const ts = normalizeTelemetryShow(tl.cfg.telemetryShow);
	const clean = tl.cfg.advanced?.cleanData;

	const coordItem = (): MetricItem => ({
		key: 'coord',
		label: '经纬',
		value: `${state.head[1] >= 0 ? '北纬' : '南纬'}${Math.abs(state.head[1]).toFixed(3)}°`,
		unit: `${state.head[0] >= 0 ? '东经' : '西经'}${Math.abs(state.head[0]).toFixed(3)}°`,
	});

	// 如果没有任何遥测数据，保持与旧版兼容的基础模式，同时响应实时里程/进度/经纬度开关
	if (!tel) {
		const fallback: MetricItem[] = [];
		if (!clean) {
			fallback.push({key: 'speed', label: '速度', value: String(Math.round(state.speedKmh)), unit: 'km/h', accent: true});
		}
		if (ts.distance) {
			fallback.push({key: 'dist', label: '里程', value: state.km.toFixed(1), unit: `/${tl.ROUTE_KM.toFixed(1)} km`});
		}
		if (ts.progress) {
			fallback.push({key: 'prog', label: '进度', value: String(Math.round(state.progress * 100)), unit: '%'});
		}
		if (ts.coordinates) {
			fallback.push(coordItem());
		}
		if (fallback.length === 0) {
			fallback.push({key: 'dist', label: '里程', value: state.km.toFixed(1), unit: `/${tl.ROUTE_KM.toFixed(1)} km`});
		}
		return {items: fallback, showEleProfile: false, showElapsed: !clean};
	}

	const items: MetricItem[] = [];
	if (ts.speed && tel.speedKmh && ft.speedKmh !== null) {
		items.push({key: 'speed', label: '速度', value: ft.speedKmh.toFixed(1), unit: 'km/h', accent: true});
	}
	if (ts.heartRate && tel.hr && ft.heartRate !== null) {
		const hr = Math.round(ft.heartRate);
		items.push({key: 'hr', label: '♥ 心率', value: String(hr), unit: 'bpm', color: hrColor(hr, t)});
	}
	if (ts.grade && tel.grade && ft.gradePct !== null) {
		const g = ft.gradePct;
		const arrow = g >= 0.8 ? '↗' : g <= -0.8 ? '↘' : '';
		const sign = g > 0.05 ? '+' : '';
		items.push({key: 'grade', label: arrow ? `坡度 ${arrow}` : '坡度', value: `${sign}${g.toFixed(1)}`, unit: '%', color: gradeColor(g, t)});
	}
	if (ts.elevation && tel.elevation && ft.elevationM !== null) {
		items.push({key: 'ele', label: '海拔', value: String(Math.round(ft.elevationM)), unit: 'm'});
	}
	if (ts.power && tel.power && ft.powerW !== null) {
		items.push({key: 'power', label: '功率', value: String(Math.round(ft.powerW)), unit: 'W'});
	}
	if (ts.cadence && tel.cadence && ft.cadence !== null) {
		items.push({key: 'cadence', label: '踏频', value: String(Math.round(ft.cadence)), unit: 'rpm'});
	}
	if (ts.temperature && tel.temperature && ft.temperatureC !== null) {
		items.push({key: 'temp', label: '温度', value: String(Math.round(ft.temperatureC)), unit: '°C'});
	}
	if (ts.distance) {
		items.push({key: 'dist', label: '里程', value: state.km.toFixed(1), unit: `/${tl.ROUTE_KM.toFixed(1)} km`});
	}
	if (ts.progress) {
		items.push({key: 'prog', label: '进度', value: String(Math.round(state.progress * 100)), unit: '%'});
	}
	if (ts.coordinates) {
		items.push(coordItem());
	}

	// 兜底至少显示距离，避免空面板
	if (items.length === 0) {
		items.push({key: 'dist', label: '里程', value: state.km.toFixed(1), unit: `/${tl.ROUTE_KM.toFixed(1)} km`});
	}

	return {
		items,
		showEleProfile: Boolean(ts.elevationProfile && tel.elevation),
		showElapsed: Boolean(ts.elapsedTime && tel.elapsedS && ft.elapsedS !== null),
	};
};

const calcPanelHeight = (itemCount: number, hasProfile: boolean, baseH: number) => {
	const rows = itemCount > 4 ? 2 : 1;
	const rowH = rows === 2 ? 124 : 74;
	const profH = hasProfile ? 56 : 0;
	return Math.max(baseH, rowH + profH + 38);
};

const BottomPanel: React.FC<{state: FrameState; frame: number; panelHeight: number; items: MetricItem[]; showEleProfile: boolean; showElapsed: boolean}> = ({
	state,
	frame,
	panelHeight,
	items,
	showEleProfile,
	showElapsed,
}) => {
	const {theme: t, tl} = useScene();
	const L = tl.layout;
	if (!tl.cfg.show.dashboard) return null;
	const enter = spring({frame: frame - 6, fps: FPS, config: {damping: 200}, durationInFrames: 24});
	const scale = normalizeAdvanced(tl.cfg.advanced).dashboardScale;
	const cols = items.length <= 4 ? items.length : Math.ceil(items.length / 2);
	const compact = items.length > 4;
	const bottomEdge = L.panelY + L.panelH;
	const top = bottomEdge - panelHeight;
	const tel = tl.cfg.route.telemetry;

	return (
		<div
			style={{
				...glass(t),
				position: 'absolute',
				top,
				left: L.side,
				width: L.panelW,
				height: panelHeight,
				boxSizing: 'border-box',
				borderRadius: 18,
				padding: '16px 26px 0',
				opacity: enter,
				transform: `translateY(${(1 - enter) * 20}px) scale(${scale})`,
				transformOrigin: 'bottom left',
			}}
		>
			<div
				style={{
					display: 'grid',
					gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
					gap: compact ? '12px 14px' : '0 16px',
					alignItems: 'end',
				}}
			>
				{items.map((it, i) => (
					<Metric
						key={it.key}
						label={it.label}
						value={it.value}
						unit={it.unit}
						color={it.color}
						accent={it.accent}
						compact={compact}
						align={cols > 1 && i === cols - 1 && items.length <= 4 ? 'right' : 'left'}
					/>
				))}
			</div>
			{showEleProfile && tel?.elevation ? (
				<MiniElevationChart
					fractions={tel.fractions}
					elevations={tel.elevation}
					progress={state.progress}
					currentEle={state.telemetry.elevationM}
					width={L.panelW - 52}
					theme={t}
				/>
			) : null}
			{showElapsed ? (
				<div style={{position: 'absolute', left: 0, right: 0, top: -30, textAlign: 'right', fontFamily: CN, fontWeight: 600, fontSize: 15, color: `rgba(${t.ink},0.68)`}}>
					骑行用时 <span style={{fontFamily: MONO}}>{fmtDuration(state.tripSeconds)}</span>
				</div>
			) : null}
			<div style={{position: 'absolute', left: 26, right: 26, bottom: 14, height: 4, borderRadius: 2, background: `rgba(${t.ink},0.2)`}}>
				<div
					style={{
						width: `${state.progress * 100}%`,
						height: '100%',
						borderRadius: 2,
						background: `linear-gradient(90deg, ${t.halo}, ${t.accent})`,
						boxShadow: glow(t, `0 0 10px ${t.accent}`),
					}}
				/>
			</div>
		</div>
	);
};

const PHOTO_OUT = 10;

const sampleTelAt = (fractions: number[], arr: (number | null)[] | undefined, target: number): number | null => {
	if (!arr || arr.length !== fractions.length || arr.length === 0) return null;
	let lo = 0;
	let hi = fractions.length - 1;
	while (lo < hi) {
		const m = (lo + hi) >> 1;
		if (fractions[m] < target) lo = m + 1;
		else hi = m;
	}
	return arr[lo] ?? arr[Math.max(0, lo - 1)] ?? null;
};

// 沿途照片点位卡片：与时间轴停顿窗口严格同步，带轻缩放动效与当时海拔/心率角标
const PhotoMomentCard: React.FC<{frame: number}> = ({frame}) => {
	const {theme: t, tl} = useScene();
	const photos = tl.cfg.photos;
	const L = tl.layout;

	if (!photos || photos.length === 0 || tl.PHOTO_SCHEDULE.length === 0 || (tl.cfg.show.summary && frame >= tl.summaryStart)) {
		return null;
	}

	const slot = tl.PHOTO_SCHEDULE.find((it) => frame >= it.startFrame && frame < it.endFrame);
	if (!slot) return null;
	const photo = photos.find((p) => p.id === slot.photoId);
	if (!photo) return null;

	const local = frame - slot.startFrame;
	const dur = Math.max(1, slot.endFrame - slot.startFrame);
	const pop = spring({frame: local, fps: FPS, config: {damping: 14, stiffness: 170, mass: 0.75}});
	const out = clamp01((frame - (slot.endFrame - PHOTO_OUT)) / PHOTO_OUT);
	const kenBurns = 1 + 0.06 * clamp01(local / dur);

	const km = (photo.trackFraction * tl.ROUTE_KM).toFixed(1);
	const tel = tl.cfg.route.telemetry;
	const ele = tel ? sampleTelAt(tel.fractions, tel.elevation, photo.trackFraction) : null;
	const hr = tel ? sampleTelAt(tel.fractions, tel.hr, photo.trackFraction) : null;

	const cardW = Math.min(540, Math.round(L.panelW * 0.68));
	const top = L.cardY + (tl.cfg.show.title && tl.cfg.advanced?.routeStats !== false ? 52 : 8);

	return (
		<div
			style={{
				...glass(t),
				position: 'absolute',
				top,
				left: L.side,
				width: cardW,
				padding: 12,
				borderRadius: 20,
				opacity: Math.min(1, pop * 1.4) * (1 - out),
				transform: `translateY(${(1 - pop) * 24 - out * 16}px) scale(${0.88 + 0.12 * pop})`,
				transformOrigin: 'left top',
				boxSizing: 'border-box',
			}}
		>
			<div style={{position: 'relative', width: '100%', aspectRatio: '4 / 3', borderRadius: 13, overflow: 'hidden', background: '#000'}}>
				<img
					src={photo.src}
					alt=""
					style={{
						width: '100%',
						height: '100%',
						objectFit: 'cover',
						display: 'block',
						transform: `scale(${kenBurns})`,
					}}
				/>
				<div
					style={{
						position: 'absolute',
						top: 12,
						left: 12,
						display: 'inline-flex',
						alignItems: 'center',
						gap: 8,
						padding: '5px 12px',
						borderRadius: 999,
						background: 'rgba(10, 12, 20, 0.72)',
						backdropFilter: 'blur(8px)',
						WebkitBackdropFilter: 'blur(8px)',
						fontFamily: MONO,
						fontSize: 16,
						fontWeight: 700,
						color: '#fff',
						letterSpacing: 1,
					}}
				>
					<span style={{width: 8, height: 8, borderRadius: 4, background: t.accent, boxShadow: glow(t, `0 0 8px ${t.accent}`)}} />
					<span>{km} km</span>
					{photo.takenAt ? <span style={{opacity: 0.75}}>· {photo.takenAt}</span> : null}
				</div>
				{slot.clusterSize > 1 ? (
					<div
						style={{
							position: 'absolute',
							top: 12,
							right: 12,
							padding: '4px 10px',
							borderRadius: 999,
							background: 'rgba(10, 12, 20, 0.72)',
							fontFamily: MONO,
							fontSize: 14,
							fontWeight: 700,
							color: '#fff',
						}}
					>
						{slot.indexInCluster + 1}/{slot.clusterSize}
					</div>
				) : null}
			</div>
			<div
				style={{
					marginTop: 10,
					padding: '0 4px 2px',
					display: 'flex',
					alignItems: 'center',
					justifyContent: 'space-between',
					gap: 12,
					fontFamily: CN,
				}}
			>
				<span
					style={{
						fontSize: 22,
						fontWeight: 700,
						color: fg(t),
						overflow: 'hidden',
						textOverflow: 'ellipsis',
						whiteSpace: 'nowrap',
					}}
				>
					{photo.caption || '沿途瞬间'}
				</span>
				<span style={{display: 'inline-flex', alignItems: 'center', gap: 10, flexShrink: 0, fontFamily: MONO, fontSize: 16, color: `rgba(${t.ink},0.75)`}}>
					{ele !== null ? <span>↗ {Math.round(ele)}m</span> : null}
					{hr !== null ? <span style={{color: hrColor(hr, t)}}>♥ {Math.round(hr)}</span> : null}
				</span>
			</div>
		</div>
	);
};

export const Hud: React.FC<{state: FrameState; frame: number}> = ({state, frame}) => {
	const {theme: t, tl} = useScene();
	const {items, showEleProfile, showElapsed} = buildDashboardItems(tl, state, t);
	const panelHeight = calcPanelHeight(items.length, showEleProfile, tl.layout.panelH);
	return (
		<>
			<Grade />
			<TopBar state={state} frame={frame} />
			<LandmarkCard state={state} frame={frame} />
			<PhotoMomentCard frame={frame} />
			<SummaryCard frame={frame} />
			<Attribution frame={frame} panelHeight={panelHeight} />
			<BottomPanel
				state={state}
				frame={frame}
				panelHeight={panelHeight}
				items={items}
				showEleProfile={showEleProfile}
				showElapsed={showElapsed}
			/>
		</>
	);
};
