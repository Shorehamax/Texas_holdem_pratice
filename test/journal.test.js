import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, createSession, informationSet, legalActions, nextHand, tableView } from '../web/engine.js';
import { canReviewHoleCards, exportJournal, finishJournal, handStats, importJournal, LOG_LIMIT, pushHand, recordCalledHandReveal, replayHand, retainLog, saveReview, sessionStats, startJournal } from '../web/journal.js';

function deal(seed = 456) {
  return createSession({ target: 1_000_000, opponents: 1, seed });
}

function apply(game, journal, action) {
  applyAction(game, action);
  journal.hands.at(-1).moves.push(action);
}

function callDown(game, journal) {
  while (!game.hand.result) {
    apply(game, journal, { type: legalActions(game).toCall ? 'call' : 'check' });
  }
}

test('round-trip journal jumps to a hand and replays every action without changing the live table', () => {
  const game = deal();
  const log = startJournal(game, 'two-hands', 100);
  const original = structuredClone(game);
  assert.deepEqual(replayHand(log, 0, 0), original);
  callDown(game, log);
  const first = structuredClone(game);
  assert.equal(nextHand(game), true);
  pushHand(log, game);
  const secondStart = structuredClone(game);
  apply(game, log, { type: 'raise', to: legalActions(game).minTo });
  assert.deepEqual(replayHand(log, 1, 0), secondStart);
  log.ended = 200;
  log.outcome = 'ended';
  const loaded = importJournal(JSON.stringify(log));
  assert.deepEqual(replayHand(loaded, 0), first);
  assert.deepEqual(replayHand(loaded, 1), game);
  assert.deepEqual(replayHand(loaded, 1, 0), secondStart);
  assert.equal(tableView(replayHand(loaded, 1, 0)).seats[1].cards, null);
  const stats = sessionStats(loaded);
  assert.equal(stats.dealt, 1);
  assert.equal(stats.hands, 2);
  assert.equal(stats.net, first.players[0].stack - original.startingStack);
  assert.equal(stats.pastStacks.at(-1), first.players[0].stack);
});

test('solver reviews become visible only after their recorded decision', () => {
  const game = deal();
  const log = startJournal(game, 'review');
  const record = log.hands[0];
  while (!game.hand.result && game.hand.actor !== 0) apply(game, log, { type: 'call' });
  const info = informationSet(game);
  const chosen = { type: info.legal.toCall ? 'call' : 'check' };
  const best = { type: 'raise', to: info.legal.minTo };
  apply(game, log, chosen);
  const step = record.moves.length;
  saveReview(record, step, info, { equity: .34, model: 'Heads-up MCCFR', best,
    rows: [{ action: best, ev: 650, frequency: .9 }, { action: chosen, ev: 150, frequency: .1 }] },
  { loss: 500, chosen });
  assert.equal(handStats(replayHand(log, 0, step - 1), record, step - 1).reviews.length, 0);
  assert.equal(handStats(replayHand(log, 0, step), record, step).reviews[0].loss, 500);
  assert.equal(sessionStats(log).leaks[0].hand, 1);
  assert.equal(sessionStats(log).evLoss, 500);
});

test('completed logs validate the final bankroll status and reject tampered actions', () => {
  const game = deal();
  const board = [4, 21, 27, 45, 49];
  game.hand.hole[0] = [12, 25];
  game.hand.hole[1] = [0, 15];
  game.hand.deck = [board[4], 41, board[3], 40, board[2], board[1], board[0], 39];
  for (let seat = 0; seat < 2; seat++) game.players[seat].stack = 500_000 - game.hand.wagers[seat];
  const log = startJournal(game, 'winner', 100);
  apply(game, log, { type: 'raise', to: legalActions(game).maxTo });
  apply(game, log, { type: 'call' });
  assert.equal(game.status, 'won');
  log.ended = 200;
  log.outcome = 'won';
  assert.equal(importJournal(JSON.stringify(log)).outcome, 'won');
  assert.throws(() => importJournal(JSON.stringify({ ...log, outcome: 'busted' })), /recorded outcome/);
  log.hands[0].moves[0] = { type: 'raise', to: 8_000_000 };
  assert.throws(() => importJournal(JSON.stringify(log)), /action is unavailable/);
});

test('archive storage retains at most ten logs and refreshes an imported duplicate', () => {
  let retained = [];
  for (let i = 0; i < LOG_LIMIT + 2; i++) retained = retainLog(retained, { id: String(i) });
  assert.equal(retained.length, LOG_LIMIT);
  assert.equal(retained.at(-1).id, '2');
  retained = retainLog(retained, { id: '4', outcome: 'won' });
  assert.equal(retained[0].id, '4');
  assert.equal(retained[0].outcome, 'won');
  assert.equal(new Set(retained.map(log => log.id)).size, LOG_LIMIT);
});


