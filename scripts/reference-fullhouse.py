"""JSON-lines bridge for the pinned, unmodified Fullhouse Deep CFR runtime."""

import json
import random
from pathlib import Path
import sys

if len(sys.argv) != 2:
    raise SystemExit("Usage: reference-fullhouse.py <Fullhouse checkout>")
ROOT = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(ROOT))
from bot import bot


STREETS = ("preflop", "flop", "turn", "river")
RANKS = "23456789TJQKA"
SUITS = "shdc"
MODEL = "fullhouse-v17-iter260"


def card_text(card):
    if type(card) is not int or not 0 <= card < 52:
        raise ValueError("Invalid Riverline card.")
    return RANKS[card % 13] + SUITS[card // 13]


def build_state(info):
    seats = sorted(info["seats"])
    actor = info["seat"]
    button = info["button"]
    alive = set(info["rivals"]) | {actor}
    if not 2 <= len(seats) <= 6 or actor not in seats or button not in seats or not alive.issubset(seats):
        raise ValueError("Invalid Riverline seat set.")
    remapped = {seat: index for index, seat in enumerate(seats)}
    street = info["street"]
    bb = info["bb"]
    if bb <= 0 or not 0 <= street < len(STREETS):
        raise ValueError("Invalid Riverline street or blind.")
    legal = info["legal"]
    stacks = info["stacks"]
    wagers = info["wagers"]
    contributions = info["contributions"]
    history = info["history"]

    def units(amount):
        return round(amount * 100 / bb)

    voluntary = {}
    for entry in history:
        seat = entry["seat"]
        voluntary[seat] = voluntary.get(seat, 0) + entry["paid"]
    small = (remapped[button] + (len(seats) > 2)) % len(seats)
    big = (small + 1) % len(seats)
    # Riverline's log omits forced bets. Recover the actual (possibly short) post
    # from total hand contributions and the public voluntary amounts.
    action_log = [
        {"seat": position, "action": kind,
         "amount": units(contributions[seats[position]] - voluntary.get(seats[position], 0))}
        for position, kind in ((small, "small_blind"), (big, "big_blind"))
    ]
    replay_street = 0
    for entry in history:
        while replay_street < entry["street"]:
            action_log.append({"action": "deal"})
            replay_street += 1
        kind = entry["type"]
        # As in Fullhouse, an all-in that increases the wager is a raise;
        # an all-in that matches it (or pays less) is still a call. Riverline
        # history records the stack before the action.
        all_in = kind == "raise" and entry["paid"] == entry["stack"]
        amount = units(entry["to"] if kind == "raise" else entry["paid"])
        action_log.append({
            "seat": remapped[entry["seat"]], "action": "all_in" if all_in else kind, "amount": amount,
        })
    while replay_street < street:
        action_log.append({"action": "deal"})
        replay_street += 1

    # Whitelist public fields. Opponent cards, hidden board, and RNG state are
    # neither read nor forwarded. Only the current actor's cards are admitted.
    return {
        "seat_to_act": remapped[actor],
        "dealer": remapped[button],
        "street": STREETS[street],
        "your_cards": [card_text(card) for card in info["hole"]],
        "community_cards": [card_text(card) for card in info["board"]],
        "players": [
            {"seat": remapped[seat], "stack": units(stacks[seat]), "is_folded": seat not in alive,
             "is_all_in": seat in alive and stacks[seat] == 0, "bet_this_street": units(wagers[seat])}
            for seat in seats
        ],
        "action_log": action_log,
        "your_stack": units(stacks[actor]),
        "your_bet_this_street": units(wagers[actor]),
        "pot": units(sum(contributions)),
        "current_bet": units(legal["current"]),
        "can_check": legal["toCall"] == 0,
        "amount_owed": units(max(0, legal["current"] - wagers[actor])),
        "min_raise_to": units(legal["minTo"]) if legal["canRaise"] else 0,
    }


def riverline_action(action, info):
    legal = info["legal"]
    passive = {"type": "call" if legal["toCall"] else "check"}
    kind = action["action"]
    if kind == "fold":
        return {"type": "fold"} if legal["toCall"] else passive
    if kind in ("call", "check"):
        return passive
    if kind not in ("raise", "all_in"):
        raise ValueError(f"Invalid Fullhouse action: {kind}")
    if not legal["canRaise"]:
        return passive
    amount = legal["maxTo"] if kind == "all_in" else round(action["amount"] * info["bb"] / 100)
    return {"type": "raise", "to": max(legal["minTo"], min(amount, legal["maxTo"]))}


def decide(request):
    info = request["info"]
    state = build_state(info)
    policy = bot._push_fold(state) if state["street"] == "preflop" else None
    if policy is not None:
        choices = [{"action": riverline_action(policy, info), "probability": 1.0}]
        source = "short-stack-chart"
    else:
        # Follow the original runtime. Calling its public decide() would swallow
        # inference errors and silently substitute check/call, obscuring benchmarks.
        strategy = bot._apply_legal_mask(bot._DEEP_CFR.get_strategy(state), state)
        combined = {}
        for index, probability in enumerate(strategy):
            if probability <= 0:
                continue
            action = riverline_action(bot._to_engine_action(index, state), info)
            key = (action["type"], action.get("to"))
            if key not in combined:
                combined[key] = {"action": action, "probability": 0.0}
            combined[key]["probability"] += float(probability)
        choices = list(combined.values())
        source = "deep-cfr"
    if request.get("sample", True):
        generator = random.Random(request["seed"]) if "seed" in request else bot._RNG
        choice = generator.choices(choices, weights=[item["probability"] for item in choices])[0]
    else:
        choice = max(choices, key=lambda item: item["probability"])
    return {"model": MODEL, "source": source, "action": choice["action"], "choices": choices}


def serve():
    for line in sys.stdin:
        request = {}
        try:
            request = json.loads(line)
            result = decide(request)
            response = {"id": request.get("id"), "ok": True, **result}
        except (KeyError, TypeError, ValueError, RuntimeError, FloatingPointError) as error:
            response = {"id": request.get("id") if isinstance(request, dict) else None,
                        "ok": False, "error": str(error)}
        print(json.dumps(response, allow_nan=False), flush=True)


if __name__ == "__main__":
    serve()
