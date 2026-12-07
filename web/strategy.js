import { DECK, randomStream, rankHand } from './cards.js';
import { actionKey, awardPots, potSize, returnUncalled } from './engine.js';
import { solveRiver } from './river.js';

const COMBOS = DECK.flatMap((first, index) => DECK.slice(index + 1).map(second => [first, second]));
const SAMPLES = 576;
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
  const integers = [info.handNumber, info.seat, ...info.hole, ...info.board, ...info.stacks, ...info.contributions];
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

function makeWorlds(info, random, ranges, known) {
  const worlds = [];
  for (let sample = 0; sample < SAMPLES; sample++) {
    const used = new Set(known);
    const hands = Object.fromEntries([[info.seat, info.hole]]);
    const strengths = {};
    const decisions = {};
    for (let index = 0; index < info.rivals.length; index++) {
      const seat = info.rivals[(index + sample) % info.rivals.length];
      const entry = sampleRange(ranges[seat], used, random);
      hands[seat] = entry.cards;
      strengths[seat] = entry.strength;
      decisions[seat] = random();
      entry.cards.forEach(card => used.add(card));
    }
    const board = [...info.board];
    while (board.length < 5) {
      const card = Math.floor(random() * 52);
      if (used.has(card)) continue;
      used.add(card);
      board.push(card);
    }
    worlds.push({ hands, board, strengths, decisions });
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
    const usesRiverSolver = info.street === 3 && info.rivals.length === 1;
    // The one-step model undervalues bets that can earn more on later streets.
    // Leave deep shoves to the heads-up river tree rather than offer them at every node.
    if (usesRiverSolver || effectiveMax - legal.current <= 1.5 * potAfterCall) raiseSizes.push(effectiveMax);
  }
  const sizes = [legal.minTo, ...raiseSizes];
  for (let index = 0; index < sizes.length; index++) {
    sizes[index] = clamp(sizes[index], legal.minTo, Math.max(legal.minTo, effectiveMax));
  }
  if (extra?.type === 'raise' && extra.to >= legal.minTo && extra.to <= legal.maxTo) sizes.push(extra.to);
  for (const to of [...new Set(sizes)].sort((a, b) => a - b)) choices.push({ type: 'raise', to });
  return choices;
}

function preflopContinuationCost(info, action) {
  if (info.street !== 0 || action.type !== 'raise') return 0;
  const raises = info.history.filter(move => move.type === 'raise').length;
  const quality = preflop(info.hole);
  const price = (action.to - info.legal.wager) / info.bb;
  const floor = raises ? .62 + .064 * Math.min(raises, 4) : .49 + .018 * (info.rivals.length - 1);
  const marginal = Math.max(0, floor - quality) * price * 2.75;
  const oversized = Math.max(0, price - 14) * Math.max(0, .82 - quality) * .85;
  return (marginal + oversized) * info.bb;
}

function projectedPayout(info, world, ranks, action) {
  if (action.type === 'fold') return 0;
  const { legal, seat } = info;
  const cost = action.type === 'raise' ? action.to - legal.wager : action.type === 'call' ? legal.toCall : 0;
  const contributions = [...info.contributions];
  contributions[seat] += cost;
  const to = action.type === 'raise' ? action.to : legal.current;
  const remaining = [seat];
  let runningPot = potSize(contributions);
  for (const rival of info.rivals) {
    const amount = Math.min(info.stacks[rival], Math.max(0, to - info.wagers[rival]));
    if (amount) {
      const odds = amount / (runningPot + amount);
      const leverage = Math.min(4, amount / Math.max(info.bb, runningPot - cost));
      const threshold = (info.street === 0 ? .30 : .29) + odds * .67 +
        .07 * Math.log1p(leverage) + .033 * (info.rivals.length - 1) +
        (info.street === 0 ? .13 * Math.min(1, amount / (info.bb * 55)) : 0);
      const continueChance = sigmoid((world.strengths[rival] - threshold) * 15);
      if (world.decisions[rival] > continueChance) continue;
      contributions[rival] += amount;
      runningPot += amount;
    }
    remaining.push(rival);
  }
  const uncalled = returnUncalled(contributions);
  let refund = 0;
  if (uncalled) {
    contributions[uncalled.seat] -= uncalled.amount;
    if (uncalled.seat === seat) refund = uncalled.amount;
  }
  const payout = awardPots(contributions, remaining, ranks, info.button).payouts[seat] + refund;
  return payout - cost;
}

async function worldRanks(info, worlds, nativeRank) {
  const seats = [info.seat, ...info.rivals];
  const cards = worlds.flatMap(world => seats.map(seat => [...world.hands[seat], ...world.board]));
  let native = null;
  try {
    native = await nativeRank?.(cards);
  } catch {
    native = null;
  }
  const allRanks = native?.ranks?.length === cards.length ? native.ranks : cards.map(rankHand);
  const rows = worlds.map((_, index) => {
    const row = Array(6).fill(0);
    seats.forEach((seat, offset) => { row[seat] = allRanks[index * seats.length + offset]; });
    return row;
  });
  return { rows, backend: native?.ranks?.length === cards.length ? native.backend : 'CPU' };
}

function chooseMixed(rows, bb, random) {
  const [best] = rows;
  const near = rows.filter(row => best.ev - row.ev <= .17 * bb);
  if (near.length === 1) return best.action;
  const weights = near.map(row => Math.exp((row.ev - best.ev) / (.075 * bb)));
  let draw = random() * weights.reduce((sum, weight) => sum + weight, 0);
  for (let index = 0; index < near.length; index++) {
    draw -= weights[index];
    if (draw <= 0) return near[index].action;
  }
  return best.action;
}

export async function analyze(info, extra = null, nativeRank) {
  const random = randomStream(publicSeed(info));
  const known = new Set([...info.hole, ...info.board]);
  const ranges = Object.fromEntries(info.rivals.map(seat => [seat, weightedRange(info, seat, known)]));
  const worlds = makeWorlds(info, random, ranges, known);
  const { rows: ranks, backend } = await worldRanks(info, worlds, nativeRank);
  const options = candidates(info, extra);
  const simulated = options.map(action => ({
    action,
    ev: worlds.reduce((sum, world, index) => sum + projectedPayout(info, world, ranks[index], action), 0) / worlds.length - preflopContinuationCost(info, action)
  }));
  const river = solveRiver(info, options, weightedRange, ranks, random);
  const rows = (river?.rows ?? simulated).sort((a, b) => b.ev - a.ev);
  let equity = 0;
  for (const row of ranks) {
    const ourRank = row[info.seat];
    const best = Math.max(...info.rivals.map(seat => row[seat]));
    if (ourRank > best) equity++;
    if (ourRank === best) equity += 1 / (1 + info.rivals.filter(seat => row[seat] === best).length);
  }
  const strategy = river?.mixed ?? chooseMixed(rows, info.bb, random);
  return {
    rows, best: rows[0].action, mix: strategy, equity: equity / ranks.length, backend,
    model: river ? 'Heads-up river CFR' : 'Range equity · 576 samples'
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
