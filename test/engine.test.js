import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { DECK, handName, pack, randomStream, rankHand, shuffle } from '../web/cards.js';
import {
  applyAction, awardPots, createSession, informationSet, legalActions, nextHand, potSize, returnUncalled, tableView
} from '../web/engine.js';
import { analyze, candidates, reviewDecision, riverStrengths } from '../web/strategy.js';

const total = game => game.players.reduce((sum, player) => sum + (player?.stack ?? 0), 0);
const sim = (seed, opponents = 1, target = 1_000_000) => createSession({ mode: 'simulation', target, opponents, seed });

test('seven-card evaluator handles royal flush, wheel, double-trips full house and kickers', () => {
  assert.equal(handName(rankHand([8, 9, 10, 11, 12, 21, 24])), 'Royal flush');
  assert.equal(rankHand([12, 13, 27, 41, 3, 22, 32]), pack(4, [5]));
  assert.equal(rankHand([12, 25, 38, 11, 24, 37, 8]), pack(6, [14, 13]));
  assert.equal(rankHand([11, 24, 6, 16, 39, 12, 9]), pack(1, [13, 14, 11, 8]));
});

test('simulation target starts at exactly one tenth, protects minimum, and randomizes NPC stacks', () => {
  const game = sim(120, 5, 1_000_100);
  assert.equal(game.startingStack, 100_010);
  assert.equal(game.players.filter(Boolean).length, 6);
  assert.notEqual(game.players[1].stack, game.players[2].stack);
  assert.throws(() => sim(150, 1, 999_900), /target/);
  assert.throws(() => sim(150, 6), /opponents/);
  assert.deepEqual(sim(120, 5, 1_000_100), game);
});

test('heads-up button posts small blind and has the first decision; BB can check a limp', () => {
  const game = sim(100);
  assert.equal(game.hand.actor, game.button);
  assert.equal(game.hand.small, game.button);
  const hero = game.hand.actor;
  assert.equal(legalActions(game).toCall, game.bb - game.sb);
  applyAction(game, { type: 'call' });
  assert.equal(game.hand.actor, game.hand.big);
  assert.equal(legalActions(game).toCall, 0);
  applyAction(game, { type: 'check' });
  assert.equal(game.hand.actor, game.hand.big);
  assert.notEqual(game.hand.actor, hero);
  assert.equal(game.hand.board.length, 3);
});

test('short all-in does not reopen action for a player who already called', () => {
  const game = sim(36, 2);
  const original = game.hand.actor;
  const small = game.hand.small;
  game.players[small].stack = game.bb * 1.5 - game.sb;
  applyAction(game, { type: 'call' });
  assert.equal(game.hand.actor, small);
  assert.equal(legalActions(game).minTo, game.bb * 1.5);
  applyAction(game, { type: 'raise', to: game.bb * 1.5 });
  assert.equal(legalActions(game).canRaise, true);
  applyAction(game, { type: 'call' });
  assert.equal(game.hand.actor, original);
  assert.equal(legalActions(game).canRaise, false);
  assert.throws(() => applyAction(game, { type: 'raise', to: game.bb * 4 }), /unavailable/);
  applyAction(game, { type: 'call' });
  assert.equal(game.hand.street, 1);
});

test('side pots, unmatched refunds, and odd cents are conserved', () => {
  const contributions = [40, 100, 100, 0, 0, 0];
  assert.deepEqual(awardPots(contributions, [0, 1, 2], [9, 5, 4, 0, 0, 0], 2).payouts, [120, 120, 0, 0, 0, 0]);
  assert.deepEqual(returnUncalled([40, 90, 100, 0, 0, 0]), { seat: 2, amount: 10 });
  assert.deepEqual(awardPots([1, 1, 1, 0, 0, 0], [0, 2], [9, 0, 9, 0, 0, 0], 2).payouts, [2, 0, 1, 0, 0, 0]);
});

test('folded contributions are combined before split-pot odd cents are awarded', () => {
  const contributions = [3, 3, 2, 1, 1, 0];
  const ranks = [9, 9, 0, 0, 0, 0];
  const result = awardPots(contributions, [0, 1], ranks, 5);
  assert.deepEqual(result.pots, [{ size: 10, winners: [0, 1] }]);
  assert.deepEqual(result.payouts, [5, 5, 0, 0, 0, 0]);
  assert.deepEqual(awardPots(contributions, [0, 1], ranks, 5, 0, false).payouts, [6, 4, 0, 0, 0, 0]);
});

