#!/usr/bin/env python3
"""Deterministic BotArena bidding strategy -- "ShadowPrice EV" v1.0 (Python mirror).

This is a line-for-line Python mirror of strategy.ts / main.ts, kept so the
entry runs under either a TypeScript (`node main.ts`) or a Python
(`python3 main.py`) entrypoint. The two implementations are tested to agree.

Rules: a duel has 30 delivery orders; each needs 1-5 capacity units and has
a price ceiling of 8-28 points. Each bot starts with 24 capacity. A valid
bid is an integer above cost (3 points/unit), not above the ceiling, with
enough capacity left. Lowest valid bid wins; equal bids go to seat 0. The
same orders are played twice with seats swapped. Winner spends capacity
and earns bid - cost.

How it chooses a bid: for every legal markup m = bid - cost it computes the
expected score difference versus passing, against a deterministic mixture
prior over opponent behaviour (volume cost+1, margin, capacity-adaptive,
seeded-random with occasional passes). Winning earns m but consumes
capacity, charged at a shadow price lambda per unit that is high while
capacity is scarce relative to orders left and falls to ~0 in the endgame
(capacity dumping). Losing lets the opponent earn its markup (denial is
valued) but makes it burn capacity, credited at a smaller rate gamma --
so thin 5-unit orders are happily passed to a cost+1 volume bot, and later
orders are then taken uncontested near the ceiling. Seat priority is
priced exactly (seat 0 wins ties, seat 1 must undercut). If the opponent
cannot legally bid, the bid is the ceiling. It passes when passing has the
best expected value. No randomness, no clock, no I/O in the strategy:
the same state always produces the same bid.

I/O adapter (same formats as main.ts): if an input directory exists
(MAKEFUN_INPUT_DIR, default /input) holding <id>.in files, each is answered
as <id>.out in MAKEFUN_OUTPUT_DIR (default /output). Otherwise reads stdin
(or a file argument) and writes stdout. Accepts JSON orders/states or text
"size ceiling" order lines / state rows; outputs one bid or "pass" per
line, or JSON mirroring JSON input.

AI-assisted build, disclosed per bounty rules.
"""

import json
import math
import os
import sys

COST_PER_UNIT = 3
START_CAPACITY = 24
ORDERS_PER_DUEL = 30
PRIOR_WEIGHTS = (0.25, 0.255, 0.2475, 0.2475)
LAMBDA_MAX = 7.0
LAMBDA_POW = 0.9
GAMMA0 = 2.4


def margin_markup(size, headroom):
    return min(headroom, max(4, math.floor(size * 2.5 + 0.5)))


def adaptive_markup(size, opponent_capacity, orders_left):
    if orders_left <= 3:
        return 1
    scarcity = opponent_capacity / max(1, orders_left)
    if scarcity > 1.2:
        return 1
    if scarcity > 0.7:
        return math.floor(size * 1.5 + 0.5)
    return size * 3


def opponent_distribution(size, headroom, opponent_capacity, orders_left,
                          weights=PRIOR_WEIGHTS):
    dist = {}

    def add(markup, p):
        key = 0 if markup is None or markup < 1 or markup > headroom else markup
        dist[key] = dist.get(key, 0.0) + p

    total = sum(weights)
    w = [x / total for x in weights]
    add(1, w[0])
    add(margin_markup(size, headroom), w[1])
    add(adaptive_markup(size, opponent_capacity, orders_left), w[2])
    add(None, w[3] * 0.15)
    for m in range(1, headroom + 1):
        add(m, w[3] * 0.85 / headroom)
    return dist


def capacity_shadow_price(capacity, orders_left):
    r = capacity / max(1, orders_left)
    lam = LAMBDA_MAX * math.exp(-LAMBDA_POW * r)
    if orders_left <= 2:
        lam *= 0.15
    elif orders_left <= 4:
        lam *= 0.45
    if capacity > orders_left * 3:
        lam = min(lam, 0.2)
    return lam


