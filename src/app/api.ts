import type {ActivitySummary, ElevationProfile, LngLat, TelemetrySeries, VideoConfig} from '../video/config';

export type RouteResult = {
	coordinates: LngLat[];
	distanceMeters: number;
	source: string;
	roads: string[];
	elevation?: ElevationProfile;
	telemetry?: TelemetrySeries;
	summary?: ActivitySummary;
};

export type IgpsportSession = {
	id: string;
	rideId?: number;
	title: string;
	createdAt: number;
	route: RouteResult;
};

export type Job = {
	id: string;
	status: 'bundling' | 'rendering' | 'done' | 'error' | 'canceled';
	progress: number;
	output?: string;
	error?: string;
};

const call = async <T,>(url: string, init?: RequestInit): Promise<T> => {
	const res = await fetch(url, {headers: {'Content-Type': 'application/json'}, ...init});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(data.error ?? `请求失败（${res.status}）`);
	return data as T;
};

export const api = {
	config: () => call<{outputDir: string}>('/api/config'),
	session: (id: string) => call<IgpsportSession>(`/api/igpsport/session/${encodeURIComponent(id)}`),
	latestSession: () => call<IgpsportSession>('/api/igpsport/latest'),
	pickSavePath: (params: {title: string; aspect: VideoConfig['aspect']; fps?: VideoConfig['fps']; scale?: number}) =>
		call<{canceled: true} | {canceled: false; saveToken: string}>('/api/pick-save-path', {
			method: 'POST',
			body: JSON.stringify(params),
		}),
	render: (config: VideoConfig, saveToken?: string) =>
		call<Job>('/api/render', {method: 'POST', body: JSON.stringify(saveToken ? {config, saveToken} : {config})}),
	job: (id: string) => call<Job>(`/api/render/${encodeURIComponent(id)}`),
	cancelRender: (id: string) => call<Job>(`/api/render/${encodeURIComponent(id)}/cancel`, {method: 'POST'}),
	reveal: (path: string) => call<{ok: true}>('/api/reveal', {method: 'POST', body: JSON.stringify({path})}),
	convertPhoto: (base64: string, maxEdge = 1080) =>
		call<{dataUrl: string}>('/api/photo/convert', {method: 'POST', body: JSON.stringify({base64, maxEdge})}),
	uploadAudio: async (file: File) => {
		const res = await fetch('/api/audio/upload', {
			method: 'POST',
			headers: {
				'Content-Type': file.type || 'application/octet-stream',
				'X-File-Name': encodeURIComponent(file.name),
			},
			body: file,
		});
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(data.error ?? `音频上传失败（${res.status}）`);
		return data as {id: string; name: string; contentType: string; sizeBytes: number};
	},
};