test('cumulative short all-ins reopen action at the last full raise increment', () => {
  const game = sim(42, 3);
  const opener = game.hand.actor;
  const unit = game.bb;
  applyAction(game, { type: 'raise', to: 3 * unit });
  for (const total of [4 * unit, 5 * unit]) {
    const seat = game.hand.actor;
    game.players[seat].stack = total - game.hand.wagers[seat];
    applyAction(game, { type: 'raise', to: total });
  }
  applyAction(game, { type: 'call' });
  assert.equal(game.hand.actor, opener);
  assert.equal(legalActions(game).minTo, 7 * unit);
});

test('a called all-in exposes all live hands after side-pot betting ends', () => {
  const game = sim(44, 4);
  const { hand } = game;
  hand.hole = [[12, 25], [11, 24], [10, 23], [9, 22], [4, 17], null];
  hand.deck = [8, 15, 46, 14, 31, 16, 0, 13];
  game.players[1].stack = 3000 - hand.wagers[1];
  while (!hand.result) {
    assert.ok(tableView(game).seats.slice(1, 5).every(player => player.cards === null));
    const seat = hand.actor;
    const legal = legalActions(game);
    const action = seat === 0 || seat === 4 ? { type: 'fold' } :
      seat === 2 && hand.street === 0 && hand.current < 6000 ? { type: 'raise', to: 6000 } :
      { type: legal.toCall ? 'call' : 'check' };
    applyAction(game, action);
  }

  assert.ok(hand.history.some(move => move.street === 3));
  assert.deepEqual(hand.result.revealed, [1, 2, 3]);
  assert.deepEqual(hand.result.pots.slice(-2).map(pot => pot.winners), [[1], [2]]);
  const live = tableView(game);
  assert.deepEqual(live.result.revealed, [1, 2, 3]);
  assert.deepEqual(live.seats.slice(0, 5).map(seat => seat.cards), [...hand.hole.slice(0, 4), null]);
  assert.equal(live.result.names[3], 'One pair');
  const review = tableView(game, { revealAll: true });
  assert.deepEqual(review.seats.slice(0, 5).map(seat => seat.cards), hand.hole.slice(0, 5));
});

test('a losing opponent mucks after a check-down and shows after a called all-in', () => {
  for (const allIn of [false, true]) {
    const game = sim(41);
    const { hand } = game;
    hand.hole[0] = [12, 25];
    hand.hole[1] = [11, 24];
    hand.deck = [8, 15, 46, 14, 31, 16, 0, 13];
    if (allIn) game.players[1].stack = game.bb - hand.wagers[1];
    while (!hand.result) {
      assert.equal(tableView(game).seats[1].cards, null);
      applyAction(game, { type: legalActions(game).toCall ? 'call' : 'check' });
    }
    assert.ok(hand.result.payouts[0] > 0);
    assert.equal(hand.result.payouts[1], 0);
    const view = tableView(game);
    assert.deepEqual(view.seats[1].cards, allIn ? hand.hole[1] : null);
    assert.equal(view.result.names[1], allIn ? 'One pair' : null);
    assert.equal(view.canShowCalledHand, false);
  }
});

test('calling the river lets you request only the final aggressor’s hand', () => {
  const game = sim(41, 2);
  const { hand } = game;
  hand.hole[0] = [12, 25];
  hand.hole[1] = [11, 24];
  hand.hole[2] = [10, 23];
  hand.deck = [8, 15, 46, 14, 31, 16, 0, 13];
  while (hand.street < 3) applyAction(game, { type: legalActions(game).toCall ? 'call' : 'check' });
  while (hand.actor !== 1) applyAction(game, { type: 'check' });
  applyAction(game, { type: 'raise', to: legalActions(game).minTo });
  assert.equal(tableView(game, { showCalledHand: true }).seats[1].cards, null);
  while (!hand.result) applyAction(game, { type: 'call' });

  const before = structuredClone(game);
  const hidden = tableView(game);
  assert.equal(hidden.canShowCalledHand, true);
  assert.equal(hidden.seats[1].cards, null);
  assert.equal(hidden.seats[2].cards, null);
  const requested = tableView(game, { showCalledHand: true });
  assert.equal(requested.canShowCalledHand, false);
  assert.deepEqual(requested.seats[1].cards, hand.hole[1]);
  assert.equal(requested.seats[2].cards, null);
  assert.deepEqual(requested.result.payouts, hidden.result.payouts);
  assert.deepEqual(game, before);
});

test('an opponent who shoves and wins when everyone folds keeps both cards hidden', () => {
  const game = sim(41);
  if (game.hand.actor === 0) applyAction(game, { type: 'call' });
  applyAction(game, { type: 'raise', to: legalActions(game).maxTo });
  assert.equal(game.hand.actor, 0);
  applyAction(game, { type: 'fold' });
  const view = tableView(game);
  assert.equal(view.result.showdown, false);
  assert.ok(view.result.payouts[1] > 0);
  assert.equal(view.seats[1].cards, null);
  assert.equal(view.canShowCalledHand, false);
});

