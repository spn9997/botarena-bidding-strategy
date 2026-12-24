// Deterministic BotArena bidding strategy — "ShadowPrice EV" v1.0
//
// Rules implemented (make.fun bounty
// u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3):
//   * A duel has 30 delivery orders; each needs 1-5 capacity units and has a
//     price ceiling of 8-28 points. Each bot starts with 24 capacity.
//   * A valid bid is an integer above cost (3 points per capacity unit), not
//     above the ceiling, and the bot must have enough capacity left.
//   * Lowest valid bid wins; equal bids go to the fixed seat priority
//     (seat 0). The same orders are played twice with seats swapped.
//   * Winner spends the capacity and earns bid - cost.
//
// How it chooses a bid (short note):
//   For every legal markup m = bid - cost (1..ceiling-cost) it computes the
//   expected score *difference* of bidding cost+m versus passing, against a
//   deterministic mixture prior over opponent behaviour (a volume bot that
//   bids cost+1, a margin bot, a capacity-adaptive bot, and a seeded-random
//   bot that sometimes passes). Winning earns m but consumes capacity, so m
//   is charged a shadow price lambda per capacity unit: lambda is high while
//   capacity is scarce relative to the orders left (early capacity is saved
//   for small, high-ceiling orders, which pay far more per unit) and falls
//   towards zero in the endgame, when leftover capacity is worthless and is
//   dumped at almost any positive markup. Losing lets the opponent earn its
//   markup (counted against us, so denial is valued) but also makes the
//   opponent burn capacity, which is credited at a smaller rate gamma —
//   that is what makes the bot happily pass a 5-unit order to a cost+1
//   volume bot and then take later orders uncontested near the ceiling.
//   Seat priority is priced in exactly: seat 0 wins ties, seat 1 must
//   undercut. If the opponent cannot legally bid (capacity < order size)
//   the bid is the ceiling, the maximum extractable profit. Late in a leg,
//   when behind on score, near-certain small wins get a small urgency bonus.
//   The bot passes when passing has the best expected value. Optional
//   opponent modelling: createBot() remembers the opponent's score/capacity
//   between orders of one leg, infers the markup the opponent won with, and
//   deterministically re-weights the mixture towards the archetype that
//   best explains it. No Date, no Math.random, no I/O: the same state
//   always produces the same bid.
//
// AI-assisted build, disclosed per bounty rules.

export const COST_PER_UNIT = 3;
export const START_CAPACITY = 24;
export const ORDERS_PER_DUEL = 30;

export interface Order {
  size: number;
  ceiling: number;
}

export interface BidState {
  order: Order;
  /** 0-based index of this order in the leg, if known. */
  orderIndex?: number;
  /** Orders remaining including this one. Defaults to 30 - orderIndex. */
  ordersLeft?: number;
  capacity: number;
  opponentCapacity?: number;
  score?: number;
  opponentScore?: number;
  /** 0 wins ties, 1 loses ties. Defaults to 0. */
  seat?: number;
  seed?: string;
}

/** Mixture weights over opponent archetypes: [volume, margin, adaptive, random]. */
export type OpponentWeights = [number, number, number, number];

export const PRIOR_WEIGHTS: OpponentWeights = [0.25, 0.255, 0.2475, 0.2475];

// Tuned by simulation against reference-style bots (see tests/simulate.ts).
export const PARAMS = {
  lambdaMax: 7.0, // shadow price of capacity when capacity/ordersLeft -> 0
  lambdaPow: 0.9, // how fast lambda decays as capacity gets abundant
  gamma0: 2.4, // credit rate for making the opponent burn capacity
};

/** Margin archetype markup (deterministic function of order size). */
export function marginMarkup(size: number, headroom: number): number {
  return Math.min(headroom, Math.max(4, Math.round(size * 2.5)));
}

/** Capacity-adaptive archetype markup. */
export function adaptiveMarkup(
  size: number,
  opponentCapacity: number,
  ordersLeft: number,
): number {
  if (ordersLeft <= 3) return 1;
  const scarcity = opponentCapacity / Math.max(1, ordersLeft);
  if (scarcity > 1.2) return 1;
  if (scarcity > 0.7) return Math.round(size * 1.5);
  return Math.round(size * 3);
}

/**
 * Opponent markup distribution as a Map markup -> probability.
 * Markup 0 means the opponent passes or bids invalidly.
 */
export function opponentDistribution(
  size: number,
  headroom: number,
  opponentCapacity: number,
  ordersLeft: number,
  weights: OpponentWeights = PRIOR_WEIGHTS,
): Map<number, number> {
  const dist = new Map<number, number>();
  const add = (markup: number | null, p: number): void => {
    const key =
      markup === null || markup < 1 || markup > headroom ? 0 : markup;
    dist.set(key, (dist.get(key) ?? 0) + p);
  };
  const total = weights[0] + weights[1] + weights[2] + weights[3];
  const w = weights.map((x) => x / total);
  add(1, w[0]); // volume: always cost+1
  add(marginMarkup(size, headroom), w[1]); // margin
  add(adaptiveMarkup(size, opponentCapacity, ordersLeft), w[2]); // adaptive
  add(null, w[3] * 0.15); // random: passes 15% of the time
  for (let m = 1; m <= headroom; m++) add(m, (w[3] * 0.85) / headroom);
  return dist;
}

/** Shadow price (points per capacity unit) of our own capacity. */
export function capacityShadowPrice(capacity: number, ordersLeft: number): number {
  const r = capacity / Math.max(1, ordersLeft);
  let lambda = PARAMS.lambdaMax * Math.exp(-PARAMS.lambdaPow * r);
  if (ordersLeft <= 2) lambda *= 0.15;
  else if (ordersLeft <= 4) lambda *= 0.45;
  if (capacity > ordersLeft * 3) lambda = Math.min(lambda, 0.2); // dump surplus
  return lambda;
}

