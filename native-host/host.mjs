// Chrome Native Messaging Host（macOS / Windows / Linux 通用）
// 职责：按需直启本地 Node 渲染服务，并在 Chrome 关闭或扩展断开时自动清理子进程，杜绝野进程。
import {spawn, spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 5317;
const HEALTH_URL = `http://127.0.0.1:${PORT}/api/health`;
const TSX_CLI = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const SERVER_ENTRY = path.join(ROOT, 'server', 'index.ts');

let serverChild = null;
let startPromise = null;
let shuttingDown = false;
const recentLogs = [];

const pushLog = (chunk) => {
	const text = String(chunk || '').trim();
	if (!text) return;
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		recentLogs.push(line.trim());
		if (recentLogs.length > 30) recentLogs.shift();
	}
};

// Chrome Native Messaging 协议：4 字节小端长度头 + UTF-8 JSON
const sendMessage = (payload) => {
	const json = Buffer.from(JSON.stringify(payload), 'utf8');
	const header = Buffer.alloc(4);
	header.writeUInt32LE(json.length, 0);
	process.stdout.write(Buffer.concat([header, json]));
};

const checkHealth = async (timeoutMs = 1500) => {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), timeoutMs);
	try {
		const res = await fetch(HEALTH_URL, {signal: ctrl.signal});
		if (!res.ok) return null;
		const data = await res.json().catch(() => null);
		return data && data.ok ? data : null;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const killChildTree = (child) => {
	if (!child || child.exitCode !== null || child.killed) return;
	const pid = child.pid;
	if (!pid) return;
	try {
		if (process.platform === 'win32') {
			spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
				stdio: 'ignore',
				windowsHide: true,
			});
		} else {
			child.kill('SIGTERM');
			setTimeout(() => {
				try {
					if (child.exitCode === null) child.kill('SIGKILL');
				} catch {
					/* 已退出 */
				}
			}, 1500).unref();
		}
	} catch {
		/* 忽略已退出进程错误 */
	}
};

const ensureServer = async () => {
	const existing = await checkHealth(1200);
	if (existing) {
		return {ok: true, status: 'already_running', pid: existing.pid ?? null};
	}

	if (startPromise) return startPromise;

	startPromise = (async () => {
		if (!existsSync(TSX_CLI) || !existsSync(SERVER_ENTRY)) {
			return {
				ok: false,
				error: '未找到本地依赖（tsx 或 server/index.ts），请先在项目目录执行 pnpm install。',
			};
		}

		recentLogs.length = 0;
		const child = spawn(process.execPath, [TSX_CLI, SERVER_ENTRY], {
			cwd: ROOT,
			env: {
				...process.env,
				NO_OPEN: '1',
				CRS_MANAGED: '1',
				CRS_IDLE_TIMEOUT_MS: process.env.CRS_IDLE_TIMEOUT_MS || String(10 * 60 * 1000),
			},
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		});
		serverChild = child;

		let exitedError = null;
		child.stdout?.on('data', pushLog);
		child.stderr?.on('data', pushLog);
		child.on('error', (err) => {
			exitedError = `无法启动 Node 进程：${err.message}`;
		});
		child.on('exit', (code, signal) => {
			if (serverChild === child) serverChild = null;
			if (!shuttingDown && code !== 0) {
				const tail = recentLogs.slice(-4).join(' | ');
				exitedError = `服务提前退出 (code=${code ?? 'null'}, signal=${signal ?? 'none'})${tail ? `：${tail}` : ''}`;
			}
		});

		const deadline = Date.now() + 25_000;
		while (Date.now() < deadline) {
			if (exitedError) return {ok: false, error: exitedError};
			const healthy = await checkHealth(1000);
			if (healthy) {
				return {ok: true, status: 'started', pid: healthy.pid ?? child.pid ?? null};
			}
			await sleep(250);
		}

		killChildTree(child);
		const tail = recentLogs.slice(-4).join(' | ');
		return {
			ok: false,
			error: `启动本地服务超时（25 秒未就绪）${tail ? `：${tail}` : ''}`,
		};
	})().finally(() => {
		startPromise = null;
	});

	return startPromise;
};

const handleMessage = async (msg) => {
	const id = msg?.id ?? null;
	const action = msg?.action;
	try {
		if (action === 'PING') {
			const healthy = await checkHealth(800);
			sendMessage({
				id,
				ok: true,
				hostPid: process.pid,
				serverRunning: Boolean(healthy),
				managedByHost: Boolean(serverChild && serverChild.exitCode === null),
			});
			return;
		}
		if (action === 'ENSURE_SERVER') {
			const res = await ensureServer();
			sendMessage({id, ...res});
			return;
		}
		if (action === 'STOP_SERVER') {
			if (serverChild) {
				killChildTree(serverChild);
				serverChild = null;
			}
			sendMessage({id, ok: true});
			return;
		}
		sendMessage({id, ok: false, error: `未知指令：${String(action)}`});
	} catch (e) {
		sendMessage({id, ok: false, error: e instanceof Error ? e.message : String(e)});
	}
};

// 解析 stdin 上的 Native Messaging 帧
let buffer = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
	buffer = Buffer.concat([buffer, chunk]);
	while (buffer.length >= 4) {
		const msgLen = buffer.readUInt32LE(0);
		if (msgLen === 0 || msgLen > 10 * 1024 * 1024) {
			buffer = Buffer.alloc(0);
			break;
		}
		if (buffer.length < 4 + msgLen) break;
		const raw = buffer.subarray(4, 4 + msgLen).toString('utf8');
		buffer = buffer.subarray(4 + msgLen);
		try {
			const parsed = JSON.parse(raw);
			void handleMessage(parsed);
		} catch {
			sendMessage({ok: false, error: '无效的 JSON 消息'});
		}
	}
});

// Chrome 关闭或扩展断开连接时立即清理托管子进程，杜绝野进程
const cleanupAndExit = () => {
	if (shuttingDown) return;
	shuttingDown = true;
	if (serverChild) {
		killChildTree(serverChild);
		serverChild = null;
	}
	process.exit(0);
};

process.stdin.on('end', cleanupAndExit);
process.stdin.on('close', cleanupAndExit);
process.on('SIGINT', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);