test('an empty table gets a fresh opponent, with a separate identity, during a bankroll run', () => {
  const game = sim(41);
  const player = game.players[1];
  applyAction(game, { type: 'fold' });
  player.stack = 0;
  assert.equal(nextHand(game), true);
  assert.equal(game.leaves[0].busted, true);
  assert.ok(game.players[1].stack > 0);
  assert.notEqual(game.players[1].id, player.id);
});

test('random legal hands settle and conserve every chip through showdown', () => {
  const random = randomStream(8829);
  for (let index = 0; index < 260; index++) {
    const game = sim(index, index % 5 + 1);
    const initial = total(game) + potSize(game.hand.contributions);
    let moves = 0;
    while (!game.hand.result && moves++ < 120) {
      const info = informationSet(game);
      const choices = candidates(info);
      applyAction(game, choices[Math.floor(random() * choices.length)]);
      assert.equal(total(game) + (game.hand.result ? 0 : potSize(game.hand.contributions)), initial);
    }
    assert.ok(game.hand.result, 'Hand must reach a result');
    const cards = [...game.hand.hole.filter(Boolean).flat(), ...game.hand.board];
    assert.equal(new Set(cards).size, cards.length);
  }
});

test('information sets exclude other private cards and future board cards', () => {
  const game = sim(44, 4);
  const before = informationSet(game);
  game.hand.deck.reverse();
  for (const rival of before.rivals) game.hand.hole[rival].reverse();
  assert.deepEqual(informationSet(game), before);
  assert.equal(before.hole.length, 2);
  assert.deepEqual(before.board, []);
  assert.equal(before.deck, undefined);
});

test('decision review preserves the actual action and measures its estimated EV loss', async () => {
  const game = sim(411, 2);
  const info = informationSet(game);
  const result = await analyze(info);
  assert.ok(result.rows.every(row => Number.isFinite(row.ev)));
  assert.ok(result.equity >= 0 && result.equity <= 1);
  const best = result.rows[0];
  const worst = result.rows.at(-1);
  assert.equal(reviewDecision(best.action, result).loss, 0);
  assert.ok(reviewDecision(worst.action, result).loss > 0);
  assert.deepEqual(reviewDecision(worst.action, result).chosen, worst.action);
});

test('heads-up river solver returns a legal probability distribution', async () => {
  const game = sim(32);
  applyAction(game, { type: 'call' });
  while (game.hand.street < 3) applyAction(game, { type: 'check' });
  const info = informationSet(game);
  const result = await analyze(info);
  assert.equal(result.model, 'Heads-up MCCFR');
  assert.ok(result.rows.every(row => Number.isFinite(row.ev) && row.frequency >= 0));
  assert.ok(Math.abs(result.rows.reduce((sum, row) => sum + row.frequency, 0) - 1) < 1e-9);
  assert.doesNotThrow(() => applyAction(game, result.mix));
});

const binary = process.platform === 'win32' ? 'native-bin/riverline-rank.exe' : './native-bin/riverline-rank';
test('native batch and portable hand ranking agree', { skip: !existsSync(binary) }, () => {
  const random = randomStream(177);
  const deals = Array.from({ length: 1400 }, () => shuffle([...DECK], random).slice(0, 7));
  const input = Buffer.alloc(4 + deals.length * 7);
  input.writeUInt32LE(deals.length);
  input.set(deals.flat(), 4);
  const result = spawnSync(binary, { input, encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout).ranks, deals.map(rankHand));
});

test('the betting abstraction keeps deep opens and flops off the default shove size', () => {
  const deep = {
    street: 0, bb: 100, hole: [12, 25], history: [], seat: 0, rivals: [1], button: 0,
    contributions: [50, 100], stacks: [9950, 9900], wagers: [50, 100],
    legal: { canRaise: true, current: 100, toCall: 50, wager: 50, minTo: 200, maxTo: 10000 }
  };
  assert.ok(candidates(deep).filter(action => action.type === 'raise').every(action => action.to <= 325));
  const flop = {
    ...deep, street: 1, contributions: [500, 500], stacks: [9500, 9500], wagers: [0, 0],
    legal: { canRaise: true, current: 0, toCall: 0, wager: 0, minTo: 100, maxTo: 9500 }
  };
  assert.ok(candidates(flop).filter(action => action.type === 'raise').every(action => action.to <= 1500));
  const customShove = { type: 'raise', to: 9500 };
  assert.ok(candidates(flop, customShove).some(action => action.to === customShove.to));
  const shortFlop = { ...flop, stacks: [1200, 9500], legal: { ...flop.legal, maxTo: 1200 } };
  assert.ok(candidates(shortFlop).some(action => action.to === 1200));
  const raised = {
    ...deep, history: [250, 550, 1000].map(to => ({ type: 'raise', street: 0, to })),
    contributions: [550, 1000], stacks: [9450, 9000], wagers: [550, 1000],
    legal: { ...deep.legal, current: 1000, wager: 550, toCall: 450, minTo: 1450 }
  };
  assert.ok(candidates(raised).some(action => action.type === 'raise' && action.to < 10000));
  assert.ok(!candidates(raised).some(action => action.to === 10000));
  const shortPreflop = {
    ...raised, stacks: [2450, 9000], legal: { ...raised.legal, maxTo: 3000 }
  };
  assert.ok(candidates(shortPreflop).some(action => action.to === 3000));
});

