import { DECK, randomStream, rankHand } from './cards.js';
import { actionKey, MAX_SEATS } from './engine.js';
import { betSizes, sizingContext } from './sizing.js';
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

// Exact tie-adjusted showdown equity versus a uniformly dealt, legal hand.
// This is a river bucket feature. The resolver still values actions against
// ranges weighted by public betting history and applies side-pot rules.
export function riverStrengths(board) {
  const available = DECK.filter(card => !board.includes(card));
  const entries = [];
  for (const [index, first] of available.entries()) {
    for (const second of available.slice(index + 1)) {
      entries.push({ first, second, rank: rankHand([...board, first, second]) });
    }
  }
  entries.sort((a, b) => a.rank - b.rank);
  const lower = new Uint16Array(52);
  const equal = new Uint16Array(52);
  const equity = new Float64Array(52 * 52);
  const opponents = (available.length - 2) * (available.length - 3) / 2;
  for (let begin = 0; begin < entries.length;) {
    let end = begin;
    while (end < entries.length && entries[end].rank === entries[begin].rank) {
      equal[entries[end].first]++;
      equal[entries[end].second]++;
      end++;
    }
    for (let index = begin; index < end; index++) {
      const { first, second } = entries[index];
      const wins = begin - lower[first] - lower[second];
      const ties = end - begin - equal[first] - equal[second] + 1;
      const result = (wins + ties / 2) / opponents;
      equity[first * 52 + second] = result;
      equity[second * 52 + first] = result;
    }
    for (let index = begin; index < end; index++) {
      const { first, second } = entries[index];
      lower[first]++;
      lower[second]++;
      equal[first] = 0;
      equal[second] = 0;
    }
    begin = end;
  }
  return ([first, second]) => equity[first * 52 + second];
}

function publicSeed(info) {
  let hash = 2166136261;
  const integers = [info.handNumber, info.seat, ...info.board, ...info.stacks, ...info.contributions];
  for (const record of info.history) integers.push(record.seat, record.street, record.to, record.paid, record.type.charCodeAt(0));
  for (const value of integers) hash = Math.imul(hash ^ value, 16777619);
  return hash >>> 0;
}

function likelihood(strength, move, positions, seats, bb, raises, cards) {
  if (move.type === 'raise') {
    const price = Math.min(3, (move.paid - move.faced) / Math.max(1, move.pot + move.faced));
    const preflopPressure = Math.log2(Math.max(1, move.faced / bb));
    const shortJam = move.street === 0 && raises < 2 && move.paid === move.stack && move.stack <= 20 * bb;
    if (shortJam) {
      const cutoff = Math.min(.90, .60 + .052 * raises + .009 * positions.facing + .004 * move.stack / bb);
      return .012 + .93 * sigmoid((strength - cutoff) * 16);
    }
    if (move.street === 0 && raises >= 2 && move.to >= 16 * bb && move.paid >= 8 * bb) {
      const high = Math.max(cards[0] % 13, cards[1] % 13);
      const low = Math.min(cards[0] % 13, cards[1] % 13);
      const suited = Math.floor(cards[0] / 13) === Math.floor(cards[1] / 13);
      const aceKing = high === 12 && low === 11;
      const blockerBluff = suited && high === 12 && low >= 2 && low <= 3;
      const valueStrength = aceKing ? (suited ? .95 : .926) : strength;
      const cutoff = Math.min(.98, .855 + (raises - 2) * .034 + .00065 * move.to / bb + .006 * positions.facing);
      const bluff = blockerBluff ? .045 / (raises - 1) : .0025;
      return bluff + (.96 - bluff) * sigmoid((valueStrength - cutoff) * 35);
    }
    const cutoff = move.street === 0
      ? Math.min(.94, .49 + .024 * positions.fromButton + .03 * price + .072 * preflopPressure)
      : .54 + .10 * price + .025 * Math.max(0, seats - 2);
    const value = sigmoid((strength - cutoff) * 12);
    const bluff = move.street === 0 ? .05 / (1 + preflopPressure + price) : .16 / (1 + .65 * Math.max(0, seats - 2) + .65 * price);
    return bluff + (.93 - bluff) * value;
  }
  if (move.type === 'call') {
    const odds = move.paid / Math.max(1, move.pot + move.paid);
    return .035 + .90 * sigmoid((strength - .27 - odds * .53) * 11) * (1 - .41 * sigmoid((strength - .83) * 17));
  }
  return .94 - .44 * sigmoid((strength - .68) * 10);
}

