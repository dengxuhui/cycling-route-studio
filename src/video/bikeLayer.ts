// 3D 骑行者与自行车图层：用 three.js 在 MapLibre 的同一个 WebGL 上下文里绘制程序生成的 Q 版骑行模型。
// 位置和朝向每帧由时间轴给出（与轨迹、镜头同一份数据），配色根据当前主题动态匹配。
import {MercatorCoordinate, type CustomLayerInterface} from 'maplibre-gl';
import * as THREE from 'three';
import {getBikePalette, type Theme} from './themes';

export const BIKE_LAYER_ID = 'head-bike-3d';
// 车身按屏幕像素定，不按真实米数：镜头拉远拉近都保持清晰可读，像贴在地图上的微缩模型。
// MapLibre 的世界宽度是 512 × 2^zoom 像素，墨卡托坐标里整个世界是 1。
const BIKE_PX = 132;

const UP = new THREE.Vector3(0, 1, 0);

// 按主题缓存构建好的模型，归一化成：车头朝 +Y（正北）、Z 轴朝上、轮胎贴地（z = 0）、车长约 1。
const modelCache = new Map<string, Promise<THREE.Group>>();

const buildBikeModel = (theme: Theme): THREE.Group => {
	const p = getBikePalette(theme);
	const glow = p.emissive ?? 0;
	const isDark = !theme.flat;
	const group = new THREE.Group();

	const matTire = new THREE.MeshStandardMaterial({color: p.tire, roughness: 0.92});
	const matRim = new THREE.MeshStandardMaterial({
		color: p.rim,
		roughness: 0.38,
		metalness: 0.15,
		...(glow > 0 ? {emissive: p.rim, emissiveIntensity: glow * 0.75} : {}),
	});
	const matMetal = new THREE.MeshStandardMaterial({color: isDark ? '#54647a' : '#3b424d', roughness: 0.52, metalness: 0.25});
	const matFrame = new THREE.MeshStandardMaterial({
		color: p.frame,
		roughness: 0.42,
		...(glow > 0 ? {emissive: p.frame, emissiveIntensity: glow} : {}),
	});
	const matJersey = new THREE.MeshStandardMaterial({color: p.jersey, roughness: 0.65});
	const matStripe = new THREE.MeshStandardMaterial({
		color: p.stripe,
		roughness: 0.45,
		...(glow > 0 ? {emissive: p.stripe, emissiveIntensity: glow * 0.9} : {}),
	});
	const matShorts = new THREE.MeshStandardMaterial({color: p.shorts, roughness: 0.85});
	const matHelmet = new THREE.MeshStandardMaterial({
		color: p.helmet,
		roughness: 0.4,
		...(glow > 0 ? {emissive: p.helmet, emissiveIntensity: glow * 0.35} : {}),
	});
	const matHelmetStripe = new THREE.MeshStandardMaterial({
		color: p.helmetStripe,
		roughness: 0.4,
		...(glow > 0 ? {emissive: p.helmetStripe, emissiveIntensity: glow * 0.85} : {}),
	});
	const matShoe = new THREE.MeshStandardMaterial({color: p.rim, roughness: 0.55});
	const matSkin = new THREE.MeshStandardMaterial({color: '#f2c29b', roughness: 0.75});
	const matFrontLight = new THREE.MeshStandardMaterial({
		color: '#fff6d6',
		roughness: 0.25,
		emissive: '#ffe082',
		emissiveIntensity: isDark ? 0.9 : 0.35,
	});
	const matTailLight = new THREE.MeshStandardMaterial({
		color: '#ff4242',
		roughness: 0.25,
		emissive: '#ff2442',
		emissiveIntensity: isDark ? 0.9 : 0.35,
	});
	const matShadow = new THREE.MeshBasicMaterial({
		color: p.shadow,
		transparent: true,
		opacity: isDark ? 0.28 : 0.22,
		depthWrite: false,
	});

	const addTube = (a: [number, number, number], b: [number, number, number], r: number, mat: THREE.Material, radialSegs = 10) => {
		const va = new THREE.Vector3(...a);
		const vb = new THREE.Vector3(...b);
		const dir = vb.clone().sub(va);
		const len = dir.length();
		if (len < 1e-5) return;
		const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, radialSegs), mat);
		mesh.position.copy(va).addScaledVector(dir, 0.5);
		mesh.quaternion.setFromUnitVectors(UP, dir.normalize());
		group.add(mesh);
	};

	const addSphere = (pos: [number, number, number], r: number, mat: THREE.Material, scale?: [number, number, number], rotX = 0) => {
		const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 12), mat);
		mesh.position.set(...pos);
		if (scale) mesh.scale.set(...scale);
		if (rotX) mesh.rotation.x = rotX;
		group.add(mesh);
	};

	// 1. 地面接触投影（浅色主题为阴影，暗色/霓虹主题为柔和底光）
	const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 24), matShadow);
	shadow.position.set(0, 0, 0.008);
	shadow.scale.set(isDark ? 0.29 : 0.24, isDark ? 0.6 : 0.56, 1);
	group.add(shadow);

	// 2. 前后车轮（轮胎 + 刀圈 + 简洁辐条 + 花鼓）
	const wheelR = 0.19;
	const tireR = 0.036;
	const axleZ = wheelR + tireR;
	for (const wy of [-0.31, 0.31]) {
		const wheel = new THREE.Group();
		wheel.position.set(0, wy, axleZ);

		const tire = new THREE.Mesh(new THREE.TorusGeometry(wheelR, tireR, 12, 28), matTire);
		tire.rotation.y = Math.PI / 2;
		wheel.add(tire);

		const rim = new THREE.Mesh(new THREE.TorusGeometry(wheelR - 0.034, 0.014, 8, 24), matRim);
		rim.rotation.y = Math.PI / 2;
		wheel.add(rim);

		const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.068, 12), matMetal);
		hub.rotation.z = Math.PI / 2;
		wheel.add(hub);

		for (let k = 0; k < 4; k++) {
			const spoke = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, (wheelR - 0.035) * 2, 6), matRim);
			spoke.rotation.x = (k * Math.PI) / 4;
			wheel.add(spoke);
		}
		group.add(wheel);
	}

	// 3. 公路车菱形车架 + 前叉 + 牙盘 + 坐垫 + 弯把
	const bb: [number, number, number] = [0, -0.04, 0.2];
	const seatTop: [number, number, number] = [0, -0.14, 0.48];
	const headBot: [number, number, number] = [0, 0.21, 0.44];
	const headTop: [number, number, number] = [0, 0.18, 0.54];
	const barCenter: [number, number, number] = [0, 0.265, 0.57];

	addTube(bb, seatTop, 0.023, matFrame);
	addTube(bb, headBot, 0.025, matFrame);
	addTube(seatTop, headTop, 0.021, matFrame);
	addTube(headBot, headTop, 0.024, matFrame);
	for (const side of [-1, 1]) {
		addTube([side * 0.032, -0.31, axleZ], [side * 0.02, -0.04, 0.2], 0.014, matFrame);
		addTube([side * 0.032, -0.31, axleZ], [side * 0.018, -0.14, 0.47], 0.013, matFrame);
		addTube([side * 0.032, 0.31, axleZ], [side * 0.02, 0.21, 0.44], 0.016, matFrame);
	}

	// 牙盘
	const chainring = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.015, 16), matMetal);
	chainring.rotation.z = Math.PI / 2;
	chainring.position.set(0.032, -0.04, 0.2);
	group.add(chainring);

	// 座管与坐垫
	addTube(seatTop, [0, -0.165, 0.56], 0.015, matMetal);
	addSphere([0, -0.16, 0.58], 0.055, matShorts, [0.95, 1.85, 0.42]);

	// 把立与公路车弯把
	addTube(headTop, barCenter, 0.017, matMetal);
	addTube([-0.175, 0.265, 0.57], [0.175, 0.265, 0.57], 0.016, matMetal);
	for (const side of [-1, 1]) {
		addTube([side * 0.175, 0.265, 0.57], [side * 0.175, 0.325, 0.545], 0.016, matTire);
		addTube([side * 0.175, 0.325, 0.545], [side * 0.175, 0.285, 0.465], 0.015, matTire);
	}

	// 车头灯与尾灯（帮助俯视时一眼分辨前进方向）
	addSphere([0, 0.295, 0.565], 0.022, matFrontLight, [1.2, 0.8, 0.9]);
	addSphere([0, -0.255, 0.565], 0.02, matTailLight, [1.1, 0.7, 0.8]);

	// 4. Q 版微缩骑行者（配色随当前地图主题自动适配）
	addSphere([0, -0.14, 0.65], 0.095, matShorts, [1.05, 1.05, 0.82]);

	const hipCenter: [number, number, number] = [0, -0.125, 0.675];
	const shoulderCenter: [number, number, number] = [0, 0.055, 0.865];
	const torsoDir = new THREE.Vector3(...shoulderCenter).sub(new THREE.Vector3(...hipCenter));
	const torsoLen = torsoDir.length();
	const torso = new THREE.Group();
	torso.position.copy(new THREE.Vector3(...hipCenter)).addScaledVector(torsoDir, 0.5);
	torso.quaternion.setFromUnitVectors(UP, torsoDir.clone().normalize());

	const chest = new THREE.Mesh(new THREE.CapsuleGeometry(0.088, torsoLen * 0.65, 8, 14), matJersey);
	chest.scale.set(1.25, 1, 0.88);
	torso.add(chest);

	const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.092, torsoLen * 0.22, 14), matStripe);
	stripe.scale.set(1.24, 1, 0.9);
	stripe.position.y = 0.01;
	torso.add(stripe);
	group.add(torso);

	// 头部、颈部、气动头盔与护目镜
	addTube([0, 0.065, 0.87], [0, 0.12, 0.945], 0.036, matSkin);
	addSphere([0, 0.075, 0.88], 0.046, matJersey);
	addSphere([0, 0.13, 0.955], 0.088, matSkin);
	addSphere([0, 0.115, 0.99], 0.1, matHelmet, [1.05, 1.28, 0.86], -0.18);
	addSphere([0, 0.112, 1.005], 0.095, matHelmetStripe, [0.28, 1.24, 0.84], -0.18);
	addSphere([0, 0.2, 0.95], 0.052, matShorts, [1.35, 0.45, 0.52]);

	// 双臂（抓握刹变把）
	for (const side of [-1, 1]) {
		const shoulder: [number, number, number] = [side * 0.11, 0.05, 0.85];
		const elbow: [number, number, number] = [side * 0.145, 0.17, 0.72];
		const hand: [number, number, number] = [side * 0.17, 0.305, 0.56];
		addTube(shoulder, elbow, 0.034, matJersey);
		addSphere(shoulder, 0.038, matJersey);
		addTube(elbow, hand, 0.027, matSkin);
		addSphere(hand, 0.028, matShorts);
	}

	// 双腿（一高一低踩踏姿态）+ 曲柄连到中轴
	const legs: {
		side: number;
		hip: [number, number, number];
		knee: [number, number, number];
		ankle: [number, number, number];
		pedal: [number, number, number];
		shoe: [number, number, number];
	}[] = [
		{
			side: -1,
			hip: [-0.068, -0.135, 0.625],
			knee: [-0.086, 0.04, 0.475],
			ankle: [-0.075, -0.095, 0.295],
			pedal: [-0.075, -0.095, 0.275],
			shoe: [-0.075, -0.055, 0.265],
		},
		{
			side: 1,
			hip: [0.068, -0.135, 0.625],
			knee: [0.086, 0.05, 0.37],
			ankle: [0.075, 0.015, 0.155],
			pedal: [0.075, 0.015, 0.125],
			shoe: [0.075, 0.055, 0.135],
		},
	];
	for (const leg of legs) {
		addTube([leg.side * 0.045, -0.04, 0.2], leg.pedal, 0.013, matMetal);
		addTube(leg.hip, leg.knee, 0.042, matShorts);
		addSphere(leg.knee, 0.036, matSkin);
		addTube(leg.knee, leg.ankle, 0.031, matSkin);
		addTube(leg.ankle, leg.shoe, 0.029, matShoe);
		addSphere(leg.shoe, 0.034, matShoe, [0.95, 1.55, 0.68]);
	}

	return group;
};

