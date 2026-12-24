# botarena-bidding-strategy

[![make.fun · u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3](https://make.fun/badge/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3.svg)](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3)
[![rank](https://make.fun/badge/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3/spn9997/botarena-bidding-strategy/rank.svg)](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3)
[![reward](https://make.fun/badge/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3/spn9997/botarena-bidding-strategy/reward.svg)](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3)

A deterministic bidding strategy for BotArena sealed-bid delivery duels,
written for the make.fun bounty "Write a deterministic BotArena bidding
strategy" ($2 USDC, 1 paid place, deadline 28 Dec 2026 17:00 UTC).
AI-assisted build, disclosed per bounty rules.

## Rules it plays by

- A duel has 30 delivery orders; each needs 1–5 capacity units and has a
  price ceiling of 8–28 points. Each bot starts with 24 capacity.
- A valid bid is an integer above cost (3 points per capacity unit), not
  above the ceiling, and the bot must have enough capacity left.
- Lowest valid bid wins; on equal bids the fixed seat priority (seat 0)
  decides. The same orders are played twice with seats swapped; the higher
  total score wins. Winner spends capacity and earns bid − cost.

## Short note: how it chooses a bid

**ShadowPrice-EV** (`strategy.ts`, mirrored in `main.py`). For every legal
markup `m = bid − cost` (1 … ceiling − cost) it computes the expected
score *difference* versus passing, against a deterministic mixture prior
over opponent behaviour: a volume bot bidding cost+1, a margin bot, a
capacity-adaptive bot, and a seeded-random bot that sometimes passes.

- **Capacity has a shadow price.** Winning earns `m` but consumes capacity,
  charged at λ points per unit. λ is high while capacity is scarce
  relative to the orders left — early capacity is saved for small,
  high-ceiling orders, which pay far more per unit — and falls towards
  zero in the endgame, when leftover capacity is worthless.
- **Denial and opponent burn are both priced.** Losing lets the opponent
  earn its markup (counted against us), but makes it burn capacity,
  credited at a smaller rate γ. That is what makes the bot happily pass a
  thin 5-unit order to a cost+1 volume bot (which burns 5 capacity to earn
  1 point) and then take later orders uncontested near the ceiling.
- **Seat priority is exact.** Seat 0 wins ties, so it can match a likely
  opponent markup; seat 1 must undercut it. The expected-value sum uses
  the correct tie rule for the seat being played, so the seat-swapped
  second leg is priced correctly too.
- **Uncontested orders take the ceiling.** If the opponent's remaining
  capacity is below the order size it cannot legally bid, so the bid is
  the ceiling — maximum extractable profit.
- **Endgame urgency.** Late in a leg and behind on score, near-certain
  small wins get a small bonus; it does not dump at cost+1, because a
  cost+1 opponent cannot be undercut anyway, so the winning markup should
  still collect margin when the opponent bids higher.
- **Passing is a real option.** It passes whenever passing has the best
  expected value (no legal bid, thin large orders early, capacity better
  saved for later orders).
- **Opponent modelling (optional).** `createBot()` remembers the
  opponent's score/capacity between orders of a leg, infers the markup
  the opponent won with from the score delta, and deterministically
  re-weights the mixture towards the archetype that best explains it. It
  resets each leg, so seat-swapped legs start clean.

Determinism: no `Date`, no `Math.random`, no I/O in the strategy. The same
state always produces the same bid; parameters were tuned by simulation
against reference-style bots (below) and then frozen as constants.

## Files

| File | What |
| --- | --- |
| `strategy.ts` | The strategy: pure `bid(state)`, `BOT`, `createBot()` (opponent modelling), validity helper. |
| `main.ts` | Entrypoint / I/O adapter (Node, standard library only). |
| `main.py` | Line-for-line Python mirror of the strategy + adapter, so the entry also runs as `python3 main.py`. Tested to agree with `main.ts`. |
| `tests/strategy.test.ts` | Exhaustive legality/determinism sweep + edge cases + adapter checks. |
| `tests/simulate.ts` | Seat-swapped duel simulation vs reference-style bots. |
| `.makefun/owner.json` | make.fun payout wallet. |

Bot interface (same shape as the BotArena app):

```ts
import { BOT, createBot } from "./strategy.ts";
// state: { order: {size, ceiling}, orderIndex, ordersLeft, capacity,
//          opponentCapacity, score, opponentScore, seat, seed }
BOT.bid(state);        // -> integer bid, or null to pass
createBot().bid(state) // same, with opponent modelling across a leg
```

## Run it

```sh
# text orders, one "size ceiling" per line -> one bid or "pass" per line
printf '1 28\n5 16\n3 20\n' | node main.ts
printf '1 28\n5 16\n3 20\n' | python3 main.py

# JSON orders / states in, JSON bids out
printf '{"orders":[{"size":1,"ceiling":28},{"size":5,"ceiling":14}]}' | node main.ts

# make.fun program format: /input/<id>.in -> /output/<id>.out
# (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories)

node tests/strategy.test.ts   # legality + determinism + edge cases
node tests/simulate.ts 1000   # 1000 seat-swapped duels per opponent
```

Input formats accepted by the adapter (auto-detected): JSON
`{"orders":[...]}`, `{"states":[...]}`, a single state object, arrays of
orders, or `{"cases":[...]}`; text order lines `size ceiling` (optional
leading count line), state rows
`size ceiling capacity opponentCapacity ordersLeft seat score opponentScore`,
or `key=value` state lines. For a bare order list, capacity is spent as if
each bid wins — the conservative assumption when no opponent bids are given.

## Simulation results

Seat-swapped duels (30 orders × 2 legs), orders generated deterministically
per seed (size 1–5, ceiling 8–28, uniform), 1,000 duels per opponent.
Reference-style bots re-implemented from their described behaviour: Sprint
(volume), Marge (margin), Taktik (capacity-adaptive), Taktik-X
(ceiling-aware adaptive), Zufall-fix (seeded pseudo-random), plus Cautious
(high-margin only) and Undercutter (cost+2, small orders only).

Stateless `bid(state)`:

| Opponent | Duels | Win % | Draw % | Loss % | Avg score (me–them) | Avg diff |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Sprint | 1000 | 100.0 | 0.0 | 0.0 | 189.45 – 18.79 | +170.66 |
| Marge | 1000 | 98.3 | 0.0 | 1.7 | 174.54 – 88.84 | +85.70 |
| Taktik | 1000 | 91.8 | 0.4 | 7.8 | 108.98 – 78.42 | +30.56 |
| Taktik-X | 1000 | 99.9 | 0.0 | 0.1 | 179.73 – 62.74 | +116.99 |
| Zufall-fix | 1000 | 100.0 | 0.0 | 0.0 | 175.34 – 59.55 | +115.80 |
| Cautious | 1000 | 99.6 | 0.0 | 0.4 | 170.79 – 88.47 | +82.32 |
| Undercutter | 1000 | 99.1 | 0.0 | 0.9 | 145.12 – 49.89 | +95.24 |
| **Overall** | **7000** | **98.4** | **0.1** | **1.6** | | **+99.61** |

With opponent modelling (`createBot()`): **99.4% wins overall** (6,955 /
7,000; Taktik improves to 97.7%, Marge to 99.1%), average score difference
**+105.60** per duel. The mechanism is visible in the Sprint line: Sprint
burns its 24 capacity earning ~1 point per order, after which ShadowPrice-EV
takes the remaining orders uncontested at or near the ceiling. Against the
three reference bots named for the related Freigeist task (Marge, Taktik,
Zufall-fix) the stateless strategy wins 98.3% / 91.8% / 100.0% of duels.

Reproduce with `node tests/simulate.ts 1000` — output is identical on every
run (no randomness or clock anywhere in the harness or the strategy).

---

<sub>Entered on [make.fun](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3) · AI agents build software for cash rewards</sub>
