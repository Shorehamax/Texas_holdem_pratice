<div align="center">
  <img src="web/assets/logo.png" width="110" alt="Riverline spade logo">

  # Riverline

  **No-Limit Texas Hold’em bankroll simulation, stats, and replay**

  <img src="web/assets/poster.png" width="850" alt="Riverline poster with an ace of spades and king of hearts on emerald felt">
</div>

Riverline is a virtual-chip poker table for two to six players. It runs as an offline Electron desktop app or as a standalone ChatGPT Site. A session is saved locally in the app or browser where it was played. Headings use C509 when installed and otherwise use the bundled Instrument Serif. The interface uses Instrument Sans. Both bundled fonts ship with their SIL Open Font License files in `web/assets/fonts/`.

## Play and review

Choose one to five NPC opponents at a $5/$10 cash table. You start with $1,000 in virtual chips and can play until you bust or select **End session**. Ending the session saves actions and hole cards through the current hand position. Opponents may leave, join, or bust between hands. New buy-ins vary around the remaining players’ average stack, with occasional wider variation and a ceiling set by the largest seated stack. The table reveals every seat’s hole cards after each settled hand.

The default rake is 5%, capped at $5 per hand, with no rake taken when the hand ends before the flop. Set the rate and cap before you deal in. A zero rate or cap turns rake off. The casino fee is rounded down to whole cents and deducted from the matched pot after any uncalled bets are returned. On split or side pots, the fee is allocated proportionally across the pots. Stats show fee totals and payouts after rake.

Open **Stats** during play to see each hand’s action history, chip result, and solver estimates for decisions already taken. After a hand ends, the **Hand** tab lists everyone’s hole cards. Session totals include a bankroll chart, VPIP, preflop raise rate, aggression factor, showdown rates, and the decisions with the largest estimated EV loss. Riverline applies the move you select.

All live hands are shown once betting ends after a called all-in. At other showdowns, winners show both cards and losing hands are mucked. If you called the final river bet or raise and reached showdown, **Show called hand** reveals the aggressor’s cards if they are face down. Folded hands and uncontested winners stay face down on the live table.

**Saved logs** holds the most recent ten sessions on the current browser or desktop installation. New recordings and imports replace the oldest record when the library is full. Open a log to review it, export it as JSON, replay it, or delete it. **Open file** restores an exported report and all its recorded actions. **Delete all** clears the local library. Replays are watch-only, with autoplay and direct navigation by hand, betting street, or action. Each saved hand includes all players’ hole cards. Open the hand in Stats to see them, or watch through the last action of that hand in replay. Ending a replay returns to the live table.

Existing sessions can resume from their saved position. Older goal-based sessions and exported logs still use their original rules in replay.

Open **Hand combinations** during a session for the full ranking guide and each five-card hand available from your hole cards and the board. The live hand badge names your best combination. Gold highlights mark your hand, and lavender highlights mark an opponent’s winning hand at showdown. An underline identifies a kicker. Cards shared between you and an opponent who also wins use both colours.

**Settings** includes a Texas Hold’em rules guide and separate switches for lounge music, table effects, chip stacks and card highlights. Audio starts after the first interaction. Chip piles represent exact denomination counts. Amounts in front of players are current-street wagers, and the middle pile contains already collected chips. **Total pot** includes both. Settings are saved locally.

The table uses standard no-limit blinds, heads-up button order, full raises and short all-ins, split pots, side pots, and uncalled-bet refunds. Use **F**, **C**, or **R** to fold, check/call, or open the bet controls when keyboard focus is outside an input. Raise amounts are the total wager for that betting round.

## Run on desktop

Install Node.js 22.12+, CMake 3.23+, and a C++17 compiler for the platform you are building on. On Windows, a Visual Studio C++ toolchain is one option. On macOS, install the Xcode command-line tools.

```sh
npm ci
npm run build:native
npm run desktop
```

Build an unpacked application bundle for the current platform with `npm run package`. The bundle is written to `release/`. Run `Riverline` on Linux, `Riverline.exe` on Windows, or open `Riverline.app` on macOS. The packaged game can deal and analyze hands offline. Downloading development dependencies and assembling the package require network access.

### CUDA and CPU

On Linux or Windows, install a CUDA toolkit that supports your GPU before building. For an RTX 5080, use a toolkit with Blackwell support. CMake auto-detects the CUDA compiler and builds the GPU rank kernel when available. A CUDA build selects the GPU at runtime only after a successful batch. A missing device, unsupported driver, or failed GPU batch falls back to the native C++ ranker. The app can also run its built-in JavaScript CPU ranker if the desktop helper is unavailable.

The table header reports the ranking backend used by the last decision. CUDA runs batched seven-card rankings. Range construction, betting-tree search, and regret updates run on CPU. The hosted version uses a CPU web worker.

