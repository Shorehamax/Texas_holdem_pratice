<div align="center">
  <img src="web/assets/logo.png" width="110" alt="Riverline spade logo">

  # Riverline

  **No-Limit Texas Hold’em practice and bankroll simulation**

  <img src="web/assets/poster.png" width="850" alt="Riverline poster with an ace of spades and king of hearts on emerald felt">
</div>

Riverline is a virtual-chip poker table for two to six players. It runs as an offline Electron desktop app or as a standalone ChatGPT Site. A session is saved locally in the app or browser where it was played. Headings use C509 when installed and otherwise use the bundled Instrument Serif. The interface uses Instrument Sans. Both bundled fonts ship with their SIL Open Font License files in `web/assets/fonts/`.

## Game modes

- **Practice** randomizes the seat count, blind level, and starting stacks. The coach evaluates your actual bet size alongside the reference actions. When it finds a material gap, it plays the higher-estimated-value move and explains why. The review shows pot odds, estimated showdown equity, and per-action EV. Comparable choices are kept.
- **Simulation** starts you with exactly 10% of a target of $10,000 or higher. Choose one to five NPC opponents. Opponents buy in for 45–160 big blinds. Between hands, solvent players sometimes leave, busted players leave immediately, and funded replacements can take empty seats. A bankroll run stays open while you have chips and remain below the goal. If the table empties, a fresh opponent joins. Both the goal and bust conditions are resolved after the hand.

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

Open the loopback URL printed by the command. Run `npm run build` to produce the deployable static app in `dist/`. ChatGPT Sites serves the web files. The browser’s web worker runs the solver locally and stores your progress in the browser. The hosted app can run on a phone while your PC is off. The Site can apply its own access controls.

## How the strategy works

The rules engine passes the strategy worker an information set containing the acting player’s cards, public board and betting history, and visible stacks. Opponents’ actual cards and the remaining deck are excluded. A seeded deck makes engine scenarios reproducible.

- **All streets, two to six players.** External-sampling Monte Carlo counterfactual regret minimization (MCCFR) learns mixed strategies in a bounded betting tree using sampled private hands and runouts. The tree uses legal bets and raises, stack limits, and side-pot rules from the game engine. Early-street searches use later-street showdown values at the cutoff.
- **Live decisions.** The solver trains on 768 sampled deals and estimates available actions on 384 separate deals conditioned on the acting player’s cards. Opponent ranges are inferred from public actions. Bet sizes, raises, and hand-strength buckets are intentionally limited so each decision can run locally.
- **Practice grading.** The coach evaluates your chosen size alongside the reference actions and replaces it when its estimated EV trails by more than a small big-blind margin.

### Solver benchmarks

Run `npm run benchmark:solver` to reproduce the tests. NashConv sums the payoff each player could gain by switching to a best response while the rest keep their strategy fixed. The same learner reduced exact NashConv from 0.9167 to 0.0080 ante units in Kuhn poker and from 3.3319 to 0.000099 in a simplified six-seat, one-bet game.

For Hold’em, the benchmark tested 96 spots across two- and six-player tables. At each spot it selected one alternate root action using the solver’s evaluation deals, then scored the alternate and the solver’s mix on 384 independent deals using the same modeled continuation. The table gives the alternate’s mean gain in big blinds, with one standard error across 12 spots per cell.

| Table | Preflop | Flop | Turn | River |
| --- | ---: | ---: | ---: | ---: |
| Two players | 0.10 ± 0.12 | 0.44 ± 0.28 | 0.11 ± 0.15 | 0.69 ± 0.46 |
| Six players | 0.56 ± 0.14 | 0.03 ± 0.43 | 0.11 ± 0.24 | 0.12 ± 0.09 |

The results measure deviation gains within these sampled spots and modeled continuations. Unrestricted Hold’em allows additional bet sizes and future deviations, so these results do not establish a full-game GTO gap. The six-player preflop spots showed the clearest room for improvement. [Pluribus research and multiplayer limitations](https://doi.org/10.1126/science.aay2400).

## Tests

```sh
npm test
```

Tests cover hand ordering, blind and raise rules, settlement, randomized chip conservation, information-set isolation, decision correction, policy normalization, showdown highlights, and CPU/native rank parity when the helper is built. The artwork is original to Riverline.
