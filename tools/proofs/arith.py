#!/usr/bin/env python3
"""
Machine-checked proofs (Z3) for the integer math in contracts/contracts/SiegeGame.sol and the
deduction formulas in app/src/lib/intel.ts. Each claim is proven for EVERY possible input in the
game's ranges, not sampled: Z3 searches for a counterexample and must report that none exists.

  pip install z3-solver && python3 tools/proofs/arith.py

What is proven:
  1. No encrypted value ever leaves its integer type (uint32 / uint16): no overflow, no underflow.
     Inside those ranges FHE's wrapping arithmetic equals ordinary integer math, so the other
     proofs can use plain integers.
  2. The bot's belief [lo, hi] about the hidden defense D always contains D after it learns from a
     shot, and stays inside the public range (so it never "knows" anything false).
  3. The bot's "tight belief → fire hi" rule always destroys the target.
  4. The app's hint deductions (intel.ts deduce) are exact: a defense is inside the bracket for a
     hint exactly when the contract would have given that hint.
  5. Scores stay within 0..370 (start 100, three shots each).
  6. The reply rule (_closerLead): when both shots of a round destroy the target, the lower power is
     exactly the shot closer to the defense, and equal distance happens only at equal power.
"""
import sys

from z3 import And, If, Implies, Int, Not, Or, Solver, sat

# Game constants (SiegeGame.sol)
DEFENSE_MIN, DEFENSE_MAX = 10_000, 100_000
POWER_CAP = 200_000
DESTROY_WINDOW_PCT, HEAVY_OVERKILL_PCT = 115, 150
STARTING_SCORE, SHOTS_EACH = 100, 3
U32, U16 = 2**32, 2**16

failures = 0


def prove(name, claim, *context):
    """Proves `context → claim` for all values: asks Z3 for a counterexample and expects none."""
    global failures
    s = Solver()
    s.add(*context)
    if s.check() != sat:  # assumptions that can never hold would make any claim "true"
        failures += 1
        print(f"  ✗ {name}: the assumptions contradict each other (vacuous)")
        return
    s.add(Not(claim))
    if s.check() == sat:
        failures += 1
        print(f"  ✗ {name}\n    counterexample: {s.model()}")
    else:
        print(f"  ✓ {name}")


def Min(a, b):
    return If(a <= b, a, b)


def Max(a, b):
    return If(a >= b, a, b)


def shr(x, n):  # FHE.shr on a non-negative value
    return x / (2**n)


D, P, lo, hi, jitter, rnd = Int("D"), Int("P"), Int("lo"), Int("hi"), Int("jitter"), Int("rand")
in_range = And(DEFENSE_MIN <= D, D <= DEFENSE_MAX)
capped = And(0 <= P, P <= POWER_CAP)  # FHE.min(input, POWER_CAP); the bot's own powers are proven ≤ cap below
belief = And(DEFENSE_MIN <= lo, lo <= D, D <= hi, hi <= DEFENSE_MAX)


def fits(x, bits=U32):
    return And(0 <= x, x < bits)


# Comparison bits exactly as _evaluateHit / _deciles compute them (thresholds[k] = D·(k+1)·10, D·115, D·150)
def bits(P, D):
    p100 = P * 100
    return dict(
        half=p100 >= D * 50,
        eighty=p100 >= D * 80,
        reached=p100 >= D * 100,
        over=p100 > D * DESTROY_WINDOW_PCT,
        heavy=p100 > D * HEAVY_OVERKILL_PCT,
    )


print("1. No overflow or underflow in any encrypted computation")
prove("defense = rand mod (MAX-MIN+1) + MIN lands in [MIN, MAX]",
      And(DEFENSE_MIN <= rnd % (DEFENSE_MAX - DEFENSE_MIN + 1) + DEFENSE_MIN,
          rnd % (DEFENSE_MAX - DEFENSE_MIN + 1) + DEFENSE_MIN <= DEFENSE_MAX),
      fits(rnd))
prove("thresholds D·10 … D·100, D·115, D·150 fit in uint32",
      And(*[fits(D * k) for k in (10, 20, 30, 40, 50, 60, 70, 80, 90, 100, DESTROY_WINDOW_PCT, HEAVY_OVERKILL_PCT)]),
      in_range)
prove("power·100 fits in uint32", fits(P * 100), capped)
prove("bot learning: 2P, P + P/4, P·112 fit in uint32", And(fits(P * 2), fits(P + shr(P, 2)), fits(P * 112)), capped)
prove("bot 'tight' test: hi·100 and lo·115 fit in uint32", And(fits(hi * 100), fits(lo * DESTROY_WINDOW_PCT)), belief, in_range)
for j in range(120, 136):  # FHE.randEuint8(16) + 120: 16 possible jitter values, each proven separately
    mid = shr(lo + hi, 1)
    stage = shr(mid * 137, 7)
    aim = shr(stage * j, 7)
    prove(f"bot aim with jitter {j}/128: every step fits in uint32, and aim ≤ POWER_CAP",
          And(fits(lo + hi), fits(mid * 137), fits(stage * j), 0 <= aim, aim <= POWER_CAP), belief, in_range)