export const loadBikeModel = (theme: Theme): Promise<THREE.Group> => {
	let cached = modelCache.get(theme.id);
	if (!cached) {
		cached = Promise.resolve().then(() => buildBikeModel(theme));
		modelCache.set(theme.id, cached);
	}
	return cached;
};

export type BikeLayer = CustomLayerInterface & {
	setPose: (lngLat: [number, number], heading: number) => void;
	setModel: (model: THREE.Group, theme: Theme) => void;
};

export const createBikeLayer = (model: THREE.Group, initialTheme: Theme): BikeLayer => {
	let renderer: THREE.WebGLRenderer;
	let map: Parameters<NonNullable<CustomLayerInterface['onAdd']>>[0];
	const scene = new THREE.Scene();
	const camera = new THREE.Camera();
	let bike = model.clone(true);
	let pose: {lngLat: [number, number]; heading: number} | null = null;

	const hemi = new THREE.HemisphereLight(0xffffff, 0xd9c4a5, 3.0);
	const sun = new THREE.DirectionalLight(0xffffff, 2.2);
	sun.position.set(-0.6, -0.8, 1.4);
	scene.add(hemi, sun, bike);

	const applyLighting = (theme: Theme) => {
		if (theme.flat) {
			hemi.color.set('#ffffff');
			hemi.groundColor.set('#d9c4a5');
			hemi.intensity = 3.0;
			sun.color.set('#ffffff');
			sun.intensity = 2.2;
		} else {
			hemi.color.set(theme.light || '#ffffff');
			hemi.groundColor.set('#223044');
			hemi.intensity = 2.7;
			sun.color.set('#ffffff');
			sun.intensity = 2.0;
		}
	};
	applyLighting(initialTheme);

	return {
		id: BIKE_LAYER_ID,
		type: 'custom',
		renderingMode: '3d', // 和楼块共用深度缓冲，楼挡住骑行者时会被遮住
		setPose(lngLat, heading) {
			pose = {lngLat, heading};
		},
		setModel(nextModel, theme) {
			scene.remove(bike);
			bike = nextModel.clone(true);
			scene.add(bike);
			applyLighting(theme);
		},
		onAdd(m, gl) {
			map = m;
			renderer = new THREE.WebGLRenderer({canvas: m.getCanvas(), context: gl, antialias: true});
			renderer.autoClear = false;
			renderer.outputColorSpace = THREE.SRGBColorSpace;
		},
		onRemove() {
			renderer?.dispose();
		},
		render(_gl, args) {
			if (!pose) return;
			// 地形风格开启 3D 海拔时，自动抬升到当前坐标的地表高度，避免被山体遮埋
			const alt = map.getTerrain() ? (map.queryTerrainElevation(pose.lngLat) ?? 0) : 0;
			const mc = MercatorCoordinate.fromLngLat(pose.lngLat, alt);
			const s = BIKE_PX / (512 * 2 ** map.getZoom());
			// 墨卡托坐标 y 朝南，所以 y 轴取反；时间轴的朝向是从正北顺时针，绕 Z 轴是逆时针，取负
			const matrix = new THREE.Matrix4()
				.makeTranslation(mc.x, mc.y, mc.z)
				.scale(new THREE.Vector3(s, -s, s))
				.multiply(new THREE.Matrix4().makeRotationZ((-pose.heading * Math.PI) / 180));
			camera.projectionMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]).multiply(matrix);
			renderer.resetState();
			renderer.render(scene, camera);
		},
	};
};
