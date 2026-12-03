import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {checkRoute} from '../shared/health';
import {SAMPLES} from '../samples';
import type {LngLat} from '../video/config';
import {THEMES} from '../video/themes';
import {api, type Job} from './api';
import {ActivityPanel, FieldsPanel, MusicPanel, RideSummaryBar, StylePanel, TextsPanel} from './Panels';
import {Preview} from './Preview';
import {RenderButton} from './RenderButton';
import {applyIgpsportSession, emptyWorkbenchState, sampleState, savePrefs, toVideoConfig, type WorkbenchState} from './state';

type SideTab = 'data' | 'style' | 'music' | 'camera' | 'text';
const SIDE_TABS: {id: SideTab; label: string}[] = [
	{id: 'data', label: '数据'},
	{id: 'style', label: '风格'},
	{id: 'music', label: '音乐'},
	{id: 'camera', label: '镜头'},
	{id: 'text', label: '文案'},
];

export const App: React.FC = () => {
	const params = useMemo(() => new URLSearchParams(window.location.search), []);
	const embed = params.get('embed') === '1';
	const initialSessionKey = params.get('session') || params.get('rideId') || '';

	const [s, setS] = useState<WorkbenchState>(emptyWorkbenchState);
	const [sideTab, setSideTab] = useState<SideTab>('data');
	const [loadingSession, setLoadingSession] = useState(true);
	const [sessionError, setSessionError] = useState('');
	const [pickingSave, setPickingSave] = useState(false);
	const [canceling, setCanceling] = useState(false);
	const [job, setJob] = useState<Job | null>(null);
	const [renderError, setRenderError] = useState('');

	const update = useCallback((fn: (st: WorkbenchState) => WorkbenchState) => setS((st) => fn(st)), []);

	const loadSession = useCallback(async (key?: string) => {
		setLoadingSession(true);
		setSessionError('');
		try {
			const sess = key ? await api.session(key) : await api.latestSession();
			setS((prev) => applyIgpsportSession(prev, sess));
		} catch (e) {
			if (key) setSessionError(e instanceof Error ? e.message : String(e));
		} finally {
			setLoadingSession(false);
		}
	}, []);

	useEffect(() => {
		void loadSession(initialSessionKey || undefined);
	}, [initialSessionKey, loadSession]);

	// 维持托管模式本地服务心跳，避免编辑期间触发空闲自动退出
	useEffect(() => {
		const timer = setInterval(() => {
			fetch('/api/health').catch(() => {});
		}, 60_000);
		return () => clearInterval(timer);
	}, []);

	// 允许外层 Chrome 插件通过 postMessage 通知切换到新的 sessionId
	useEffect(() => {
		const onMsg = (ev: MessageEvent) => {
			if (ev.origin !== 'https://app.igpsport.cn' && ev.origin !== window.location.origin) return;
			const data = ev.data as {type?: string; sessionId?: string} | null;
			if (data?.type === 'IGPSPORT_LOAD_SESSION' && typeof data.sessionId === 'string') {
				void loadSession(data.sessionId);
			}
		};
		window.addEventListener('message', onMsg);
		return () => window.removeEventListener('message', onMsg);
	}, [loadSession]);

	useEffect(() => savePrefs(s), [s]);

	const config = useMemo(() => toVideoConfig(s), [s]);
	const issues = useMemo(() => {
		if (!config) return [];
		return checkRoute({
			coordinates: config.route.coordinates as LngLat[],
			distanceMeters: config.route.distanceMeters,
			durationS: config.durationS,
			landmarks: config.landmarks,
		});
	}, [config]);

	const routeBroken = issues.find((i) => i.level === 'error')?.message ?? '';
	const blocked = !config || Boolean(routeBroken);
	const blockReason = !config ? '请先在 iGPSPORT 骑行详情页点击「制作骑行视频」载入本次骑行数据。' : routeBroken;

	const poll = useRef<ReturnType<typeof setInterval> | null>(null);
	// 轻量配置签名：避免把所有照片 Base64 与数万坐标点拼成几 MB 字符串驻留内存
	const sig = useMemo(() => {
		if (!config) return '';
		return JSON.stringify({
			theme: config.theme,
			aspect: config.aspect,
			durationS: config.durationS,
			dynamics: config.dynamics,
			fps: config.fps,
			routeLen: config.route.distanceMeters,
			coordCount: config.route.coordinates.length,
			rideId: config.route.summary?.rideId,
			texts: config.texts,
			show: config.show,
			telemetryShow: config.telemetryShow,
			advanced: config.advanced,
			landmarks: config.landmarks,
			photos: config.photos?.map((p) => [p.id, p.trackFraction, p.caption ?? '', p.src.length]),
			music: config.music ?? null,
		});
	}, [config]);
	const [renderedSig, setRenderedSig] = useState('');
	const [renderedMeta, setRenderedMeta] = useState<{theme: string; label: string} | null>(null);
	const outdated = job?.status === 'done' && renderedSig !== sig;

	const startRender = async () => {
		if (!config || pickingSave) return;
		setRenderError('');
		let saveToken: string | undefined;
		setPickingSave(true);
		try {
			const picked = await api.pickSavePath({
				title: config.texts.title1 + config.texts.title2,
				aspect: config.aspect,
				fps: config.fps,
				scale: config.advanced?.resolution,
			});
			if (picked.canceled) return;
			saveToken = picked.saveToken;
		} catch (e) {
			setRenderError(e instanceof Error ? e.message : String(e));
			return;
		} finally {
			setPickingSave(false);
		}
		try {
			const j = await api.render(config, saveToken);
			setRenderedSig(sig);
			setRenderedMeta({
				theme: config.theme,
				label: `${THEMES[config.theme]?.label ?? config.theme} · ${config.aspect} · ${config.texts.title1}${config.texts.title2}`,
			});
			setJob(j);
			if (poll.current) clearInterval(poll.current);
			poll.current = setInterval(async () => {
				try {
					const cur = await api.job(j.id);
					setJob(cur);
					if (cur.status === 'done' || cur.status === 'error' || cur.status === 'canceled') {
						if (poll.current) {
							clearInterval(poll.current);
							poll.current = null;
						}
						if (cur.status === 'error') setRenderError(cur.error ?? '渲染失败');
					}
				} catch {
					/* 下一轮再试 */
				}
			}, 700);
		} catch (e) {
			setRenderError(e instanceof Error ? e.message : String(e));
		}
	};

	const cancelCurrentRender = async () => {
		if (!job || (job.status !== 'bundling' && job.status !== 'rendering') || canceling) return;
		setCanceling(true);
		try {
			const updated = await api.cancelRender(job.id);
			if (poll.current) {
				clearInterval(poll.current);
				poll.current = null;
			}
			setJob(updated);
			setRenderError('');
		} catch (e) {
			setRenderError(e instanceof Error ? e.message : String(e));
		} finally {
			setCanceling(false);
		}
	};
	useEffect(() => () => void (poll.current && clearInterval(poll.current)), []);

	const rendering = job && (job.status === 'bundling' || job.status === 'rendering');
	const [flash, setFlash] = useState(false);
	useEffect(() => {
		if (job?.status !== 'done') return;
		setFlash(true);
		const t = setTimeout(() => setFlash(false), 1600);
		return () => clearTimeout(t);
	}, [job?.status, job?.id]);
	const ringPhase = rendering ? (job!.status as 'bundling' | 'rendering') : flash ? 'done' : null;
	const viewingOther = Boolean(rendering) && renderedSig !== sig;
	const renderingWhat = renderedMeta?.label ?? '';

	return (
		<div className={`app ${embed ? 'embed' : ''}`}>
			{!embed ? (
				<header className="topbar">
					<div className="brand">
						<span className="logo" aria-hidden>
							◢
						</span>
						<b>iGPSPORT 骑行视频工作台</b>
					</div>
					<div className="row">
						<button type="button" className="btn ghost small" onClick={() => void loadSession(initialSessionKey || undefined)}>
							刷新最近骑行
						</button>
						<label className="sample">
							<span className="muted small">风格调试示例</span>
							<select
								id="sample"
								value=""
								onChange={(e) => {
									if (e.target.value) setS((st) => ({...sampleState(e.target.value), fps: st.fps, theme: st.theme, aspect: st.aspect}));
								}}
							>
								<option value="">选择…</option>
								{SAMPLES.map((x) => (
									<option key={x.id} value={x.id}>
										{x.label}
									</option>
								))}
							</select>
						</label>
					</div>
				</header>
			) : null}

			{!s.route ? (
				<main className="empty-stage">
					<div className="empty-card">
						<h2>{loadingSession ? '正在读取 iGPSPORT 骑行数据…' : '等待从 iGPSPORT 载入骑行活动'}</h2>
						{sessionError ? <p className="alert error">{sessionError}</p> : null}
						{!loadingSession ? (
							<>
								<p className="muted">
									在 Chrome 加载本项目的 <code>extension/</code> 插件后，打开任意 iGPSPORT 骑行详情页（如 <code>app.igpsport.cn/sport/detail/...</code>），点击顶部「制作骑行视频」即可自动导入心率、坡度、海拔与轨迹数据。
								</p>
								<div className="row" style={{marginTop: 16, gap: 10}}>
									<button type="button" className="btn primary" onClick={() => void loadSession()}>
										重新检测最近骑行
									</button>
									<button type="button" className="btn ghost" onClick={() => setS(sampleState('chengdu'))}>
										先看内置示例
									</button>
								</div>
							</>
						) : null}
					</div>
				</main>
			) : (
				<main className="body">
					<div className="side">
						<div className="side-header">
							<RideSummaryBar s={s} issues={issues} />
							<div className="seg side-tabs" role="tablist" aria-label="编辑分页">
								{SIDE_TABS.map((tab) => (
									<button
										key={tab.id}
										type="button"
										role="tab"
										aria-selected={sideTab === tab.id}
										className={sideTab === tab.id ? 'on' : ''}
										onClick={() => setSideTab(tab.id)}
									>
										{tab.label}
									</button>
								))}
							</div>
						</div>
						<div className="side-scroll" role="tabpanel">
							{sideTab === 'data' ? <ActivityPanel s={s} update={update} /> : null}
							{sideTab === 'style' ? <StylePanel s={s} update={update} renderingTheme={rendering ? renderedMeta?.theme : undefined} /> : null}
							{sideTab === 'music' ? <MusicPanel s={s} update={update} /> : null}
							{sideTab === 'camera' ? <FieldsPanel s={s} update={update} /> : null}
							{sideTab === 'text' ? <TextsPanel s={s} update={update} /> : null}
						</div>
					</div>

					<div className="main">
						<Preview
							aspect={s.aspect}
							durationS={s.durationS}
							config={routeBroken ? null : config}
							message={routeBroken || '尚未载入骑行轨迹'}
						/>
						<footer className="dock">
							<div className="dock-info">
								{renderError ? (
									<span className="err">{renderError}</span>
								) : rendering ? (
									<span>
										{job.status === 'bundling' ? '正在打包视频组件（首次约半分钟）…' : `渲染中 ${Math.round(job.progress * 100)}%`}
										{viewingOther ? <em className="muted"> · 当前渲染：{renderingWhat}</em> : null}
									</span>
								) : job?.status === 'canceled' ? (
									<span className="muted">已取消渲染</span>
								) : job?.status === 'done' && job.output ? (
									<span className="done">
										视频已导出
										{outdated ? <em className="muted"> · 参数已改，点右侧重新渲染</em> : null}
										<button type="button" className="link" onClick={() => api.reveal(job.output!)}>
											打开文件位置
										</button>
									</span>
								) : blocked ? (
									<span className="muted">{blockReason}</span>
								) : null}
							</div>
							<div className="dock-actions">
								{rendering ? (
									<button type="button" className="btn ghost" disabled={canceling} onClick={cancelCurrentRender}>
										{canceling ? '取消中…' : '取消渲染'}
									</button>
								) : null}
								<RenderButton
									disabled={blocked || Boolean(rendering) || pickingSave}
									phase={ringPhase}
									progress={job?.progress ?? 0}
									label={
										pickingSave
											? '选择位置…'
											: rendering
												? job.status === 'bundling'
													? '准备中…'
													: `渲染中 ${Math.round(job.progress * 100)}%`
												: outdated
													? '重新渲染'
													: '渲染视频'
									}
									onClick={startRender}
								/>
							</div>
						</footer>
					</div>
				</main>
			)}
		</div>
	);
};
