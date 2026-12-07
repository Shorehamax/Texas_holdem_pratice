import { HANDS, handName, rankHand } from './cards.js';
import { HERO, potSize } from './engine.js';

export const DEFAULT_SETTINGS = Object.freeze({ music: true, sound: true, chips: true, highlight: true });

export function normalizeSettings(value) {
  return Object.fromEntries(Object.entries(DEFAULT_SETTINGS).map(([key, fallback]) =>
    [key, typeof value?.[key] === 'boolean' ? value[key] : fallback]));
}

// Amounts are integer cents, including the fractional blinds of some runs.
const CHIP_VALUES = [
  100_000_000, 25_000_000, 5_000_000, 1_000_000, 250_000, 50_000, 10_000,
  2_500, 500, 100, 25, 5, 1
];

export function chipBreakdown(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError('Chip amounts must be non-negative whole cents.');
  const piles = [];
  for (const [index, value] of CHIP_VALUES.entries()) {
    const count = Math.floor(cents / value);
    if (count) piles.push({ value, count, color: (CHIP_VALUES.length - index - 1) % 6 });
    cents %= value;
  }
  return piles;
}

export function tableMoney(hand) {
  const total = potSize(hand.contributions);
  const wagers = hand.result ? hand.wagers.map(() => 0) : [...hand.wagers];
  return {
    total: total - (hand.result?.rake ?? 0),
    wagers,
    collected: hand.result ? 0 : total - potSize(wagers),
    awarded: Boolean(hand.result)
  };
}

const exampleRank = (rank, suit) => suit * 13 + '23456789TJQKA'.indexOf(rank);
const sample = text => text.split(' ').map(card => exampleRank(card[0], 'shdc'.indexOf(card[1])));

export const HAND_GUIDE = [
  ['Royal flush', 'Ten through ace of the same suit.', 'As Ks Qs Js Ts'],
  ['Straight flush', 'Five consecutive cards of the same suit.', '9h 8h 7h 6h 5h'],
  ['Four of a kind', 'Four cards of the same rank.', 'Qs Qh Qd Qc 7s'],
  ['Full house', 'Three of one rank and two of another.', 'Ks Kh Kd 8c 8s'],
  ['Flush', 'Five cards of the same suit.', 'Ad Jd 8d 5d 2d'],
  ['Straight', 'Five consecutive ranks in any suits.', '9s 8h 7d 6c 5s'],
  ['Three of a kind', 'Three cards of the same rank.', '7s 7h 7d Kc 2s'],
  ['Two pair', 'Two cards of one rank and two of another.', 'Js Jh 4d 4c As'],
  ['One pair', 'Two cards of the same rank.', 'As Ah Kd 9c 5s'],
  ['High card', 'Compare the highest card, then the next highest.', 'As Jh 8d 5c 2s']
].map(([name, description, cards]) => ({ name, description, cards: sample(cards) }));

function fiveCardCombinations(cards, holeCount) {
  const results = [];
  function choose(start, chosen) {
    if (chosen.length === 5) {
      const value = rankHand(chosen);
      results.push({ cards: chosen, value, name: handName(value),
        holeCount: chosen.filter(card => cards.indexOf(card) < holeCount).length });
      return;
    }
    const needed = 5 - chosen.length;
    for (let index = start; index <= cards.length - needed; index++) {
      choose(index + 1, [...chosen, cards[index]]);
    }
  }
  choose(0, []);
  // When the board itself ties for best, show that it plays without a hole card.
  return results.sort((a, b) => b.value - a.value || a.holeCount - b.holeCount);
}

export function playerCombination(hole, board) {
  if (hole.length !== 2) return null;
  const available = [...hole, ...board];
  const ranks = available.map(card => card % 13);
  if (available.length < 5) {
    const pair = ranks[0] === ranks[1];
    const sorted = [...hole].sort((a, b) => b % 13 - a % 13);
    return { name: pair ? 'Pocket pair' : HANDS[0], cards: sorted, made: pair ? sorted : sorted.slice(0, 1),
      combinations: [], boardPlays: false };
  }
  const combinations = fiveCardCombinations(available, hole.length);
  const best = combinations[0];
  const category = best.value >>> 20;
  const first = ((best.value >>> 16) & 15) - 2;
  const second = ((best.value >>> 12) & 15) - 2;
  const made = [0, 1, 2, 3, 7].includes(category) ? best.cards.filter(card =>
    card % 13 === first || (category === 2 && card % 13 === second)) : best.cards;
  return { ...best, made, combinations, boardPlays: best.holeCount === 0 };
}

export function winningCombinations(view) {
  const hands = new Map();
  if (!view?.result?.showdown) return hands;
  for (const seat of view.result.revealed) {
    if (seat === HERO || !view.result.payouts[seat] || !view.seats[seat]?.cards) continue;
    hands.set(seat, playerCombination(view.seats[seat].cards, view.board));
  }
  return hands;
}
