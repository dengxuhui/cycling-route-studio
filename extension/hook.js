// 运行在页面 MAIN world：无侵入监听 iGPSPORT 活动详情接口与 OSS .fit 下载，传给 content.js
(() => {
	if (window.__CRS_IGPSPORT_HOOKED__) return;
	window.__CRS_IGPSPORT_HOOKED__ = true;

	const DETAIL_RE = /\/activity\/queryActivityDetail\/(\d+)/;
	const FIT_URL_RE = /\.fit(\?|$)/i;
	let lastFitUrl = '';
	let lastRideId = null;

	const isCandidateFitUrl = (url) => Boolean((lastFitUrl && url === lastFitUrl) || (/aliyuncs\.com\//i.test(url) && FIT_URL_RE.test(url)));

	const post = (type, payload) => {
		window.postMessage({source: 'CRS_IGPSPORT_HOOK', type, ...payload}, '*');
	};

	const isFitBuffer = (buf) => {
		if (!(buf instanceof ArrayBuffer) || buf.byteLength < 12) return false;
		const bytes = new Uint8Array(buf, 8, 4);
		return bytes[0] === 0x2e && bytes[1] === 0x46 && bytes[2] === 0x49 && bytes[3] === 0x54; // ".FIT"
	};

	const arrayBufferToBase64 = (buf) => {
		const bytes = new Uint8Array(buf);
		let bin = '';
		const chunk = 0x8000;
		for (let i = 0; i < bytes.length; i += chunk) {
			bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
		}
		return btoa(bin);
	};

	const handleDetailJson = (url, json) => {
		const m = String(url).match(DETAIL_RE);
		if (!m || !json || typeof json !== 'object' || !json.data) return;
		const rideId = Number(m[1]);
		const detail = json.data;
		lastRideId = rideId;
		if (typeof detail.fitUrl === 'string') lastFitUrl = detail.fitUrl;
		post('ACTIVITY_DETAIL', {rideId, detail});
	};

	const handleFitBuffer = (url, buf) => {
		if (!isFitBuffer(buf)) return;
		post('FIT_DATA', {
			rideId: lastRideId,
			fitUrl: String(url),
			fitBase64: arrayBufferToBase64(buf),
		});
	};

	// 1. Hook fetch
	const origFetch = window.fetch;
	window.fetch = async function (...args) {
		const res = await origFetch.apply(this, args);
		try {
			const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
			if (DETAIL_RE.test(reqUrl)) {
				res
					.clone()
					.json()
					.then((j) => handleDetailJson(reqUrl, j))
					.catch(() => {});
			} else if (isCandidateFitUrl(reqUrl)) {
				res
					.clone()
					.arrayBuffer()
					.then((buf) => handleFitBuffer(reqUrl, buf))
					.catch(() => {});
			}
		} catch {
			/* ignore */
		}
		return res;
	};

	// 2. Hook XMLHttpRequest (axios 等库默认走 XHR)
	const origOpen = XMLHttpRequest.prototype.open;
	const origSend = XMLHttpRequest.prototype.send;
	XMLHttpRequest.prototype.open = function (method, url, ...rest) {
		this.__crsUrl = typeof url === 'string' ? url : String(url);
		return origOpen.call(this, method, url, ...rest);
	};
	XMLHttpRequest.prototype.send = function (...args) {
		this.addEventListener('load', function () {
			try {
				const url = this.__crsUrl || this.responseURL || '';
				if (DETAIL_RE.test(url)) {
					const data =
						this.responseType === 'json'
							? this.response
							: typeof this.responseText === 'string'
								? JSON.parse(this.responseText)
								: null;
					handleDetailJson(url, data);
				} else if (isCandidateFitUrl(url)) {
					if (this.response instanceof ArrayBuffer) {
						handleFitBuffer(url, this.response);
					} else if (this.response instanceof Blob) {
						this.response
							.arrayBuffer()
							.then((buf) => handleFitBuffer(url, buf))
							.catch(() => {});
					}
				}
			} catch {
				/* ignore */
			}
		});
		return origSend.apply(this, args);
	};
})();
