import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Coins,
  Eye,
  Flag,
  Layers,
  Pause,
  Play,
  RotateCcw,
  ShoppingBag,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { sound } from './game/audio';
import { COURSES } from './game/courses';
import { ParkourEngine } from './game/ParkourEngine';
import { CourseDef, CourseRecord, HudSnapshot, UpgradeId, UpgradeLevels } from './game/types';
import { DEFAULT_UPGRADE_LEVELS, UPGRADES } from './game/upgrades';

const RECORDS_STORAGE_KEY = 'cube_vault_records_v1';
const WALLET_STORAGE_KEY = 'cube_vault_wallet_v1';

interface WalletState {
  coins: number;
  upgrades: UpgradeLevels;
}

function loadRecords(): Record<string, CourseRecord> {
  try {
    const raw = localStorage.getItem(RECORDS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, CourseRecord>) : {};
  } catch {
    return {};
  }
}

function saveRecords(records: Record<string, CourseRecord>) {
  try {
    localStorage.setItem(RECORDS_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota errors
  }
}

function loadWallet(): WalletState {
  try {
    const raw = localStorage.getItem(WALLET_STORAGE_KEY);
    if (!raw) return { coins: 0, upgrades: { ...DEFAULT_UPGRADE_LEVELS } };
    const parsed = JSON.parse(raw) as Partial<WalletState>;
    return {
      coins: typeof parsed.coins === 'number' && parsed.coins >= 0 ? parsed.coins : 0,
      upgrades: {
        ...DEFAULT_UPGRADE_LEVELS,
        ...(parsed.upgrades ?? {}),
      },
    };
  } catch {
    return { coins: 0, upgrades: { ...DEFAULT_UPGRADE_LEVELS } };
  }
}

function saveWallet(wallet: WalletState) {
  try {
    localStorage.setItem(WALLET_STORAGE_KEY, JSON.stringify(wallet));
  } catch {
    // Ignore storage quota errors
  }
}

function formatTime(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  const whole = Math.floor(rem);
  const hundredths = Math.floor((rem - whole) * 100);
  const mm = mins > 0 ? `${mins}:` : '';
  const ss = String(whole).padStart(2, '0');
  const hh = String(hundredths).padStart(2, '0');
  return `${mm}${ss}.${hh}`;
}

const INITIAL_HUD: HudSnapshot = {
  status: 'menu',
  courseId: COURSES[0].id,
  courseName: COURSES[0].name,
  elapsed: 0,
  speed: 0,
  checkpointIndex: 0,
  totalCheckpoints: 2,
  shardsCollected: 0,
  totalShards: COURSES[0].shards.length,
  runCoinsEarned: 0,
  deaths: 0,
  dashReadyRatio: 1,
  airJumpsLeft: 1,
  maxAirJumps: 1,
  onWall: false,
  cameraMode: 'third',
  pointerLocked: false,
  lastEvent: null,
  medal: null,
  completionBonusCoins: 0,
  isNewBest: false,
  bestTime: null,
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ParkourEngine | null>(null);

  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [records, setRecords] = useState<Record<string, CourseRecord>>(() => loadRecords());
  const recordsRef = useRef(records);
  recordsRef.current = records;

  const [wallet, setWallet] = useState<WalletState>(() => loadWallet());
  const walletRef = useRef(wallet);
  walletRef.current = wallet;

  const [selectedCourseId, setSelectedCourseId] = useState<string>(COURSES[0].id);
  const [menuTab, setMenuTab] = useState<'courses' | 'upgrades'>('courses');
  const [muted, setMuted] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);

  const handleCoinCollected = useCallback((amount: number) => {
    const nextWallet: WalletState = {
      ...walletRef.current,
      coins: walletRef.current.coins + amount,
    };
    walletRef.current = nextWallet;
    setWallet(nextWallet);
    saveWallet(nextWallet);
  }, []);

  const handleCourseComplete = useCallback(
    (
      course: CourseDef,
      time: number,
      shards: number,
      medal: 'Gold' | 'Silver' | 'Bronze' | 'Cleared',
      bonusCoins: number,
    ) => {
      const current = recordsRef.current[course.id];
      const isNewBest = !current || time < current.bestTime;
      const bestTime = isNewBest ? time : current.bestTime;
      const bestShards = current ? Math.max(current.bestShards, shards) : shards;

      const rankOrder = { Gold: 4, Silver: 3, Bronze: 2, Cleared: 1 };
      const bestMedal =
        current && rankOrder[current.medal] > rankOrder[medal] ? current.medal : medal;

      const updated: Record<string, CourseRecord> = {
        ...recordsRef.current,
        [course.id]: { bestTime, bestShards, medal: bestMedal },
      };
      recordsRef.current = updated;
      setRecords(updated);
      saveRecords(updated);

      const nextWallet: WalletState = {
        ...walletRef.current,
        coins: walletRef.current.coins + bonusCoins,
      };
      walletRef.current = nextWallet;
      setWallet(nextWallet);
      saveWallet(nextWallet);

      return { isNewBest, bestTime };
    },
    [],
  );

  const getBestTime = useCallback((courseId: string): number | null => {
    return recordsRef.current[courseId]?.bestTime ?? null;
  }, []);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const engine = new ParkourEngine(mount, {
      initialUpgrades: walletRef.current.upgrades,
      onHudUpdate: (snapshot) => setHud(snapshot),
      onCourseComplete: handleCourseComplete,
      onCoinCollected: handleCoinCollected,
      getBestTime,
    });
    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [handleCourseComplete, handleCoinCollected, getBestTime]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyH') {
        setDockCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleStartCourse = (courseId: string) => {
    const course = COURSES.find((c) => c.id === courseId) ?? COURSES[0];
    setSelectedCourseId(course.id);
    engineRef.current?.loadCourse(course, 'playing');
  };

  const handleSelectPreviewCourse = (courseId: string) => {
    const course = COURSES.find((c) => c.id === courseId) ?? COURSES[0];
    setSelectedCourseId(course.id);
    engineRef.current?.loadCourse(course, 'menu');
  };

  const handleBuyUpgrade = (upgradeId: UpgradeId) => {
    const def = UPGRADES.find((u) => u.id === upgradeId);
    if (!def) return;
    const currentLv = wallet.upgrades[upgradeId] ?? 0;
    if (currentLv >= def.maxLevel) return;
    const cost = def.costs[currentLv];
    if (wallet.coins < cost) return;

    const nextUpgrades: UpgradeLevels = {
      ...wallet.upgrades,
      [upgradeId]: currentLv + 1,
    };
    const nextWallet: WalletState = {
      coins: wallet.coins - cost,
      upgrades: nextUpgrades,
    };
    walletRef.current = nextWallet;
    setWallet(nextWallet);
    saveWallet(nextWallet);
    engineRef.current?.setUpgradeLevels(nextUpgrades);
    sound.upgradeBuy();
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    sound.setMuted(next);
  };

  const handleRestart = () => {
    engineRef.current?.resetRunState('playing');
  };

  const handleCheckpointRespawn = () => {
    engineRef.current?.respawnAtCheckpoint();
  };

  const handleToggleCamera = () => {
    engineRef.current?.toggleCameraMode();
  };

  const handlePauseToggle = () => {
    if (hud.status === 'playing') {
      engineRef.current?.setStatus('paused');
    } else if (hud.status === 'paused') {
      engineRef.current?.setStatus('playing');
    }
  };

  const handleOpenMenu = (tab: 'courses' | 'upgrades' = 'courses') => {
    setMenuTab(tab);
    engineRef.current?.setStatus('menu');
  };

  const currentCourse = COURSES.find((c) => c.id === hud.courseId) ?? COURSES[0];
  const nextCourse = COURSES.find((c) => c.index === currentCourse.index + 1) ?? null;

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#0b111e]">
      {/* Isolated WebGL Canvas Container */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* First-Person Crosshair */}
      {hud.status === 'playing' && hud.cameraMode === 'first' && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-10">
          <div className="relative w-4 h-4">
            <span className="absolute left-1/2 top-0 -translate-x-1/2 w-[1.5px] h-1.5 bg-white/80" />
            <span className="absolute left-1/2 bottom-0 -translate-x-1/2 w-[1.5px] h-1.5 bg-white/80" />
            <span className="absolute top-1/2 left-0 -translate-y-1/2 h-[1.5px] w-1.5 bg-white/80" />
            <span className="absolute top-1/2 right-0 -translate-y-1/2 h-[1.5px] w-1.5 bg-white/80" />
          </div>
        </div>
      )}

      {/* Top HUD Row */}
      <header className="pointer-events-none absolute top-0 left-0 right-0 z-20 flex items-start justify-between gap-8 px-6 py-5">
        {/* Left: Live Run Timer & Metrics */}
        <div className="bg-[#0b111e]/90 border border-white/10 rounded-xl px-4 py-3 min-w-[260px]">
          <div className="flex items-center justify-between gap-4">
            <span className="font-display text-xs font-semibold tracking-wider uppercase text-sky-400 whitespace-nowrap">
              {hud.courseName}
            </span>
            <span className="flex items-center gap-1.5 font-mono-tabular text-xs font-semibold text-amber-300 whitespace-nowrap">
              <Coins className="w-3.5 h-3.5 text-amber-400" />
              {wallet.coins}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-4 mt-0.5">
            <div className="font-mono-tabular text-3xl font-bold tracking-tight text-white leading-none">
              {formatTime(hud.elapsed)}
            </div>
            {hud.bestTime !== null && (
              <span className="font-mono-tabular text-xs text-slate-400 whitespace-nowrap">
                Best {formatTime(hud.bestTime)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-300 mt-2 whitespace-nowrap">
            <span>
              Checkpoints {hud.checkpointIndex}/{hud.totalCheckpoints}
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span>
              Coins {hud.shardsCollected}/{hud.totalShards}
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span className="font-mono-tabular">{hud.speed.toFixed(1)} m/s</span>
          </div>
        </div>

        {/* Center Transient Event Callout */}
        {hud.lastEvent && hud.status === 'playing' && (
          <div className="bg-[#0b111e]/90 border border-amber-400/35 rounded-lg px-4 py-2 text-xs font-medium text-amber-200 whitespace-nowrap">
            {hud.lastEvent}
          </div>
        )}

        {/* Right: Single-Line Action Bar */}
        <div className="pointer-events-auto flex items-center gap-2 bg-[#0b111e]/90 border border-white/10 rounded-xl p-1.5">
          <button
            type="button"
            onClick={() => handleOpenMenu('courses')}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5" />
            Courses
          </button>
          <button
            type="button"
            onClick={() => handleOpenMenu('upgrades')}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-300 hover:text-amber-200 hover:bg-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ShoppingBag className="w-3.5 h-3.5" />
            Upgrades
          </button>
          <button
            type="button"
            onClick={handleToggleCamera}
            title="Switch Camera (V)"
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            {hud.cameraMode === 'third' ? '3rd Person' : '1st Person'}
          </button>
          {hud.status === 'playing' && (
            <>
              <button
                type="button"
                onClick={handleCheckpointRespawn}
                title="Respawn at Checkpoint (F)"
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Flag className="w-3.5 h-3.5" />
                Checkpoint
              </button>
              <button
                type="button"
                onClick={handleRestart}
                title="Restart Course (R)"
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Restart
              </button>
              <button
                type="button"
                onClick={handlePauseToggle}
                title="Pause (P)"
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Pause className="w-3.5 h-3.5" />
                Pause
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={muted ? 'Unmute audio' : 'Mute audio'}
            className="flex items-center justify-center w-8 h-8 text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Collapsible Bottom Control & Mobility Dock */}
      {hud.status === 'playing' && (
        <div
          className="pointer-events-none fixed left-1/2 -translate-x-1/2 bottom-5 z-20 flex flex-col items-center transition-transform duration-200 ease-out"
          style={{
            transform: dockCollapsed ? 'translate(-50%, calc(100% - 24px))' : 'translate(-50%, 0)',
          }}
        >
          <button
            type="button"
            onClick={() => setDockCollapsed((v) => !v)}
            className="pointer-events-auto flex items-center gap-1.5 px-3 py-1 bg-[#0b111e]/90 border border-b-0 border-white/10 rounded-t-lg text-[11px] font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            {dockCollapsed ? (
              <>
                <ChevronUp className="w-3.5 h-3.5" />
                Show Controls (H)
              </>
            ) : (
              <>
                <ChevronDown className="w-3.5 h-3.5" />
                Hide Controls (H)
              </>
            )}
          </button>

          <div className="pointer-events-auto bg-[#0b111e]/92 border border-white/10 rounded-xl px-5 py-3 flex items-center gap-6 max-w-[94vw]">
            {/* Air Dash Charge */}
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="text-xs font-medium text-slate-300 whitespace-nowrap">
                Dash (Shift)
              </span>
              <div className="w-24 h-2 bg-slate-800 rounded-sm overflow-hidden border border-white/10">
                <div
                  className={`h-full transition-[width] duration-75 ${
                    hud.dashReadyRatio >= 0.99 ? 'bg-cyan-400' : 'bg-amber-400'
                  }`}
                  style={{ width: `${Math.round(hud.dashReadyRatio * 100)}%` }}
                />
              </div>
              <span className="font-mono-tabular text-[11px] text-slate-300 w-11">
                {hud.dashReadyRatio >= 0.99 ? 'Ready' : 'Charge'}
              </span>
            </div>

            <div className="h-4 w-px bg-white/10 shrink-0" />

            {/* Mid-Air Jumps & Wall State */}
            <div className="flex items-center gap-3 text-xs whitespace-nowrap shrink-0">
              <span
                className={
                  hud.airJumpsLeft > 0 ? 'text-emerald-400 font-medium' : 'text-slate-500'
                }
              >
                Air Jumps {hud.airJumpsLeft}/{hud.maxAirJumps}
              </span>
              <span aria-hidden="true" className="text-slate-700">
                ·
              </span>
              <span className={hud.onWall ? 'text-sky-400 font-semibold' : 'text-slate-400'}>
                {hud.onWall ? 'Wall Grip Active' : 'Air / Ground'}
              </span>
            </div>

            <div className="hidden lg:block h-4 w-px bg-white/10 shrink-0" />

            {/* Controls Quick Reference */}
            <div className="hidden lg:flex items-center gap-2 text-xs text-slate-400 whitespace-nowrap">
              <span>WASD Move</span>
              <span aria-hidden="true">·</span>
              <span>Space Jump / Wall-Kick</span>
              <span aria-hidden="true">·</span>
              <span>V Camera</span>
              <span aria-hidden="true">·</span>
              <span>
                {hud.pointerLocked ? 'Esc Release Mouse' : 'Click Viewport or Drag to Look'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Main Menu / Course Selector / Upgrades Shop Overlay */}
      {(hud.status === 'menu' || hud.status === 'paused') && (
        <div className="absolute inset-0 z-30 flex items-center justify-center p-6 bg-[#070b14]/75 overflow-y-auto">
          <div className="w-full max-w-4xl bg-[#0d1526]/96 border border-white/12 rounded-2xl p-8 shadow-2xl my-auto">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5">
              <div>
                <p className="text-xs font-medium tracking-wider uppercase text-sky-400">
                  3D Precision Parkour
                </p>
                <h1 className="font-display text-4xl font-bold tracking-tight text-white mt-1">
                  Cube Vault
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {/* Coin Balance */}
                <div className="flex items-center gap-2 px-3.5 py-2 bg-[#090f1d] border border-amber-400/25 rounded-lg">
                  <Coins className="w-4 h-4 text-amber-400" />
                  <span className="font-mono-tabular text-sm font-bold text-amber-300">
                    {wallet.coins}
                  </span>
                  <span className="text-xs text-slate-400">Coins</span>
                </div>

                {/* Segmented Tab Switch */}
                <div className="flex items-center gap-1 p-1 bg-[#090f1d] border border-white/10 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setMenuTab('courses')}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      menuTab === 'courses'
                        ? 'bg-sky-400 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Courses
                  </button>
                  <button
                    type="button"
                    onClick={() => setMenuTab('upgrades')}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      menuTab === 'upgrades'
                        ? 'bg-amber-400 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Upgrades
                  </button>
                </div>

                {hud.status === 'paused' && (
                  <>
                    <button
                      type="button"
                      onClick={handleRestart}
                      className="px-4 py-2 text-xs font-medium text-slate-200 bg-white/8 hover:bg-white/15 border border-white/10 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Restart
                    </button>
                    <button
                      type="button"
                      onClick={() => engineRef.current?.setStatus('playing')}
                      className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      Resume
                    </button>
                  </>
                )}
              </div>
            </div>

            {menuTab === 'courses' ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
                  {COURSES.map((course) => {
                    const rec = records[course.id];
                    const isSelected = selectedCourseId === course.id;
                    return (
                      <div
                        key={course.id}
                        onClick={() => handleSelectPreviewCourse(course.id)}
                        className={`rounded-xl border p-5 transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[#131e36] border-sky-400/70'
                            : 'bg-[#0b1120] border-white/10 hover:border-white/25'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-4">
                          <div>
                            <div className="flex items-center gap-2 text-xs text-slate-400">
                              <span>Course 0{course.index}</span>
                              <span aria-hidden="true">·</span>
                              <span className="text-sky-300 font-medium">{course.difficulty}</span>
                            </div>
                            <h2 className="font-display text-xl font-bold text-white mt-1">
                              {course.name}
                            </h2>
                          </div>
                          {rec && (
                            <div className="text-right shrink-0">
                              <div className="font-mono-tabular text-sm font-bold text-amber-300">
                                {formatTime(rec.bestTime)}
                              </div>
                              <div className="text-[11px] text-slate-400">{rec.medal}</div>
                            </div>
                          )}
                        </div>

                        <p className="text-xs text-slate-300 mt-2 leading-relaxed">
                          {course.subtitle}
                        </p>

                        <div className="flex items-center justify-between gap-4 mt-4 pt-3 border-t border-white/8 text-xs text-slate-400">
                          <div className="flex items-center gap-2 font-mono-tabular">
                            <span>Gold {course.parTimes.gold}s</span>
                            <span aria-hidden="true">·</span>
                            <span>{course.shards.length} Coins</span>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleStartCourse(course.id);
                            }}
                            className="px-4 py-1.5 text-xs font-semibold text-slate-950 bg-sky-400 hover:bg-sky-300 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                          >
                            Start Run
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="mt-6 pt-5 border-t border-white/10 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-300">
                  <div className="flex flex-wrap items-center gap-4">
                    <span className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-xs bg-amber-400 inline-block" />
                      Bounce Pad
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-xs bg-cyan-400 inline-block" />
                      Speed Strip
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-xs bg-sky-200 inline-block" />
                      Ice Lane
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-xs bg-rose-500 inline-block" />
                      Crumble Cube
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-xs bg-slate-400 inline-block" />
                      Wall-Kick Slab
                    </span>
                  </div>
                  <div className="text-slate-400">
                    Collect gold coins (+5) & earn medal bonuses to buy Upgrades
                  </div>
                </div>
              </>
            ) : (
              /* Upgrades Shop View */
              <div className="mt-6">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 mb-4">
                  <span>
                    Upgrade your runner&apos;s thrusters, jump servos, dash capacitor, and coin magnet.
                  </span>
                  <span className="text-slate-400">
                    Earn coins on courses (+5 per coin) and finish bonuses (+10 to +40)
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {UPGRADES.map((upg) => {
                    const lv = wallet.upgrades[upg.id] ?? 0;
                    const isMax = lv >= upg.maxLevel;
                    const nextCost = isMax ? null : upg.costs[lv];
                    const canAfford = nextCost !== null && wallet.coins >= nextCost;
                    const activeEffect = lv > 0 ? upg.effects[lv - 1] : 'Base Level';
                    const nextEffect = !isMax ? upg.effects[lv] : null;

                    return (
                      <div
                        key={upg.id}
                        className="rounded-xl border border-white/10 bg-[#0b1120] p-5 flex flex-col justify-between gap-4"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-4">
                            <div>
                              <h3 className="font-display text-lg font-bold text-white">
                                {upg.name}
                              </h3>
                              <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                                {upg.description}
                              </p>
                            </div>
                            <span className="font-mono-tabular text-xs font-semibold text-sky-300 whitespace-nowrap shrink-0">
                              Lv {lv}/{upg.maxLevel}
                            </span>
                          </div>

                          {/* Level Step Bars */}
                          <div className="grid grid-cols-3 gap-1.5 mt-4">
                            {Array.from({ length: upg.maxLevel }).map((_, idx) => (
                              <div
                                key={idx}
                                className={`h-1.5 rounded-sm ${
                                  idx < lv ? 'bg-amber-400' : 'bg-slate-800'
                                }`}
                              />
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-4 pt-3 border-t border-white/8">
                          <div className="text-xs">
                            <div className="text-slate-400">
                              Current: <span className="text-slate-200">{activeEffect}</span>
                            </div>
                            {nextEffect && (
                              <div className="text-amber-300 mt-0.5">Next: {nextEffect}</div>
                            )}
                          </div>

                          {isMax ? (
                            <span className="px-3.5 py-1.5 text-xs font-semibold text-emerald-300 bg-emerald-500/10 border border-emerald-400/25 rounded-lg whitespace-nowrap shrink-0">
                              Maxed
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={!canAfford}
                              onClick={() => handleBuyUpgrade(upg.id)}
                              className={`flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                                canAfford
                                  ? 'bg-amber-400 hover:bg-amber-300 text-slate-950 cursor-pointer'
                                  : 'bg-slate-800 text-slate-500 border border-white/8 cursor-not-allowed'
                              }`}
                            >
                              <Coins className="w-3.5 h-3.5" />
                              Buy · {nextCost}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Course Completed Overlay */}
      {hud.status === 'completed' && (
        <div className="absolute inset-0 z-30 flex items-center justify-center p-6 bg-[#070b14]/76">
          <div className="w-full max-w-md bg-[#0d1526]/96 border border-white/14 rounded-2xl p-8 text-center shadow-2xl">
            <div className="mx-auto w-12 h-12 rounded-xl bg-amber-400/15 border border-amber-400/40 flex items-center justify-center text-amber-300">
              <Trophy className="w-6 h-6" />
            </div>

            <p className="text-xs font-semibold uppercase tracking-wider text-amber-300 mt-4">
              {hud.medal ?? 'Cleared'} Medal {hud.isNewBest ? '· New Personal Best' : ''}
            </p>
            <h2 className="font-display text-3xl font-bold text-white mt-1">
              {hud.courseName}
            </h2>

            <div className="font-mono-tabular text-5xl font-bold text-white mt-5">
              {formatTime(hud.elapsed)}
            </div>

            <div className="grid grid-cols-3 gap-3 mt-6 pt-5 border-t border-white/10 text-xs">
              <div>
                <div className="text-slate-400">Coins Earned</div>
                <div className="font-mono-tabular text-base font-semibold text-amber-300 mt-0.5">
                  +{hud.runCoinsEarned}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Picked Up</div>
                <div className="font-mono-tabular text-base font-semibold text-sky-300 mt-0.5">
                  {hud.shardsCollected}/{hud.totalShards}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Wallet</div>
                <div className="font-mono-tabular text-base font-semibold text-white mt-0.5">
                  {wallet.coins}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 mt-7">
              <button
                type="button"
                onClick={() => handleOpenMenu('upgrades')}
                className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-amber-300 bg-amber-400/10 hover:bg-amber-400/20 border border-amber-400/30 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <ShoppingBag className="w-4 h-4" />
                Upgrades
              </button>
              <button
                type="button"
                onClick={handleRestart}
                className="px-4 py-2 text-sm font-medium text-slate-200 bg-white/8 hover:bg-white/15 border border-white/10 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                Retry
              </button>
              {nextCourse && (
                <button
                  type="button"
                  onClick={() => handleStartCourse(nextCourse.id)}
                  className="px-5 py-2 text-sm font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  Next Course
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
