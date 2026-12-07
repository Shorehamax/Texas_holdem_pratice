import test from 'node:test';
import assert from 'node:assert/strict';
import { RANKS, rankHand, handName } from '../web/cards.js';
import { HAND_GUIDE, normalizeSettings, chipBreakdown, playerCombination, tableMoney, winningCombinations } from '../web/presentation.js';

const parse = cards => cards.split(' ').map(card => 'shdc'.indexOf(card[1]) * 13 + RANKS.indexOf(card[0]));

test('every ranking example has the advertised combination', () => {
  assert.equal(HAND_GUIDE.length, 10);
  for (const item of HAND_GUIDE) assert.equal(handName(rankHand(item.cards)), item.name);
});

test('live hand tracks both hole and community cards, with kickers separate', () => {
  const hole = parse('As 3d');
  const preflop = playerCombination(hole, []);
  assert.equal(preflop.name, 'High card');
  assert.deepEqual(preflop.made, hole.slice(0, 1));
  assert.equal(playerCombination(parse('As Ah'), []).name, 'Pocket pair');
  const flop = parse('Ah 7s 4c');
  const turn = [...flop, ...parse('Kd')];
  const river = [...turn, ...parse('7d')];
  const made = [flop, turn, river].map(board => playerCombination(hole, board));
  assert.deepEqual(made.map(result => result.combinations.length), [1, 6, 21]);
  assert.equal(made[2].name, 'Two pair');
  assert.deepEqual(made[2].made, parse('As Ah 7s 7d'));
  assert.equal(made[2].cards.length, 5);
  assert.ok(made[2].cards.includes(parse('Kd')[0]));
  assert.equal(new Set(made[2].combinations.map(result => result.cards.join(','))).size, 21);
});

test('playing the board highlights no hole cards and preserves the wheel', () => {
  const hole = parse('As 8c');
  const board = parse('Ah 2c 3s 4c 5d');
  const result = playerCombination(hole, board);
  assert.equal(result.boardPlays, true);
  assert.equal(result.name, 'Straight');
  assert.deepEqual(result.made, board);
});

test('chips preserve every cent in available stacks, wagers and pot', () => {
  const amounts = [0, 1, 53, 62_889, 125_010, 10_000_000_001, Number.MAX_SAFE_INTEGER];
  for (let amount = 0; amount <= 5000; amount += 3) amounts.push(amount);
  for (const amount of amounts) {
    assert.equal(chipBreakdown(amount).reduce((total, pile) => total + pile.value * pile.count, 0), amount);
  }
  assert.deepEqual(tableMoney({ contributions: [101, 237, 107], wagers: [1, 137, 7] }),
    { total: 445, wagers: [1, 137, 7], collected: 300, awarded: false });
  assert.deepEqual(tableMoney({ contributions: [101, 237, 107], wagers: [2, 137, 7], result: {} }),
    { total: 445, wagers: [0, 0, 0], collected: 0, awarded: true });
});

test('saved audio and visual preferences are independently normalized', () => {
  assert.deepEqual(normalizeSettings({ music: false, sound: true, chips: false, highlight: 'false' }),
    { music: false, sound: true, chips: false, highlight: true });
});

test('showdown highlights use revealed non-player winners, including side pots', () => {
  const view = {
    board: parse('As 8d 4s Qh 2c'),
    seats: [
      { cards: parse('Kh Jc') }, { cards: parse('Ah Ad') }, { cards: parse('Qs Qd') },
      { cards: parse('7h 7d') }, { cards: null }
    ],
    result: { showdown: true, revealed: [0, 1, 2, 3], payouts: [0, 600, 150, 0, 0] }
  };
  const winners = winningCombinations(view);
  assert.deepEqual([...winners.keys()], [1, 2]);
  assert.deepEqual(winners.get(1).made, parse('Ah Ad As'));
  assert.deepEqual(winners.get(2).made, parse('Qs Qd Qh'));
  assert.equal(winningCombinations({ ...view, result: { ...view.result, showdown: false } }).size, 0);
});