def bid(size, ceiling, capacity=START_CAPACITY, opponent_capacity=None,
        orders_left=ORDERS_PER_DUEL, seat=0, score=0, opponent_score=0,
        weights=PRIOR_WEIGHTS):
    """Choose a bid for one state; returns an int bid or None to pass."""
    if opponent_capacity is None:
        opponent_capacity = START_CAPACITY
    cost = size * COST_PER_UNIT
    headroom = ceiling - cost
    if not isinstance(size, int) or size < 1:
        return None
    if capacity < size or headroom < 1:
        return None
    if opponent_capacity < size:
        return ceiling

    lam = capacity_shadow_price(capacity, orders_left)
    opp_scarcity = opponent_capacity / max(1, orders_left)
    gamma = GAMMA0 * math.exp(-0.9 * opp_scarcity) if orders_left > 4 else 0.0
    dist = opponent_distribution(size, headroom, opponent_capacity,
                                 orders_left, weights)
    pass_ev = sum(p * (-om + gamma * size) for om, p in dist.items() if om > 0)
    behind = opponent_score - score
    urgency = min(2.0, behind * 0.08) if orders_left <= 8 and behind > 0 else 0.0

    best_markup, best_ev = None, None
    for m in range(1, headroom + 1):
        ev = 0.0
        for om, p in dist.items():
            we_win = om == 0 or m < om or (m == om and seat == 0)
            ev += p * (m - lam * size if we_win else -om + gamma * size)
        if urgency > 0 and m <= 3:
            ev += urgency
        if best_ev is None or ev > best_ev + 1e-12:
            best_ev, best_markup = ev, m
    if best_markup is None or best_ev <= pass_ev + 1e-12:
        return None
    return cost + best_markup


def answer_orders(orders, capacity=START_CAPACITY, opponent_capacity=None,
                  seat=0):
    cap = capacity
    out = []
    for i, (size, ceiling) in enumerate(orders):
        b = bid(size, ceiling, capacity=cap,
                opponent_capacity=opponent_capacity,
                orders_left=len(orders) - i, seat=seat)
        if b is not None:
            cap -= size
        out.append(b)
    return out


def _as_order(value):
    if isinstance(value, (list, tuple)) and len(value) >= 2:
        return int(value[0]), int(value[1])
    if isinstance(value, dict):
        size = value.get("size", value.get("units"))
        ceiling = value.get("ceiling", value.get("priceCeiling"))
        if size is not None and ceiling is not None:
            return int(size), int(ceiling)
    return None


def _answer_state(obj):
    order = _as_order(obj.get("order", obj)) if isinstance(obj, dict) else None
    if order is None:
        return None
    size, ceiling = order
    orders_left = obj.get("ordersLeft", obj.get("remaining"))
    if orders_left is None:
        idx = obj.get("orderIndex", obj.get("index"))
        orders_left = ORDERS_PER_DUEL - idx if idx is not None else ORDERS_PER_DUEL
    return bid(
        size, ceiling,
        capacity=int(obj.get("capacity", START_CAPACITY)),
        opponent_capacity=obj.get("opponentCapacity", obj.get("oppCapacity")),
        orders_left=int(orders_left),
        seat=int(obj.get("seat", 0)),
        score=int(obj.get("score", 0)),
        opponent_score=int(obj.get("opponentScore", obj.get("oppScore", 0))),
    )


def answer_json(value):
    if isinstance(value, list):
        orders = [_as_order(v) for v in value]
        if all(o is not None for o in orders):
            return answer_orders(orders)
        return [answer_json(v) for v in value]
    if isinstance(value, dict):
        for key in ("cases", "duels", "tests"):
            if isinstance(value.get(key), list):
                return {key: [answer_json(v) for v in value[key]]}
        if isinstance(value.get("states"), list):
            return {"bids": [_answer_state(s) for s in value["states"]]}
        if isinstance(value.get("orders"), list):
            orders = [_as_order(v) for v in value["orders"]]
            if all(o is not None for o in orders):
                return {"bids": answer_orders(
                    orders,
                    capacity=int(value.get("capacity", START_CAPACITY)),
                    opponent_capacity=value.get("opponentCapacity"),
                    seat=int(value.get("seat", 0)),
                )}
        return {"bid": _answer_state(value)}
    return {"bid": None}


