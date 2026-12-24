// Simulation harness: plays seat-swapped 30-order duels of ShadowPrice-EV
// against reference-style bots and prints win/draw/loss and average score.
//
//   node tests/simulate.ts [seedsPerOpponent]   (default 1000)
//
// Orders are generated deterministically per seed (mulberry32): size 1-5,
// ceiling 8-28, both uniform — the distribution in the bounty brief.
// Reference bots are re-implemented here from their described behaviour:
// Sprint (volume, cost+1), Marge (margin), Taktik (capacity-adaptive),
// Taktik-X (ceiling-aware adaptive), Zufall-fix (seeded pseudo-random),
// plus a Cautious high-margin bot and an Undercutter (cost+2, small only).
// No Math.random / Date anywhere: re-running prints identical numbers.

import { bid, createBot, isValidBid, type BidState } from "../strategy.ts";

type BotFn = (state: BidState) => number | null;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

interface Order {
  size: number;
  ceiling: number;
}

function generateOrders(seed: number): Order[] {
  const rng = mulberry32(hashSeed(String(seed)));
  return Array.from({ length: 30 }, () => ({
    size: 1 + Math.floor(rng() * 5),
    ceiling: 8 + Math.floor(rng() * 21),
  }));
}

const cost = (s: BidState): number => s.order.size * 3;
const legal = (s: BidState, b: number): number | null =>
  b > cost(s) && b <= s.order.ceiling && s.capacity >= s.order.size ? b : null;

export const REFERENCE_BOTS: Record<string, BotFn> = {
  Sprint: (s) => legal(s, cost(s) + 1),
  Marge: (s) =>
    legal(
      s,
      Math.min(s.order.ceiling, cost(s) + Math.max(4, Math.round(s.order.size * 2.5))),
    ),
  Taktik: (s) => {
    const scarcity = s.capacity / Math.max(1, s.ordersLeft ?? 30);
    let markup =
      scarcity > 1.2 ? 1 : scarcity > 0.7 ? Math.round(s.order.size * 1.5) : Math.round(s.order.size * 3);
    if ((s.ordersLeft ?? 30) <= 3) markup = 1;
    return legal(s, cost(s) + markup);
  },
  "Taktik-X": (s) => {
    const headroom = s.order.ceiling - cost(s);
    if (headroom < 1) return null;
    const scarcity = s.capacity / Math.max(1, s.ordersLeft ?? 30);
    let frac = scarcity > 1.2 ? 0.15 : scarcity > 0.7 ? 0.4 : 0.7;
    if ((s.ordersLeft ?? 30) <= 4) frac = 0.1;
    if ((s.score ?? 0) < (s.opponentScore ?? 0) && (s.ordersLeft ?? 30) <= 8) {
      frac = Math.min(frac, 0.25);
    }
    return legal(s, cost(s) + Math.max(1, Math.floor(headroom * frac)));
  },
  "Zufall-fix": (s) => {
    const headroom = s.order.ceiling - cost(s);
    if (headroom < 1 || s.capacity < s.order.size) return null;
    const rng = mulberry32(hashSeed(`${s.seed}:${s.seat}:${s.orderIndex}`));
    if (rng() < 0.15) return null;
    return cost(s) + 1 + Math.floor(rng() * headroom);
  },
  Cautious: (s) => {
    const headroom = s.order.ceiling - cost(s);
    if (headroom < 6) return null;
    return legal(s, cost(s) + Math.max(4, Math.floor(headroom * 0.75)));
  },
  Undercutter: (s) => (s.order.size > 3 ? null : legal(s, cost(s) + 2)),
};