test('hole cards are reviewable when a hand ends on folds and survive the log round-trip', () => {
  const game = createSession({ target: 1_000_000, opponents: 5, seed: 456 });
  const log = startJournal(game, 'all-seats', 100);
  apply(game, log, { type: 'fold' });
  assert.equal(canReviewHoleCards(game, log, 0, 1), false);
  while (!game.hand.result) apply(game, log, { type: 'fold' });
  const step = log.hands[0].moves.length;
  assert.equal(game.status, 'playing');
  assert.equal(game.hand.result.showdown, false);
  assert.equal(canReviewHoleCards(game, log, 0, step), true);
  assert.equal(tableView(game).seats.slice(1).every(seat => seat.cards === null), true);
  assert.equal(log.hands[0].holeCards, undefined);
  assert.equal(nextHand(game), true);
  pushHand(log, game);
  assert.equal(canReviewHoleCards(game, log, 1, 0), false);
  finishJournal(log, 'ended', 200);
  assert.equal(canReviewHoleCards(replayHand(log, 0, step - 1), log, 0, step - 1), false);
  assert.equal(canReviewHoleCards(game, log, 1, 0), true);
  const settled = replayHand(log, 0);
  const faceUp = tableView(settled, { revealAll: canReviewHoleCards(settled, log, 0, step) });
  assert.equal(faceUp.seats.filter(seat => seat.folded).length, 5);
  assert.deepEqual(faceUp.seats.map(seat => seat.cards), log.hands[0].holeCards.map(seat => seat.cards));
  assert.deepEqual(log.hands[1].holeCards.map(seat => seat.cards), game.hand.hole);
  const old = structuredClone(log);
  for (const hand of old.hands) delete hand.holeCards;
  assert.deepEqual(importJournal(JSON.stringify(old)).hands, log.hands);
  assert.deepEqual(importJournal(exportJournal(old)).hands, log.hands);
  const tampered = JSON.parse(exportJournal(log));
  tampered.hands[0].holeCards[0].cards.reverse();
  assert.throws(() => importJournal(JSON.stringify(tampered)), /hole cards do not match/);
});

test('finishing a betting street only unlocks review if the whole hand is over', () => {
  const game = deal();
  const log = startJournal(game, 'showdown-review');
  apply(game, log, { type: 'call' });
  apply(game, log, { type: 'check' });
  assert.equal(game.hand.street, 1);
  assert.equal(canReviewHoleCards(game, log, 0, 2), false);
  callDown(game, log);
  assert.equal(game.hand.result.showdown, true);
  assert.equal(canReviewHoleCards(game, log, 0, log.hands[0].moves.length), true);
});

test('a called river hand stays revealed when restoring the unfinished session', () => {
  const game = deal();
  game.hand.hole[0] = [12, 25];
  game.hand.hole[1] = [11, 24];
  game.hand.deck = [8, 15, 46, 14, 31, 16, 0, 13];
  const log = startJournal(game, 'called-river');

  while (game.hand.street < 3) apply(game, log, { type: legalActions(game).toCall ? 'call' : 'check' });
  if (game.hand.actor === 0) apply(game, log, { type: 'check' });
  apply(game, log, { type: 'raise', to: legalActions(game).minTo });
  assert.equal(recordCalledHandReveal(log, game), false);
  apply(game, log, { type: 'call' });
  assert.equal(recordCalledHandReveal(log, game), true);
  assert.equal(recordCalledHandReveal(log, game), false);

  const saved = structuredClone(log);
  const restored = replayHand(saved, 0);
  const view = tableView(restored, { showCalledHand: saved.hands[0].calledHandShown });
  assert.deepEqual(view.seats[1].cards, [11, 24]);
  assert.equal(view.calledHandShown, true);
  assert.equal(view.canShowCalledHand, false);
  assert.ok(nextHand(restored));
  pushHand(saved, restored);
  assert.equal(saved.hands[1].calledHandShown, undefined);
});

test('imported replays preserve the split-pot rule used in the recorded session', () => {
  for (const oldLog of [true, false]) {
    const game = createSession({ target: 1_000_000, opponents: 4, seed: 42 });
    if (oldLog) delete game.mergePotLayers;
    game.button = 4;
    Object.assign(game.hand, {
      board: [8, 9, 10, 11, 12], street: 3,
      hole: [[13, 14], [15, 16], [17, 18], [19, 20], [21, 22], null], deck: [],
      contributions: [3003, 3003, 2002, 1001, 1001, 0], wagers: Array(6).fill(0),
      current: 0, folded: [false, false, true, true, true, false], pending: [0, 1], actor: 0
    });
    const log = startJournal(game, 'split-replay', 100);
    callDown(game, log);
    finishJournal(log, 'ended', 200);
    const restored = replayHand(importJournal(exportJournal(log)), 0);
    assert.deepEqual(restored.hand.result.payouts.slice(0, 2), oldLog ? [5006, 5004] : [5005, 5005]);
  }
});
