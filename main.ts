// Entry point for the deterministic BotArena bidding strategy.
//
// The strategy itself lives in strategy.ts (pure, deterministic, exported
// as bid(state) / BOT / createBot()). This file is only an I/O adapter:
//
//   * make.fun program format: if an input directory exists
//     (MAKEFUN_INPUT_DIR, default /input) holding <id>.in files, each is
//     answered in the output directory (MAKEFUN_OUTPUT_DIR, default
//     /output) as <id>.out with the same id.
//   * Otherwise: `node main.ts [input-file]` reads stdin (or the file) and
//     writes the answer to stdout. Local demo:
//         printf '1 28\n5 16\n3 20\n' | node main.ts
//
// Accepted input (auto-detected, deterministic):
//   JSON  {"orders":[{"size":1,"ceiling":28},...],"capacity":24,"seat":0}
//         -> {"bids":[<int|null>, ...]}   (capacity is spent as if each
//            bid wins, the conservative assumption for a bare order list)
//         {"states":[{...full state...}, ...]} -> {"bids":[...]}
//         a single state object -> {"bid": <int|null>}
//         [ [size, ceiling], ... ] or [{size,ceiling},...] -> [<int|null>...]
//         {"cases":[...]} / {"duels":[...]} -> same shape, answered per case
//   Text  one order per line "size ceiling" (30 lines for a duel; an
//         optional first line holding only the count is honoured), or one
//         state per line "size ceiling capacity opponentCapacity
//         ordersLeft seat score opponentScore" (trailing fields optional),
//         or key=value state lines. Blank-line-separated blocks are
//         answered as blank-line-separated blocks. Output is one line per
//         order/state: the integer bid, or "pass".
//
// AI-assisted build, disclosed per bounty rules.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bid, START_CAPACITY, type BidState, type Order } from "./strategy.ts";

type Answer = number | null;

function asOrder(value: unknown): Order | null {
  if (Array.isArray(value) && value.length >= 2) {
    const size = Number(value[0]);
    const ceiling = Number(value[1]);
    if (Number.isFinite(size) && Number.isFinite(ceiling)) return { size, ceiling };
    return null;
  }
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const size = Number(o.size ?? o.capacityUnits ?? o.units);
    const ceiling = Number(o.ceiling ?? o.priceCeiling ?? o.maxPrice);
    if (Number.isFinite(size) && Number.isFinite(ceiling)) return { size, ceiling };
  }
  return null;
}

function asState(value: unknown): BidState | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const order = asOrder(o.order ?? o);
  if (!order) return null;
  const num = (v: unknown): number | undefined =>
    v === undefined || v === null ? undefined : Number(v);
  return {
    order,
    orderIndex: num(o.orderIndex ?? o.index),
    ordersLeft: num(o.ordersLeft ?? o.remaining),
    capacity: num(o.capacity ?? o.capacityLeft) ?? START_CAPACITY,
    opponentCapacity: num(o.opponentCapacity ?? o.oppCapacity),
    score: num(o.score),
    opponentScore: num(o.opponentScore ?? o.oppScore),
    seat: num(o.seat),
    seed: o.seed === undefined ? undefined : String(o.seed),
  };
}

/** Answer a bare order list, spending capacity as if each bid wins. */
function answerOrders(
  orders: Order[],
  capacity: number,
  opponentCapacity: number | undefined,
  seat: number | undefined,
): Answer[] {
  let cap = capacity;
  return orders.map((order, i) => {
    const b = bid({
      order,
      orderIndex: i,
      ordersLeft: orders.length - i,
      capacity: cap,
      opponentCapacity,
      seat,
    });
    if (b !== null) cap -= order.size;
    return b;
  });
}

function answerJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    const orders = value.map(asOrder);
    if (orders.every((o) => o !== null)) {
      return answerOrders(orders as Order[], START_CAPACITY, undefined, undefined);
    }
    return value.map(answerJson);
  }
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    for (const key of ["cases", "duels", "tests"]) {
      if (Array.isArray(o[key])) {
        return { [key]: (o[key] as unknown[]).map(answerJson) };
      }
    }
    if (Array.isArray(o.states)) {
      return {
        bids: (o.states as unknown[]).map((s) => {
          const state = asState(s);
          return state ? bid(state) : null;
        }),
      };
    }
    if (Array.isArray(o.orders)) {
      const orders = (o.orders as unknown[]).map(asOrder);
      if (orders.every((x) => x !== null)) {
        return {
          bids: answerOrders(
            orders as Order[],
            Number(o.capacity ?? START_CAPACITY),
            o.opponentCapacity === undefined ? undefined : Number(o.opponentCapacity),
            o.seat === undefined ? undefined : Number(o.seat),
          ),
        };
      }
    }
    const state = asState(o);
    if (state) return { bid: bid(state) };
  }
  return { bid: null };
}

