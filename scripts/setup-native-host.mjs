// 跨平台 Chrome Native Messaging Host 安装/卸载脚本（支持 macOS / Windows / Linux）
// 用法：
//   pnpm run setup:native                 # 自动扫描 Chrome 中已加载的本插件 ID 并完成注册
//   pnpm run setup:native -- --ext-id ID  # 手动指定 Chrome 扩展 ID
//   pnpm run uninstall:native             # 卸载本地注册与启动脚本
import {execFileSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HOST_NAME = 'com.igpsport.cycling_route_studio';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, 'extension');
const NATIVE_DIR = path.join(ROOT, 'native-host');
const HOST_SCRIPT = path.join(NATIVE_DIR, 'host.mjs');

const args = process.argv.slice(2);
const uninstall = args.includes('--uninstall');

const parseManualExtIds = () => {
	const ids = new Set();
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === '--ext-id' && args[i + 1]) {
			for (const part of args[i + 1].split(',')) {
				if (part.trim()) ids.add(part.trim().toLowerCase());
			}
			i++;
		} else if (a.startsWith('--ext-id=')) {
			for (const part of a.slice('--ext-id='.length).split(',')) {
				if (part.trim()) ids.add(part.trim().toLowerCase());
			}
		}
	}
	return [...ids];
};

const normalizePath = (p) => {
	try {
		const resolved = existsSync(p) ? realpathSync(p) : path.resolve(p);
		return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
	} catch {
		const resolved = path.resolve(p);
		return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
	}
};

