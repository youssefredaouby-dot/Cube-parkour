export type CubeKind =
  | 'normal'
  | 'start'
  | 'checkpoint'
  | 'finish'
  | 'bounce'
  | 'speed'
  | 'ice'
  | 'crumble'
  | 'moving'
  | 'wall';

export interface MovingSpec {
  axis: 'x' | 'y' | 'z';
  amplitude: number;
  speed: number;
  phase?: number;
}

export interface CubeDef {
  id: string;
  kind: CubeKind;
  pos: [number, number, number];
  size: [number, number, number];
  moving?: MovingSpec;
  /** Direction vector on XZ for speed pads, defaults to [0, -1] (towards -Z) */
  boostDir?: [number, number];
  accentColor?: number;
}

export interface ShardDef {
  id: string;
  pos: [number, number, number];
}

export interface CourseDef {
  id: string;
  index: number;
  name: string;
  subtitle: string;
  difficulty: 'Beginner' | 'Intermediate' | 'Advanced' | 'Master';
  parTimes: {
    gold: number;
    silver: number;
    bronze: number;
  };
  skyColor: number;
  fogDensity: number;
  spawnYaw: number;
  cubes: CubeDef[];
  shards: ShardDef[];
}

export type CameraMode = 'third' | 'first';

export type GameStatus = 'menu' | 'playing' | 'paused' | 'completed';

export type UpgradeId = 'speed' | 'jump' | 'dash' | 'airJumps' | 'magnet';

export type UpgradeLevels = Record<UpgradeId, number>;

export interface UpgradeDef {
  id: UpgradeId;
  name: string;
  description: string;
  maxLevel: number;
  costs: number[];
  effects: string[];
}

export interface HudSnapshot {
  status: GameStatus;
  courseId: string;
  courseName: string;
  elapsed: number;
  speed: number;
  checkpointIndex: number;
  totalCheckpoints: number;
  shardsCollected: number;
  totalShards: number;
  runCoinsEarned: number;
  deaths: number;
  dashReadyRatio: number; // 0..1 (1 = ready)
  airJumpsLeft: number;
  maxAirJumps: number;
  onWall: boolean;
  cameraMode: CameraMode;
  pointerLocked: boolean;
  lastEvent: string | null;
  medal: 'Gold' | 'Silver' | 'Bronze' | 'Cleared' | null;
  completionBonusCoins: number;
  isNewBest: boolean;
  bestTime: number | null;
}

export interface CourseRecord {
  bestTime: number;
  bestShards: number;
  medal: 'Gold' | 'Silver' | 'Bronze' | 'Cleared';
}
