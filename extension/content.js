// 注入 iGPSPORT 骑行详情页：在顶部工具栏添加「制作骑行视频」切换按钮，原地展开嵌入式视频工作台
(() => {
	const STUDIO_ORIGIN = 'http://127.0.0.1:5317';
	const BTN_ID = 'crs-video-studio-btn';
	const CONTAINER_ID = 'crs-video-studio-container';

	const state = {
		active: false,
		currentRideId: null,
		// rideId -> { detail, fitUrl, fitBase64, sessionId }
		cache: new Map(),
	};

	const parseRideIdFromUrl = () => {
		const m = window.location.pathname.match(/\/sport\/detail\/(\d+)/);
		return m ? Number(m[1]) : null;
	};

	const MAX_CACHE = 3;
	const ensureEntry = (rideId) => {
		if (!state.cache.has(rideId)) {
			if (state.cache.size >= MAX_CACHE) {
				const oldestKey = state.cache.keys().next().value;
				if (oldestKey !== undefined) state.cache.delete(oldestKey);
			}
			state.cache.set(rideId, {});
		}
		return state.cache.get(rideId);
	};

	// 接收 MAIN world hook.js 捕获的活动详情与 .fit 二进制数据
	window.addEventListener('message', (ev) => {
		if (ev.source !== window || !ev.data || ev.data.source !== 'CRS_IGPSPORT_HOOK') return;
		const rideId = ev.data.rideId || parseRideIdFromUrl();
		if (!rideId) return;
		const entry = ensureEntry(rideId);
		if (ev.data.type === 'ACTIVITY_DETAIL' && ev.data.detail) {
			entry.detail = ev.data.detail;
			if (typeof ev.data.detail.fitUrl === 'string') entry.fitUrl = ev.data.detail.fitUrl;
		} else if (ev.data.type === 'FIT_DATA' && ev.data.fitBase64) {
			entry.fitBase64 = ev.data.fitBase64;
			if (typeof ev.data.fitUrl === 'string') entry.fitUrl = ev.data.fitUrl;
		}
	});

	const sendBg = (msg) =>
		new Promise((resolve) => {
			chrome.runtime.sendMessage(msg, (res) => {
				if (chrome.runtime.lastError) {
					resolve({ok: false, error: chrome.runtime.lastError.message});
				} else {
					resolve(res || {ok: false, error: '无响应'});
				}
			});
		});

	const updateButtonLabel = () => {
		const btn = document.getElementById(BTN_ID);
		if (!btn) return;
		btn.classList.toggle('crs-active', state.active);
		const span = btn.querySelector('.crs-btn-text');
		if (span) span.textContent = state.active ? '返回数据分析' : '制作骑行视频';
	};

	const showOriginalBody = (show) => {
		const body = document.querySelector('#page-sport-detail > .page-sport-detail-body');
		if (body) body.style.display = show ? '' : 'none';
	};

	const closeStudio = () => {
		state.active = false;
		const container = document.getElementById(CONTAINER_ID);
		if (container) {
			// 先将 iframe 切到 about:blank 再清空 DOM，确保触发内部 pagehide 释放 WebGL 与 60fps 预览
			const iframe = container.querySelector('iframe');
			if (iframe) iframe.src = 'about:blank';
			container.innerHTML = '';
			container.style.display = 'none';
		}
		showOriginalBody(true);
		updateButtonLabel();
	};

	const renderNotice = (container, title, desc, primaryLabel = '一键启动并重试') => {
		container.innerHTML = `
			<div class="crs-notice">
				<h3>${title}</h3>
				<p>${desc}</p>
				<div class="crs-notice-actions">
					${primaryLabel ? `<button type="button" class="crs-primary-btn" id="crs-retry-btn">${primaryLabel}</button>` : ''}
					<button type="button" class="crs-ghost-btn" id="crs-back-btn">返回数据分析</button>
				</div>
			</div>
		`;
		container.querySelector('#crs-back-btn')?.addEventListener('click', closeStudio);
		container.querySelector('#crs-retry-btn')?.addEventListener('click', () => void openStudio());
	};

	const openStudio = async () => {
		const rideId = parseRideIdFromUrl();
		const root = document.getElementById('page-sport-detail');
		if (!rideId || !root) return;

		state.active = true;
		state.currentRideId = rideId;
		showOriginalBody(false);
		updateButtonLabel();

		let container = document.getElementById(CONTAINER_ID);
		if (!container) {
			container = document.createElement('div');
			container.id = CONTAINER_ID;
			container.className = 'crs-studio-container';
			root.appendChild(container);
		}
		container.style.display = 'flex';
		container.innerHTML =
			'<div class="crs-notice"><h3>正在启动并同步骑行视频工作台…</h3><p>若本地服务未运行，插件将自动拉起并解析轨迹、心率、坡度与海拔曲线</p></div>';

		const entry = state.cache.get(rideId);
		if (!entry || (!entry.fitBase64 && !entry.fitUrl)) {
			renderNotice(
				container,
				'尚未捕获到本次骑行的 FIT 数据',
				'如果你刚刚安装或启用插件，请刷新一次当前页面（Cmd+R / F5），插件会在页面加载时自动获取心率与轨迹数据，无需手动上传。',
				'重试载入',
			);
			return;
		}

		const res = await sendBg({
			type: 'IMPORT_ACTIVITY',
			payload: {
				rideId,
				title: entry.detail?.title,
				detail: entry.detail,
				fitUrl: entry.fitUrl,
				fitBase64: entry.fitBase64,
			},
		});

		if (!res.ok) {
			if (res.nativeMissing) {
				renderNotice(
					container,
					'尚未注册网页一键启动组件',
					`请先在项目目录运行一次 <code>pnpm run setup:native</code>（支持 macOS / Windows），完成注册后即可直接在此一键启动本地服务；也可以手动运行 <code>pnpm start</code> 后点击重试。`,
					'一键启动并重试',
				);
			} else {
				renderNotice(
					container,
					'无法连接本地骑行视频渲染服务',
					`错误信息：${res.error}<br><br>可点击下方「一键启动并重试」，或确认已在终端运行 <code>pnpm start</code>（<code>${STUDIO_ORIGIN}</code>）。`,
					'一键启动并重试',
				);
			}
			return;
		}

		const sessionId = res.data.sessionId;
		entry.sessionId = sessionId;
		const iframeUrl = `${STUDIO_ORIGIN}/?embed=1&session=${encodeURIComponent(sessionId)}`;
		const fullUrl = `${STUDIO_ORIGIN}/?session=${encodeURIComponent(sessionId)}`;

		container.innerHTML = `
			<div class="crs-studio-bar">
				<span class="crs-studio-badge">骑行动态视频工作台</span>
				<span class="crs-studio-meta">已自动同步本次活动轨迹与实时传感器数据</span>
				<div class="crs-studio-bar-actions">
					<a class="crs-ghost-btn" href="${fullUrl}" target="_blank" rel="noopener">新标签页全屏打开 ↗</a>
					<button type="button" class="crs-ghost-btn" id="crs-close-bar-btn">返回数据分析</button>
				</div>
			</div>
			<iframe class="crs-studio-iframe" src="${iframeUrl}" allow="clipboard-write"></iframe>
		`;
		container.querySelector('#crs-close-bar-btn')?.addEventListener('click', closeStudio);
	};

	const injectButton = () => {
		const rideId = parseRideIdFromUrl();
		if (!rideId) {
			if (state.active) closeStudio();
			return;
		}
		if (state.currentRideId && state.currentRideId !== rideId && state.active) {
			closeStudio();
		}

		const bar = document.querySelector('#page-sport-detail .page-sport-detail-header .right .bar');
		if (!bar || document.getElementById(BTN_ID)) return;

		const btn = document.createElement('button');
		btn.id = BTN_ID;
		btn.type = 'button';
		btn.className = 'ant-btn ant-btn-text crs-video-btn';
		btn.innerHTML = `
			<svg class="crs-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<rect x="2" y="5" width="15" height="14" rx="2"></rect>
				<polygon points="17 9 22 6 22 18 17 15 17 9"></polygon>
			</svg>
			<span class="crs-btn-text">制作骑行视频</span>
		`;
		btn.addEventListener('click', () => {
			if (state.active) closeStudio();
			else void openStudio();
		});

		const anchor = bar.querySelector('.transform-sport-record-btn') || bar.querySelector('.download');
		if (anchor) bar.insertBefore(btn, anchor);
		else bar.appendChild(btn);
	};

	// 监听 SPA 渲染与路由切换
	const observer = new MutationObserver(() => injectButton());
	observer.observe(document.documentElement, {childList: true, subtree: true});
	window.addEventListener('popstate', () => setTimeout(injectButton, 100));
	injectButton();
})();
