import { DECK, randomStream, rankHand } from './cards.js';
import { actionKey, potSize } from './engine.js';
import { resolvePoker } from './resolve.js';

const COMBOS = DECK.flatMap((first, index) => DECK.slice(index + 1).map(second => [first, second]));
const TRAINING_DEALS = 768;
const EVALUATION_DEALS = 384;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const sigmoid = value => 1 / (1 + Math.exp(-value));

function preflop(cards) {
  const [first, second] = cards;
  const high = Math.max(first % 13, second % 13);
  const low = Math.min(first % 13, second % 13);
  const suited = Math.floor(first / 13) === Math.floor(second / 13);
  const gap = high - low;
  if (gap === 0) return .58 + high * .034;
  const connected = gap === 1 || (high === 12 && low <= 3);
  return clamp(.11 + high * .032 + low * .024 + Number(suited) * .082 +
    Number(connected) * .052 - Math.max(0, gap - 3) * .009, .07, .89);
}

function boardStrength(hole, board) {
  if (!board.length) return preflop(hole);
  const ranks = [...hole, ...board];
  const score = rankHand(ranks);
  const category = score >>> 20;
  const lead = (score >>> 16) & 15;
  const second = (score >>> 12) & 15;
  let strength = [.12, .40, .60, .74, .81, .86, .92, .98, .995][category] + (lead - 8) * .007;
  if (category === 1) {
    const highBoard = Math.max(...board.map(card => card % 13 + 2));
    const pocket = hole[0] % 13 === hole[1] % 13;
    if (lead >= highBoard) strength += .12 + (second - 8) * .008;
    if (!pocket && !hole.some(card => card % 13 + 2 === lead)) strength -= .14;
  }
  if (category >= 2 && board.length === 5 && rankHand(board) === score) strength = .30;
  if (board.length < 5 && category < 4) {
    const suits = [0, 0, 0, 0];
    let bits = 0;
    for (const card of ranks) {
      suits[Math.floor(card / 13)]++;
      bits |= 1 << (card % 13 + 1);
    }
    if (bits & 8192) bits |= 1;
    const flushDraw = suits.includes(4);
    let straightDraws = 0;
    for (let start = 0; start <= 9; start++) {
      const band = (bits >> start) & 31;
      if ([15, 23, 27, 29, 30].includes(band)) straightDraws++;
    }
    if (flushDraw) strength += .16;
    if (straightDraws) strength += straightDraws > 1 ? .13 : .075;
  }
  return clamp(strength, .03, .998);
}

function publicSeed(info) {
  let hash = 2166136261;
  const integers = [info.handNumber, info.seat, ...info.board, ...info.stacks, ...info.contributions];
  for (const record of info.history) integers.push(record.seat, record.street, record.to, record.paid, record.type.charCodeAt(0));
  for (const value of integers) hash = Math.imul(hash ^ value, 16777619);
  return hash >>> 0;
}

function likelihood(strength, move, position, seats, bb) {
  if (move.type === 'raise') {
    const price = Math.min(2, move.paid / Math.max(1, move.pot));
    const preflopPressure = Math.log2(Math.max(1, move.faced / bb));
    const cutoff = move.street === 0
      ? Math.min(.94, .49 + .024 * position + .03 * price + .072 * preflopPressure)
      : .56 + .07 * price;
    const value = sigmoid((strength - cutoff) * 12);
    const bluff = move.street === 0 ? .045 / (1 + preflopPressure) : .13 / Math.max(1, seats - 2);
    return bluff + (.93 - bluff) * value;
  }
  if (move.type === 'call') {
    const odds = move.paid / Math.max(1, move.pot + move.paid);
    return .035 + .90 * sigmoid((strength - .27 - odds * .53) * 11) * (1 - .41 * sigmoid((strength - .83) * 17));
  }
  return .94 - .44 * sigmoid((strength - .68) * 10);
}

