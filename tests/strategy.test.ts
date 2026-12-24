// Rule / determinism / edge-case checks. Run: node tests/strategy.test.ts
import assert from "node:assert/strict";
import { bid, createBot, isValidBid, type BidState } from "../strategy.ts";
import { solve } from "../main.ts";
import { playDuel, REFERENCE_BOTS } from "./simulate.ts";

let checks = 0;
const check = (cond: boolean, label: string): void => {
  checks++;
  assert.ok(cond, label);
};

// Exhaustive sweep: every reachable-ish state must yield a legal bid or pass,
// and the same state must always yield the same bid (determinism).
for (let size = 1; size <= 5; size++) {
  for (let ceiling = 8; ceiling <= 28; ceiling++) {
    for (const capacity of [0, 1, 3, 5, 10, 24]) {
      for (const opponentCapacity of [0, 2, 10, 24]) {
        for (const ordersLeft of [1, 2, 4, 8, 15, 30]) {
          for (const seat of [0, 1]) {
            const state: BidState = {
              order: { size, ceiling },
              orderIndex: 30 - ordersLeft,
              ordersLeft,
              capacity,
              opponentCapacity,
              score: 10,
              opponentScore: 12,
              seat,
              seed: "sweep",
            };
            const first = bid(state);
            check(first === bid(state), "deterministic");
            check(
              first === null || isValidBid(first, state.order, capacity),
              `legal bid ${first} for size=${size} ceiling=${ceiling} cap=${capacity}`,
            );
            if (capacity < size || ceiling <= size * 3) {
              check(first === null, "passes when no legal bid exists");
            }
            if (opponentCapacity < size && capacity >= size && ceiling > size * 3) {
              check(first === ceiling, "uncontested order bids the ceiling");
            }
          }
        }
      }
    }
  }
}

// Endgame: last order, capacity to spare -> always bid (leftover capacity
// is worthless), at the EV-best markup. Note it does NOT dump at cost+1:
// a cost+1 opponent cannot be undercut, so when the opponent bids higher
// the winning markup should still collect real margin.
{
  const b = bid({
    order: { size: 2, ceiling: 20 },
    orderIndex: 29,
    ordersLeft: 1,
    capacity: 24,
    opponentCapacity: 24,
    seat: 1,
  });
  check(b !== null && b > 6 && b <= 20, `endgame always bids, got ${b}`);
}

// Early selectivity: a 5-unit order at a thin ceiling is passed or bid
// only at a markup that pays for 5 scarce capacity units.
{
  const b = bid({
    order: { size: 5, ceiling: 17 },
    orderIndex: 0,
    ordersLeft: 30,
    capacity: 24,
    opponentCapacity: 24,
    seat: 0,
  });
  check(b === null || b - 15 >= 2, `thin 5-unit order not chased cheaply, got ${b}`);
}

// Seat priority is priced: seat 1 never bids exactly what seat 0 bids when
// that would only tie a likely opponent markup... at minimum, both legal.
for (const seat of [0, 1]) {
  const b = bid({
    order: { size: 1, ceiling: 28 },
    orderIndex: 0,
    ordersLeft: 30,
    capacity: 24,
    opponentCapacity: 24,
    seat,
  });
  check(b !== null && b > 3 && b <= 28, `seat ${seat} bids on a rich 1-unit order`);
}

// Opponent-modelling bot: deterministic across identical duel replays.
{
  const run = (): [number, number] => {
    const bot = createBot();
    return playDuel((s) => bot.bid(s), REFERENCE_BOTS["Marge"]!, 42);
  };
  const [a1, b1] = run();
  const [a2, b2] = run();
  check(a1 === a2 && b1 === b2, "createBot duel replay is deterministic");
}

// I/O adapter: text orders, count line, state rows, JSON orders/state.
check(solve("1 28\n").trim().length > 0, "text order answered");
check(solve("2\n1 28\n5 16\n").trim().split("\n").length === 2, "count line honoured");
check(
  solve("1 28 24 24 30 0 0 0\n").trim() ===
    String(
      bid({
        order: { size: 1, ceiling: 28 },
        orderIndex: 0,
        ordersLeft: 30,
        capacity: 24,
        opponentCapacity: 24,
        seat: 0,
        score: 0,
        opponentScore: 0,
      }) ?? "pass",
    ),
  "state row matches bid()",
);
{
  const out = JSON.parse(solve('{"orders":[{"size":1,"ceiling":28},{"size":5,"ceiling":14}]}'));
  check(Array.isArray(out.bids) && out.bids.length === 2, "JSON orders answered");
  check(out.bids[1] === null, "JSON: 5-unit ceiling 14 is below cost, passes");
  const single = JSON.parse(
    solve('{"order":{"size":1,"ceiling":28},"capacity":24,"opponentCapacity":0,"ordersLeft":5}'),
  );
  check(single.bid === 28, "JSON single state: uncontested bids ceiling");
}
check(solve("") === "", "empty input, empty output");
check(solve("garbage line\n").trim() === "pass", "garbage input passes, no crash");

console.log(`strategy.test.ts: ${checks} checks passed`);