/** One leg: botA in seat 0 (wins ties), botB in seat 1. Returns scores. */
export function playLeg(
  botA: BotFn,
  botB: BotFn,
  orders: Order[],
  seed: number,
): [number, number] {
  const cap = [24, 24];
  const score = [0, 0];
  orders.forEach((order, i) => {
    const bids = [botA, botB].map((bot, seat) => {
      const raw = bot({
        order,
        orderIndex: i,
        ordersLeft: 30 - i,
        capacity: cap[seat]!,
        opponentCapacity: cap[1 - seat]!,
        score: score[seat]!,
        opponentScore: score[1 - seat]!,
        seat,
        seed: String(seed),
      });
      return isValidBid(raw, order, cap[seat]!) ? raw : null;
    });
    let winner = -1;
    if (bids[0] !== null && bids[1] !== null) winner = bids[0]! <= bids[1]! ? 0 : 1;
    else if (bids[0] !== null) winner = 0;
    else if (bids[1] !== null) winner = 1;
    if (winner >= 0) {
      cap[winner]! -= order.size;
      score[winner]! += bids[winner]! - order.size * 3;
    }
  });
  return [score[0]!, score[1]!];
}

/** Full duel: same orders twice, seats swapped. Returns [mine, theirs]. */
export function playDuel(mine: BotFn, theirs: BotFn, seed: number): [number, number] {
  const orders = generateOrders(seed);
  const leg1 = playLeg(mine, theirs, orders, seed);
  const leg2 = playLeg(theirs, mine, orders, seed);
  return [leg1[0] + leg2[1], leg1[1] + leg2[0]];
}

export interface MatchResult {
  opponent: string;
  duels: number;
  wins: number;
  draws: number;
  losses: number;
  avgMine: number;
  avgTheirs: number;
}

export function runMatches(
  makeMine: () => BotFn,
  seedsPerOpponent: number,
): MatchResult[] {
  return Object.entries(REFERENCE_BOTS).map(([opponent, ref]) => {
    let wins = 0;
    let draws = 0;
    let mine = 0;
    let theirs = 0;
    for (let seed = 1; seed <= seedsPerOpponent; seed++) {
      const [a, b] = playDuel(makeMine(), ref, seed);
      if (a > b) wins++;
      else if (a === b) draws++;
      mine += a;
      theirs += b;
    }
    return {
      opponent,
      duels: seedsPerOpponent,
      wins,
      draws,
      losses: seedsPerOpponent - wins - draws,
      avgMine: mine / seedsPerOpponent,
      avgTheirs: theirs / seedsPerOpponent,
    };
  });
}

function report(label: string, results: MatchResult[]): void {
  console.log(`\n${label}`);
  console.log("opponent      duels  win%  draw%  loss%  avg score (me-them)  avg diff");
  let w = 0;
  let d = 0;
  let n = 0;
  let diff = 0;
  for (const r of results) {
    const pct = (x: number): string => ((100 * x) / r.duels).toFixed(1).padStart(5);
    console.log(
      `${r.opponent.padEnd(13)} ${String(r.duels).padStart(5)} ${pct(r.wins)} ${pct(r.draws)} ${pct(r.losses)}` +
        `   ${r.avgMine.toFixed(2)} - ${r.avgTheirs.toFixed(2)}        ${(r.avgMine - r.avgTheirs >= 0 ? "+" : "")}${(r.avgMine - r.avgTheirs).toFixed(2)}`,
    );
    w += r.wins;
    d += r.draws;
    n += r.duels;
    diff += (r.avgMine - r.avgTheirs) * r.duels;
  }
  console.log(
    `OVERALL       ${String(n).padStart(5)} ${((100 * w) / n).toFixed(1).padStart(5)} ${((100 * d) / n).toFixed(1).padStart(5)} ${((100 * (n - w - d)) / n).toFixed(1).padStart(5)}   avg diff ${(diff / n >= 0 ? "+" : "")}${(diff / n).toFixed(2)} per duel`,
  );
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (invokedDirectly) {
  const seeds = Number(process.argv[2] ?? 1000);
  report(
    `ShadowPrice-EV (stateless bid) vs reference-style bots, ${seeds} seat-swapped duels each`,
    runMatches(() => (s) => bid(s), seeds),
  );
  report(
    `ShadowPrice-EV (createBot, opponent modelling) vs reference-style bots, ${seeds} seat-swapped duels each`,
    runMatches(() => {
      const bot = createBot();
      return (s) => bot.bid(s);
    }, seeds),
  );
}
