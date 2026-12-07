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

Open **Hand combinations** during a session for the full ranking guide and each five-card hand available from your hole cards and the board. The live hand badge names your best combination. Highlighted edges mark the cards that make it, and an underline marks a kicker.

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

The top bar reports the equity backend used by the last decision. CUDA runs batched seven-card rankings. Range construction, pot projections, and river regret updates currently run on CPU. The hosted version uses a CPU worker.

## Run on the web

```sh
npm run dev
```

Open the loopback URL printed by the command. Run `npm run build` to produce the deployable static app in `dist/`. The app does not require a backend service or account to play. Hosting can apply its own access controls.

## How the strategy works

The rules engine passes the strategy worker an information set containing the acting player’s cards, public board and betting history, and visible stacks. Opponents’ actual cards and the remaining deck are excluded. A seeded deck makes engine scenarios reproducible.

- **Preflop through multiway river** use weighted starting-hand combinations, position and bet-history adjustments, and 576 sampled deals per decision. The engine compares size-specific calls, folds, and showdowns. Preflop EV also includes a conservative continuation-cost estimate for weaker hands that build large pots. It estimates opponent responses using a model, so the EV estimates depend on those assumptions.
- **Heads-up rivers** with a decision use sampled counterfactual regret minimization over bucketed hand strengths and a bounded bet tree. The engine reports the average policy mix within that abstraction. It does not claim measured exploitability, globally safe re-solving, or an exact solution for unrestricted multiplayer Hold’em.
- **Practice grading** replaces moves only when their estimated EV deficit exceeds a small big-blind margin. The estimates are conditional on the modeled ranges and reachable actions.
- **CUDA** accelerates the same exact rank evaluation used on CPU. It does not change the sampled strategy or the rules.

Further reading: [Pluribus research and multiplayer limitations](https://doi.org/10.1126/science.aay2400), [GTOpen’s supported subgames](https://github.com/MatthewPDingle/GTOpen), and the [Poker TDA rulebook](https://www.pokertda.com/view-poker-tda-rules/). Riverline’s engine is independent of those projects.

## Tests

```sh
npm test
```

Tests cover hand ordering, blind and raise rules, settlement, randomized chip conservation, information-set isolation, decision correction, river policy normalization, and CPU/native rank parity when the helper is built. The artwork is original to Riverline.