function weightedRange(info, seat, excluded) {
  const timeline = info.history.filter(move => move.seat === seat);
  const position = info.seats.filter(other => (other - info.button + 6) % 6 > (seat - info.button + 6) % 6).length;
  const boardAt = [[], info.board.slice(0, 3), info.board.slice(0, 4), info.board];
  const entries = [];
  let cumulative = 0;
  for (const cards of COMBOS) {
    if (excluded.has(cards[0]) || excluded.has(cards[1])) continue;
    let weight = 1;
    const strengths = [];
    for (const move of timeline) {
      strengths[move.street] ??= boardStrength(cards, boardAt[move.street]);
      weight *= likelihood(strengths[move.street], move, position, info.seats.length, info.bb);
    }
    cumulative += weight;
    entries.push({ cards, strength: strengths[info.street] ?? boardStrength(cards, info.board), cumulative });
  }
  return entries;
}

function sampleRange(entries, used, random) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const target = random() * entries.at(-1).cumulative;
    let low = 0;
    let high = entries.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (entries[mid].cumulative < target) low = mid + 1;
      else high = mid;
    }
    const entry = entries[low];
    if (!entry.cards.some(card => used.has(card))) return entry;
  }
  const remaining = entries.filter(entry => !entry.cards.some(card => used.has(card)));
  return remaining[Math.floor(random() * remaining.length)];
}

function boardTexture(board) {
  const ranks = board.map(card => card % 13);
  const sorted = [...new Set(ranks)].sort((a, b) => a - b);
  const paired = sorted.length < ranks.length;
  const suits = [0, 0, 0, 0];
  for (const card of board) suits[Math.floor(card / 13)]++;
  const connected = sorted.some((rank, index) => index >= 2 && rank - sorted[index - 2] <= 4);
  return Number(paired) + 2 * Number(Math.max(...suits) >= 3) + 4 * Number(connected);
}

function makeWorlds(info, random, seats, ranges, count, pinActor) {
  const worlds = [];
  const known = new Set(pinActor ? [...info.board, ...info.hole] : info.board);
  const toSample = pinActor ? info.rivals : seats;
  for (let sample = 0; sample < count; sample++) {
    const used = new Set(known);
    const hands = Array(6).fill(null);
    if (pinActor) hands[info.seat] = info.hole;
    for (let index = 0; index < toSample.length; index++) {
      const seat = toSample[(index + sample) % toSample.length];
      const entry = sampleRange(ranges[seat], used, random);
      hands[seat] = entry.cards;
      entry.cards.forEach(card => used.add(card));
    }
    const board = [...info.board];
    while (board.length < 5) {
      const card = Math.floor(random() * 52);
      if (used.has(card)) continue;
      used.add(card);
      board.push(card);
    }
    const streets = [[], board.slice(0, 3), board.slice(0, 4), board];
    const strength = Array(4);
    const texture = Array(4);
    for (let street = info.street; street <= Math.min(3, info.street + 1); street++) {
      strength[street] = hands.map(hand => hand ? boardStrength(hand, streets[street]) : 0);
      texture[street] = boardTexture(streets[street]);
    }
    worlds.push({ hands, board, strength, texture, ranks: Array(6).fill(0) });
  }
  return worlds;
}

export function candidates(info, extra) {
  const { legal } = info;
  const choices = legal.toCall ? [{ type: 'fold' }, { type: 'call' }] : [{ type: 'check' }];
  if (!legal.canRaise) return choices;
  const potAfterCall = potSize(info.contributions) + legal.toCall;
  const caps = info.rivals.map(seat => info.stacks[seat] + info.wagers[seat]);
  const effectiveMax = Math.min(legal.maxTo, Math.max(...caps));
  let raiseSizes;
  if (info.street === 0) {
    const raises = info.history.filter(move => move.type === 'raise').length;
    if (!raises) {
      raiseSizes = [2.25, 2.75, 3.25].map(size => Math.round(info.bb * size));
    } else {
      const multipliers = raises === 1 ? [2.7, 3.25, 4] : [2.05, 2.3, 2.55];
      raiseSizes = multipliers.map(size => Math.round(legal.current * size));
    }
    if (effectiveMax <= 16 * info.bb || (raises > 0 && effectiveMax <= legal.current * 3) || raises >= 3) {
      raiseSizes.push(effectiveMax);
    }
  } else {
    raiseSizes = [.33, .65, 1, 1.5].map(fraction => legal.current + Math.round(potAfterCall * fraction));
    const headsUpRiver = info.street === 3 && info.rivals.length === 1;
    // Limit deep overbets in this abstraction except on the final heads-up street.
    if (headsUpRiver || effectiveMax - legal.current <= 1.5 * potAfterCall) raiseSizes.push(effectiveMax);
  }
  const sizes = [legal.minTo, ...raiseSizes];
  for (let index = 0; index < sizes.length; index++) {
    sizes[index] = clamp(sizes[index], legal.minTo, Math.max(legal.minTo, effectiveMax));
  }
  if (extra?.type === 'raise' && extra.to >= legal.minTo && extra.to <= legal.maxTo) sizes.push(extra.to);
  for (const to of [...new Set(sizes)].sort((a, b) => a - b)) choices.push({ type: 'raise', to });
  return choices;
}

