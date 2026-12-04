// 3D 骑行者与自行车图层：用 three.js 在 MapLibre 的同一个 WebGL 上下文里绘制程序生成的 Q 版骑行模型。
// 支持随真实骑行速度匹配的逐帧踩踏（2 骨解析 IK）、前后车轮/牙盘旋转、上半身节律微摆与过弯压弯倾角。
// 位置、朝向与动画相位每帧由时间轴给出（完全确定性，预览与 Remotion 无头渲染严格一致），配色随当前主题自动匹配。
import {MercatorCoordinate, type CustomLayerInterface} from 'maplibre-gl';
import * as THREE from 'three';
import {getBikePalette, type Theme} from './themes';
import type {BikeAnimState} from './timeline';

export const BIKE_LAYER_ID = 'head-bike-3d';
// 车身按屏幕像素定，不按真实米数：镜头拉远拉近都保持清晰可读，像贴在地图上的微缩模型。
// MapLibre 的世界宽度是 512 × 2^zoom 像素，墨卡托坐标里整个世界是 1。
const BIKE_PX = 132;

const UP = new THREE.Vector3(0, 1, 0);
const BB_Y = -0.04;
const BB_Z = 0.2;
const CRANK_R = 0.092;
const THIGH_LEN = 0.275;
const SHIN_LEN = 0.265;
const HIP_BASE: [number, number, number] = [0, -0.125, 0.675];

const DEFAULT_ANIM: BikeAnimState = {
	pedalPhase: 0.65,
	wheelPhase: 0,
	pedalRate: 0,
	wheelRate: 0,
	leanDeg: 0,
};

// 2 骨平面解析 IK（YZ 平面，膝盖朝前进方向 +Y 弯曲），用于逐帧求解大腿/小腿关节位置
export const solveLegKnee = (
	hipY: number,
	hipZ: number,
	ankleY: number,
	ankleZ: number,
	thighLen = THIGH_LEN,
	shinLen = SHIN_LEN,
): [number, number] => {
	const dy = ankleY - hipY;
	const dz = ankleZ - hipZ;
	const rawDist = Math.hypot(dy, dz);
	const minDist = Math.abs(thighLen - shinLen) + 0.012;
	const maxDist = thighLen + shinLen - 0.008;
	const dist = Math.max(minDist, Math.min(maxDist, rawDist));
	const uy = rawDist > 1e-6 ? dy / rawDist : 0;
	const uz = rawDist > 1e-6 ? dz / rawDist : -1;
	const cosA = Math.max(-1, Math.min(1, (thighLen * thighLen + dist * dist - shinLen * shinLen) / (2 * thighLen * dist)));
	const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
	// u 主要指向下方 (-Z)，垂向量 (-uz, uy) 的 Y 分量 > 0，保证膝盖始终朝车头方向 (+Y) 弯曲
	const kneeY = hipY + (uy * cosA + -uz * sinA) * thighLen;
	const kneeZ = hipZ + (uz * cosA + uy * sinA) * thighLen;
	return [kneeY, kneeZ];
};

type LegRig = {
	side: -1 | 1;
	crank: THREE.Mesh;
	pedalBlock: THREE.Mesh;
	thigh: THREE.Mesh;
	knee: THREE.Mesh;
	shin: THREE.Mesh;
	shoeBridge: THREE.Mesh;
	shoe: THREE.Mesh;
};

type ArmRig = {
	side: -1 | 1;
	shoulderBall: THREE.Mesh;
	upperArm: THREE.Mesh;
	elbowBall: THREE.Mesh;
	forearm: THREE.Mesh;
};

export type BikeRig = {
	root: THREE.Group;
	leanGroup: THREE.Group;
	rearWheel: THREE.Group;
	frontWheel: THREE.Group;
	chainring: THREE.Group;
	upperBody: THREE.Group;
	pelvis: THREE.Mesh;
	legs: [LegRig, LegRig];
	arms: [ArmRig, ArmRig];
	applyAnim: (anim: BikeAnimState) => void;
	dispose: () => void;
};

