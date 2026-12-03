// Service Worker：代理扩展与本地 127.0.0.1:5317 渲染服务通信，并通过 Native Messaging 按需自动拉起本地服务
const STUDIO_ORIGIN = 'http://127.0.0.1:5317';
const NATIVE_HOST_NAME = 'com.igpsport.cycling_route_studio';

let nativePort = null;
let reqSeq = 1;
const pendingNative = new Map();

const isNativeMissingError = (msg) =>
	/native messaging host not found|forbidden|not installed/i.test(String(msg || ''));

const failAllPending = (error, nativeMissing = false) => {
	for (const [id, entry] of pendingNative.entries()) {
		clearTimeout(entry.timer);
		entry.resolve({ok: false, error, nativeMissing});
		pendingNative.delete(id);
	}
};

const getNativePort = () => {
	if (nativePort) return nativePort;
	const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
	port.onMessage.addListener((msg) => {
		const id = msg?.id;
		if (id && pendingNative.has(id)) {
			const entry = pendingNative.get(id);
			clearTimeout(entry.timer);
			pendingNative.delete(id);
			entry.resolve(msg);
		}
	});
	port.onDisconnect.addListener(() => {
		const rawErr = chrome.runtime.lastError?.message || '与本地启动宿主断开连接';
		nativePort = null;
		failAllPending(rawErr, isNativeMissingError(rawErr));
	});
	nativePort = port;
	return port;
};

const callNativeHost = (action, timeoutMs = 28_000) =>
	new Promise((resolve) => {
		let port;
		try {
			port = getNativePort();
		} catch (e) {
			const err = e instanceof Error ? e.message : String(e);
			resolve({ok: false, error: err, nativeMissing: isNativeMissingError(err)});
			return;
		}
		const id = reqSeq++;
		const timer = setTimeout(() => {
			pendingNative.delete(id);
			resolve({ok: false, error: '等待本地启动宿主响应超时'});
		}, timeoutMs);
		pendingNative.set(id, {resolve, timer});
		try {
			port.postMessage({id, action});
		} catch (e) {
			clearTimeout(timer);
			pendingNative.delete(id);
			const err = e instanceof Error ? e.message : String(e);
			resolve({ok: false, error: err, nativeMissing: isNativeMissingError(err)});
		}
	});

const checkServerHealth = async () => {
	try {
		const r = await fetch(`${STUDIO_ORIGIN}/api/health`);
		if (!r.ok) return null;
		const data = await r.json().catch(() => null);
		return data?.ok ? data : null;
	} catch {
		return null;
	}
};

const ensureServer = async () => {
	const existing = await checkServerHealth();
	if (existing) return {ok: true, data: existing, status: 'already_running'};
	return callNativeHost('ENSURE_SERVER');
};

const postImportActivity = async (payload) => {
	const r = await fetch(`${STUDIO_ORIGIN}/api/igpsport/import`, {
		method: 'POST',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify(payload || {}),
	});
	const data = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(data.error || `导入失败 (HTTP ${r.status})`);
	return data;
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
	if (!msg || typeof msg !== 'object') return false;

	if (msg.type === 'CHECK_SERVER') {
		checkServerHealth().then((data) => {
			if (data) sendResponse({ok: true, data});
			else sendResponse({ok: false, error: '本地服务未启动'});
		});
		return true;
	}

	if (msg.type === 'ENSURE_SERVER') {
		ensureServer().then((res) => sendResponse(res));
		return true;
	}

	if (msg.type === 'IMPORT_ACTIVITY') {
		(async () => {
			try {
				const data = await postImportActivity(msg.payload);
				return {ok: true, data};
			} catch (firstErr) {
				// 若本地服务未运行，自动通过 Native Messaging 拉起后重试一次
				const isNetworkErr =
					firstErr instanceof TypeError || /failed to fetch|networkerror/i.test(String(firstErr?.message || firstErr));
				if (!isNetworkErr) {
					return {ok: false, error: firstErr?.message || '导入骑行数据失败'};
				}
				const started = await ensureServer();
				if (!started.ok) {
					return {
						ok: false,
						error: started.error || '无法启动本地渲染服务',
						nativeMissing: Boolean(started.nativeMissing),
					};
				}
				try {
					const data = await postImportActivity(msg.payload);
					return {ok: true, data};
				} catch (retryErr) {
					return {ok: false, error: retryErr?.message || '导入骑行数据失败'};
				}
			}
		})().then((res) => sendResponse(res));
		return true;
	}

	return false;
});
