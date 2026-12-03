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
	status: 'bundling' | 'rendering' | 'done' | 'error';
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
	render: (config: VideoConfig) => call<Job>('/api/render', {method: 'POST', body: JSON.stringify({config})}),
	job: (id: string) => call<Job>(`/api/render/${id}`),
	reveal: (path: string) => call<{ok: true}>('/api/reveal', {method: 'POST', body: JSON.stringify({path})}),
	convertPhoto: (base64: string, maxEdge = 1080) =>
		call<{dataUrl: string}>('/api/photo/convert', {method: 'POST', body: JSON.stringify({base64, maxEdge})}),
};