export const buildBikeRig = (theme: Theme): BikeRig => {
	const p = getBikePalette(theme);
	const glow = p.emissive ?? 0;
	const isDark = !theme.flat;

	const root = new THREE.Group();
	const leanGroup = new THREE.Group();
	root.add(leanGroup);

	const geometries: THREE.BufferGeometry[] = [];
	const materials: THREE.Material[] = [];
	const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
		geometries.push(g);
		return g;
	};
	const trackMat = <T extends THREE.Material>(m: T): T => {
		materials.push(m);
		return m;
	};

	const matTire = trackMat(new THREE.MeshStandardMaterial({color: p.tire, roughness: 0.92}));
	const matRim = trackMat(
		new THREE.MeshStandardMaterial({
			color: p.rim,
			roughness: 0.38,
			metalness: 0.15,
			...(glow > 0 ? {emissive: p.rim, emissiveIntensity: glow * 0.75} : {}),
		}),
	);
	const matAccent = trackMat(
		new THREE.MeshStandardMaterial({
			color: p.stripe,
			roughness: 0.35,
			...(glow > 0 ? {emissive: p.stripe, emissiveIntensity: glow * 0.95} : {}),
		}),
	);
	const matMetal = trackMat(new THREE.MeshStandardMaterial({color: isDark ? '#54647a' : '#3b424d', roughness: 0.52, metalness: 0.25}));
	const matFrame = trackMat(
		new THREE.MeshStandardMaterial({
			color: p.frame,
			roughness: 0.42,
			...(glow > 0 ? {emissive: p.frame, emissiveIntensity: glow} : {}),
		}),
	);
	const matJersey = trackMat(new THREE.MeshStandardMaterial({color: p.jersey, roughness: 0.65}));
	const matStripe = trackMat(
		new THREE.MeshStandardMaterial({
			color: p.stripe,
			roughness: 0.45,
			...(glow > 0 ? {emissive: p.stripe, emissiveIntensity: glow * 0.9} : {}),
		}),
	);
	const matShorts = trackMat(new THREE.MeshStandardMaterial({color: p.shorts, roughness: 0.85}));
	const matHelmet = trackMat(
		new THREE.MeshStandardMaterial({
			color: p.helmet,
			roughness: 0.4,
			...(glow > 0 ? {emissive: p.helmet, emissiveIntensity: glow * 0.35} : {}),
		}),
	);
	const matHelmetStripe = trackMat(
		new THREE.MeshStandardMaterial({
			color: p.helmetStripe,
			roughness: 0.4,
			...(glow > 0 ? {emissive: p.helmetStripe, emissiveIntensity: glow * 0.85} : {}),
		}),
	);
	const matShoe = trackMat(new THREE.MeshStandardMaterial({color: p.rim, roughness: 0.55}));
	const matSkin = trackMat(new THREE.MeshStandardMaterial({color: '#f2c29b', roughness: 0.75}));
	const matFrontLight = trackMat(
		new THREE.MeshStandardMaterial({
			color: '#fff6d6',
			roughness: 0.25,
			emissive: '#ffe082',
			emissiveIntensity: isDark ? 0.9 : 0.35,
		}),
	);
	const matTailLight = trackMat(
		new THREE.MeshStandardMaterial({
			color: '#ff4242',
			roughness: 0.25,
			emissive: '#ff2442',
			emissiveIntensity: isDark ? 0.9 : 0.35,
		}),
	);
	const matShadow = trackMat(
		new THREE.MeshBasicMaterial({
			color: p.shadow,
			transparent: true,
			opacity: isDark ? 0.28 : 0.22,
			depthWrite: false,
		}),
	);

	// 复用的单位高度圆柱与球体几何，用于动态骨骼段（零每帧分配）
	const unitCyl = trackGeo(new THREE.CylinderGeometry(1, 1, 1, 10));
	const unitSphere = trackGeo(new THREE.SphereGeometry(1, 12, 10));
	const pedalBoxGeo = trackGeo(new THREE.BoxGeometry(0.036, 0.056, 0.016));

	const addStaticTube = (
		parent: THREE.Object3D,
		a: [number, number, number],
		b: [number, number, number],
		r: number,
		mat: THREE.Material,
		radialSegs = 10,
	) => {
		const va = new THREE.Vector3(...a);
		const vb = new THREE.Vector3(...b);
		const dir = vb.clone().sub(va);
		const len = dir.length();
		if (len < 1e-5) return;
		const mesh = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(r, r, len, radialSegs)), mat);
		mesh.position.copy(va).addScaledVector(dir, 0.5);
		mesh.quaternion.setFromUnitVectors(UP, dir.normalize());
		parent.add(mesh);
	};

	const addStaticSphere = (
		parent: THREE.Object3D,
		pos: [number, number, number],
		r: number,
		mat: THREE.Material,
		scale?: [number, number, number],
		rotX = 0,
	) => {
		const mesh = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(r, 14, 12)), mat);
		mesh.position.set(...pos);
		if (scale) mesh.scale.set(...scale);
		if (rotX) mesh.rotation.x = rotX;
		parent.add(mesh);
		return mesh;
	};

	// 1. 地面接触投影（留在 root 上贴地，不随过弯倾斜离地）
	const shadow = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(1, 24)), matShadow);
	shadow.position.set(0, 0, 0.008);
	shadow.scale.set(isDark ? 0.29 : 0.24, isDark ? 0.6 : 0.56, 1);
	root.add(shadow);

	// 2. 前后车轮（轮胎 + 刀圈 + 6 辐条 + 单侧亮色气门标记，确保俯视角下旋转清晰可见）
	const wheelR = 0.19;
	const tireR = 0.036;
	const axleZ = wheelR + tireR;
	const tireGeo = trackGeo(new THREE.TorusGeometry(wheelR, tireR, 12, 28));
	const rimGeo = trackGeo(new THREE.TorusGeometry(wheelR - 0.034, 0.014, 8, 24));
	const hubGeo = trackGeo(new THREE.CylinderGeometry(0.03, 0.03, 0.068, 12));
	const spokeGeo = trackGeo(new THREE.CylinderGeometry(0.0065, 0.0065, (wheelR - 0.035) * 2, 6));
	const markerGeo = trackGeo(new THREE.BoxGeometry(0.028, 0.022, 0.062));

	const buildWheel = (wy: number): THREE.Group => {
		const wheel = new THREE.Group();
		wheel.position.set(0, wy, axleZ);

		const tire = new THREE.Mesh(tireGeo, matTire);
		tire.rotation.y = Math.PI / 2;
		wheel.add(tire);

		const rim = new THREE.Mesh(rimGeo, matRim);
		rim.rotation.y = Math.PI / 2;
		wheel.add(rim);

		const hub = new THREE.Mesh(hubGeo, matMetal);
		hub.rotation.z = Math.PI / 2;
		wheel.add(hub);

		for (let k = 0; k < 3; k++) {
			const spoke = new THREE.Mesh(spokeGeo, k === 0 ? matAccent : matRim);
			spoke.rotation.x = (k * Math.PI) / 3;
			wheel.add(spoke);
		}

		// 轮圈单侧色标：低速/高速旋转时形成明快的视觉节奏，避免对称辐条看不出转动
		const marker = new THREE.Mesh(markerGeo, matAccent);
		marker.position.set(0, 0, wheelR - 0.048);
		wheel.add(marker);

		leanGroup.add(wheel);
		return wheel;
	};

	const rearWheel = buildWheel(-0.31);
	const frontWheel = buildWheel(0.31);

	// 3. 公路车菱形车架 + 前叉 + 旋转牙盘 + 坐垫 + 弯把
	const bb: [number, number, number] = [0, BB_Y, BB_Z];
	const seatTop: [number, number, number] = [0, -0.14, 0.48];
	const headBot: [number, number, number] = [0, 0.21, 0.44];
	const headTop: [number, number, number] = [0, 0.18, 0.54];
	const barCenter: [number, number, number] = [0, 0.265, 0.57];

	addStaticTube(leanGroup, bb, seatTop, 0.023, matFrame);
	addStaticTube(leanGroup, bb, headBot, 0.025, matFrame);
	addStaticTube(leanGroup, seatTop, headTop, 0.021, matFrame);
	addStaticTube(leanGroup, headBot, headTop, 0.024, matFrame);
	for (const side of [-1, 1]) {
		addStaticTube(leanGroup, [side * 0.032, -0.31, axleZ], [side * 0.02, BB_Y, BB_Z], 0.014, matFrame);
		addStaticTube(leanGroup, [side * 0.032, -0.31, axleZ], [side * 0.018, -0.14, 0.47], 0.013, matFrame);
		addStaticTube(leanGroup, [side * 0.032, 0.31, axleZ], [side * 0.02, 0.21, 0.44], 0.016, matFrame);
	}

	// 可旋转牙盘（盘片 + 爪臂）
	const chainring = new THREE.Group();
	chainring.position.set(0.032, BB_Y, BB_Z);
	const disc = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.058, 0.012, 8, 20)), matMetal);
	disc.rotation.y = Math.PI / 2;
	chainring.add(disc);
	const spiderGeo = trackGeo(new THREE.CylinderGeometry(0.008, 0.008, 0.11, 6));
	for (let k = 0; k < 2; k++) {
		const arm = new THREE.Mesh(spiderGeo, matRim);
		arm.rotation.x = (k * Math.PI) / 2;
		chainring.add(arm);
	}
	leanGroup.add(chainring);

	// 座管与坐垫
	addStaticTube(leanGroup, seatTop, [0, -0.165, 0.56], 0.015, matMetal);
	addStaticSphere(leanGroup, [0, -0.16, 0.58], 0.055, matShorts, [0.95, 1.85, 0.42]);

	// 把立与公路车弯把
	addStaticTube(leanGroup, headTop, barCenter, 0.017, matMetal);
	addStaticTube(leanGroup, [-0.175, 0.265, 0.57], [0.175, 0.265, 0.57], 0.016, matMetal);
	for (const side of [-1, 1]) {
		addStaticTube(leanGroup, [side * 0.175, 0.265, 0.57], [side * 0.175, 0.325, 0.545], 0.016, matTire);
		addStaticTube(leanGroup, [side * 0.175, 0.325, 0.545], [side * 0.175, 0.285, 0.465], 0.015, matTire);
		// 固定在刹变把上的骑行手套
		addStaticSphere(leanGroup, [side * 0.17, 0.305, 0.56], 0.028, matShorts);
	}

	// 车头灯与尾灯（帮助俯视时一眼分辨前进方向）
	addStaticSphere(leanGroup, [0, 0.295, 0.565], 0.022, matFrontLight, [1.2, 0.8, 0.9]);
	addStaticSphere(leanGroup, [0, -0.255, 0.565], 0.02, matTailLight, [1.1, 0.7, 0.8]);

	// 4. Q 版微缩骑行者：骨盆 + 可微摆上半身 + 关节双臂 + 解析 IK 双腿
	const pelvis = addStaticSphere(leanGroup, [0, -0.14, 0.65], 0.095, matShorts, [1.05, 1.05, 0.82]);

	// 上半身以髋中心 HIP_BASE 为枢轴，踩踏时随之轻微左右晃动与起伏
	const upperBody = new THREE.Group();
	upperBody.position.set(...HIP_BASE);
	leanGroup.add(upperBody);

	const rel = (pt: [number, number, number]): [number, number, number] => [
		pt[0] - HIP_BASE[0],
		pt[1] - HIP_BASE[1],
		pt[2] - HIP_BASE[2],
	];

	const shoulderCenter: [number, number, number] = [0, 0.055, 0.865];
	const torsoDir = new THREE.Vector3(...rel(shoulderCenter));
	const torsoLen = torsoDir.length();
	const torso = new THREE.Group();
	torso.position.copy(torsoDir).multiplyScalar(0.5);
	torso.quaternion.setFromUnitVectors(UP, torsoDir.clone().normalize());

	const chest = new THREE.Mesh(trackGeo(new THREE.CapsuleGeometry(0.088, torsoLen * 0.65, 8, 14)), matJersey);
	chest.scale.set(1.25, 1, 0.88);
	torso.add(chest);

	const stripe = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.092, 0.092, torsoLen * 0.22, 14)), matStripe);
	stripe.scale.set(1.24, 1, 0.9);
	stripe.position.y = 0.01;
	torso.add(stripe);
	upperBody.add(torso);

	// 头部、颈部、气动头盔与护目镜（挂在 upperBody 下随上半身同步韵律）
	addStaticTube(upperBody, rel([0, 0.065, 0.87]), rel([0, 0.12, 0.945]), 0.036, matSkin);
	addStaticSphere(upperBody, rel([0, 0.075, 0.88]), 0.046, matJersey);
	addStaticSphere(upperBody, rel([0, 0.13, 0.955]), 0.088, matSkin);
	addStaticSphere(upperBody, rel([0, 0.115, 0.99]), 0.1, matHelmet, [1.05, 1.28, 0.86], -0.18);
	addStaticSphere(upperBody, rel([0, 0.112, 1.005]), 0.095, matHelmetStripe, [0.28, 1.24, 0.84], -0.18);
	addStaticSphere(upperBody, rel([0, 0.2, 0.95]), 0.052, matShorts, [1.35, 0.45, 0.52]);

	// 动态关节双臂（肩随上半身轻摆，双手牢牢扶在刹变把上）
	const makeArm = (side: -1 | 1): ArmRig => {
		const shoulderBall = new THREE.Mesh(unitSphere, matJersey);
		shoulderBall.scale.setScalar(0.038);
		const upperArm = new THREE.Mesh(unitCyl, matJersey);
		const elbowBall = new THREE.Mesh(unitSphere, matSkin);
		elbowBall.scale.setScalar(0.029);
		const forearm = new THREE.Mesh(unitCyl, matSkin);
		leanGroup.add(shoulderBall, upperArm, elbowBall, forearm);
		return {side, shoulderBall, upperArm, elbowBall, forearm};
	};
	const arms: [ArmRig, ArmRig] = [makeArm(-1), makeArm(1)];

	// 动态关节双腿 + 曲柄 + 脚踏 + 锁鞋
	const makeLeg = (side: -1 | 1): LegRig => {
		const crank = new THREE.Mesh(unitCyl, matMetal);
		const pedalBlock = new THREE.Mesh(pedalBoxGeo, matTire);
		const thigh = new THREE.Mesh(unitCyl, matShorts);
		const knee = new THREE.Mesh(unitSphere, matSkin);
		knee.scale.setScalar(0.037);
		const shin = new THREE.Mesh(unitCyl, matSkin);
		const shoeBridge = new THREE.Mesh(unitCyl, matShoe);
		const shoe = new THREE.Mesh(unitSphere, matShoe);
		shoe.scale.set(0.034 * 0.95, 0.034 * 1.55, 0.034 * 0.68);
		leanGroup.add(crank, pedalBlock, thigh, knee, shin, shoeBridge, shoe);
		return {side, crank, pedalBlock, thigh, knee, shin, shoeBridge, shoe};
	};
	const legs: [LegRig, LegRig] = [makeLeg(-1), makeLeg(1)];

	// 预分配临时向量，每帧零堆内存分配
	const vA = new THREE.Vector3();
	const vB = new THREE.Vector3();
	const vDir = new THREE.Vector3();

	const placeSegment = (mesh: THREE.Mesh, ax: number, ay: number, az: number, bx: number, by: number, bz: number, radius: number) => {
		vA.set(ax, ay, az);
		vB.set(bx, by, bz);
		vDir.subVectors(vB, vA);
		const len = vDir.length();
		if (len < 1e-5) {
			mesh.visible = false;
			return;
		}
		mesh.visible = true;
		mesh.position.copy(vA).addScaledVector(vDir, 0.5);
		vDir.multiplyScalar(1 / len);
		mesh.quaternion.setFromUnitVectors(UP, vDir);
		mesh.scale.set(radius, len, radius);
	};

	const applyAnim = (anim: BikeAnimState) => {
		// 1. 过弯倾角（右转 leanDeg > 0，车身向 +X 侧压弯）
		leanGroup.rotation.y = (anim.leanDeg * Math.PI) / 180;

		// 2. 前后车轮与牙盘顺行转动（前进方向为 +Y，轮顶朝 +Y 移动对应 rotation.x 为负）
		rearWheel.rotation.x = -anim.wheelPhase;
		frontWheel.rotation.x = -anim.wheelPhase;
		chainring.rotation.x = -anim.pedalPhase;

		// 3. 上半身与骨盆随踩踏节律轻摆（静止/滑行时 pedalRate=0，自然回正）
		const effort = Math.min(1, Math.max(0, anim.pedalRate / 12));
		const sway = Math.sin(anim.pedalPhase) * effort;
		const bob = Math.abs(Math.sin(anim.pedalPhase)) * 0.011 * effort;

		pelvis.position.set(sway * 0.006, -0.14, 0.65 + bob * 0.45);
		upperBody.position.set(HIP_BASE[0] + sway * 0.008, HIP_BASE[1], HIP_BASE[2] + bob);
		upperBody.rotation.y = sway * 0.065; // ~±3.7° 轻微摇肩
		upperBody.rotation.x = -0.025 * effort + bob * 1.1;

		// 4. 双臂跟随肩部轻摆，手部稳稳握住刹变把
		for (const arm of arms) {
			const s = arm.side;
			const sx = s * 0.11 + sway * 0.016;
			const sy = 0.05 + s * sway * 0.006;
			const sz = 0.85 + bob - s * sway * 0.008;
			const ex = s * 0.145 + sway * 0.008;
			const ey = 0.17;
			const ez = 0.72 + bob * 0.5;
			const hx = s * 0.17;
			const hy = 0.305;
			const hz = 0.56;

			arm.shoulderBall.position.set(sx, sy, sz);
			placeSegment(arm.upperArm, sx, sy, sz, ex, ey, ez, 0.034);
			arm.elbowBall.position.set(ex, ey, ez);
			placeSegment(arm.forearm, ex, ey, ez, hx, hy, hz, 0.027);
		}

		// 5. 左右双腿 2 骨 IK 踩踏（左腿与右腿相位相差 π）
		for (const leg of legs) {
			const s = leg.side;
			const phase = s === 1 ? anim.pedalPhase : anim.pedalPhase + Math.PI;
			const sinP = Math.sin(phase);
			const cosP = Math.cos(phase);

			const pedalX = s * 0.075;
			const pedalY = BB_Y + CRANK_R * sinP;
			const pedalZ = BB_Z + CRANK_R * cosP;

			const hipX = s * 0.068 + sway * 0.004;
			const hipY = -0.135;
			const hipZ = 0.625 + bob * 0.35;

			const ankleX = pedalX;
			const ankleY = pedalY - 0.012 * cosP;
			const ankleZ = pedalZ + 0.026;

			const [kneeY, kneeZ] = solveLegKnee(hipY, hipZ, ankleY, ankleZ);
			const kneeX = s * 0.086;

			const shoeX = pedalX;
			const shoeY = pedalY + 0.045;
			const shoeZ = pedalZ + 0.01;

			placeSegment(leg.crank, s * 0.045, BB_Y, BB_Z, pedalX, pedalY, pedalZ, 0.013);
			leg.pedalBlock.position.set(pedalX, pedalY, pedalZ);
			placeSegment(leg.thigh, hipX, hipY, hipZ, kneeX, kneeY, kneeZ, 0.042);
			leg.knee.position.set(kneeX, kneeY, kneeZ);
			placeSegment(leg.shin, kneeX, kneeY, kneeZ, ankleX, ankleY, ankleZ, 0.031);
			placeSegment(leg.shoeBridge, ankleX, ankleY, ankleZ, shoeX, shoeY, shoeZ, 0.028);
			leg.shoe.position.set(shoeX, shoeY, shoeZ);
			leg.shoe.rotation.x = -0.14 * cosP;
		}
	};

	applyAnim(DEFAULT_ANIM);

	const dispose = () => {
		for (const g of geometries) g.dispose();
		for (const m of materials) m.dispose();
	};

	return {root, leanGroup, rearWheel, frontWheel, chainring, upperBody, pelvis, legs, arms, applyAnim, dispose};
};