function parseKeyValueState(line: string): BidState | null {
  const fields: Record<string, number> = {};
  for (const part of line.split(/[\s,;]+/)) {
    const m = /^([A-Za-z_]+)=(-?\d+(?:\.\d+)?)$/.exec(part);
    if (m) fields[m[1]!.toLowerCase()] = Number(m[2]);
  }
  if (fields.size === undefined || fields.ceiling === undefined) return null;
  return {
    order: { size: fields.size, ceiling: fields.ceiling },
    orderIndex: fields.orderindex ?? fields.index,
    ordersLeft: fields.ordersleft ?? fields.remaining,
    capacity: fields.capacity ?? START_CAPACITY,
    opponentCapacity: fields.opponentcapacity ?? fields.oppcapacity,
    score: fields.score,
    opponentScore: fields.opponentscore ?? fields.oppscore,
    seat: fields.seat,
  };
}

function answerTextBlock(lines: string[]): string[] {
  const rows = lines
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (rows.length === 0) return [];

  // key=value state lines
  if (rows.some((l) => l.includes("="))) {
    return rows.map((l) => {
      const state = parseKeyValueState(l);
      const b = state ? bid(state) : null;
      return b === null ? "pass" : String(b);
    });
  }

  const numeric = rows.map((l) =>
    l
      .replace(/[,;]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 0)
      .map(Number),
  );
  if (numeric.some((r) => r.some((n) => !Number.isFinite(n)))) {
    // Unrecognised text: answer pass per line rather than crash.
    return rows.map(() => "pass");
  }

  // Optional leading count line: "30" followed by 30 rows.
  let data = numeric;
  if (
    numeric.length > 1 &&
    numeric[0]!.length === 1 &&
    numeric[0]![0] === numeric.length - 1
  ) {
    data = numeric.slice(1);
  }

  const width = Math.max(...data.map((r) => r.length));
  // Exact make.fun grammar: N moments, each "order size ceiling capacity seat"
  // (order 1-30, size 1-5, ceiling 8-28, capacity 0-24, seat 1 or 2).
  if (
    width === 5 &&
    data.every(
      (r) =>
        r.length === 5 &&
        r[0]! >= 1 && r[0]! <= 30 &&
        r[1]! >= 1 && r[1]! <= 5 &&
        r[2]! >= 8 && r[2]! <= 28 &&
        r[3]! >= 0 && r[3]! <= 24 &&
        (r[4] === 1 || r[4] === 2),
    )
  ) {
    return data.map((r) => {
      const order = r[0]!, size = r[1]!, ceiling = r[2]!, capacity = r[3]!;
      const b = bid({
        order: { size, ceiling },
        orderIndex: order - 1,
        ordersLeft: 31 - order,
        capacity,
        seat: r[4]! - 1,
      });
      const valid =
        b !== null && Number.isInteger(b) && b > 3 * size && b <= ceiling && size <= capacity;
      return valid ? String(b) : "pass";
    });
  }
  if (width <= 2) {
    // Bare orders "size ceiling": sequential, capacity spent on each bid.
    const orders = data.map((r) => ({ size: r[0]!, ceiling: r[1] ?? 0 }));
    return answerOrders(orders, START_CAPACITY, undefined, undefined).map((b) =>
      b === null ? "pass" : String(b),
    );
  }
  // State rows: size ceiling capacity opponentCapacity ordersLeft seat
  // score opponentScore (trailing fields optional, in this order).
  return data.map((r, i) => {
    const b = bid({
      order: { size: r[0]!, ceiling: r[1]! },
      orderIndex: i,
      capacity: r[2] ?? START_CAPACITY,
      opponentCapacity: r[3],
      ordersLeft: r[4] ?? data.length - i,
      seat: r[5],
      score: r[6],
      opponentScore: r[7],
    });
    return b === null ? "pass" : String(b);
  });
}

export function solve(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.stringify(answerJson(JSON.parse(trimmed))) + "\n";
    } catch {
      // fall through to text handling
    }
  }
  const blocks = input.split(/\n\s*\n/);
  return (
    blocks
      .map((block) => answerTextBlock(block.split("\n")).join("\n"))
      .filter((b) => b.length > 0)
      .join("\n\n") + "\n"
  );
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  if (existsSync(inputDir)) {
    const files = readdirSync(inputDir)
      .filter((f) => f.endsWith(".in"))
      .sort();
    if (files.length > 0) {
      mkdirSync(outputDir, { recursive: true });
      for (const file of files) {
        const id = file.slice(0, -".in".length);
        const answer = solve(readFileSync(join(inputDir, file), "utf8"));
        writeFileSync(join(outputDir, `${id}.out`), answer);
      }
      return;
    }
  }
  const arg = process.argv[2];
  const input = arg ? readFileSync(arg, "utf8") : readFileSync(0, "utf8");
  process.stdout.write(solve(input));
}

// Run only when executed directly, not when imported by tests.
const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (invokedDirectly) main();