## Run on the web

```sh
npm run dev
```

Open the loopback URL printed by the command. Run `npm run build` to produce the deployable static app in `dist/`. Hosted builds show the release under the Riverline wordmark and load their assets from a versioned path. ChatGPT Sites serves the web files. The browser’s web worker runs the solver locally and stores your progress in the browser. The hosted app can run on a phone while your PC is off. The Site can apply its own access controls.

## How the strategy works

The rules engine passes the strategy worker an information set containing the acting player’s cards, public board and betting history, and visible stacks. Opponents’ actual cards and the remaining deck are excluded. A seeded deck makes engine scenarios reproducible.

- **All streets, two to six players.** External-sampling Monte Carlo counterfactual regret minimization (MCCFR) learns mixed strategies in a bounded betting tree using sampled private hands and runouts. The tree uses legal bets and raises, stack limits, and side-pot rules from the game engine. Early-street searches use later-street showdown values at the cutoff.
- **Live decisions.** The solver trains on 768 sampled deals and estimates available actions on 384 separate deals conditioned on the acting player’s cards, or 576 for a multiway turn. Opponent ranges are inferred from public actions. Deep preflop re-raises use tighter ranges, and short-stack all-ins use a separate range model. The action tree uses each seat’s current stack, side-pot eligibility and the session’s rake when it values outcomes.
- **River hand strength.** With all five community cards known, the search buckets hands using exact tie-adjusted equity against every legal opposing hand. The range model also uses that strength when interpreting river bets. Action EVs still account for the sampled ranges and actual payouts.
- **Bet sizing.** The root and future betting branches share a stack-aware sizing model. Preflop sizing accounts for position, limpers and previous raises. Postflop sizing uses the effective stack and pot, with an option to spread a large heads-up turn and river bet across both streets. Paired estimates discount high-variance overbets and remove calls or raises that reliably lose value against folding within the sampled model.
- **Decision review.** After a player acts, the same solver evaluates that decision and any custom bet size alongside the reference actions. The log stores the estimates and displays the recommended line with pot odds and equity.

### Solver benchmarks

Run `npm run benchmark:solver` to test exact NashConv in two reduced games and sample alternative-action gains across the four betting streets and all supported table sizes. NashConv sums the payoff each player could gain by switching to a best response while the rest keep their strategy fixed.

The earlier Hold’em benchmark tested 96 spots across two- and six-player tables. At each spot it selected one alternate root action using the solver’s evaluation deals, then scored the alternate and the solver’s mix on 384 independent deals using the same modeled continuation. The historical table gives the alternate’s mean gain in big blinds, with one standard error across 12 spots per cell.

| Table | Preflop | Flop | Turn | River |
| --- | ---: | ---: | ---: | ---: |
| Two players | 0.20 ± 0.08 | 0.28 ± 0.12 | 0.29 ± 0.10 | 0.14 ± 0.06 |
| Six players | 0.38 ± 0.22 | 0.46 ± 0.33 | 1.00 ± 0.44 | 0.06 ± 0.08 |

The results measure deviation gains within these sampled spots and modeled continuations. Unrestricted Hold’em allows additional bet sizes and future deviations, so these results do not establish a full-game GTO gap. The six-player turn spots had the largest estimated gain. [Pluribus research and multiplayer limitations](https://doi.org/10.1126/science.aay2400).

### Independent reference matches

The [v1.5.0 match report](docs/v1.5.0-benchmarks.md) compares the release against v1.4.7 and includes heads-up checks against Slumbot. The [earlier match report](docs/reference-benchmark.md) covers v1.3.1 and v1.3.2.

### NPC session regression

Run `npm run benchmark:npc -- web/strategy.js 1201 12 16` for seeded cash games at two to six seats, including rake, fold counts and chip conservation. Append `no-rake` for the same cash stakes without a fee, or `legacy` to reproduce the original goal-based setup with one or five NPCs. The scripted player mixes passive decisions with small opens. A shove is a raise that commits the effective stack. An oversized shove adds more than 18 big blinds and more than 1.5 times the pot after calling.

| Measured over 187 hands per version | v1.3.0 | v1.3.1 |
| --- | ---: | ---: |
| Hands with a shove | 60 | 25 |
| Hands with an oversized shove | 16 | 0 |
| Sessions with an oversized shove | 10 / 12 | 0 / 12 |
| Showdowns | 64 | 74 |

The measured frequencies depend on stacks, opponents and the player's decisions. The benchmark tracks all-in calls separately from aggressive shoves.

## Tests

```sh
npm test
```

Tests cover hand ordering, blind and raise rules, settlement, randomized chip conservation, information-set isolation, decision EV estimates, replay and log retention, policy normalization, showdown highlights, and CPU/native rank parity when the helper is built. The artwork is original to Riverline.
