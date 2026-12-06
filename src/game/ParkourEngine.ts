import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { sound } from './audio';
import { COURSES } from './courses';
import { createMaterialBank, createSkyTexture, MaterialBank } from './materials';
import {
  CameraMode,
  CourseDef,
  CubeDef,
  GameStatus,
  HudSnapshot,
  UpgradeLevels,
} from './types';
import {
  COIN_PICKUP_VALUE,
  ComputedModifiers,
  DEFAULT_UPGRADE_LEVELS,
  getMedalCoinReward,
  getUpgradeModifiers,
} from './upgrades';

// Reusable scratch math objects (Zero-GC render loop)
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

const GRAVITY = 28.0;
const GROUND_ACCEL = 58.0;
const AIR_ACCEL = 26.0;
const ICE_ACCEL = 11.0;
const ICE_FRICTION = 1.6;
const BOUNCE_VEL = 19.6;
const WALL_JUMP_UP = 11.4;
const WALL_JUMP_PUSH = 10.0;
const WALL_SLIDE_MAX_FALL = -3.4;
const SPEED_BOOST_VEL = 18.0;
const DASH_DURATION = 0.18;
const COYOTE_TIME = 0.13;
const JUMP_BUFFER_TIME = 0.13;
const PLAYER_RADIUS = 0.36;
const PLAYER_HEIGHT = 1.65;
const FALL_ABYSS_OFFSET = 16;

interface RuntimeCube {
  def: CubeDef;
  group: THREE.Group;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  half: THREE.Vector3;
  // Moving
  phaseOffset: number;
  // Crumble state
  crumbleState: 'solid' | 'shaking' | 'fallen';
  crumbleTimer: number;
  // Bounce animation
  bounceCompression: number;
  bouncePlate?: THREE.Mesh;
  // Checkpoint
  checkpointActivated: boolean;
  crystalMesh?: THREE.Mesh;
  ringMesh?: THREE.Mesh;
  // Finish
  portalRings?: THREE.Mesh[];
}

interface RuntimeShard {
  id: string;
  group: THREE.Group;
  basePos: THREE.Vector3;
  pos: THREE.Vector3;
  collected: boolean;
}

interface ParticleSlot {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  scale: number;
  color: THREE.Color;
}

interface RunnerRig {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  head: THREE.Mesh;
  visor: THREE.Mesh;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  thrusterLeft: THREE.Mesh;
  thrusterRight: THREE.Mesh;
}

