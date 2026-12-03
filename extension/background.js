// Service Worker：代理扩展与本地 127.0.0.1:5317 渲染服务通信，绕开 HTTPS 页面混合内容限制
const STUDIO_ORIGIN = 'http://127.0.0.1:5317';

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
	if (!msg || typeof msg !== 'object') return false;

	if (msg.type === 'CHECK_SERVER') {
		fetch(`${STUDIO_ORIGIN}/api/health`)
			.then((r) => r.json())
			.then((data) => sendResponse({ok: true, data}))
			.catch((e) => sendResponse({ok: false, error: e?.message || '本地服务未启动'}));
		return true;
	}

	if (msg.type === 'IMPORT_ACTIVITY') {
		fetch(`${STUDIO_ORIGIN}/api/igpsport/import`, {
			method: 'POST',
			headers: {'Content-Type': 'application/json'},
			body: JSON.stringify(msg.payload || {}),
		})
			.then(async (r) => {
				const data = await r.json().catch(() => ({}));
				if (!r.ok) throw new Error(data.error || `导入失败 (HTTP ${r.status})`);
				return data;
			})
			.then((data) => sendResponse({ok: true, data}))
			.catch((e) => sendResponse({ok: false, error: e?.message || '无法连接本地渲染服务'}));
		return true;
	}

	return false;
});
