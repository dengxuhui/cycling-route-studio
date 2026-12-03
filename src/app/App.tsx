import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {checkRoute} from '../shared/health';
import {SAMPLES} from '../samples';
import type {LngLat, VideoConfig} from '../video/config';
import {THEMES} from '../video/themes';
import {api, type Job} from './api';
import {ActivityPanel, FieldsPanel, StylePanel, TextsPanel} from './Panels';
import {Preview} from './Preview';
import {RenderButton} from './RenderButton';
import {applyIgpsportSession, emptyWorkbenchState, sampleState, savePrefs, toVideoConfig, type WorkbenchState} from './state';

export const App: React.FC = () => {
	const params = useMemo(() => new URLSearchParams(window.location.search), []);
	const embed = params.get('embed') === '1';
	const initialSessionKey = params.get('session') || params.get('rideId') || '';

	const [s, setS] = useState<WorkbenchState>(emptyWorkbenchState);
	const [loadingSession, setLoadingSession] = useState(true);
	const [sessionError, setSessionError] = useState('');
	const [outputDir, setOutputDir] = useState('');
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
		api
			.config()
			.then((c) => setOutputDir(c.outputDir))
			.catch(() => {});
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
	const sig = useMemo(() => JSON.stringify(config), [config]);
	const [renderedSig, setRenderedSig] = useState('');
	const [renderedCfg, setRenderedCfg] = useState<VideoConfig | null>(null);
	const outdated = job?.status === 'done' && renderedSig !== sig;

	const startRender = async () => {
		if (!config) return;
		setRenderError('');
		try {
			const j = await api.render(config);
			setRenderedSig(sig);
			setRenderedCfg(config);
			setJob(j);
			poll.current = setInterval(async () => {
				try {
					const cur = await api.job(j.id);
					setJob(cur);
					if (cur.status === 'done' || cur.status === 'error') {
						if (poll.current) clearInterval(poll.current);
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
	const renderingWhat = renderedCfg ? `${THEMES[renderedCfg.theme]?.label ?? renderedCfg.theme} · ${renderedCfg.aspect} · ${renderedCfg.texts.title1}${renderedCfg.texts.title2}` : '';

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
						<ActivityPanel s={s} update={update} issues={issues} />
						<StylePanel s={s} update={update} renderingTheme={rendering ? renderedCfg?.theme : undefined} />
						<FieldsPanel s={s} update={update} />
						<TextsPanel s={s} update={update} />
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
								) : job?.status === 'done' && job.output ? (
									<span className="done">
										已保存：<code>{job.output}</code>
										{outdated ? <em className="muted"> · 参数已改，点右侧重新渲染</em> : null}
										<button type="button" className="link" onClick={() => api.reveal(job.output!)}>
											打开文件位置
										</button>
									</span>
								) : blocked ? (
									<span className="muted">{blockReason}</span>
								) : (
									<span className="muted">
										成片保存到 <code>{outputDir || '~/Desktop/路线视频'}</code>
									</span>
								)}
							</div>
							<RenderButton
								disabled={blocked || Boolean(rendering)}
								phase={ringPhase}
								progress={job?.progress ?? 0}
								label={
									rendering
										? job.status === 'bundling'
											? '准备中…'
											: `渲染中 ${Math.round(job.progress * 100)}%`
										: outdated
											? '重新渲染'
											: '渲染视频'
								}
								onClick={startRender}
							/>
						</footer>
					</div>
				</main>
			)}
		</div>
	);
};
