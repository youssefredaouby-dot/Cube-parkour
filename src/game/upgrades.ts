import { UpgradeDef, UpgradeLevels } from './types';

export const DEFAULT_UPGRADE_LEVELS: UpgradeLevels = {
  speed: 0,
  jump: 0,
  dash: 0,
  airJumps: 0,
  magnet: 0,
};

export const UPGRADES: UpgradeDef[] = [
  {
    id: 'speed',
    name: 'Sprint Thrusters',
    description: 'Increases top ground running speed and acceleration across cubes.',
    maxLevel: 3,
    costs: [25, 60, 120],
    effects: ['+10% Top Speed', '+20% Top Speed', '+32% Top Speed'],
  },
  {
    id: 'jump',
    name: 'Spring Servos',
    description: 'Boosts vertical launch impulse for higher ledges and wider gaps.',
    maxLevel: 3,
    costs: [25, 65, 130],
    effects: ['+8% Jump Height', '+16% Jump Height', '+25% Jump Height'],
  },
  {
    id: 'dash',
    name: 'Dash Capacitor',
    description: 'Shortens air dash recharge time and increases burst velocity.',
    maxLevel: 3,
    costs: [30, 70, 140],
    effects: ['0.95s Cooldown · +8% Burst', '0.72s Cooldown · +16% Burst', '0.52s Cooldown · +24% Burst'],
  },
  {
    id: 'airJumps',
    name: 'Multi-Jump Core',
    description: 'Adds extra mid-air jumps for recovering or skipping hard sections.',
    maxLevel: 2,
    costs: [50, 140],
    effects: ['Triple Jump (2 Air Jumps)', 'Quad Jump (3 Air Jumps)'],
  },
  {
    id: 'magnet',
    name: 'Coin Magnet',
    description: 'Pulls nearby floating course coins smoothly toward your runner.',
    maxLevel: 3,
    costs: [20, 50, 100],
    effects: ['3.2m Pull Radius', '5.0m Pull Radius', '7.2m Pull Radius'],
  },
];

export interface ComputedModifiers {
  runSpeed: number;
  jumpVel: number;
  doubleJumpVel: number;
  dashSpeed: number;
  dashCooldown: number;
  maxAirJumps: number;
  magnetRadius: number;
}

export function getUpgradeModifiers(levels: UpgradeLevels): ComputedModifiers {
  const speedMult = [1.0, 1.1, 1.2, 1.32][levels.speed] ?? 1.0;
  const jumpMult = [1.0, 1.08, 1.16, 1.25][levels.jump] ?? 1.0;
  const dashCd = [1.25, 0.95, 0.72, 0.52][levels.dash] ?? 1.25;
  const dashMult = [1.0, 1.08, 1.16, 1.24][levels.dash] ?? 1.0;
  const maxAirJumps = 1 + (levels.airJumps ?? 0);
  const magnetRadius = [1.45, 3.2, 5.0, 7.2][levels.magnet] ?? 1.45;

  return {
    runSpeed: 9.6 * speedMult,
    jumpVel: 11.8 * jumpMult,
    doubleJumpVel: 10.6 * jumpMult,
    dashSpeed: 18.8 * dashMult,
    dashCooldown: dashCd,
    maxAirJumps,
    magnetRadius,
  };
}

export const COIN_PICKUP_VALUE = 5;

export function getMedalCoinReward(medal: 'Gold' | 'Silver' | 'Bronze' | 'Cleared'): number {
  switch (medal) {
    case 'Gold':
      return 40;
    case 'Silver':
      return 25;
    case 'Bronze':
      return 15;
    case 'Cleared':
      return 10;
  }
}
