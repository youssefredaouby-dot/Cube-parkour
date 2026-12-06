import * as THREE from 'three';
import { CubeKind } from './types';

function makeCanvas(size = 256): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  maxAnisotropy: number,
  repeat = 1,
  isColor = true,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = maxAnisotropy;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

/**
 * Converts a grayscale height canvas into a tangent-space normal map (linear NoColorSpace).
 */
function buildNormalMapFromHeight(
  heightCanvas: HTMLCanvasElement,
  strength: number,
  maxAnisotropy: number,
  repeat = 1,
): THREE.CanvasTexture {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const srcCtx = heightCanvas.getContext('2d')!;
  const src = srcCtx.getImageData(0, 0, w, h).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(w, h);
  const dst = outImg.data;

  const sample = (x: number, y: number) => {
    const wx = ((x % w) + w) % w;
    const wy = ((y % h) + h) % h;
    return src[(wy * w + wx) * 4] / 255;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const hL = sample(x - 1, y);
      const hR = sample(x + 1, y);
      const hU = sample(x, y - 1);
      const hD = sample(x, y + 1);

      const dx = (hL - hR) * strength;
      const dy = (hU - hD) * strength;
      const dz = 1.0;
      const len = Math.hypot(dx, dy, dz) || 1;

      const idx = (y * w + x) * 4;
      dst[idx] = Math.round(((dx / len) * 0.5 + 0.5) * 255);
      dst[idx + 1] = Math.round(((dy / len) * 0.5 + 0.5) * 255);
      dst[idx + 2] = Math.round(((dz / len) * 0.5 + 0.5) * 255);
      dst[idx + 3] = 255;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  // Normal maps MUST remain in linear space (isColor = false)
  return finalizeTexture(outCanvas, maxAnisotropy, repeat, false);
}

/**
 * Generates an equirectangular high-altitude twilight/golden-hour sky dome texture.
 */
export function createSkyTexture(horizonHex: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  const horizonColor = new THREE.Color(horizonHex);
  const zenithColor = horizonColor.clone().multiplyScalar(0.32).lerp(new THREE.Color(0x060b18), 0.5);
  const warmGlow = new THREE.Color(0xf59e0b).lerp(horizonColor, 0.55);
  const nadirColor = new THREE.Color(0x050811);

  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0.0, `#${zenithColor.getHexString()}`);
  grad.addColorStop(0.36, `#${horizonColor.clone().multiplyScalar(0.85).getHexString()}`);
  grad.addColorStop(0.49, `#${warmGlow.getHexString()}`);
  grad.addColorStop(0.54, `#${horizonColor.getHexString()}`);
  grad.addColorStop(1.0, `#${nadirColor.getHexString()}`);

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 512);

  // Subtle solar bloom at azimuth matching key light
  const sunX = 760;
  const sunY = 212;
  const sunGrad = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 190);
  sunGrad.addColorStop(0, 'rgba(255, 244, 214, 0.92)');
  sunGrad.addColorStop(0.08, 'rgba(253, 211, 142, 0.52)');
  sunGrad.addColorStop(0.35, 'rgba(245, 158, 11, 0.14)');
  sunGrad.addColorStop(1, 'rgba(245, 158, 11, 0)');
  ctx.fillStyle = sunGrad;
  ctx.fillRect(0, 0, 1024, 512);

  // Wispy high-altitude cirrus streaks
  for (let i = 0; i < 42; i++) {
    const cx = Math.random() * 1024;
    const cy = 155 + Math.random() * 105;
    const w = 90 + Math.random() * 220;
    const h = 4 + Math.random() * 10;
    const cg = ctx.createRadialGradient(cx, cy, 2, cx, cy, w * 0.5);
    cg.addColorStop(0, 'rgba(255, 228, 196, 0.08)');
    cg.addColorStop(1, 'rgba(255, 228, 196, 0)');
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.ellipse(cx, cy, w * 0.5, h, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export interface MaterialBank {
  cubeMaterials: Record<CubeKind, THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial>;
  trimMaterial: THREE.MeshStandardMaterial;
  darkSteelMaterial: THREE.MeshStandardMaterial;
  pistonMaterial: THREE.MeshStandardMaterial;
  crystalActiveMaterial: THREE.MeshStandardMaterial;
  crystalIdleMaterial: THREE.MeshStandardMaterial;
  shardMaterial: THREE.MeshPhysicalMaterial;
  goalPortalMaterial: THREE.MeshStandardMaterial;
  monolithMaterial: THREE.MeshStandardMaterial;
  floorGridTexture: THREE.CanvasTexture;
  contactShadowTexture: THREE.CanvasTexture;
  cloudTexture: THREE.CanvasTexture;
  dispose: () => void;
}

export function createMaterialBank(renderer: THREE.WebGLRenderer): MaterialBank {
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 1);
  const textures: THREE.Texture[] = [];
  const materials: THREE.Material[] = [];

  // 1. Architectural Concrete Albedo + Height -> Normal + Roughness
  const [archCanvas, archCtx] = makeCanvas(512);
  const [archHCanvas, archHCtx] = makeCanvas(512);
  const [archRCanvas, archRCtx] = makeCanvas(512);

  archCtx.fillStyle = '#2d394c';
  archCtx.fillRect(0, 0, 512, 512);
  archHCtx.fillStyle = '#c8c8c8';
  archHCtx.fillRect(0, 0, 512, 512);
  archRCtx.fillStyle = '#b4b4b4'; // Roughness ~0.70
  archRCtx.fillRect(0, 0, 512, 512);

  // Concrete aggregate & weathering grain
  for (let i = 0; i < 4200; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const sz = 1 + Math.random() * 3;
    const delta = Math.floor((Math.random() - 0.5) * 26);
    const base = 46 + delta;
    archCtx.fillStyle = `rgb(${base}, ${base + 10}, ${base + 26})`;
    archCtx.fillRect(x, y, sz, sz);

    const hVal = 195 + Math.floor((Math.random() - 0.5) * 32);
    archHCtx.fillStyle = `rgb(${hVal},${hVal},${hVal})`;
    archHCtx.fillRect(x, y, sz, sz);

    const rVal = 160 + Math.floor(Math.random() * 60);
    archRCtx.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
    archRCtx.fillRect(x, y, sz, sz);
  }

  // Cast concrete expansion joints & recessed tie-rod dimples
  archCtx.strokeStyle = '#18202f';
  archCtx.lineWidth = 8;
  archCtx.strokeRect(4, 4, 504, 504);
  archHCtx.strokeStyle = '#404040';
  archHCtx.lineWidth = 8;
  archHCtx.strokeRect(4, 4, 504, 504);

  archCtx.lineWidth = 3;
  archCtx.strokeStyle = '#3b4b63';
  archCtx.strokeRect(22, 22, 468, 468);
  archHCtx.lineWidth = 3;
  archHCtx.strokeStyle = '#888888';
  archHCtx.strokeRect(22, 22, 468, 468);

  // Subtle quadrant grooves
  archCtx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
  archCtx.lineWidth = 2;
  archCtx.beginPath();
  archCtx.moveTo(256, 22);
  archCtx.lineTo(256, 490);
  archCtx.moveTo(22, 256);
  archCtx.lineTo(490, 256);
  archCtx.stroke();

  archHCtx.strokeStyle = '#686868';
  archHCtx.lineWidth = 3;
  archHCtx.beginPath();
  archHCtx.moveTo(256, 22);
  archHCtx.lineTo(256, 490);
  archHCtx.moveTo(22, 256);
  archHCtx.lineTo(490, 256);
  archHCtx.stroke();

  // Formwork tie holes
  const tiePts = [54, 458];
  for (const tx of tiePts) {
    for (const ty of tiePts) {
      archCtx.fillStyle = '#141b29';
      archCtx.beginPath();
      archCtx.arc(tx, ty, 6, 0, Math.PI * 2);
      archCtx.fill();

      archHCtx.fillStyle = '#202020';
      archHCtx.beginPath();
      archHCtx.arc(tx, ty, 6, 0, Math.PI * 2);
      archHCtx.fill();
    }
  }

  const archTex = finalizeTexture(archCanvas, maxAniso, 1, true);
  const archNormal = buildNormalMapFromHeight(archHCanvas, 3.2, maxAniso, 1);
  const archRough = finalizeTexture(archRCanvas, maxAniso, 1, false);
  textures.push(archTex, archNormal, archRough);

  // 2. Ribbed Steel Wall-Run Grip Texture + Normal
  const [wallCanvas, wallCtx] = makeCanvas(256);
  const [wallHCanvas, wallHCtx] = makeCanvas(256);
  wallCtx.fillStyle = '#1e293b';
  wallCtx.fillRect(0, 0, 256, 256);
  wallHCtx.fillStyle = '#707070';
  wallHCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 24) {
    wallCtx.fillStyle = '#2d3b50';
    wallCtx.fillRect(0, y, 256, 13);
    wallCtx.fillStyle = '#111827';
    wallCtx.fillRect(0, y + 13, 256, 4);

    wallHCtx.fillStyle = '#e5e5e5';
    wallHCtx.fillRect(0, y, 256, 13);
    wallHCtx.fillStyle = '#262626';
    wallHCtx.fillRect(0, y + 13, 256, 4);
  }
  wallCtx.strokeStyle = '#38bdf8';
  wallCtx.lineWidth = 4;
  wallCtx.strokeRect(10, 10, 236, 236);
  const wallTex = finalizeTexture(wallCanvas, maxAniso, 1, true);
  const wallNormal = buildNormalMapFromHeight(wallHCanvas, 4.0, maxAniso, 1);
  textures.push(wallTex, wallNormal);

  // 3. Speed Chevron Texture + Normal
  const [speedCanvas, speedCtx] = makeCanvas(256);
  const [speedHCanvas, speedHCtx] = makeCanvas(256);
  speedCtx.fillStyle = '#082f49';
  speedCtx.fillRect(0, 0, 256, 256);
  speedHCtx.fillStyle = '#606060';
  speedHCtx.fillRect(0, 0, 256, 256);
  speedCtx.strokeStyle = '#22d3ee';
  speedCtx.lineWidth = 20;
  speedCtx.lineCap = 'round';
  speedCtx.lineJoin = 'round';
  speedHCtx.strokeStyle = '#ffffff';
  speedHCtx.lineWidth = 20;
  speedHCtx.lineCap = 'round';
  speedHCtx.lineJoin = 'round';
  for (let offset = -64; offset <= 256; offset += 96) {
    speedCtx.beginPath();
    speedCtx.moveTo(40, offset + 70);
    speedCtx.lineTo(128, offset + 12);
    speedCtx.lineTo(216, offset + 70);
    speedCtx.stroke();

    speedHCtx.beginPath();
    speedHCtx.moveTo(40, offset + 70);
    speedHCtx.lineTo(128, offset + 12);
    speedHCtx.lineTo(216, offset + 70);
    speedHCtx.stroke();
  }
  const speedTex = finalizeTexture(speedCanvas, maxAniso, 1, true);
  const speedNormal = buildNormalMapFromHeight(speedHCanvas, 2.5, maxAniso, 1);
  textures.push(speedTex, speedNormal);

  // 4. Bounce Pad Target Texture
  const [bounceCanvas, bounceCtx] = makeCanvas(256);
  bounceCtx.fillStyle = '#291a08';
  bounceCtx.fillRect(0, 0, 256, 256);
  bounceCtx.strokeStyle = '#f59e0b';
  bounceCtx.lineWidth = 14;
  bounceCtx.strokeRect(24, 24, 208, 208);
  bounceCtx.strokeStyle = '#fbbf24';
  bounceCtx.lineWidth = 8;
  bounceCtx.strokeRect(64, 64, 128, 128);
  bounceCtx.fillStyle = '#fef3c7';
  bounceCtx.fillRect(108, 108, 40, 40);
  const bounceTex = finalizeTexture(bounceCanvas, maxAniso, 1, true);
  textures.push(bounceTex);

  // 5. Crumble Hazard Fracture Texture + Normal
  const [crumbleCanvas, crumbleCtx] = makeCanvas(256);
  const [crumbleHCanvas, crumbleHCtx] = makeCanvas(256);
  crumbleCtx.fillStyle = '#3b151e';
  crumbleCtx.fillRect(0, 0, 256, 256);
  crumbleHCtx.fillStyle = '#b5b5b5';
  crumbleHCtx.fillRect(0, 0, 256, 256);
  crumbleCtx.fillStyle = '#ef4444';
  for (let i = -256; i < 512; i += 48) {
    crumbleCtx.beginPath();
    crumbleCtx.moveTo(i, 0);
    crumbleCtx.lineTo(i + 24, 0);
    crumbleCtx.lineTo(i + 280, 256);
    crumbleCtx.lineTo(i + 256, 256);
    crumbleCtx.closePath();
    crumbleCtx.fill();
  }
  crumbleCtx.fillStyle = 'rgba(24, 12, 16, 0.72)';
  crumbleCtx.fillRect(26, 26, 204, 204);
  crumbleCtx.strokeStyle = '#fb7185';
  crumbleCtx.lineWidth = 4;
  crumbleCtx.strokeRect(26, 26, 204, 204);

  // Realistic surface cracks
  crumbleCtx.strokeStyle = '#1c090e';
  crumbleCtx.lineWidth = 2.5;
  crumbleHCtx.strokeStyle = '#202020';
  crumbleHCtx.lineWidth = 3.5;
  for (let c = 0; c < 12; c++) {
    const sx = 30 + Math.random() * 196;
    const sy = 30 + Math.random() * 196;
    const ex = sx + (Math.random() - 0.5) * 90;
    const ey = sy + (Math.random() - 0.5) * 90;
    crumbleCtx.beginPath();
    crumbleCtx.moveTo(sx, sy);
    crumbleCtx.lineTo((sx + ex) * 0.5 + 8, (sy + ey) * 0.5 - 6);
    crumbleCtx.lineTo(ex, ey);
    crumbleCtx.stroke();

    crumbleHCtx.beginPath();
    crumbleHCtx.moveTo(sx, sy);
    crumbleHCtx.lineTo((sx + ex) * 0.5 + 8, (sy + ey) * 0.5 - 6);
    crumbleHCtx.lineTo(ex, ey);
    crumbleHCtx.stroke();
  }

  const crumbleTex = finalizeTexture(crumbleCanvas, maxAniso, 1, true);
  const crumbleNormal = buildNormalMapFromHeight(crumbleHCanvas, 3.6, maxAniso, 1);
  textures.push(crumbleTex, crumbleNormal);

  // 6. Ice Frosted Crystal Texture + Normal
  const [iceCanvas, iceCtx] = makeCanvas(256);
  const [iceHCanvas, iceHCtx] = makeCanvas(256);
  iceCtx.fillStyle = '#bae6fd';
  iceCtx.fillRect(0, 0, 256, 256);
  iceHCtx.fillStyle = '#c0c0c0';
  iceHCtx.fillRect(0, 0, 256, 256);
  iceCtx.strokeStyle = 'rgba(255,255,255,0.72)';
  iceCtx.lineWidth = 2;
  iceHCtx.strokeStyle = '#606060';
  iceHCtx.lineWidth = 2;
  for (let i = 0; i < 20; i++) {
    const x1 = Math.random() * 256;
    const y1 = Math.random() * 256;
    const x2 = x1 + (Math.random() - 0.5) * 140;
    const y2 = y1 + (Math.random() - 0.5) * 140;
    iceCtx.beginPath();
    iceCtx.moveTo(x1, y1);
    iceCtx.lineTo(x2, y2);
    iceCtx.stroke();

    iceHCtx.beginPath();
    iceHCtx.moveTo(x1, y1);
    iceHCtx.lineTo(x2, y2);
    iceHCtx.stroke();
  }
  const iceTex = finalizeTexture(iceCanvas, maxAniso, 1, true);
  const iceNormal = buildNormalMapFromHeight(iceHCanvas, 1.8, maxAniso, 1);
  textures.push(iceTex, iceNormal);

  // 7. Horizon Abyss Grid Texture
  const [gridCanvas, gridCtx] = makeCanvas(512);
  gridCtx.fillStyle = '#060a12';
  gridCtx.fillRect(0, 0, 512, 512);
  gridCtx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
  gridCtx.lineWidth = 2;
  for (let p = 0; p <= 512; p += 64) {
    gridCtx.beginPath();
    gridCtx.moveTo(p, 0);
    gridCtx.lineTo(p, 512);
    gridCtx.stroke();
    gridCtx.beginPath();
    gridCtx.moveTo(0, p);
    gridCtx.lineTo(512, p);
    gridCtx.stroke();
  }
  const floorGridTexture = finalizeTexture(gridCanvas, maxAniso, 64, true);
  textures.push(floorGridTexture);

  // 8. Soft Radial Contact Shadow Texture
  const [shadCanvas, shadCtx] = makeCanvas(128);
  const grad = shadCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, 'rgba(2, 6, 23, 0.78)');
  grad.addColorStop(0.55, 'rgba(2, 6, 23, 0.34)');
  grad.addColorStop(1, 'rgba(2, 6, 23, 0)');
  shadCtx.fillStyle = grad;
  shadCtx.fillRect(0, 0, 128, 128);
  const contactShadowTexture = finalizeTexture(shadCanvas, 1, 1, true);
  textures.push(contactShadowTexture);

  // 9. Soft Cloud Mist Texture
  const [cloudCanvas, cloudCtx] = makeCanvas(256);
  const cGrad = cloudCtx.createRadialGradient(128, 128, 12, 128, 128, 124);
  cGrad.addColorStop(0, 'rgba(186, 210, 238, 0.22)');
  cGrad.addColorStop(0.5, 'rgba(128, 158, 200, 0.09)');
  cGrad.addColorStop(1, 'rgba(128, 158, 200, 0)');
  cloudCtx.fillStyle = cGrad;
  cloudCtx.fillRect(0, 0, 256, 256);
  const cloudTexture = finalizeTexture(cloudCanvas, 1, 1, true);
  textures.push(cloudTexture);

  const normalMat = new THREE.MeshStandardMaterial({
    map: archTex,
    normalMap: archNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: archRough,
    color: 0xe2e8f0,
    roughness: 0.9,
    metalness: 0.14,
  });

  const startMat = new THREE.MeshStandardMaterial({
    map: archTex,
    normalMap: archNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: archRough,
    color: 0xf1f5f9,
    roughness: 0.78,
    metalness: 0.2,
  });

  const checkpointMat = new THREE.MeshStandardMaterial({
    map: archTex,
    normalMap: archNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: archRough,
    color: 0xd1fae5,
    roughness: 0.72,
    metalness: 0.22,
  });

  const finishMat = new THREE.MeshStandardMaterial({
    map: archTex,
    normalMap: archNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: archRough,
    color: 0xfef3c7,
    roughness: 0.58,
    metalness: 0.38,
  });

  const bounceMat = new THREE.MeshStandardMaterial({
    map: bounceTex,
    normalMap: archNormal,
    normalScale: new THREE.Vector2(0.5, 0.5),
    emissive: 0xf59e0b,
    emissiveMap: bounceTex,
    emissiveIntensity: 0.5,
    roughness: 0.34,
    metalness: 0.32,
  });

  const speedMat = new THREE.MeshStandardMaterial({
    map: speedTex,
    normalMap: speedNormal,
    normalScale: new THREE.Vector2(0.7, 0.7),
    emissive: 0x06b6d4,
    emissiveMap: speedTex,
    emissiveIntensity: 0.68,
    roughness: 0.25,
    metalness: 0.42,
  });

  const iceMat = new THREE.MeshPhysicalMaterial({
    map: iceTex,
    normalMap: iceNormal,
    normalScale: new THREE.Vector2(0.45, 0.45),
    color: 0xe0f2fe,
    roughness: 0.08,
    metalness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
  });

  const crumbleMat = new THREE.MeshStandardMaterial({
    map: crumbleTex,
    normalMap: crumbleNormal,
    normalScale: new THREE.Vector2(0.95, 0.95),
    emissive: 0x991b1b,
    emissiveIntensity: 0.22,
    roughness: 0.76,
    metalness: 0.14,
  });

  const movingMat = new THREE.MeshStandardMaterial({
    map: archTex,
    normalMap: archNormal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    color: 0xc7d2fe,
    roughness: 0.42,
    metalness: 0.45,
  });

  const wallMat = new THREE.MeshStandardMaterial({
    map: wallTex,
    normalMap: wallNormal,
    normalScale: new THREE.Vector2(1.0, 1.0),
    color: 0xcbd5e1,
    roughness: 0.55,
    metalness: 0.32,
  });

  const trimMaterial = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    roughness: 0.26,
    metalness: 0.86,
  });

  const darkSteelMaterial = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.44,
    metalness: 0.78,
  });

  const pistonMaterial = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.22,
    metalness: 0.88,
  });

  const crystalActiveMaterial = new THREE.MeshStandardMaterial({
    color: 0x10b981,
    emissive: 0x10b981,
    emissiveIntensity: 1.1,
    roughness: 0.18,
    metalness: 0.3,
  });

  const crystalIdleMaterial = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0284c7,
    emissiveIntensity: 0.5,
    roughness: 0.25,
    metalness: 0.4,
  });

  const shardMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xfbbf24,
    emissive: 0xd97706,
    emissiveIntensity: 0.42,
    roughness: 0.16,
    metalness: 0.92,
    clearcoat: 0.7,
  });

  const goalPortalMaterial = new THREE.MeshStandardMaterial({
    color: 0xfbbf24,
    emissive: 0xf59e0b,
    emissiveIntensity: 1.0,
    roughness: 0.18,
    metalness: 0.82,
  });

  const monolithMaterial = new THREE.MeshStandardMaterial({
    color: 0x131c2e,
    roughness: 0.85,
    metalness: 0.15,
  });

  materials.push(
    normalMat,
    startMat,
    checkpointMat,
    finishMat,
    bounceMat,
    speedMat,
    iceMat,
    crumbleMat,
    movingMat,
    wallMat,
    trimMaterial,
    darkSteelMaterial,
    pistonMaterial,
    crystalActiveMaterial,
    crystalIdleMaterial,
    shardMaterial,
    goalPortalMaterial,
    monolithMaterial,
  );

  return {
    cubeMaterials: {
      normal: normalMat,
      start: startMat,
      checkpoint: checkpointMat,
      finish: finishMat,
      bounce: bounceMat,
      speed: speedMat,
      ice: iceMat,
      crumble: crumbleMat,
      moving: movingMat,
      wall: wallMat,
    },
    trimMaterial,
    darkSteelMaterial,
    pistonMaterial,
    crystalActiveMaterial,
    crystalIdleMaterial,
    shardMaterial,
    goalPortalMaterial,
    monolithMaterial,
    floorGridTexture,
    contactShadowTexture,
    cloudTexture,
    dispose: () => {
      textures.forEach((t) => t.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
