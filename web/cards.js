export const RANKS = '23456789TJQKA';
export const SUITS = ['♠', '♥', '♦', '♣'];
export const HANDS = ['High card', 'One pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush', 'Full house', 'Four of a kind', 'Straight flush'];
export const DECK = Array.from({ length: 52 }, (_, card) => card);

export function randomStream(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(items, random) {
  for (let index = items.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    [items[index], items[swap]] = [items[swap], items[index]];
  }
  return items;
}

function straight(mask) {
  for (let high = 12; high >= 4; high--) {
    if (((mask >> (high - 4)) & 31) === 31) return high + 2;
  }
  return (mask & 4111) === 4111 ? 5 : 0;
}

function highest(mask, count) {
  const ranks = [];
  for (let rank = 12; rank >= 0 && ranks.length < count; rank--) {
    if (mask & (1 << rank)) ranks.push(rank + 2);
  }
  return ranks;
}

export function pack(category, ranks) {
  let value = category;
  for (let index = 0; index < 5; index++) value = value * 16 + (ranks[index] || 0);
  return value;
}

export function rankHand(cards) {
  const counts = Array(13).fill(0);
  const suits = [0, 0, 0, 0];
  const suitCounts = [0, 0, 0, 0];
  let mask = 0;
  for (const card of cards) {
    const rank = card % 13;
    const suit = Math.floor(card / 13);
    counts[rank]++;
    mask |= 1 << rank;
    suits[suit] |= 1 << rank;
    suitCounts[suit]++;
  }

  const flush = suitCounts.findIndex(count => count >= 5);
  const flushStraight = flush < 0 ? 0 : straight(suits[flush]);
  if (flushStraight) return pack(8, [flushStraight]);
  const groups = [[], [], [], [], []];
  for (let rank = 12; rank >= 0; rank--) groups[counts[rank]].push(rank + 2);
  const [,, pairs, trips, quads] = groups;
  const without = (...ranks) => ranks.reduce((remaining, rank) => remaining & ~(1 << (rank - 2)), mask);
  if (quads.length) return pack(7, [quads[0], ...highest(without(quads[0]), 1)]);
  if (trips.length && (trips.length > 1 || pairs.length)) return pack(6, [trips[0], Math.max(trips[1] ?? 0, pairs[0] ?? 0)]);
  if (flush >= 0) return pack(5, highest(suits[flush], 5));
  const straightHigh = straight(mask);
  if (straightHigh) return pack(4, [straightHigh]);
  if (trips.length) return pack(3, [trips[0], ...highest(without(trips[0]), 2)]);
  if (pairs.length >= 2) return pack(2, [pairs[0], pairs[1], ...highest(without(pairs[0], pairs[1]), 1)]);
  if (pairs.length) return pack(1, [pairs[0], ...highest(without(pairs[0]), 3)]);
  return pack(0, highest(mask, 5));
}

export function handName(rank) {
  return rank === pack(8, [14]) ? 'Royal flush' : HANDS[rank >>> 20];
}