async function rankWorlds(seats, worlds, nativeRank) {
  const cards = worlds.flatMap(world => seats.map(seat => [...world.hands[seat], ...world.board]));
  let backend = 'CPU';
  const allRanks = [];
  for (let offset = 0; offset < cards.length; offset += 8192) {
    const batch = cards.slice(offset, offset + 8192);
    let native;
    try { native = await nativeRank?.(batch); } catch { /* Browser ranking is always available. */ }
    if (native?.ranks?.length === batch.length) {
      backend = native.backend;
      allRanks.push(...native.ranks);
    } else {
      allRanks.push(...batch.map(rankHand));
    }
  }
  for (const [index, world] of worlds.entries()) {
    seats.forEach((seat, offset) => { world.ranks[seat] = allRanks[index * seats.length + offset]; });
  }
  return backend;
}

export async function analyze(info, extra = null, nativeRank, settings = {}) {
  const seed = publicSeed(info);
  const seats = [info.seat, ...info.rivals];
  const publicCards = new Set(info.board);
  const ranges = Object.fromEntries(seats.map(seat => [seat, weightedRange(info, seat, publicCards)]));
  const random = randomStream(seed);
  const training = makeWorlds(info, random, seats, ranges, TRAINING_DEALS, false);
  const evaluation = makeWorlds(info, randomStream(seed ^ 0x128ff29), seats, ranges, EVALUATION_DEALS, true);
  const validation = settings.audit
    ? makeWorlds(info, randomStream(seed ^ 0x33190af), seats, ranges, EVALUATION_DEALS, true)
    : [];
  const backend = await rankWorlds(seats, [...training, ...evaluation, ...validation], nativeRank);
  const options = candidates(info, extra);
  const iterations = settings.iterations ?? (seats.length === 2 ? 5200 : 6400);
  const result = resolvePoker(info, options, training, evaluation, validation, random, iterations);
  const rows = result.rows.sort((a, b) => b.ev - a.ev);
  let equity = 0;
  for (const { ranks } of evaluation) {
    const ourRank = ranks[info.seat];
    const best = Math.max(...info.rivals.map(seat => ranks[seat]));
    if (ourRank > best) equity++;
    if (ourRank === best) equity += 1 / (1 + info.rivals.filter(seat => ranks[seat] === best).length);
  }
  return {
    rows, best: rows[0].action, mix: result.mixed, equity: equity / evaluation.length, backend,
    model: seats.length === 2 ? 'Heads-up MCCFR' : seats.length + '-way MCCFR',
    ...(result.audit ? { audit: result.audit } : {})
  };
}

export function grade(info, action, analysis) {
  const chosen = analysis.rows.find(row => actionKey(row.action) === actionKey(action));
  const best = analysis.rows[0];
  if (!chosen) throw new Error('The strategy must evaluate the selected action.');
  const loss = Math.max(0, best.ev - chosen.ev);
  const margin = analysis.model.startsWith('Heads-up') ? .24 : .36;
  return { chosen: action, applied: loss > margin * info.bb ? best.action : action, loss, corrected: loss > margin * info.bb };
}