def answer_text_block(lines):
    rows = [l.strip() for l in lines if l.strip() and not l.strip().startswith("#")]
    if not rows:
        return []
    if any("=" in r for r in rows):
        out = []
        for row in rows:
            fields = {}
            for part in row.replace(",", " ").replace(";", " ").split():
                if "=" in part:
                    k, v = part.split("=", 1)
                    try:
                        fields[k.lower()] = int(float(v))
                    except ValueError:
                        pass
            if "size" not in fields or "ceiling" not in fields:
                out.append("pass")
                continue
            b = bid(fields["size"], fields["ceiling"],
                    capacity=fields.get("capacity", START_CAPACITY),
                    opponent_capacity=fields.get("opponentcapacity"),
                    orders_left=fields.get("ordersleft", ORDERS_PER_DUEL),
                    seat=fields.get("seat", 0),
                    score=fields.get("score", 0),
                    opponent_score=fields.get("opponentscore", 0))
            out.append("pass" if b is None else str(b))
        return out
    try:
        numeric = [[int(float(t)) for t in
                    r.replace(",", " ").replace(";", " ").split()] for r in rows]
    except ValueError:
        return ["pass"] * len(rows)
    data = numeric
    if len(numeric) > 1 and len(numeric[0]) == 1 and numeric[0][0] == len(numeric) - 1:
        data = numeric[1:]
    width = max(len(r) for r in data)
    if width <= 2:
        orders = [(r[0], r[1] if len(r) > 1 else 0) for r in data]
        return ["pass" if b is None else str(b) for b in answer_orders(orders)]
    out = []
    for i, r in enumerate(data):
        b = bid(r[0], r[1],
                capacity=r[2] if len(r) > 2 else START_CAPACITY,
                opponent_capacity=r[3] if len(r) > 3 else None,
                orders_left=r[4] if len(r) > 4 else len(data) - i,
                seat=r[5] if len(r) > 5 else 0,
                score=r[6] if len(r) > 6 else 0,
                opponent_score=r[7] if len(r) > 7 else 0)
        out.append("pass" if b is None else str(b))
    return out


def solve(text):
    trimmed = text.strip()
    if not trimmed:
        return ""
    if trimmed[0] in "{[":
        try:
            return json.dumps(answer_json(json.loads(trimmed)), separators=(",", ":")) + "\n"
        except (ValueError, TypeError, KeyError):
            pass
    blocks = [answer_text_block(b.split("\n")) for b in text.split("\n\n")]
    # split on blank lines robustly (also \n \n with spaces)
    if len(blocks) == 1 and "\n" in text:
        blocks = [answer_text_block(text.split("\n"))]
    parts = ["\n".join(b) for b in blocks if b]
    return "\n\n".join(parts) + "\n" if parts else ""


def main():
    input_dir = os.environ.get("MAKEFUN_INPUT_DIR", "/input")
    output_dir = os.environ.get("MAKEFUN_OUTPUT_DIR", "/output")
    if os.path.isdir(input_dir):
        files = sorted(f for f in os.listdir(input_dir) if f.endswith(".in"))
        if files:
            os.makedirs(output_dir, exist_ok=True)
            for name in files:
                with open(os.path.join(input_dir, name), encoding="utf-8") as fh:
                    answer = solve(fh.read())
                with open(os.path.join(output_dir, name[:-3] + ".out"),
                          "w", encoding="utf-8") as fh:
                    fh.write(answer)
            return
    if len(sys.argv) > 1:
        with open(sys.argv[1], encoding="utf-8") as fh:
            text = fh.read()
    else:
        text = sys.stdin.read()
    sys.stdout.write(solve(text))


if __name__ == "__main__":
    main()