print("2. The bot's belief always contains the real defense")
b = bits(P, D)
destroyed = And(b["reached"], Not(b["over"]))
two_p, p125 = P * 2, P + shr(P, 2)
not_half, not_eighty, not_reached = Not(b["half"]), Not(b["eighty"]), Not(b["reached"])
# _botLower
v = If(not_reached, Max(lo, P), lo)
v = If(not_eighty, Max(lo, p125), v)
new_lo = If(not_half, Max(lo, two_p), v)
# _botLearn hi0 + _botUpper
hi0 = If(b["over"], Min(hi, shr(P * 112, 7)), hi)
v = If(not_reached, Min(hi, p125), hi0)
v = If(not_eighty, Min(hi, two_p), v)
new_hi = If(not_half, hi, v)
prove("after any shot that does not end the match: MIN ≤ new lo ≤ D ≤ new hi ≤ MAX (no swap needed)",
      And(DEFENSE_MIN <= new_lo, new_lo <= D, D <= new_hi, new_hi <= DEFENSE_MAX),
      belief, in_range, capped, Not(destroyed))

print("3. The bot's guaranteed kill")
tight = hi * 100 <= lo * DESTROY_WINDOW_PCT
k = bits(hi, D)
prove("if hi·100 ≤ lo·115, firing hi destroys the target", And(k["reached"], Not(k["over"])), belief, in_range, tight)

print("4. The app's hint deductions are exact (intel.ts deduce)")
P1 = And(1 <= P, P <= POWER_CAP)
b = bits(P, D)
# _storeHint: eighty ? Crumbling : half ? Cracked : Scratch; then over → Village; destroyed → Destroyed
destroyed = And(b["reached"], Not(b["over"]))
crumbling = And(b["eighty"], Not(b["over"]), Not(destroyed))
cracked = And(b["half"], Not(b["eighty"]), Not(b["over"]), Not(destroyed))
scratch = And(Not(b["half"]), Not(b["over"]), Not(destroyed))
village = And(b["over"], Not(destroyed))
prove("Scratch   ⇔ D ≥ 2P + 1", scratch == (D >= 2 * P + 1), in_range, P1)
prove("Cracked   ⇔ ⌊100P/80⌋ + 1 ≤ D ≤ 2P", cracked == And((P * 100) / 80 + 1 <= D, D <= 2 * P), in_range, P1)
prove("Crumbling ⇔ P + 1 ≤ D ≤ ⌊100P/80⌋", crumbling == And(P + 1 <= D, D <= (P * 100) / 80), in_range, P1)
prove("Village   ⇔ D ≤ ⌊(100P − 1)/115⌋", village == (D <= (P * 100 - 1) / DESTROY_WINDOW_PCT), in_range, P1)
prove("Destroyed ⇔ D ≤ P ≤ 1.15·D", destroyed == And(D <= P, P * 100 <= D * DESTROY_WINDOW_PCT), in_range, P1)
prove("every shot gets exactly one hint",
      And(Or(scratch, cracked, crumbling, village, destroyed),
          *[Not(And(x, y)) for i, x in enumerate([scratch, cracked, crumbling, village, destroyed])
            for y in [scratch, cracked, crumbling, village, destroyed][i + 1:]]),
      in_range, P1)

print("5. Scores stay in range (uint16, start 100, three shots each)")
s, dec, n = Int("score"), Int("decile"), Int("shotsTaken")
b = bits(P, D)
gained = If(b["reached"], s, s + dec * 10)
penalized = If(b["heavy"], shr(s, 1), s - shr(s, 2))
after = If(b["over"], penalized, gained)
prove("one shot moves a score in [0, 100 + 90·n] to [0, 100 + 90·(n+1)]",
      And(0 <= after, after <= STARTING_SCORE + 90 * (n + 1), fits(s + dec * 10, U16)),
      And(0 <= s, s <= STARTING_SCORE + 90 * n, 0 <= n, n < SHOTS_EACH, 0 <= dec, dec <= 9), in_range, capped)
print(f"   so a final score is at most {STARTING_SCORE + 90 * SHOTS_EACH}, far below the uint16 limit {U16 - 1}")

print("6. Reply rule: when both shots of a round destroy, the lower power is the closer shot")
P2 = Int("P2")
b1, b2 = bits(P, D), bits(P2, D)
both = And(b1["reached"], Not(b1["over"]), b2["reached"], Not(b2["over"]))
both_capped = And(capped, 0 <= P2, P2 <= POWER_CAP)


def dist(x):
    return If(x >= D, x - D, D - x)


lead = If(P < P2, 1, If(P2 < P, 2, 3))  # _closerLead(p0, p1): LEAD_SEAT0 / LEAD_SEAT1 / LEAD_LEVEL
prove("both destroy ⇒ (P0 < P1 ⇔ P0 is closer to D), and a level distance means equal powers",
      And((P < P2) == (dist(P) < dist(P2)), (dist(P) == dist(P2)) == (P == P2)), both, in_range, both_capped)
prove("the sealed lead names exactly the closer seat, or level only for identical shots",
      And(Implies(dist(P) < dist(P2), lead == 1), Implies(dist(P2) < dist(P), lead == 2), (lead == 3) == (P == P2)),
      both, in_range, both_capped)

if failures:
    print(f"\n{failures} claim(s) FAILED")
    sys.exit(1)
print("\nall claims proven")