test('river opening bets share one size across holdings and respect the effective stack', () => {
  const river = {
    street: 3, bb: 100, history: [], seat: 0, rivals: [1], button: 0,
    contributions: [500, 500, 0], stacks: [9500, 9500, 0], wagers: [0, 0, 0],
    legal: { canRaise: true, current: 0, toCall: 0, wager: 0, minTo: 100, maxTo: 9500 }
  };
  const bets = (info, extra) => candidates(info, extra).filter(action => action.type === 'raise').map(action => action.to);
  assert.deepEqual(bets({ ...river, hole: [12, 25] }), [720]);
  assert.deepEqual(bets({ ...river, hole: [0, 18] }), [720]);
  assert.deepEqual(bets({ ...river, rivals: [1, 2], stacks: [9500, 9500, 9500] }), [550]);
  assert.deepEqual(bets({ ...river, stacks: [9500, 600, 0] }), [600]);
  assert.deepEqual(bets({ ...river, stacks: [9500, 40, 0] }), []);
  assert.deepEqual(bets(river, { type: 'raise', to: 2000 }), [720, 2000]);
});

test('a deep shove can still be called with aces and folded with a weak hand', async () => {
  const game = createSession({ mode: 'simulation', target: 1_000_000, opponents: 1, seed: 456 });
  applyAction(game, { type: 'raise', to: legalActions(game).maxTo });
  const info = informationSet(game);
  const aces = await analyze({ ...info, hole: [12, 25] });
  const weak = await analyze({ ...info, hole: [0, 18] });
  assert.equal(aces.mix.type, 'call');
  assert.equal(weak.mix.type, 'fold');
});


test('river buckets respect blockers, ties and the actual cards on the board', () => {
  assert.equal(riverStrengths([8, 9, 10, 11, 12])([13, 26]), .5);
  const board = [8, 9, 10, 11, 13];
  const equity = riverStrengths(board);
  assert.equal(equity([12, 26]), 1);
  const hole = [15, 27];
  const remaining = DECK.filter(card => !board.includes(card) && !hole.includes(card));
  const own = rankHand([...board, ...hole]);
  let wins = 0;
  let count = 0;
  for (const [index, a] of remaining.entries()) {
    for (const b of remaining.slice(index + 1)) {
      const rank = rankHand([...board, a, b]);
      wins += own > rank ? 1 : own === rank ? .5 : 0;
      count++;
    }
  }
  assert.equal(equity(hole), wins / count);
  assert.equal(equity(hole.toReversed()), equity(hole));
});

test('settling a hand ends a bankroll run at the goal or at an empty stack', () => {
  for (const winner of [0, 1]) {
    const game = sim(23);
    game.hand.hole[winner] = [12, 25];
    game.hand.hole[1 - winner] = [0, 15];
    const board = [4, 21, 27, 45, 49];
    game.hand.deck = [board[4], 41, board[3], 40, board[2], board[1], board[0], 39];
    for (let seat = 0; seat < 2; seat++) game.players[seat].stack = game.bb * 20 - game.hand.wagers[seat];
    game.target = game.bb * 40;
    applyAction(game, { type: 'raise', to: legalActions(game).maxTo });
    assert.equal(game.status, 'playing');
    applyAction(game, { type: 'call' });
    assert.equal(game.status, winner === 0 ? 'won' : 'busted');
    assert.equal(nextHand(game), false);
  }
});

test('ace-four suited gives up against a deep four-bet in the six-max match fixture', async () => {
  const game = sim(61004, 5);
  for (const seat of game.hand.seats) game.players[seat].stack = 100 * game.bb - game.hand.wagers[seat];
  const moves = [
    { type: 'raise', to: 3500 }, ...Array.from({ length: 4 }, () => ({ type: 'fold' })),
    { type: 'raise', to: 12775 }, { type: 'raise', to: 38840 }
  ];
  for (const move of moves) applyAction(game, move);
  const info = informationSet(game);
  assert.deepEqual(info.hole, [28, 38]);
  const analysis = await analyze(info);
  assert.equal(analysis.mix.type, 'fold');
  assert.ok(analysis.rows.find(row => row.action.type === 'fold').frequency > .95);
});
