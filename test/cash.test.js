import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAction, awardPots, CASH_STACK, createSession, DEFAULT_RAKE, informationSet, legalActions, nextHand, potSize, rakeAmount } from '../web/engine.js';
import { exportJournal, finishJournal, importJournal, replayHand, sessionStats, startJournal } from '../web/journal.js';
import { tableMoney } from '../web/presentation.js';
import { analyze } from '../web/strategy.js';

const seatMoney = game => potSize(game.players.map(player => player?.stack ?? 0));
const passive = game => ({ type: legalActions(game).toCall ? 'call' : 'check' });

test('cash tables use $5/$10 blinds and a $1,000 opening stack with no bankroll goal', () => {
  const game = createSession({ opponents: 5, seed: 8 });
  assert.equal(game.mode, 'cash');
  assert.equal(game.target, undefined);
  assert.equal(game.startingStack, CASH_STACK);
  assert.equal(game.players[0].stack + game.hand.wagers[0], CASH_STACK);
  assert.deepEqual([game.sb, game.bb], [500, 1000]);
  assert.deepEqual(game.rake, DEFAULT_RAKE);
  const buyIns = game.players.slice(1).map((player, index) => player.stack + game.hand.wagers[index + 1]);
  assert.ok(buyIns.every(stack => stack > 0 && stack <= CASH_STACK));
  assert.ok(new Set(buyIns).size > 1);
  assert.throws(() => createSession({ opponents: 1, seed: 8, rake: { basisPoints: 10_001, cap: 500 } }), /rake rate/);
});

test('replacement buy-ins follow seated balances, with bounded rare outliers and deterministic replays', () => {
  let entries = 0;
  let outliers = 0;
  for (let seed = 0; seed < 160; seed++) {
    const game = createSession({ opponents: 3, seed });
    while (!game.hand.result) applyAction(game, { type: 'fold' });
    game.players[0].stack = 50_000;
    game.players[1].stack = 150_000;
    game.players[2].stack = game.players[3].stack = 0;
    const copy = structuredClone(game);
    assert.ok(nextHand(game) && nextHand(copy));
    assert.deepEqual(game, copy);
    for (const seat of [2, 3]) {
      if (!game.players[seat]) continue;
      const buyIn = game.players[seat].stack + game.hand.wagers[seat];
      entries++;
      outliers += Number(buyIn < 72_000 || buyIn > 128_000);
      assert.ok(buyIn >= 35_000 && buyIn <= 150_000);
    }
  }
  assert.ok(entries > 100 && outliers > 0 && outliers / entries < .10);
});

test('rake is charged once on the matched flop pot, after an uncalled bet is refunded', () => {
  const game = createSession({ opponents: 1, seed: 9 });
  const capital = seatMoney(game) + potSize(game.hand.contributions);
  applyAction(game, { type: 'fold' });
  assert.equal(game.hand.result.rake, 0);
  assert.equal(seatMoney(game), capital);
  assert.ok(nextHand(game));
  while (game.hand.street === 0) applyAction(game, passive(game));
  applyAction(game, { type: 'raise', to: 4000 });
  applyAction(game, { type: 'fold' });
  assert.equal(game.hand.result.refund.amount, 4000);
  assert.equal(game.hand.result.rake, 100);
  assert.equal(tableMoney(game.hand).total, 1900);
  assert.equal(seatMoney(game), capital - 100);
});

test('the cap applies across all side pots and rake rounds down to whole cents', () => {
  const gross = [2000, 4000, 4000, 0, 0, 0];
  const rake = rakeAmount(potSize(gross), 3, DEFAULT_RAKE);
  const { payouts, pots } = awardPots(gross, [0, 1, 2], [3, 2, 1, 0, 0, 0], 2, rake);
  assert.equal(rake, 500);
  assert.deepEqual(pots.map(pot => pot.size), [5700, 3800]);
  assert.deepEqual(payouts, [5700, 3800, 0, 0, 0, 0]);
  assert.equal(rakeAmount(100_000, 1, DEFAULT_RAKE), 500);
  assert.equal(rakeAmount(101, 3, { basisPoints: 2900, cap: 500 }), 29);
  assert.equal(rakeAmount(100_000, 3, { basisPoints: 500, cap: 0 }), 0);
});

test('a preflop all-in that runs the board is subject to the same rake cap', () => {
  const game = createSession({ opponents: 1, seed: 5 });
  const total = seatMoney(game) + potSize(game.hand.contributions);
  applyAction(game, { type: 'raise', to: legalActions(game).maxTo });
  applyAction(game, { type: 'call' });
  assert.equal(game.hand.board.length, 5);
  assert.equal(game.hand.result.rake, 500);
  assert.equal(seatMoney(game) + game.hand.result.rake, total);
});

test('cash loss can bust the player and a voluntary exit archives an unfinished hand with its rules', () => {
  const rake = { basisPoints: 725, cap: 350 };
  const game = createSession({ opponents: 1, seed: 17, rake });
  const log = startJournal(game, 'cash-run', 100);
  const record = move => {
    applyAction(game, move);
    log.hands[0].moves.push(move);
  };
  while (game.hand.street === 0) record(passive(game));
  record({ type: 'raise', to: 4000 });
  finishJournal(log, 'ended', 200);
  const restored = importJournal(exportJournal(log));
  assert.deepEqual(restored.origin.rake, rake);
  assert.deepEqual(replayHand(restored, 0), game);
  assert.equal(restored.hands[0].holeCards.length, 2);
  assert.equal(sessionStats(restored).dealt, 0);

  const busted = createSession({ opponents: 1, seed: 17, rake });
  while (busted.hand.street < 3) applyAction(busted, passive(busted));
  busted.hand.board = [0, 13, 26, 2, 17];
  busted.hand.hole[0] = [25, 24];
  busted.hand.hole[1] = [39, 12];
  for (const player of busted.players.slice(0, 2)) player.stack = 4000;
  applyAction(busted, { type: 'raise', to: 4000 });
  applyAction(busted, { type: 'call' });
  assert.equal(busted.status, 'busted');
});

test('the solver values the same capped rake as settlement on a forced river split', async () => {
  const game = createSession({ opponents: 1, seed: 7 });
  while (game.hand.street < 3) applyAction(game, passive(game));
  game.hand.board = [8, 9, 10, 11, 12];
  game.hand.hole[0] = [13, 14];
  game.hand.hole[1] = [15, 16];
  game.players[game.hand.actor].stack = 5000;
  applyAction(game, { type: 'raise', to: 5000 });
  const withRake = informationSet(game);
  const withoutRake = { ...withRake, rake: { basisPoints: 0, cap: 0 } };
  const [raked, free] = await Promise.all([analyze(withRake), analyze(withoutRake)]);
  const callEv = policy => policy.rows.find(row => row.action.type === 'call').ev;
  assert.ok(Math.abs(callEv(free) - callEv(raked) - 250) < .0001);
  applyAction(game, { type: 'call' });
  assert.equal(game.hand.result.rake, 500);
});