export const loadBikeModel = (theme: Theme): Promise<BikeRig> => Promise.resolve().then(() => buildBikeRig(theme));

export type BikeLayer = CustomLayerInterface & {
	setPose: (lngLat: [number, number], heading: number, anim?: BikeAnimState) => void;
	setModel: (rig: BikeRig, theme: Theme) => void;
};

export const createBikeLayer = (initialRig: BikeRig, initialTheme: Theme): BikeLayer => {
	let renderer: THREE.WebGLRenderer;
	let map: Parameters<NonNullable<CustomLayerInterface['onAdd']>>[0];
	const scene = new THREE.Scene();
	const camera = new THREE.Camera();
	let rig = initialRig;
	let pose: {lngLat: [number, number]; heading: number; anim: BikeAnimState} | null = null;

	const hemi = new THREE.HemisphereLight(0xffffff, 0xd9c4a5, 3.0);
	const sun = new THREE.DirectionalLight(0xffffff, 2.2);
	sun.position.set(-0.6, -0.8, 1.4);
	scene.add(hemi, sun, rig.root);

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
		setPose(lngLat, heading, anim = DEFAULT_ANIM) {
			pose = {lngLat, heading, anim};
			rig.applyAnim(anim);
		},
		setModel(nextRig, theme) {
			if (nextRig !== rig) {
				scene.remove(rig.root);
				rig.dispose();
				rig = nextRig;
				scene.add(rig.root);
			}
			if (pose) rig.applyAnim(pose.anim);
			applyLighting(theme);
		},
		onAdd(m, gl) {
			map = m;
			renderer = new THREE.WebGLRenderer({canvas: m.getCanvas(), context: gl, antialias: true});
			renderer.autoClear = false;
			renderer.outputColorSpace = THREE.SRGBColorSpace;
		},
		onRemove() {
			rig.dispose();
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
