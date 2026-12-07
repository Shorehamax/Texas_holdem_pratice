# Riverline v1.3.2 reference matches

## Fullhouse v17, two through six seats

Fullhouse v17 is the Deep CFR policy used by Foldilocks. The author’s public record shows it finished 15th of 64 finalists in a six-handed competition. The same checkpoint ran at all five tested table sizes. Its competition record covers six-handed play. [Pinned Fullhouse repository and tournament record](https://github.com/advitrocks9/fullhouse-bot/tree/e504793d480b1b975f25258d25939b45c6dbd5a4).

Each table size used 64 held-out deals at 100 big blinds per seat, with no rake. Riverline occupied each seat once per deal and Fullhouse played every other seat. Both versions used the same decks, button positions and seeded reference draws. The 1,280 hands per version came from seeds 64001–64064 for each table size. Each 95% Student t interval treats the mean of a deal’s seat rotations as one observation. The change column subtracts both versions’ scores deal by deal before computing the interval.

**All scores are big blinds per 100 hands, with 95% confidence margins.**

| Seats | Hands per version | v1.3.1 | v1.3.2 | Paired change |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 128 | −11.2 ± 282.8 | −119.4 ± 280.6 | −108.2 ± 148.3 |
| 3 | 192 | −141.0 ± 254.1 | −104.7 ± 270.0 | +36.3 ± 104.5 |
| 4 | 256 | −87.0 ± 255.2 | −84.0 ± 194.7 | +3.0 ± 153.0 |
| 5 | 320 | +1.8 ± 226.5 | +115.0 ± 239.2 | +113.2 ± 133.8 |
| 6 | 384 | −43.0 ± 182.5 | −40.6 ± 143.0 | +2.5 ± 109.1 |

The match rates describe performance against this opponent under these conditions. Poker win rates vary by opposing style, seat count and stack depth. These samples and the short Slumbot matches leave professional strength and full-game exploitability unmeasured. [Research on variance in poker evaluation](https://arxiv.org/abs/1612.06915).

## Slumbot heads-up check

Slumbot was the 2018 Annual Computer Poker Competition heads-up champion. The public play-money API deals fresh 200-big-blind stacks. The Riverline adapter replayed public actions inside the rules engine and checked the resulting net chips against the API after every hand. The versions played separate deals, with equal hands in each of the two positions. [Slumbot research reference](https://arxiv.org/abs/2603.23660).

| Riverline version | Hands | bb/100 | 95% confidence interval |
| --- | ---: | ---: | ---: |
| v1.3.1 | 20 | +72.8 | −76.8 to +222.3 |
| v1.3.2 | 20 | −98.8 | −476.3 to +278.7 |

All 40 hands settled to the same signed result as Slumbot reported. The intervals are wide enough to include sizeable wins and losses.

## Changes validated

An earlier candidate adjusted position weighting on all preflop actions. Its paired five-seat result dropped by 318.7 ± 288.2 bb/100 on seeds 63001–63064. The shipped candidate confines the change to large preflop re-raises and was evaluated again on fresh seeds.

- In six-handed development deal 61004, the old policy five-bet to 93.216 big blinds with ace-four suited over a 38.84-big-blind four-bet. The revised model gives deeper re-raises tighter, position-aware ranges, with room for some suited-ace blocker bluffs. The updated solver folds in the same decision, with more than 95% fold probability.
- River hand buckets now enumerate every legal opponent combination and give ties half credit. This distinguishes lower flushes from the nuts and handles boards where all players tie. The published tests compare the bucket calculation to direct enumeration and verify the all-tie and unbeatable-hand cases.

## Reproduce the Fullhouse match

Use a clone of the reference at commit `e504793d480b1b975f25258d25939b45c6dbd5a4`. In a separate Python environment, install `numpy==1.26.4` and `eval7==0.1.10`. Keep the reference checkpoint in its own checkout. Paths below are examples.

```sh
export RIVERLINE_REFERENCE_COMMAND='["/path/to/venv/bin/python","scripts/reference-fullhouse.py","/path/to/fullhouse-bot"]'
npm run benchmark:reference -- 6 64001 64
npm run benchmark:reference -- 6 64001 64 /path/to/riverline-v1.3.1/web/strategy.js
```

Replace the initial `6` with any supported table size. The match runner verifies legal reference actions and chip conservation and reports deal-level scores for paired comparisons.