const getBrowserRoots = () => {
	const home = os.homedir();
	if (process.platform === 'darwin') {
		const appSupport = path.join(home, 'Library', 'Application Support');
		return [
			{name: 'Google Chrome', userData: path.join(appSupport, 'Google', 'Chrome'), alwaysCreate: true},
			{name: 'Google Chrome Beta', userData: path.join(appSupport, 'Google', 'Chrome Beta'), alwaysCreate: false},
			{name: 'Google Chrome Canary', userData: path.join(appSupport, 'Google', 'Chrome Canary'), alwaysCreate: false},
			{name: 'Microsoft Edge', userData: path.join(appSupport, 'Microsoft Edge'), alwaysCreate: false},
			{name: 'Chromium', userData: path.join(appSupport, 'Chromium'), alwaysCreate: false},
		];
	}
	if (process.platform === 'win32') {
		const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
		return [
			{
				name: 'Google Chrome',
				userData: path.join(local, 'Google', 'Chrome', 'User Data'),
				regKey: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
				alwaysCreate: true,
			},
			{
				name: 'Microsoft Edge',
				userData: path.join(local, 'Microsoft', 'Edge', 'User Data'),
				regKey: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST_NAME}`,
				alwaysCreate: false,
			},
		];
	}
	return [
		{name: 'Google Chrome', userData: path.join(home, '.config', 'google-chrome'), alwaysCreate: true},
		{name: 'Chromium', userData: path.join(home, '.config', 'chromium'), alwaysCreate: false},
	];
};

const detectExtensionIds = () => {
	const targetExtDir = normalizePath(EXT_DIR);
	const found = new Set();

	for (const browser of getBrowserRoots()) {
		if (!existsSync(browser.userData)) continue;
		let entries = [];
		try {
			entries = readdirSync(browser.userData, {withFileTypes: true});
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			if (entry.name !== 'Default' && !entry.name.startsWith('Profile ')) continue;
			for (const prefName of ['Preferences', 'Secure Preferences']) {
				const prefPath = path.join(browser.userData, entry.name, prefName);
				if (!existsSync(prefPath)) continue;
				try {
					const data = JSON.parse(readFileSync(prefPath, 'utf8'));
					const settings = data?.extensions?.settings;
					if (!settings || typeof settings !== 'object') continue;
					for (const [extId, info] of Object.entries(settings)) {
						if (!info || typeof info !== 'object') continue;
						const extPath = typeof info.path === 'string' ? info.path : '';
						if (!extPath) continue;
						if (normalizePath(extPath) === targetExtDir && /^[a-p]{32}$/.test(extId)) {
							found.add(extId);
						}
					}
				} catch {
					/* 跳过损坏或无法解析的配置文件 */
				}
			}
		}
	}

	return [...found];
};

const runUninstall = () => {
	const removed = [];
	const localFiles = [
		path.join(NATIVE_DIR, 'run-host.sh'),
		path.join(NATIVE_DIR, 'run-host.cmd'),
		path.join(NATIVE_DIR, `${HOST_NAME}.json`),
	];
	for (const f of localFiles) {
		if (existsSync(f)) {
			rmSync(f, {force: true});
			removed.push(f);
		}
	}

	if (process.platform === 'win32') {
		for (const browser of getBrowserRoots()) {
			if (!browser.regKey) continue;
			try {
				execFileSync('reg', ['delete', browser.regKey, '/f'], {stdio: 'ignore', windowsHide: true});
				removed.push(browser.regKey);
			} catch {
				/* 注册表项不存在 */
			}
		}
	} else {
		for (const browser of getBrowserRoots()) {
			const manifestPath = path.join(browser.userData, 'NativeMessagingHosts', `${HOST_NAME}.json`);
			if (existsSync(manifestPath)) {
				rmSync(manifestPath, {force: true});
				removed.push(manifestPath);
			}
		}
	}

	if (removed.length) {
		console.log('已卸载 Native Messaging Host：');
		for (const item of removed) console.log(`  - ${item}`);
	} else {
		console.log('未发现已注册的 Native Messaging Host。');
	}
};

const runInstall = () => {
	const manualIds = parseManualExtIds();
	const detectedIds = manualIds.length ? [] : detectExtensionIds();
	const extIds = [...new Set([...manualIds, ...detectedIds])];

	if (!extIds.length) {
		console.error('未能自动检测到已加载的 Chrome 插件 ID。');
		console.error('请先完成以下两步：');
		console.error(`  1. 打开 chrome://extensions，开启右上角「开发者模式」，点击「加载已解压的扩展程序」选择：\n     ${EXT_DIR}`);
		console.error('  2. 重新运行：pnpm run setup:native');
		console.error('     或手动传入扩展 ID：pnpm run setup:native -- --ext-id <你的32位扩展ID>');
		process.exit(1);
	}

	const invalidId = extIds.find((id) => !/^[a-p]{32}$/.test(id));
	if (invalidId) {
		console.error(`无效的 Chrome 扩展 ID：${invalidId}（应为 32 位 a-p 小写字母）`);
		process.exit(1);
	}

	mkdirSync(NATIVE_DIR, {recursive: true});

	// 生成平台启动脚本，固化当前 node 可执行文件绝对路径（Chrome 不会继承终端 nvm/fnm PATH）
	let launcherPath;
	if (process.platform === 'win32') {
		launcherPath = path.join(NATIVE_DIR, 'run-host.cmd');
		const cmdContent = `@echo off\r\n"${process.execPath}" "${HOST_SCRIPT}"\r\n`;
		writeFileSync(launcherPath, cmdContent, 'utf8');
	} else {
		launcherPath = path.join(NATIVE_DIR, 'run-host.sh');
		const escapeSh = (s) => s.replace(/'/g, `'\\''`);
		const shContent = `#!/bin/sh\nexec '${escapeSh(process.execPath)}' '${escapeSh(HOST_SCRIPT)}'\n`;
		writeFileSync(launcherPath, shContent, 'utf8');
		chmodSync(launcherPath, 0o755);
	}

	const manifest = {
		name: HOST_NAME,
		description: 'iGPSPORT Cycling Route Studio local server launcher',
		path: launcherPath,
		type: 'stdio',
		allowed_origins: extIds.map((id) => `chrome-extension://${id}/`),
	};
	const manifestJson = JSON.stringify(manifest, null, 2) + '\n';

	const installedTargets = [];
	if (process.platform === 'win32') {
		const manifestPath = path.join(NATIVE_DIR, `${HOST_NAME}.json`);
		writeFileSync(manifestPath, manifestJson, 'utf8');
		for (const browser of getBrowserRoots()) {
			if (!browser.regKey) continue;
			if (!browser.alwaysCreate && !existsSync(browser.userData)) continue;
			execFileSync('reg', ['add', browser.regKey, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], {
				stdio: 'ignore',
				windowsHide: true,
			});
			installedTargets.push(`${browser.name} (${browser.regKey})`);
		}
	} else {
		for (const browser of getBrowserRoots()) {
			if (!browser.alwaysCreate && !existsSync(browser.userData)) continue;
			const hostsDir = path.join(browser.userData, 'NativeMessagingHosts');
			mkdirSync(hostsDir, {recursive: true});
			const manifestPath = path.join(hostsDir, `${HOST_NAME}.json`);
			writeFileSync(manifestPath, manifestJson, 'utf8');
			installedTargets.push(`${browser.name} (${manifestPath})`);
		}
	}

	console.log('✓ Native Messaging Host 注册完成！');
	console.log(`  Node 路径：${process.execPath}`);
	console.log(`  宿主入口：${launcherPath}`);
	console.log(`  授权扩展：${extIds.join(', ')}`);
	console.log('  注册位置：');
	for (const t of installedTargets) console.log(`    - ${t}`);
	console.log('\n现在请在 chrome://extensions 刷新本插件，之后即可在 iGPSPORT 页面自动/一键启动本地服务。');
};

if (uninstall) runUninstall();
else runInstall();