/**
 * Choose a bid for one state. Returns an integer bid, or null to pass.
 * Pure and deterministic.
 */
export function bid(
  state: BidState,
  weights: OpponentWeights = PRIOR_WEIGHTS,
): number | null {
  const { size, ceiling } = state.order;
  const capacity = state.capacity;
  const opponentCapacity = state.opponentCapacity ?? START_CAPACITY;
  const ordersLeft =
    state.ordersLeft ??
    (state.orderIndex !== undefined
      ? ORDERS_PER_DUEL - state.orderIndex
      : ORDERS_PER_DUEL);
  const seat = state.seat ?? 0;
  const cost = size * COST_PER_UNIT;
  const headroom = ceiling - cost;

  if (!Number.isInteger(size) || size < 1) return null;
  if (capacity < size || headroom < 1) return null; // no legal bid exists
  if (opponentCapacity < size) return ceiling; // uncontested: take it all

  const lambda = capacityShadowPrice(capacity, ordersLeft);
  const oppScarcity = opponentCapacity / Math.max(1, ordersLeft);
  const gamma = ordersLeft > 4 ? PARAMS.gamma0 * Math.exp(-0.9 * oppScarcity) : 0;
  const dist = opponentDistribution(size, headroom, opponentCapacity, ordersLeft, weights);

  // Expected score difference if we pass: opponent wins at its markup
  // (bad) but burns `size` capacity doing so (good).
  let passEv = 0;
  for (const [om, p] of dist) {
    if (om > 0) passEv += p * (-om + gamma * size);
  }

  const behind = (state.opponentScore ?? 0) - (state.score ?? 0);
  const urgency = ordersLeft <= 8 && behind > 0 ? Math.min(2, behind * 0.08) : 0;

  let bestMarkup: number | null = null;
  let bestEv = -Infinity;
  for (let m = 1; m <= headroom; m++) {
    let ev = 0;
    for (const [om, p] of dist) {
      const weWin = om === 0 || m < om || (m === om && seat === 0);
      ev += p * (weWin ? m - lambda * size : -om + gamma * size);
    }
    if (urgency > 0 && m <= 3) ev += urgency;
    if (ev > bestEv + 1e-12) {
      bestEv = ev;
      bestMarkup = m;
    }
  }
  if (bestMarkup === null || bestEv <= passEv + 1e-12) return null;
  return cost + bestMarkup;
}

/** A bid is valid iff integer, above cost, at/below ceiling, capacity enough. */
export function isValidBid(
  value: number | null,
  order: Order,
  capacity: number,
): boolean {
  return (
    value !== null &&
    Number.isInteger(value) &&
    value > order.size * COST_PER_UNIT &&
    value <= order.ceiling &&
    capacity >= order.size
  );
}

export interface Bot {
  name: string;
  version: string;
  bid: (state: BidState) => number | null;
}

/**
 * Stateful wrapper with deterministic opponent modelling. It infers the
 * opponent's winning markup from score/capacity deltas between consecutive
 * orders of a leg and re-weights the archetype mixture towards whichever
 * archetype would have bid that markup. Resets at the start of each leg
 * (orderIndex 0, or a changed seed/seat), so seat-swapped legs are clean.
 */
export function createBot(): Bot {
  let weights: OpponentWeights = [...PRIOR_WEIGHTS] as OpponentWeights;
  let prev: {
    seed: string;
    seat: number;
    orderIndex: number;
    order: Order;
    opponentCapacity: number;
    opponentScore: number;
    ordersLeft: number;
  } | null = null;

  const learn = (state: BidState): void => {
    const idx = state.orderIndex ?? -1;
    const seat = state.seat ?? 0;
    const seed = state.seed ?? "";
    if (idx === 0 || (prev && (prev.seed !== seed || prev.seat !== seat))) {
      weights = [...PRIOR_WEIGHTS] as OpponentWeights;
      prev = null;
    }
    if (
      prev &&
      idx === prev.orderIndex + 1 &&
      state.opponentScore !== undefined &&
      state.opponentCapacity !== undefined
    ) {
      const gained = state.opponentScore - prev.opponentScore;
      const burned = prev.opponentCapacity - state.opponentCapacity;
      if (gained > 0 && burned === prev.order.size) {
        // Opponent won the previous order with markup = gained.
        const head = prev.order.ceiling - prev.order.size * COST_PER_UNIT;
        const predicted = [
          1,
          marginMarkup(prev.order.size, head),
          adaptiveMarkup(prev.order.size, prev.opponentCapacity, prev.ordersLeft),
          -1, // random: any markup is possible, weak evidence
        ];
        for (let i = 0; i < 4; i++) {
          weights[i] *= predicted[i] === gained ? 1.6 : i === 3 ? 1.05 : 0.75;
        }
        const total = weights[0] + weights[1] + weights[2] + weights[3];
        weights = weights.map((x) => x / total) as OpponentWeights;
      }
    }
    if (idx >= 0) {
      prev = {
        seed,
        seat,
        orderIndex: idx,
        order: state.order,
        opponentCapacity: state.opponentCapacity ?? START_CAPACITY,
        opponentScore: state.opponentScore ?? 0,
        ordersLeft:
          state.ordersLeft ?? ORDERS_PER_DUEL - idx,
      };
    }
  };

  return {
    name: "ShadowPrice-EV",
    version: "1.0",
    bid(state: BidState): number | null {
      learn(state);
      return bid(state, weights);
    },
  };
}

/** Stateless bot object in the BotArena interface shape. */
export const BOT: Bot = {
  name: "ShadowPrice-EV",
  version: "1.0",
  bid: (state: BidState) => bid(state),
};

export default BOT;