export class ParkourEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private materialBank: MaterialBank;
  private isSoftwareGl: boolean;
  private envRT: THREE.WebGLRenderTarget | null = null;

  private keyLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private rimLight: THREE.DirectionalLight;

  private levelGroup = new THREE.Group();
  private backdropGroup = new THREE.Group();
  private cubes: RuntimeCube[] = [];
  private shards: RuntimeShard[] = [];
  private checkpoints: RuntimeCube[] = [];
  private lowestCubeY = 0;

  private runnerRig: RunnerRig;
  private dropShadowMesh: THREE.Mesh;
  private dropShadowGeo: THREE.PlaneGeometry;
  private dropShadowMat: THREE.MeshBasicMaterial;

  // Particle InstancedMesh pool
  private particleCount = 72;
  private particleMesh: THREE.InstancedMesh;
  private particleSlots: ParticleSlot[] = [];

  // Shared disposable geometries created for current level
  private levelGeometries: THREE.BufferGeometry[] = [];
  private sharedGeos: THREE.BufferGeometry[] = [];
  private sharedMats: THREE.Material[] = [];

  // Player state
  private playerPos = new THREE.Vector3(0, 1.5, 0);
  private playerVel = new THREE.Vector3(0, 0, 0);
  private playerYaw = 0; // Facing / movement yaw
  private camYaw = 0;
  private camPitch = 0.24;
  private camCurrentPos = new THREE.Vector3(0, 5, 8);
  private camLookTarget = new THREE.Vector3(0, 2, 0);
  private cameraMode: CameraMode = 'third';

  private grounded = false;
  private groundCube: RuntimeCube | null = null;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private airJumpsLeft = 1;
  private dashTimer = 0;
  private dashCooldown = 0;
  private dashDir = new THREE.Vector3();
  private wallNormal = new THREE.Vector3();
  private onWall = false;
  private wallJumpLockTimer = 0;

  private skyTexture: THREE.Texture | null = null;
  private cloudMesh: THREE.InstancedMesh | null = null;
  private cloudData: Array<{ x: number; y: number; z: number; sx: number; sz: number; speed: number }> = [];

  private stepDistAccum = 0;
  private runCycle = 0;
  private landingSquash = 0;
  private headBobPhase = 0;
  private camDipOffset = 0;
  private camRollAngle = 0;
  private prevPlayerYaw = 0;
  private vaultCooldown = 0;
  private wallDustAccum = 0;

  // Upgrades & Modifiers
  private upgradeLevels: UpgradeLevels = { ...DEFAULT_UPGRADE_LEVELS };
  private modifiers: ComputedModifiers = getUpgradeModifiers(DEFAULT_UPGRADE_LEVELS);

  // Course / Game state
  private course: CourseDef = COURSES[0];
  private status: GameStatus = 'menu';
  private elapsed = 0;
  private deaths = 0;
  private shardsCollected = 0;
  private runCoinsEarned = 0;
  private completionBonusCoins = 0;
  private activeCheckpointIndex = 0;
  private respawnPos = new THREE.Vector3(0, 1.5, 0);
  private respawnYaw = 0;
  private lastEvent: string | null = null;
  private lastEventTimer = 0;
  private completedMedal: HudSnapshot['medal'] = null;
  private isNewBest = false;

  // Input state
  private keys = new Set<string>();
  private pointerLocked = false;
  private isDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private contextLost = false;

  // Loop & callbacks
  private frameId = 0;
  private lastTimestamp = 0;
  private hudEmitAccum = 0;
  private disposed = false;

  private onHudUpdate: (snapshot: HudSnapshot) => void;
  private onCourseComplete: (
    course: CourseDef,
    time: number,
    shards: number,
    medal: 'Gold' | 'Silver' | 'Bronze' | 'Cleared',
    bonusCoins: number,
  ) => { isNewBest: boolean; bestTime: number };
  private onCoinCollected: (amount: number) => void;
  private getBestTime: (courseId: string) => number | null;

  constructor(
    container: HTMLElement,
    callbacks: {
      initialUpgrades?: UpgradeLevels;
      onHudUpdate: (snapshot: HudSnapshot) => void;
      onCourseComplete: (
        course: CourseDef,
        time: number,
        shards: number,
        medal: 'Gold' | 'Silver' | 'Bronze' | 'Cleared',
        bonusCoins: number,
      ) => { isNewBest: boolean; bestTime: number };
      onCoinCollected: (amount: number) => void;
      getBestTime: (courseId: string) => number | null;
    },
  ) {
    this.container = container;
    if (callbacks.initialUpgrades) {
      this.upgradeLevels = { ...callbacks.initialUpgrades };
      this.modifiers = getUpgradeModifiers(this.upgradeLevels);
      this.airJumpsLeft = this.modifiers.maxAirJumps;
    }
    this.onHudUpdate = callbacks.onHudUpdate;
    this.onCourseComplete = callbacks.onCourseComplete;
    this.onCoinCollected = callbacks.onCoinCollected;
    this.getBestTime = callbacks.getBestTime;

    // Detect software WebGL per skill guidelines
    this.isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2),
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.renderer.setSize(width, height);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, width / height, 0.1, 350);

    // Studio RoomEnvironment reflection map on every device
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRT.texture;
    pmrem.dispose();

    // 3-Point Warm/Cool Lighting Rig
    this.hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.72);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffe8cc, 2.2);
    this.keyLight.position.set(28, 52, 24);
    this.keyLight.castShadow = !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 160;
    const d = 42;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.025;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.rimLight = new THREE.DirectionalLight(0x38bdf8, 0.85);
    this.rimLight.position.set(-24, 18, -36);
    this.scene.add(this.rimLight);

    this.materialBank = createMaterialBank(this.renderer);

    // Runner Character Rig (10-part composite THREE.Group)
    this.runnerRig = this.buildRunnerRig();
    this.scene.add(this.runnerRig.root);

    // Contact / Projected Drop Shadow Disc
    this.dropShadowGeo = new THREE.PlaneGeometry(1.15, 1.15);
    this.dropShadowGeo.rotateX(-Math.PI / 2);
    this.dropShadowMat = new THREE.MeshBasicMaterial({
      map: this.materialBank.contactShadowTexture,
      transparent: true,
      depthWrite: false,
      opacity: 0.65,
    });
    this.dropShadowMesh = new THREE.Mesh(this.dropShadowGeo, this.dropShadowMat);
    this.scene.add(this.dropShadowMesh);

    // Particle Pool (InstancedMesh)
    const pGeo = new THREE.BoxGeometry(0.16, 0.16, 0.16);
    const pMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.sharedGeos.push(pGeo);
    this.sharedMats.push(pMat);
    this.particleMesh = new THREE.InstancedMesh(pGeo, pMat, this.particleCount);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;
    for (let i = 0; i < this.particleCount; i++) {
      this.particleSlots.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 0.4,
        scale: 1,
        color: new THREE.Color(0xffffff),
      });
      _dummy.scale.set(0, 0, 0);
      _dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, _dummy.matrix);
      this.particleMesh.setColorAt(i, _color.setHex(0xffffff));
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
    }
    this.scene.add(this.particleMesh);

    // Backdrop architectural sky monoliths & lower abyss grid
    this.scene.add(this.backdropGroup);
    this.scene.add(this.levelGroup);
    this.buildBackdrop();

    // Load initial course
    this.loadCourse(COURSES[0], 'menu');

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.bindEvents();
    this.lastTimestamp = performance.now();
    this.scheduleNextFrame();
  }

  private buildRunnerRig(): RunnerRig {
    const root = new THREE.Group();
    const bodyPivot = new THREE.Group();
    root.add(bodyPivot);

    const armorMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.3,
      metalness: 0.45,
    });
    const darkJointMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.55,
      metalness: 0.7,
    });
    const visorMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x06b6d4,
      emissiveIntensity: 1.4,
      roughness: 0.12,
      metalness: 0.2,
    });
    const accentTrimMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      roughness: 0.32,
      metalness: 0.6,
    });
    this.sharedMats.push(armorMat, darkJointMat, visorMat, accentTrimMat);

    // Beveled extruded torso silhouette
    const torsoShape = new THREE.Shape();
    torsoShape.moveTo(-0.22, -0.26);
    torsoShape.lineTo(0.22, -0.26);
    torsoShape.lineTo(0.26, 0.26);
    torsoShape.lineTo(-0.26, 0.26);
    torsoShape.closePath();
    const torsoGeo = new THREE.ExtrudeGeometry(torsoShape, {
      depth: 0.3,
      bevelEnabled: true,
      bevelThickness: 0.04,
      bevelSize: 0.04,
      bevelSegments: 2,
    });
    torsoGeo.center();
    const torso = new THREE.Mesh(torsoGeo, armorMat);
    torso.position.set(0, 0.94, 0);
    torso.castShadow = true;
    bodyPivot.add(torso);

    // Pelvis / Belt
    const pelvisGeo = new THREE.BoxGeometry(0.42, 0.14, 0.28);
    const pelvis = new THREE.Mesh(pelvisGeo, darkJointMat);
    pelvis.position.set(0, 0.64, 0);
    pelvis.castShadow = true;
    bodyPivot.add(pelvis);

    // Chest Core Stripe
    const stripeGeo = new THREE.BoxGeometry(0.18, 0.16, 0.39);
    const stripe = new THREE.Mesh(stripeGeo, accentTrimMat);
    stripe.position.set(0, 0.96, 0);
    bodyPivot.add(stripe);

    // Head Cube + Visor
    const headGeo = new THREE.BoxGeometry(0.38, 0.36, 0.38);
    const head = new THREE.Mesh(headGeo, armorMat);
    head.position.set(0, 1.44, 0);
    head.castShadow = true;
    bodyPivot.add(head);

    const visorGeo = new THREE.BoxGeometry(0.32, 0.12, 0.08);
    const visor = new THREE.Mesh(visorGeo, visorMat);
    visor.position.set(0, 1.44, -0.18);
    bodyPivot.add(visor);

    // Twin Backpack Thrusters
    const packGeo = new THREE.BoxGeometry(0.32, 0.34, 0.16);
    const pack = new THREE.Mesh(packGeo, darkJointMat);
    pack.position.set(0, 0.96, 0.24);
    bodyPivot.add(pack);

    const thrusterGeo = new THREE.BoxGeometry(0.1, 0.14, 0.1);
    const thrusterLeft = new THREE.Mesh(thrusterGeo, visorMat);
    thrusterLeft.position.set(-0.09, 0.8, 0.26);
    const thrusterRight = new THREE.Mesh(thrusterGeo, visorMat);
    thrusterRight.position.set(0.09, 0.8, 0.26);
    bodyPivot.add(thrusterLeft, thrusterRight);

    // Articulated Arms
    const armGeo = new THREE.BoxGeometry(0.14, 0.48, 0.16);
    const pauldronGeo = new THREE.BoxGeometry(0.18, 0.14, 0.2);

    const leftArm = new THREE.Group();
    leftArm.position.set(-0.34, 1.12, 0);
    const lArmMesh = new THREE.Mesh(armGeo, darkJointMat);
    lArmMesh.position.y = -0.2;
    lArmMesh.castShadow = true;
    const lPauldron = new THREE.Mesh(pauldronGeo, accentTrimMat);
    leftArm.add(lArmMesh, lPauldron);
    bodyPivot.add(leftArm);

    const rightArm = new THREE.Group();
    rightArm.position.set(0.34, 1.12, 0);
    const rArmMesh = new THREE.Mesh(armGeo, darkJointMat);
    rArmMesh.position.y = -0.2;
    rArmMesh.castShadow = true;
    const rPauldron = new THREE.Mesh(pauldronGeo, accentTrimMat);
    rightArm.add(rArmMesh, rPauldron);
    bodyPivot.add(rightArm);

    // Articulated Legs
    const legGeo = new THREE.BoxGeometry(0.17, 0.56, 0.2);
    const bootGeo = new THREE.BoxGeometry(0.19, 0.14, 0.26);

    const leftLeg = new THREE.Group();
    leftLeg.position.set(-0.13, 0.58, 0);
    const lLegMesh = new THREE.Mesh(legGeo, darkJointMat);
    lLegMesh.position.y = -0.28;
    lLegMesh.castShadow = true;
    const lBoot = new THREE.Mesh(bootGeo, armorMat);
    lBoot.position.set(0, -0.52, -0.03);
    leftLeg.add(lLegMesh, lBoot);
    bodyPivot.add(leftLeg);

    const rightLeg = new THREE.Group();
    rightLeg.position.set(0.13, 0.58, 0);
    const rLegMesh = new THREE.Mesh(legGeo, darkJointMat);
    rLegMesh.position.y = -0.28;
    rLegMesh.castShadow = true;
    const rBoot = new THREE.Mesh(bootGeo, armorMat);
    rBoot.position.set(0, -0.52, -0.03);
    rightLeg.add(rLegMesh, rBoot);
    bodyPivot.add(rightLeg);

    this.sharedGeos.push(
      torsoGeo,
      pelvisGeo,
      stripeGeo,
      headGeo,
      visorGeo,
      packGeo,
      thrusterGeo,
      armGeo,
      pauldronGeo,
      legGeo,
      bootGeo,
    );

    return {
      root,
      bodyPivot,
      head,
      visor,
      leftArm,
      rightArm,
      leftLeg,
      rightLeg,
      thrusterLeft,
      thrusterRight,
    };
  }

  private buildBackdrop() {
    // Distant horizon abyss grid deck
    const floorGeo = new THREE.PlaneGeometry(520, 520);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      map: this.materialBank.floorGridTexture,
      roughness: 0.9,
      metalness: 0.1,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.position.set(0, -30, -55);
    this.backdropGroup.add(floorMesh);
    this.sharedGeos.push(floorGeo);
    this.sharedMats.push(floorMat);

    // Instanced distant architectural monoliths around the sky perimeter
    const count = 42;
    const monoGeo = new THREE.BoxGeometry(1, 1, 1);
    this.sharedGeos.push(monoGeo);
    const monoliths = new THREE.InstancedMesh(
      monoGeo,
      this.materialBank.monolithMaterial,
      count,
    );

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const radius = 78 + (i % 4) * 22;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius - 50;
      const w = 7 + (i % 5) * 3.5;
      const h = 40 + (i % 7) * 14;
      const d = 7 + ((i + 2) % 4) * 3.5;
      _dummy.position.set(x, -30 + h * 0.5, z);
      _dummy.scale.set(w, h, d);
      _dummy.rotation.set(0, (i % 3) * 0.25, 0);
      _dummy.updateMatrix();
      monoliths.setMatrixAt(i, _dummy.matrix);

      const shade = 0.75 + (i % 5) * 0.08;
      _color.setRGB(shade * 0.9, shade * 0.95, shade * 1.1);
      monoliths.setColorAt(i, _color);
    }
    monoliths.instanceMatrix.needsUpdate = true;
    if (monoliths.instanceColor) monoliths.instanceColor.needsUpdate = true;
    monoliths.computeBoundingSphere();
    this.backdropGroup.add(monoliths);

    // Distant architectural roof beacons on monoliths
    const beaconGeo = new THREE.BoxGeometry(0.9, 0.45, 0.9);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    this.sharedGeos.push(beaconGeo);
    this.sharedMats.push(beaconMat);
    const beacons = new THREE.InstancedMesh(beaconGeo, beaconMat, count);
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const radius = 78 + (i % 4) * 22;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius - 50;
      const h = 40 + (i % 7) * 14;
      _dummy.position.set(x, -30 + h + 0.3, z);
      _dummy.scale.set(1, 1, 1);
      _dummy.rotation.set(0, 0, 0);
      _dummy.updateMatrix();
      beacons.setMatrixAt(i, _dummy.matrix);
    }
    beacons.instanceMatrix.needsUpdate = true;
    beacons.computeBoundingSphere();
    this.backdropGroup.add(beacons);

    // Drifting High-Altitude Cloud / Mist Layers beneath the course
    const cloudCount = 34;
    const cloudGeo = new THREE.PlaneGeometry(1, 1);
    cloudGeo.rotateX(-Math.PI / 2);
    const cloudMat = new THREE.MeshBasicMaterial({
      map: this.materialBank.cloudTexture,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
    });
    this.sharedGeos.push(cloudGeo);
    this.sharedMats.push(cloudMat);
    this.cloudMesh = new THREE.InstancedMesh(cloudGeo, cloudMat, cloudCount);
    this.cloudMesh.frustumCulled = false;

    for (let i = 0; i < cloudCount; i++) {
      const x = ((i % 7) - 3) * 34 + (Math.random() - 0.5) * 18;
      const y = -23 + (i % 4) * 2.4;
      const z = -150 + Math.floor(i / 7) * 42 + (Math.random() - 0.5) * 16;
      const sx = 36 + (i % 3) * 16;
      const sz = 28 + ((i + 1) % 3) * 14;
      const speed = 0.65 + (i % 5) * 0.22;
      this.cloudData.push({ x, y, z, sx, sz, speed });

      _dummy.position.set(x, y, z);
      _dummy.scale.set(sx, 1, sz);
      _dummy.rotation.set(0, 0, 0);
      _dummy.updateMatrix();
      this.cloudMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.cloudMesh.instanceMatrix.needsUpdate = true;
    this.backdropGroup.add(this.cloudMesh);
  }

  private clearLevel() {
    while (this.levelGroup.children.length > 0) {
      this.levelGroup.remove(this.levelGroup.children[0]);
    }
    this.levelGeometries.forEach((g) => g.dispose());
    this.levelGeometries = [];
    this.cubes = [];
    this.shards = [];
    this.checkpoints = [];
  }

  private buildCompositeCube(def: CubeDef): RuntimeCube {
    const [w, h, d] = def.size;
    const group = new THREE.Group();
    group.position.set(def.pos[0], def.pos[1], def.pos[2]);

    // 1. Core Cube Body
    const coreGeo = new THREE.BoxGeometry(w, h, d);
    this.levelGeometries.push(coreGeo);
    const coreMat = this.materialBank.cubeMaterials[def.kind];
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    coreMesh.castShadow = true;
    coreMesh.receiveShadow = true;
    group.add(coreMesh);

    // 2. Architectural Perimeter Base Rim / Trim Frame
    const rimGeo = new THREE.BoxGeometry(w + 0.14, Math.min(0.24, h * 0.24), d + 0.14);
    this.levelGeometries.push(rimGeo);
    const rimMesh = new THREE.Mesh(rimGeo, this.materialBank.darkSteelMaterial);
    rimMesh.position.y = -h * 0.5 + Math.min(0.12, h * 0.12);
    rimMesh.receiveShadow = true;
    group.add(rimMesh);

    // Top metallic corner brackets (for visual scale and edge-readability!)
    const bracketSize = Math.min(0.32, Math.min(w, d) * 0.16);
    const bracketGeo = new THREE.BoxGeometry(bracketSize, 0.08, bracketSize);
    this.levelGeometries.push(bracketGeo);
    const signs: [number, number][] = [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ];
    for (const [sx, sz] of signs) {
      const b = new THREE.Mesh(bracketGeo, this.materialBank.trimMaterial);
      b.position.set(
        sx * (w * 0.5 - bracketSize * 0.35),
        h * 0.5 + 0.01,
        sz * (d * 0.5 - bracketSize * 0.35),
      );
      group.add(b);
    }

    const runtime: RuntimeCube = {
      def,
      group,
      pos: new THREE.Vector3(def.pos[0], def.pos[1], def.pos[2]),
      prevPos: new THREE.Vector3(def.pos[0], def.pos[1], def.pos[2]),
      half: new THREE.Vector3(w * 0.5, h * 0.5, d * 0.5),
      phaseOffset: def.moving?.phase ?? 0,
      crumbleState: 'solid',
      crumbleTimer: 0,
      bounceCompression: 0,
      checkpointActivated: false,
    };

    // 3. Kind-Specific Composite Sub-Assemblies + Structural Trusses
    if (
      def.kind === 'normal' ||
      def.kind === 'start' ||
      def.kind === 'checkpoint' ||
      def.kind === 'finish' ||
      def.kind === 'ice'
    ) {
      // Structural underside steel girder & cross-braces so blocks look engineered
      const beamW = Math.max(0.22, w * 0.12);
      const beamGeo = new THREE.BoxGeometry(beamW, 0.36, d * 0.86);
      const crossGeo = new THREE.BoxGeometry(w * 0.86, 0.28, beamW);
      this.levelGeometries.push(beamGeo, crossGeo);
      const b1 = new THREE.Mesh(beamGeo, this.materialBank.darkSteelMaterial);
      b1.position.set(-w * 0.28, -h * 0.5 - 0.16, 0);
      const b2 = new THREE.Mesh(beamGeo, this.materialBank.darkSteelMaterial);
      b2.position.set(w * 0.28, -h * 0.5 - 0.16, 0);
      const c1 = new THREE.Mesh(crossGeo, this.materialBank.trimMaterial);
      c1.position.set(0, -h * 0.5 - 0.14, 0);
      group.add(b1, b2, c1);
    }

    if (def.kind === 'bounce') {
      const plateGeo = new THREE.BoxGeometry(w * 0.78, 0.18, d * 0.78);
      const pistonGeo = new THREE.CylinderGeometry(0.11, 0.14, 0.34, 10);
      this.levelGeometries.push(plateGeo, pistonGeo);

      const plate = new THREE.Mesh(plateGeo, this.materialBank.pistonMaterial);
      plate.position.y = h * 0.5 + 0.12;
      plate.castShadow = true;
      plate.receiveShadow = true;
      group.add(plate);
      runtime.bouncePlate = plate;

      for (const [sx, sz] of signs) {
        const pist = new THREE.Mesh(pistonGeo, this.materialBank.trimMaterial);
        pist.position.set(sx * (w * 0.28), h * 0.5 + 0.02, sz * (d * 0.28));
        group.add(pist);
      }
    } else if (def.kind === 'speed') {
      const railGeo = new THREE.BoxGeometry(0.14, 0.2, d * 0.94);
      this.levelGeometries.push(railGeo);
      const leftRail = new THREE.Mesh(railGeo, this.materialBank.trimMaterial);
      leftRail.position.set(-w * 0.46, h * 0.5 + 0.08, 0);
      const rightRail = new THREE.Mesh(railGeo, this.materialBank.trimMaterial);
      rightRail.position.set(w * 0.46, h * 0.5 + 0.08, 0);
      group.add(leftRail, rightRail);
    } else if (def.kind === 'moving') {
      const podGeo = new THREE.CylinderGeometry(0.28, 0.16, 0.45, 12);
      this.levelGeometries.push(podGeo);
      for (const [sx, sz] of signs) {
        const pod = new THREE.Mesh(podGeo, this.materialBank.trimMaterial);
        pod.position.set(sx * (w * 0.32), -h * 0.5 - 0.18, sz * (d * 0.32));
        group.add(pod);
      }
    } else if (def.kind === 'checkpoint') {
      const crystalGeo = new THREE.OctahedronGeometry(0.48, 0);
      const ringGeo = new THREE.RingGeometry(0.85, 1.05, 28);
      ringGeo.rotateX(-Math.PI / 2);
      this.levelGeometries.push(crystalGeo, ringGeo);

      const crystal = new THREE.Mesh(crystalGeo, this.materialBank.crystalIdleMaterial);
      crystal.position.set(0, h * 0.5 + 1.35, 0);
      crystal.castShadow = true;
      group.add(crystal);

      const ring = new THREE.Mesh(ringGeo, this.materialBank.crystalIdleMaterial);
      ring.position.set(0, h * 0.5 + 0.03, 0);
      group.add(ring);

      runtime.crystalMesh = crystal;
      runtime.ringMesh = ring;
    } else if (def.kind === 'finish') {
      // Monumental Finish Portal Arch
      const pillarGeo = new THREE.BoxGeometry(0.55, 4.8, 0.55);
      const lintelGeo = new THREE.BoxGeometry(4.4, 0.55, 0.7);
      const ringOuterGeo = new THREE.TorusGeometry(1.45, 0.09, 12, 36);
      const ringInnerGeo = new THREE.TorusGeometry(1.02, 0.06, 10, 28);
      this.levelGeometries.push(pillarGeo, lintelGeo, ringOuterGeo, ringInnerGeo);

      const pLeft = new THREE.Mesh(pillarGeo, this.materialBank.darkSteelMaterial);
      pLeft.position.set(-1.95, h * 0.5 + 2.4, 0);
      pLeft.castShadow = true;
      const pRight = new THREE.Mesh(pillarGeo, this.materialBank.darkSteelMaterial);
      pRight.position.set(1.95, h * 0.5 + 2.4, 0);
      pRight.castShadow = true;
      const lintel = new THREE.Mesh(lintelGeo, this.materialBank.trimMaterial);
      lintel.position.set(0, h * 0.5 + 4.95, 0);
      lintel.castShadow = true;

      const rOuter = new THREE.Mesh(ringOuterGeo, this.materialBank.goalPortalMaterial);
      rOuter.position.set(0, h * 0.5 + 2.4, 0);
      const rInner = new THREE.Mesh(ringInnerGeo, this.materialBank.crystalActiveMaterial);
      rInner.position.set(0, h * 0.5 + 2.4, 0);

      group.add(pLeft, pRight, lintel, rOuter, rInner);
      runtime.portalRings = [rOuter, rInner];
    }

    this.levelGroup.add(group);
    return runtime;
  }

  public loadCourse(course: CourseDef, nextStatus: GameStatus = 'playing') {
    this.course = course;
    this.clearLevel();

    this.skyTexture?.dispose();
    this.skyTexture = createSkyTexture(course.skyColor);
    this.scene.background = this.skyTexture;
    this.scene.fog = new THREE.FogExp2(course.skyColor, course.fogDensity);

    let minY = Infinity;
    for (const def of course.cubes) {
      const rt = this.buildCompositeCube(def);
      this.cubes.push(rt);
      if (def.kind === 'checkpoint') {
        this.checkpoints.push(rt);
      }
      if (def.pos[1] - def.size[1] * 0.5 < minY) {
        minY = def.pos[1] - def.size[1] * 0.5;
      }
    }
    this.lowestCubeY = Number.isFinite(minY) ? minY : 0;

    // Build floating 3-part Gold Coin collectibles
    const coinDiscGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.1, 20);
    coinDiscGeo.rotateX(Math.PI / 2);
    const coinRimGeo = new THREE.TorusGeometry(0.42, 0.05, 8, 24);
    const coinCoreGeo = new THREE.BoxGeometry(0.24, 0.24, 0.14);
    this.levelGeometries.push(coinDiscGeo, coinRimGeo, coinCoreGeo);

    for (const s of course.shards) {
      const coinGroup = new THREE.Group();
      const disc = new THREE.Mesh(coinDiscGeo, this.materialBank.shardMaterial);
      disc.castShadow = true;
      const rim = new THREE.Mesh(coinRimGeo, this.materialBank.pistonMaterial);
      const emblem = new THREE.Mesh(coinCoreGeo, this.materialBank.goalPortalMaterial);
      emblem.rotation.z = Math.PI / 4;
      coinGroup.add(disc, rim, emblem);
      coinGroup.position.set(s.pos[0], s.pos[1], s.pos[2]);
      this.levelGroup.add(coinGroup);
      this.shards.push({
        id: s.id,
        group: coinGroup,
        basePos: new THREE.Vector3(s.pos[0], s.pos[1], s.pos[2]),
        pos: new THREE.Vector3(s.pos[0], s.pos[1], s.pos[2]),
        collected: false,
      });
    }

    const startCube = this.cubes.find((c) => c.def.kind === 'start') ?? this.cubes[0];
    this.respawnPos.set(
      startCube.pos.x,
      startCube.pos.y + startCube.half.y + 0.05,
      startCube.pos.z,
    );
    this.respawnYaw = course.spawnYaw;

    this.resetRunState(nextStatus);
  }

  public setUpgradeLevels(levels: UpgradeLevels) {
    this.upgradeLevels = { ...levels };
    this.modifiers = getUpgradeModifiers(this.upgradeLevels);
    this.airJumpsLeft = Math.min(this.airJumpsLeft, this.modifiers.maxAirJumps);
    if (this.grounded) {
      this.airJumpsLeft = this.modifiers.maxAirJumps;
    }
    this.emitHud();
  }

  public resetRunState(nextStatus: GameStatus = 'playing') {
    this.status = nextStatus;
    this.elapsed = 0;
    this.deaths = 0;
    this.shardsCollected = 0;
    this.runCoinsEarned = 0;
    this.completionBonusCoins = 0;
    this.activeCheckpointIndex = 0;
    this.completedMedal = null;
    this.isNewBest = false;
    this.lastEvent = null;
    this.lastEventTimer = 0;

    const startCube = this.cubes.find((c) => c.def.kind === 'start') ?? this.cubes[0];
    this.respawnPos.set(
      startCube.pos.x,
      startCube.pos.y + startCube.half.y + 0.05,
      startCube.pos.z,
    );
    this.respawnYaw = this.course.spawnYaw;

    for (const cp of this.checkpoints) {
      cp.checkpointActivated = false;
      if (cp.crystalMesh) cp.crystalMesh.material = this.materialBank.crystalIdleMaterial;
      if (cp.ringMesh) cp.ringMesh.material = this.materialBank.crystalIdleMaterial;
    }

    for (const c of this.cubes) {
      c.crumbleState = 'solid';
      c.crumbleTimer = 0;
      c.group.visible = true;
      c.pos.set(c.def.pos[0], c.def.pos[1], c.def.pos[2]);
      c.prevPos.copy(c.pos);
      c.group.position.copy(c.pos);
    }

    for (const s of this.shards) {
      s.collected = false;
      s.pos.copy(s.basePos);
      s.group.position.copy(s.basePos);
      s.group.visible = true;
    }

    this.placePlayerAtRespawn(true);
    this.emitHud();
  }

  public respawnAtCheckpoint() {
    this.deaths += 1;
    sound.respawn();
    this.setEvent('Respawned at checkpoint');

    // Restore crumbled blocks so player isn't soft-locked
    for (const c of this.cubes) {
      if (c.def.kind === 'crumble') {
        c.crumbleState = 'solid';
        c.crumbleTimer = 0;
        c.group.visible = true;
        c.group.position.copy(c.pos);
      }
    }

    this.placePlayerAtRespawn(false);
  }

  private placePlayerAtRespawn(snapCam: boolean) {
    this.playerPos.copy(this.respawnPos);
    this.playerVel.set(0, 0, 0);
    this.playerYaw = this.respawnYaw;
    this.camYaw = this.respawnYaw;
    this.camPitch = 0.22;
    this.grounded = false;
    this.groundCube = null;
    this.airJumpsLeft = this.modifiers.maxAirJumps;
    this.dashTimer = 0;
    this.dashCooldown = 0;
    this.onWall = false;
    this.coyoteTimer = 0;

    if (snapCam) {
      const dist = 6.2;
      this.camCurrentPos.set(
        this.playerPos.x + Math.sin(this.camYaw) * dist,
        this.playerPos.y + 3.0,
        this.playerPos.z + Math.cos(this.camYaw) * dist,
      );
      this.camLookTarget.set(this.playerPos.x, this.playerPos.y + 1.2, this.playerPos.z);
    }
    this.updateCamera(0.016, true);
  }

  public setStatus(status: GameStatus) {
    this.status = status;
    if (status !== 'playing' && document.pointerLockElement === this.renderer.domElement) {
      document.exitPointerLock?.();
    }
    this.emitHud();
  }

  public toggleCameraMode() {
    this.cameraMode = this.cameraMode === 'third' ? 'first' : 'third';
    this.runnerRig.root.visible = this.cameraMode === 'third';
    this.setEvent(this.cameraMode === 'first' ? 'First-Person View' : 'Third-Person View');
    this.emitHud();
  }

  public requestPointerLock() {
    if (this.status === 'playing' && !this.pointerLocked) {
      this.renderer.domElement.requestPointerLock?.();
    }
  }

  private setEvent(msg: string) {
    this.lastEvent = msg;
    this.lastEventTimer = 1.8;
  }

  private spawnParticles(
    origin: THREE.Vector3,
    count: number,
    colorHex: number,
    speed = 4.5,
    scale = 1.0,
  ) {
    let spawned = 0;
    for (let i = 0; i < this.particleSlots.length && spawned < count; i++) {
      const slot = this.particleSlots[i];
      if (!slot.active) {
        slot.active = true;
        slot.pos.copy(origin);
        slot.vel.set(
          (Math.random() - 0.5) * speed * 2,
          Math.random() * speed * 1.4 + 0.8,
          (Math.random() - 0.5) * speed * 2,
        );
        slot.life = 0;
        slot.maxLife = 0.28 + Math.random() * 0.24;
        slot.scale = scale * (0.7 + Math.random() * 0.6);
        slot.color.setHex(colorHex);
        spawned++;
      }
    }
  }

  private bindEvents() {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    const canvas = this.renderer.domElement;
    canvas.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mouseup', this.handleMouseUp);
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  private handleResize = () => {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2),
    );
  };

  private handleKeyDown = (e: KeyboardEvent) => {
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
      e.preventDefault();
    }

    const wasDown = this.keys.has(e.code);
    this.keys.add(e.code);

    if (e.code === 'KeyV' && !wasDown) {
      this.toggleCameraMode();
      return;
    }

    if (e.code === 'KeyR' && !wasDown) {
      if (this.status === 'playing' || this.status === 'paused' || this.status === 'completed') {
        this.resetRunState('playing');
      }
      return;
    }

    if ((e.code === 'KeyF' || e.code === 'Backspace') && !wasDown) {
      if (this.status === 'playing') {
        this.respawnAtCheckpoint();
      }
      return;
    }

    if (e.code === 'KeyP' && !wasDown) {
      if (this.status === 'playing') this.setStatus('paused');
      else if (this.status === 'paused') this.setStatus('playing');
      return;
    }

    if (this.status !== 'playing') return;

    if (e.code === 'Space' && !wasDown) {
      this.jumpBufferTimer = JUMP_BUFFER_TIME;
    }

    if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyE') && !wasDown) {
      this.tryDash();
    }
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private handlePointerLockChange = () => {
    this.pointerLocked = document.pointerLockElement === this.renderer.domElement;
    this.emitHud();
  };

  private handleMouseDown = (e: MouseEvent) => {
    if (this.status !== 'playing') return;
    if (e.button === 0) {
      this.isDragging = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      // Request pointer lock on click for crisp FPS/TPS look
      if (!this.pointerLocked) {
        try {
          this.renderer.domElement.requestPointerLock?.();
        } catch {
          // Fallback to drag-look seamlessly
        }
      }
    }
  };

  private handleMouseMove = (e: MouseEvent) => {
    if (this.status !== 'playing') return;
    const sens = 0.0026;
    if (this.pointerLocked) {
      this.camYaw -= e.movementX * sens;
      this.camPitch = THREE.MathUtils.clamp(
        this.camPitch + e.movementY * sens,
        -0.65,
        1.15,
      );
    } else if (this.isDragging) {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.camYaw -= dx * sens * 1.3;
      this.camPitch = THREE.MathUtils.clamp(
        this.camPitch + dy * sens * 1.3,
        -0.65,
        1.15,
      );
    }
  };

  private handleMouseUp = () => {
    this.isDragging = false;
  };

  private handleContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
  };

  private handleContextRestored = () => {
    this.contextLost = false;
  };

  private tryDash() {
    if (this.dashCooldown > 0 || this.dashTimer > 0) return;

    // Determine dash direction from movement input, or camera forward
    let moveForward = 0;
    let moveRight = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveForward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveForward -= 1;
    if (this.keys.has('KeyD')) moveRight += 1;
    if (this.keys.has('KeyA')) moveRight -= 1;

    const sinY = Math.sin(this.camYaw);
    const cosY = Math.cos(this.camYaw);
    // Forward is (-sinY, -cosY), Right is (cosY, -sinY)
    if (moveForward !== 0 || moveRight !== 0) {
      this.dashDir.set(
        -sinY * moveForward + cosY * moveRight,
        0,
        -cosY * moveForward - sinY * moveRight,
      );
      this.dashDir.normalize();
    } else {
      this.dashDir.set(-sinY, 0, -cosY).normalize();
    }

    this.dashTimer = DASH_DURATION;
    this.dashCooldown = this.modifiers.dashCooldown;
    this.playerVel.x = this.dashDir.x * this.modifiers.dashSpeed;
    this.playerVel.z = this.dashDir.z * this.modifiers.dashSpeed;
    this.playerVel.y = Math.max(this.playerVel.y, 2.2);
    this.playerYaw = Math.atan2(-this.dashDir.x, -this.dashDir.z);

    sound.dash();
    this.spawnParticles(
      _vec3A.set(this.playerPos.x, this.playerPos.y + 0.85, this.playerPos.z),
      12,
      0x22d3ee,
      5.2,
      1.1,
    );
  }

  private updateCubes(dt: number, totalSec: number) {
    for (const c of this.cubes) {
      c.prevPos.copy(c.pos);

      // Moving cube kinematics
      if (c.def.kind === 'moving' && c.def.moving) {
        const m = c.def.moving;
        const offset = Math.sin(totalSec * m.speed + c.phaseOffset) * m.amplitude;
        c.pos.set(c.def.pos[0], c.def.pos[1], c.def.pos[2]);
        if (m.axis === 'x') c.pos.x += offset;
        else if (m.axis === 'y') c.pos.y += offset;
        else if (m.axis === 'z') c.pos.z += offset;
        c.group.position.copy(c.pos);
      }

      // Crumble logic
      if (c.def.kind === 'crumble') {
        if (c.crumbleState === 'shaking') {
          c.crumbleTimer += dt;
          const shake = Math.sin(c.crumbleTimer * 52) * 0.07;
          c.group.position.set(c.pos.x + shake, c.pos.y, c.pos.z - shake * 0.5);
          if (c.crumbleTimer >= 0.7) {
            c.crumbleState = 'fallen';
            c.crumbleTimer = 0;
            c.group.visible = false;
            this.spawnParticles(c.pos, 14, 0xf87171, 4.0, 1.3);
          }
        } else if (c.crumbleState === 'fallen') {
          c.crumbleTimer += dt;
          if (c.crumbleTimer >= 2.6) {
            c.crumbleState = 'solid';
            c.crumbleTimer = 0;
            c.group.visible = true;
            c.group.position.copy(c.pos);
          }
        }
      }

      // Bounce pad spring recovery
      if (c.def.kind === 'bounce' && c.bouncePlate) {
        c.bounceCompression = THREE.MathUtils.damp(c.bounceCompression, 0, 12, dt);
        c.bouncePlate.position.y = c.half.y + 0.12 - c.bounceCompression * 0.16;
      }

      // Checkpoint floating crystal spin
      if (c.crystalMesh) {
        c.crystalMesh.rotation.y += dt * (c.checkpointActivated ? 2.4 : 1.1);
        c.crystalMesh.position.y = c.half.y + 1.35 + Math.sin(totalSec * 2.5) * 0.12;
      }

      // Finish portal rings counter-rotation
      if (c.portalRings) {
        c.portalRings[0].rotation.z += dt * 1.1;
        c.portalRings[1].rotation.z -= dt * 1.8;
        c.portalRings[1].rotation.y = Math.sin(totalSec * 1.3) * 0.35;
      }
    }
  }

  private stepPhysics(dt: number) {
    // Keyboard yaw turn fallback (ArrowLeft / ArrowRight)
    if (this.keys.has('ArrowLeft')) this.camYaw += 2.3 * dt;
    if (this.keys.has('ArrowRight')) this.camYaw -= 2.3 * dt;

    if (this.dashCooldown > 0) this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    if (this.wallJumpLockTimer > 0) this.wallJumpLockTimer = Math.max(0, this.wallJumpLockTimer - dt);
    if (this.coyoteTimer > 0) this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    if (this.jumpBufferTimer > 0) this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);

    // Carry player with moving ground platform delta
    if (this.grounded && this.groundCube && this.groundCube.def.kind === 'moving') {
      _vec3A.subVectors(this.groundCube.pos, this.groundCube.prevPos);
      this.playerPos.add(_vec3A);
    }

    // Horizontal movement input
    let moveForward = 0;
    let moveRight = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveForward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveForward -= 1;
    if (this.keys.has('KeyD')) moveRight += 1;
    if (this.keys.has('KeyA')) moveRight -= 1;

    const sinY = Math.sin(this.camYaw);
    const cosY = Math.cos(this.camYaw);

    _vec3A.set(
      -sinY * moveForward + cosY * moveRight,
      0,
      -cosY * moveForward - sinY * moveRight,
    );
    const hasInput = _vec3A.lengthSq() > 0.001;
    if (hasInput) {
      _vec3A.normalize();
      if (this.dashTimer <= 0) {
        const targetYaw = Math.atan2(-_vec3A.x, -_vec3A.z);
        // Shortest angle interpolation
        let diff = targetYaw - this.playerYaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.playerYaw += diff * Math.min(1, dt * 14);
      }
    }

    if (this.dashTimer > 0) {
      this.dashTimer -= dt;
      this.playerVel.x = this.dashDir.x * this.modifiers.dashSpeed;
      this.playerVel.z = this.dashDir.z * this.modifiers.dashSpeed;
      this.playerVel.y = Math.max(this.playerVel.y - GRAVITY * 0.25 * dt, 0.4);
    } else {
      const onIce = this.grounded && this.groundCube?.def.kind === 'ice';
      const accel = this.grounded ? (onIce ? ICE_ACCEL : GROUND_ACCEL) : AIR_ACCEL;
      const maxRun = this.modifiers.runSpeed;

      if (this.wallJumpLockTimer <= 0) {
        if (hasInput) {
          const targetVx = _vec3A.x * maxRun;
          const targetVz = _vec3A.z * maxRun;
          // Preserve extra momentum (from speed pads) if already moving faster in same direction
          const horizSpeed = Math.hypot(this.playerVel.x, this.playerVel.z);
          if (horizSpeed > maxRun + 0.5 && !onIce && this.grounded) {
            // Bleed excess speed gradually while steering
            this.playerVel.x = THREE.MathUtils.damp(this.playerVel.x, targetVx, 3.2, dt);
            this.playerVel.z = THREE.MathUtils.damp(this.playerVel.z, targetVz, 3.2, dt);
          } else if (horizSpeed > maxRun + 0.5 && !this.grounded) {
            this.playerVel.x += _vec3A.x * AIR_ACCEL * 0.5 * dt;
            this.playerVel.z += _vec3A.z * AIR_ACCEL * 0.5 * dt;
            const newSpeed = Math.hypot(this.playerVel.x, this.playerVel.z);
            if (newSpeed > horizSpeed) {
              const scale = horizSpeed / newSpeed;
              this.playerVel.x *= scale;
              this.playerVel.z *= scale;
            }
          } else {
            this.playerVel.x = moveToward(this.playerVel.x, targetVx, accel * dt);
            this.playerVel.z = moveToward(this.playerVel.z, targetVz, accel * dt);
          }
        } else if (this.grounded) {
          const friction = onIce ? ICE_FRICTION : 48.0;
          this.playerVel.x = moveToward(this.playerVel.x, 0, friction * dt);
          this.playerVel.z = moveToward(this.playerVel.z, 0, friction * dt);
        } else {
          // Gentle air drag
          this.playerVel.x = THREE.MathUtils.damp(this.playerVel.x, 0, 0.7, dt);
          this.playerVel.z = THREE.MathUtils.damp(this.playerVel.z, 0, 0.7, dt);
        }
      }

      // Gravity (slowed if wall-sliding)
      this.playerVel.y -= GRAVITY * dt;
      if (this.onWall && this.playerVel.y < WALL_SLIDE_MAX_FALL) {
        this.playerVel.y = WALL_SLIDE_MAX_FALL;
      }
    }

    // Handle Jump Buffer (Coyote / Wall-Jump / Multi-Air-Jump)
    if (this.jumpBufferTimer > 0) {
      if (this.grounded || this.coyoteTimer > 0) {
        this.playerVel.y = this.modifiers.jumpVel;
        this.grounded = false;
        this.groundCube = null;
        this.coyoteTimer = 0;
        this.jumpBufferTimer = 0;
        sound.jump();
        this.spawnParticles(this.playerPos, 6, 0xe2e8f0, 2.8, 0.8);
      } else if (this.onWall) {
        this.playerVel.y = WALL_JUMP_UP;
        this.playerVel.x = this.wallNormal.x * WALL_JUMP_PUSH;
        this.playerVel.z = this.wallNormal.z * WALL_JUMP_PUSH;
        this.wallJumpLockTimer = 0.16;
        this.airJumpsLeft = this.modifiers.maxAirJumps; // Wall-kick refreshes air jumps!
        this.onWall = false;
        this.jumpBufferTimer = 0;
        this.playerYaw = Math.atan2(-this.wallNormal.x, -this.wallNormal.z);
        sound.wallJump();
        this.spawnParticles(
          _vec3A.set(this.playerPos.x, this.playerPos.y + 0.8, this.playerPos.z),
          9,
          0x38bdf8,
          4.2,
          1.0,
        );
      } else if (this.airJumpsLeft > 0) {
        this.playerVel.y = this.modifiers.doubleJumpVel;
        this.airJumpsLeft -= 1;
        this.jumpBufferTimer = 0;
        sound.doubleJump();
        this.spawnParticles(this.playerPos, 10, 0x38bdf8, 4.0, 0.95);
      }
    }

    // Integrate & Resolve AABB collisions against cubes
    const prevY = this.playerPos.y;
    const wasGrounded = this.grounded;
    const preLandVelY = this.playerVel.y;

    this.playerPos.x += this.playerVel.x * dt;
    this.resolveHorizontalCollisions('x');

    this.playerPos.z += this.playerVel.z * dt;
    this.resolveHorizontalCollisions('z');

    this.playerPos.y += this.playerVel.y * dt;
    this.resolveVerticalCollisions(prevY);

    // Detect wall-slide contact when airborne & try automatic ledge mantle
    this.detectWallContact();
    if (this.vaultCooldown > 0) this.vaultCooldown = Math.max(0, this.vaultCooldown - dt);

    if (!this.grounded && this.vaultCooldown <= 0 && hasInput && this.playerVel.y > -7.5) {
      this.tryLedgeVault(_vec3A);
    }

    if (this.grounded) {
      this.coyoteTimer = COYOTE_TIME;
      this.airJumpsLeft = this.modifiers.maxAirJumps;

      if (!wasGrounded && preLandVelY < -3.0) {
        const impact = Math.min(1.5, Math.abs(preLandVelY) / 14);
        this.landingSquash = Math.min(0.32, impact * 0.24);
        this.camDipOffset = -Math.min(0.26, impact * 0.18);
        sound.land(impact);
        this.spawnParticles(this.playerPos, 7, 0xcbd5e1, 2.8, 0.75);
      }

      // Footstep ticks
      const hSpeed = Math.hypot(this.playerVel.x, this.playerVel.z);
      if (hSpeed > 2.0) {
        this.stepDistAccum += hSpeed * dt;
        if (this.stepDistAccum > 2.35) {
          this.stepDistAccum = 0;
          sound.step();
        }
      }

      // Trigger special cube effects on contact!
      if (this.groundCube) {
        this.handleCubeSteppedOn(this.groundCube);
      }
    } else if (this.onWall && this.playerVel.y < -0.5) {
      // Scuff dust particles while wall-sliding
      this.wallDustAccum += dt;
      if (this.wallDustAccum >= 0.075) {
        this.wallDustAccum = 0;
        this.spawnParticles(
          _vec3B.set(
            this.playerPos.x - this.wallNormal.x * PLAYER_RADIUS,
            this.playerPos.y + 0.85,
            this.playerPos.z - this.wallNormal.z * PLAYER_RADIUS,
          ),
          2,
          0x94a3b8,
          1.8,
          0.65,
        );
      }
    }

    // Collectible Gold Coins + Magnet Pull
    const magnetR = this.modifiers.magnetRadius;
    const magnetRSq = magnetR * magnetR;
    const targetY = this.playerPos.y + 0.85;

    for (const s of this.shards) {
      if (s.collected) continue;
      const dx = this.playerPos.x - s.pos.x;
      const dy = targetY - s.pos.y;
      const dz = this.playerPos.z - s.pos.z;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq < magnetRSq && distSq > 0.01) {
        const pullSpeed = this.upgradeLevels.magnet > 0 ? 15.5 : 8.5;
        const dist = Math.sqrt(distSq);
        const step = Math.min(dist, pullSpeed * dt);
        s.pos.x += (dx / dist) * step;
        s.pos.y += (dy / dist) * step;
        s.pos.z += (dz / dist) * step;
      }

      const pdx = this.playerPos.x - s.pos.x;
      const pdy = targetY - s.pos.y;
      const pdz = this.playerPos.z - s.pos.z;
      if (pdx * pdx + pdy * pdy + pdz * pdz < 1.25 * 1.25) {
        s.collected = true;
        s.group.visible = false;
        this.shardsCollected += 1;
        this.runCoinsEarned += COIN_PICKUP_VALUE;
        this.onCoinCollected(COIN_PICKUP_VALUE);
        sound.shard();
        this.setEvent(`+${COIN_PICKUP_VALUE} Coins (${this.shardsCollected}/${this.shards.length})`);
        this.spawnParticles(s.pos, 14, 0xfbbf24, 5.2, 1.0);
      }
    }

    // Fall into abyss check
    if (this.playerPos.y < this.lowestCubeY - FALL_ABYSS_OFFSET) {
      this.respawnAtCheckpoint();
    }
  }

  private resolveHorizontalCollisions(axis: 'x' | 'z') {
    const pMinY = this.playerPos.y + 0.08;
    const pMaxY = this.playerPos.y + PLAYER_HEIGHT;

    for (const c of this.cubes) {
      if (c.crumbleState === 'fallen') continue;
      const minY = c.pos.y - c.half.y;
      const maxY = c.pos.y + c.half.y;
      if (pMaxY <= minY || pMinY >= maxY) continue;

      const minX = c.pos.x - c.half.x - PLAYER_RADIUS;
      const maxX = c.pos.x + c.half.x + PLAYER_RADIUS;
      const minZ = c.pos.z - c.half.z - PLAYER_RADIUS;
      const maxZ = c.pos.z + c.half.z + PLAYER_RADIUS;

      if (
        this.playerPos.x > minX &&
        this.playerPos.x < maxX &&
        this.playerPos.z > minZ &&
        this.playerPos.z < maxZ
      ) {
        if (axis === 'x') {
          if (this.playerPos.x < c.pos.x) this.playerPos.x = minX;
          else this.playerPos.x = maxX;
          this.playerVel.x = 0;
        } else {
          if (this.playerPos.z < c.pos.z) this.playerPos.z = minZ;
          else this.playerPos.z = maxZ;
          this.playerVel.z = 0;
        }
      }
    }
  }

  private resolveVerticalCollisions(prevY: number) {
    this.grounded = false;
    this.groundCube = null;

    for (const c of this.cubes) {
      if (c.crumbleState === 'fallen') continue;
      const minX = c.pos.x - c.half.x - PLAYER_RADIUS * 0.85;
      const maxX = c.pos.x + c.half.x + PLAYER_RADIUS * 0.85;
      const minZ = c.pos.z - c.half.z - PLAYER_RADIUS * 0.85;
      const maxZ = c.pos.z + c.half.z + PLAYER_RADIUS * 0.85;

      if (
        this.playerPos.x < minX ||
        this.playerPos.x > maxX ||
        this.playerPos.z < minZ ||
        this.playerPos.z > maxZ
      ) {
        continue;
      }

      const topY = c.pos.y + c.half.y;
      const bottomY = c.pos.y - c.half.y;

      // Landing on top
      if (
        this.playerVel.y <= 0 &&
        prevY >= topY - 0.32 &&
        this.playerPos.y <= topY + 0.04
      ) {
        this.playerPos.y = topY;
        this.playerVel.y = 0;
        this.grounded = true;
        this.groundCube = c;
      } else if (
        // Hitting underside
        this.playerVel.y > 0 &&
        prevY + PLAYER_HEIGHT <= bottomY + 0.25 &&
        this.playerPos.y + PLAYER_HEIGHT >= bottomY
      ) {
        this.playerPos.y = bottomY - PLAYER_HEIGHT;
        this.playerVel.y = 0;
      }
    }
  }

  private detectWallContact() {
    this.onWall = false;
    if (this.grounded) return;

    const pMinY = this.playerPos.y + 0.25;
    const pMaxY = this.playerPos.y + PLAYER_HEIGHT - 0.15;
    const probe = PLAYER_RADIUS + 0.14;

    for (const c of this.cubes) {
      if (c.crumbleState === 'fallen') continue;
      // Only tall cubes or explicit wall-jump cubes support wall slide
      if (c.def.kind !== 'wall' && c.half.y < 1.4) continue;

      const minY = c.pos.y - c.half.y;
      const maxY = c.pos.y + c.half.y;
      if (pMaxY <= minY || pMinY >= maxY) continue;

      const minX = c.pos.x - c.half.x;
      const maxX = c.pos.x + c.half.x;
      const minZ = c.pos.z - c.half.z;
      const maxZ = c.pos.z + c.half.z;

      const withinZ = this.playerPos.z >= minZ - 0.1 && this.playerPos.z <= maxZ + 0.1;
      const withinX = this.playerPos.x >= minX - 0.1 && this.playerPos.x <= maxX + 0.1;

      if (withinZ) {
        if (Math.abs(this.playerPos.x - (minX - PLAYER_RADIUS)) < probe) {
          this.onWall = true;
          this.wallNormal.set(-1, 0, 0);
          return;
        }
        if (Math.abs(this.playerPos.x - (maxX + PLAYER_RADIUS)) < probe) {
          this.onWall = true;
          this.wallNormal.set(1, 0, 0);
          return;
        }
      }
      if (withinX) {
        if (Math.abs(this.playerPos.z - (minZ - PLAYER_RADIUS)) < probe) {
          this.onWall = true;
          this.wallNormal.set(0, 0, -1);
          return;
        }
        if (Math.abs(this.playerPos.z - (maxZ + PLAYER_RADIUS)) < probe) {
          this.onWall = true;
          this.wallNormal.set(0, 0, 1);
          return;
        }
      }
    }
  }

  /**
   * Automatic Parkour Ledge Vault: if the player is pressing into a cube lip just below its top surface,
   * smoothly mantle up onto the edge instead of snagging their shins.
   */
  private tryLedgeVault(wishDir: THREE.Vector3) {
    const reachX = this.playerPos.x + wishDir.x * (PLAYER_RADIUS + 0.34);
    const reachZ = this.playerPos.z + wishDir.z * (PLAYER_RADIUS + 0.34);

    for (const c of this.cubes) {
      if (c.crumbleState === 'fallen') continue;
      if (c.def.kind === 'wall') continue; // Preserve tall walls for wall-kicking

      const topY = c.pos.y + c.half.y;
      const lipDelta = topY - this.playerPos.y;
      if (lipDelta <= 0.02 || lipDelta > 0.72) continue;

      if (
        reachX >= c.pos.x - c.half.x &&
        reachX <= c.pos.x + c.half.x &&
        reachZ >= c.pos.z - c.half.z &&
        reachZ <= c.pos.z + c.half.z
      ) {
        this.playerPos.y = topY + 0.02;
        this.playerPos.x += wishDir.x * 0.24;
        this.playerPos.z += wishDir.z * 0.24;
        this.playerVel.y = Math.max(0, this.playerVel.y * 0.2);
        this.grounded = true;
        this.groundCube = c;
        this.airJumpsLeft = this.modifiers.maxAirJumps;
        this.vaultCooldown = 0.28;
        this.landingSquash = 0.22;
        this.camDipOffset = -0.14;
        sound.vault();
        this.setEvent('Ledge Vault');
        this.spawnParticles(this.playerPos, 6, 0xe2e8f0, 2.5, 0.75);
        return;
      }
    }
  }

  private handleCubeSteppedOn(cube: RuntimeCube) {
    const kind = cube.def.kind;

    if (kind === 'bounce') {
      this.playerVel.y = BOUNCE_VEL;
      this.grounded = false;
      this.groundCube = null;
      this.airJumpsLeft = this.modifiers.maxAirJumps;
      cube.bounceCompression = 1.0;
      sound.bounce();
      this.spawnParticles(
        _vec3A.set(cube.pos.x, cube.pos.y + cube.half.y + 0.2, cube.pos.z),
        14,
        0xf59e0b,
        5.5,
        1.1,
      );
    } else if (kind === 'speed') {
      const dir = cube.def.boostDir ?? [0, -1];
      const len = Math.hypot(dir[0], dir[1]) || 1;
      this.playerVel.x = (dir[0] / len) * SPEED_BOOST_VEL;
      this.playerVel.z = (dir[1] / len) * SPEED_BOOST_VEL;
      sound.speedBoost();
      this.spawnParticles(this.playerPos, 6, 0x22d3ee, 3.8, 0.85);
    } else if (kind === 'crumble') {
      if (cube.crumbleState === 'solid') {
        cube.crumbleState = 'shaking';
        cube.crumbleTimer = 0;
        sound.crumble();
      }
    } else if (kind === 'checkpoint') {
      if (!cube.checkpointActivated) {
        cube.checkpointActivated = true;
        if (cube.crystalMesh) cube.crystalMesh.material = this.materialBank.crystalActiveMaterial;
        if (cube.ringMesh) cube.ringMesh.material = this.materialBank.crystalActiveMaterial;
        this.activeCheckpointIndex += 1;
        this.respawnPos.set(cube.pos.x, cube.pos.y + cube.half.y + 0.06, cube.pos.z);
        this.respawnYaw = this.camYaw;
        sound.checkpoint();
        this.setEvent(`Checkpoint ${this.activeCheckpointIndex}/${this.checkpoints.length}`);
        this.spawnParticles(
          _vec3A.set(cube.pos.x, cube.pos.y + cube.half.y + 0.6, cube.pos.z),
          16,
          0x10b981,
          5.0,
          1.15,
        );
      }
    } else if (kind === 'finish') {
      this.completeCourse();
    }
  }

  private completeCourse() {
    if (this.status === 'completed') return;
    this.status = 'completed';
    sound.finish();

    const par = this.course.parTimes;
    let medal: 'Gold' | 'Silver' | 'Bronze' | 'Cleared' = 'Cleared';
    if (this.elapsed <= par.gold) medal = 'Gold';
    else if (this.elapsed <= par.silver) medal = 'Silver';
    else if (this.elapsed <= par.bronze) medal = 'Bronze';

    const bonusCoins = getMedalCoinReward(medal);
    this.completedMedal = medal;
    this.completionBonusCoins = bonusCoins;
    this.runCoinsEarned += bonusCoins;

    const result = this.onCourseComplete(
      this.course,
      this.elapsed,
      this.shardsCollected,
      medal,
      bonusCoins,
    );
    this.isNewBest = result.isNewBest;

    this.spawnParticles(
      _vec3A.set(this.playerPos.x, this.playerPos.y + 1.4, this.playerPos.z),
      30,
      0xfbbf24,
      7.0,
      1.35,
    );

    if (document.pointerLockElement === this.renderer.domElement) {
      document.exitPointerLock?.();
    }
    this.emitHud();
  }

  private updateRunnerVisuals(dt: number, totalSec: number) {
    this.runnerRig.root.position.copy(this.playerPos);
    this.runnerRig.root.rotation.y = this.playerYaw;

    // Turn banking lean
    let yawDelta = this.playerYaw - this.prevPlayerYaw;
    while (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
    while (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
    this.prevPlayerYaw = this.playerYaw;
    const targetBank = THREE.MathUtils.clamp(yawDelta * 6.5, -0.22, 0.22);
    this.runnerRig.bodyPivot.rotation.z = THREE.MathUtils.damp(
      this.runnerRig.bodyPivot.rotation.z,
      targetBank,
      10,
      dt,
    );

    // Squash & stretch recovery
    this.landingSquash = THREE.MathUtils.damp(this.landingSquash, 0, 12, dt);
    const stretchY = this.grounded
      ? 1 - this.landingSquash
      : 1 + THREE.MathUtils.clamp(Math.abs(this.playerVel.y) * 0.012, 0, 0.16);
    const squashXZ = 1 / Math.sqrt(stretchY);
    this.runnerRig.bodyPivot.scale.set(squashXZ, stretchY, squashXZ);

    const horizSpeed = Math.hypot(this.playerVel.x, this.playerVel.z);
    if (this.grounded && horizSpeed > 0.6) {
      this.runCycle += dt * Math.min(18, 6 + horizSpeed * 0.95);
      const swing = Math.sin(this.runCycle) * 0.78;
      this.runnerRig.leftLeg.rotation.x = swing;
      this.runnerRig.rightLeg.rotation.x = -swing;
      this.runnerRig.leftArm.rotation.x = -swing * 0.88;
      this.runnerRig.rightArm.rotation.x = swing * 0.88;
      this.runnerRig.bodyPivot.position.y = Math.abs(Math.cos(this.runCycle)) * 0.065;
      const forwardLean = Math.min(0.24, horizSpeed * 0.02);
      this.runnerRig.bodyPivot.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.bodyPivot.rotation.x,
        forwardLean,
        10,
        dt,
      );
    } else if (!this.grounded) {
      // Airborne tuck / wall-slide brace pose
      const targetLeg = this.onWall ? 0.38 : 0.48;
      this.runnerRig.leftLeg.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.leftLeg.rotation.x,
        targetLeg,
        12,
        dt,
      );
      this.runnerRig.rightLeg.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.rightLeg.rotation.x,
        -targetLeg * 0.6,
        12,
        dt,
      );
      this.runnerRig.leftArm.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.leftArm.rotation.x,
        this.onWall ? -1.05 : -0.65,
        10,
        dt,
      );
      this.runnerRig.rightArm.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.rightArm.rotation.x,
        this.onWall ? -0.45 : -0.65,
        10,
        dt,
      );
      this.runnerRig.bodyPivot.position.y = THREE.MathUtils.damp(
        this.runnerRig.bodyPivot.position.y,
        0,
        10,
        dt,
      );
      this.runnerRig.bodyPivot.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.bodyPivot.rotation.x,
        this.dashTimer > 0 ? 0.36 : 0.08,
        10,
        dt,
      );
    } else {
      // Idle breathing
      const idle = Math.sin(totalSec * 2.5) * 0.04;
      this.runnerRig.leftLeg.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.leftLeg.rotation.x,
        0,
        12,
        dt,
      );
      this.runnerRig.rightLeg.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.rightLeg.rotation.x,
        0,
        12,
        dt,
      );
      this.runnerRig.leftArm.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.leftArm.rotation.x,
        idle,
        10,
        dt,
      );
      this.runnerRig.rightArm.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.rightArm.rotation.x,
        -idle,
        10,
        dt,
      );
      this.runnerRig.bodyPivot.position.y = idle * 0.5;
      this.runnerRig.bodyPivot.rotation.x = THREE.MathUtils.damp(
        this.runnerRig.bodyPivot.rotation.x,
        0,
        12,
        dt,
      );
    }

    // Thruster glow scale during dash
    const thrusterScale = this.dashTimer > 0 ? 1.85 : 1.0;
    this.runnerRig.thrusterLeft.scale.setScalar(thrusterScale);
    this.runnerRig.thrusterRight.scale.setScalar(thrusterScale);

    // Projected Drop Shadow onto nearest cube top below player!
    let highestBelow = -Infinity;
    for (const c of this.cubes) {
      if (c.crumbleState === 'fallen') continue;
      if (
        this.playerPos.x >= c.pos.x - c.half.x &&
        this.playerPos.x <= c.pos.x + c.half.x &&
        this.playerPos.z >= c.pos.z - c.half.z &&
        this.playerPos.z <= c.pos.z + c.half.z
      ) {
        const topY = c.pos.y + c.half.y;
        if (topY <= this.playerPos.y + 0.08 && topY > highestBelow) {
          highestBelow = topY;
        }
      }
    }

    if (highestBelow > -Infinity) {
      const dist = Math.max(0, this.playerPos.y - highestBelow);
      const fade = THREE.MathUtils.clamp(1 - dist / 12, 0.15, 1);
      this.dropShadowMesh.visible = true;
      this.dropShadowMesh.position.set(this.playerPos.x, highestBelow + 0.025, this.playerPos.z);
      this.dropShadowMesh.scale.setScalar(0.65 + fade * 0.45);
      this.dropShadowMat.opacity = 0.65 * fade;
    } else {
      this.dropShadowMesh.visible = false;
    }

    // Animate floating gold coins
    for (const s of this.shards) {
      if (s.collected) continue;
      s.group.rotation.y += dt * 2.6;
      const bob = Math.sin(totalSec * 3.0 + s.basePos.z) * 0.2;
      s.group.position.set(s.pos.x, s.pos.y + bob, s.pos.z);
    }
  }

  private updateParticles(dt: number) {
    let dirty = false;
    for (let i = 0; i < this.particleSlots.length; i++) {
      const p = this.particleSlots[i];
      if (!p.active) continue;
      dirty = true;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        _dummy.scale.set(0, 0, 0);
        _dummy.updateMatrix();
        this.particleMesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }
      p.vel.y -= 14 * dt;
      p.pos.addScaledVector(p.vel, dt);
      const t = 1 - p.life / p.maxLife;
      _dummy.position.copy(p.pos);
      _dummy.rotation.set(p.life * 6, p.life * 4, 0);
      _dummy.scale.setScalar(p.scale * t);
      _dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, _dummy.matrix);
      this.particleMesh.setColorAt(i, p.color);
    }
    if (dirty) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) {
        this.particleMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  private updateCamera(dt: number, snap = false) {
    // Dynamic speed FOV
    const horizSpeed = Math.hypot(this.playerVel.x, this.playerVel.z);
    const targetFov = 72 + THREE.MathUtils.clamp((horizSpeed - 9) * 1.15, 0, 12);
    this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 8, dt);
    this.camera.updateProjectionMatrix();

    if (this.status === 'menu') {
      // Gentle cinematic flyover orbit around start/course
      const t = performance.now() * 0.00025;
      const radius = 14;
      _vec3A.set(Math.sin(t) * radius, 7.5, Math.cos(t) * radius - 8);
      this.camera.position.lerp(_vec3A, snap ? 1 : Math.min(1, dt * 3));
      this.camera.lookAt(0, 2.5, -18);
      return;
    }

    // Smooth camera landing dip recovery & stride head-bobbing
    this.camDipOffset = THREE.MathUtils.damp(this.camDipOffset, 0, 11, dt);
    let bobY = 0;
    let bobX = 0;
    if (this.grounded && horizSpeed > 1.2) {
      this.headBobPhase += dt * (6.5 + horizSpeed * 0.85);
      const amp = Math.min(1, horizSpeed / 9.5);
      bobY = Math.sin(this.headBobPhase * 2) * 0.042 * amp;
      bobX = Math.cos(this.headBobPhase) * 0.025 * amp;
    }

    // Wall-run Dutch tilt & strafe roll
    let targetRoll = 0;
    if (this.onWall) {
      // Right vector of camera: (cos(camYaw), 0, -sin(camYaw))
      const rightX = Math.cos(this.camYaw);
      const rightZ = -Math.sin(this.camYaw);
      const wallSide = this.wallNormal.x * rightX + this.wallNormal.z * rightZ;
      targetRoll = wallSide * 0.11;
    } else {
      const strafe =
        (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
      targetRoll = -strafe * 0.022;
    }
    this.camRollAngle = THREE.MathUtils.damp(this.camRollAngle, targetRoll, 10, dt);

    if (this.cameraMode === 'first') {
      const rightX = Math.cos(this.camYaw);
      const rightZ = -Math.sin(this.camYaw);
      const eyeY = this.playerPos.y + 1.48 + this.camDipOffset + bobY;
      this.camera.position.set(
        this.playerPos.x + rightX * bobX,
        eyeY,
        this.playerPos.z + rightZ * bobX,
      );
      const lookDist = 10;
      const cosP = Math.cos(this.camPitch);
      _vec3A.set(
        this.camera.position.x - Math.sin(this.camYaw) * cosP * lookDist,
        eyeY - Math.sin(this.camPitch) * lookDist,
        this.camera.position.z - Math.cos(this.camYaw) * cosP * lookDist,
      );
      this.camera.lookAt(_vec3A);
      this.camera.rotateZ(this.camRollAngle);
    } else {
      const camDist = 6.2;
      const cosP = Math.cos(this.camPitch);
      const desiredX = this.playerPos.x + Math.sin(this.camYaw) * cosP * camDist;
      const desiredY =
        this.playerPos.y + 1.65 + this.camDipOffset * 0.65 + Math.sin(this.camPitch) * camDist;
      const desiredZ = this.playerPos.z + Math.cos(this.camYaw) * cosP * camDist;

      if (snap) {
        this.camCurrentPos.set(desiredX, desiredY, desiredZ);
      } else {
        this.camCurrentPos.x = THREE.MathUtils.damp(this.camCurrentPos.x, desiredX, 16, dt);
        this.camCurrentPos.y = THREE.MathUtils.damp(this.camCurrentPos.y, desiredY, 14, dt);
        this.camCurrentPos.z = THREE.MathUtils.damp(this.camCurrentPos.z, desiredZ, 16, dt);
      }

      this.camera.position.copy(this.camCurrentPos);
      _vec3B.set(
        this.playerPos.x,
        this.playerPos.y + 1.35 + this.camDipOffset * 0.5,
        this.playerPos.z,
      );
      if (snap) {
        this.camLookTarget.copy(_vec3B);
      } else {
        this.camLookTarget.x = THREE.MathUtils.damp(this.camLookTarget.x, _vec3B.x, 18, dt);
        this.camLookTarget.y = THREE.MathUtils.damp(this.camLookTarget.y, _vec3B.y, 18, dt);
        this.camLookTarget.z = THREE.MathUtils.damp(this.camLookTarget.z, _vec3B.z, 18, dt);
      }
      this.camera.lookAt(this.camLookTarget);
      this.camera.rotateZ(this.camRollAngle * 0.45);
    }

    // Keep shadow frustum centered near player for razor-sharp shadows across long courses
    this.keyLight.position.set(
      this.playerPos.x + 26,
      this.playerPos.y + 46,
      this.playerPos.z + 22,
    );
    this.keyLight.target.position.copy(this.playerPos);
    this.keyLight.target.updateMatrixWorld();
  }

  private emitHud() {
    const horizSpeed = Math.hypot(this.playerVel.x, this.playerVel.z);
    this.onHudUpdate({
      status: this.status,
      courseId: this.course.id,
      courseName: this.course.name,
      elapsed: this.elapsed,
      speed: horizSpeed,
      checkpointIndex: this.activeCheckpointIndex,
      totalCheckpoints: this.checkpoints.length,
      shardsCollected: this.shardsCollected,
      totalShards: this.shards.length,
      runCoinsEarned: this.runCoinsEarned,
      deaths: this.deaths,
      dashReadyRatio: 1 - this.dashCooldown / this.modifiers.dashCooldown,
      airJumpsLeft: this.airJumpsLeft,
      maxAirJumps: this.modifiers.maxAirJumps,
      onWall: this.onWall,
      cameraMode: this.cameraMode,
      pointerLocked: this.pointerLocked,
      lastEvent: this.lastEvent,
      medal: this.completedMedal,
      completionBonusCoins: this.completionBonusCoins,
      isNewBest: this.isNewBest,
      bestTime: this.getBestTime(this.course.id),
    });
  }

  private tick = (now = performance.now()) => {
    if (this.disposed) return;
    const rawDt = (now - this.lastTimestamp) / 1000;
    this.lastTimestamp = now;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    const totalSec = now * 0.001;

    if (this.lastEventTimer > 0) {
      this.lastEventTimer -= dt;
      if (this.lastEventTimer <= 0) {
        this.lastEvent = null;
      }
    }

    if (this.status === 'playing') {
      this.elapsed += dt;
      this.updateCubes(dt, totalSec);
      this.stepPhysics(dt);
      this.updateRunnerVisuals(dt, totalSec);
      const totalSpeed = Math.hypot(this.playerVel.x, this.playerVel.y, this.playerVel.z);
      sound.updateAmbience(totalSpeed, this.onWall && this.playerVel.y < -0.5, true);
    } else {
      this.updateCubes(dt, totalSec);
      this.updateRunnerVisuals(dt, totalSec);
      sound.updateAmbience(0, false, false);
    }

    // Slowly drift volumetric cloud layers
    if (this.cloudMesh && this.cloudData.length > 0) {
      for (let i = 0; i < this.cloudData.length; i++) {
        const cl = this.cloudData[i];
        cl.x += cl.speed * dt;
        if (cl.x > 130) cl.x = -130;
        _dummy.position.set(cl.x, cl.y, cl.z);
        _dummy.scale.set(cl.sx, 1, cl.sz);
        _dummy.rotation.set(0, 0, 0);
        _dummy.updateMatrix();
        this.cloudMesh.setMatrixAt(i, _dummy.matrix);
      }
      this.cloudMesh.instanceMatrix.needsUpdate = true;
    }

    this.updateParticles(dt);
    this.updateCamera(dt, false);

    if (!this.contextLost) {
      this.renderer.render(this.scene, this.camera);
    }

    this.hudEmitAccum += dt;
    if (this.hudEmitAccum >= 0.05) {
      this.hudEmitAccum = 0;
      this.emitHud();
    }

    this.scheduleNextFrame();
  };

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private scheduleNextFrame() {
    if (this.disposed) return;
    if (this.isSoftwareGl) {
      this.afterDraw(() => this.tick(performance.now()));
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  }

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);

    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mouseup', this.handleMouseUp);
    canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);

    if (document.pointerLockElement === canvas) {
      document.exitPointerLock?.();
    }

    this.clearLevel();
    this.skyTexture?.dispose();
    this.sharedGeos.forEach((g) => g.dispose());
    this.sharedMats.forEach((m) => m.dispose());
    this.dropShadowGeo.dispose();
    this.dropShadowMat.dispose();
    this.materialBank.dispose();
    this.envRT?.dispose();
    sound.updateAmbience(0, false, false);
    this.renderer.dispose();
    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}

function moveToward(current: number, target: number, maxDelta: number): number {
  if (Math.abs(target - current) <= maxDelta) return target;
  return current + Math.sign(target - current) * maxDelta;
}