function preflopPositions(info) {
  const distance = seat => (seat - info.button + MAX_SEATS) % MAX_SEATS;
  const ring = [...info.seats].sort((a, b) => distance(a) - distance(b));
  const bettingOrder = ring.length === 2 ? ring : [...ring.slice(3), ...ring.slice(0, 3)];
  return Object.fromEntries(ring.map((seat, index) => [seat, {
    fromButton: ring.length - index - 1,
    facing: bettingOrder.length - bettingOrder.indexOf(seat) - 1
  }]));
}

function weightedRange(info, timeline, position, excluded, riverStrength) {
  const boardAt = [[], info.board.slice(0, 3), info.board.slice(0, 4), info.board];
  const entries = [];
  let cumulative = 0;
  for (const cards of COMBOS) {
    if (excluded.has(cards[0]) || excluded.has(cards[1])) continue;
    let weight = 1;
    const strengths = [];
    for (const { move, raises } of timeline) {
      strengths[move.street] ??= move.street === 3 && riverStrength
        ? riverStrength(cards) : boardStrength(cards, boardAt[move.street]);
      weight *= likelihood(strengths[move.street], move, position, info.seats.length, info.bb, raises, cards);
    }
    cumulative += weight;
    entries.push({ cards, cumulative });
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
  // Conditioning on blockers still needs the original range weights.
  let eligibleWeight = 0;
  let previous = 0;
  let selected;
  for (const entry of entries) {
    const weight = entry.cumulative - previous;
    previous = entry.cumulative;
    if (!weight || entry.cards.some(card => used.has(card))) continue;
    eligibleWeight += weight;
    if (random() * eligibleWeight < weight) selected = entry;
  }
  return selected;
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

function makeWorlds(info, random, seats, ranges, count, pinActor, riverStrength) {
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
      const estimate = street === 3 && riverStrength ? riverStrength : hand => boardStrength(hand, streets[street]);
      strength[street] = hands.map(hand => hand ? estimate(hand) : 0);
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
  const sizes = betSizes(sizingContext(info), true);
  if (extra?.type === 'raise' && extra.to >= legal.minTo && extra.to <= legal.maxTo && !sizes.includes(extra.to)) sizes.push(extra.to);
  for (const to of sizes.sort((a, b) => a - b)) choices.push({ type: 'raise', to });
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
  const riverStrength = info.street === 3 ? riverStrengths(info.board) : null;
  const positions = preflopPositions(info);
  const timelines = info.stacks.map(() => []);
  let raises = 0;
  for (const move of info.history) {
    timelines[move.seat].push({ move, raises });
    if (move.street === 0 && move.type === 'raise') raises++;
  }
  const ranges = Object.fromEntries(seats.map(seat =>
    [seat, weightedRange(info, timelines[seat], positions[seat], publicCards, riverStrength)]));
  const random = randomStream(seed);
  const training = makeWorlds(info, random, seats, ranges, TRAINING_DEALS, false, riverStrength);
  const multiwayTurn = info.street === 2 && seats.length > 2;
  const samples = multiwayTurn ? 576 : EVALUATION_DEALS;
  const evaluation = makeWorlds(info, randomStream(seed ^ 0x128ff29), seats, ranges, samples, true, riverStrength);
  const validation = settings.audit
    ? makeWorlds(info, randomStream(seed ^ 0x33190af), seats, ranges, EVALUATION_DEALS, true, riverStrength)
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

export function reviewDecision(action, analysis) {
  const chosen = analysis.rows.find(row => actionKey(row.action) === actionKey(action));
  const best = analysis.rows[0];
  if (!chosen) throw new Error('The strategy must evaluate the selected action.');
  return { chosen: action, loss: Math.max(0, best.ev - chosen.ev) };
}
