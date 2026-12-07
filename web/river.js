import { rankHand } from './cards.js';
import { awardPots, potSize, returnUncalled } from './engine.js';

const BUCKETS = 16;
const ITERATIONS = 3600;

function bucketRange(entries, board) {
  let weight = 0;
  const ranked = entries.map(({ cards, cumulative }) => {
    const item = { cards, weight: cumulative - weight, score: rankHand([...cards, ...board]) };
    weight = cumulative;
    return item;
  });
  ranked.sort((a, b) => a.score - b.score);
  const buckets = new Map();
  let cumulative = 0;
  for (let index = 0; index < ranked.length;) {
    const start = index;
    let group = 0;
    do {
      group += ranked[index].weight;
      index++;
    } while (ranked[index]?.score === ranked[start].score);
    const bucket = Math.min(BUCKETS - 1, Math.floor(BUCKETS * (cumulative + group / 2) / weight));
    buckets.set(ranked[start].score, bucket);
    for (let entry = start; entry < index; entry++) {
      cumulative += ranked[entry].weight;
      ranked[entry].cumulative = cumulative;
      ranked[entry].bucket = bucket;
    }
  }
  return { entries: ranked, buckets, cumulative };
}

function sample(range, random) {
  const target = random() * range.cumulative;
  let low = 0;
  let high = range.entries.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (range.entries[mid].cumulative < target) low = mid + 1;
    else high = mid;
  }
  return range.entries[low];
}

function makeTree(info, own, other, rootChoices) {
  const seats = [own, other];
  const startingPot = potSize(info.contributions);
  const startingWagers = [info.wagers[own], info.wagers[other]];
  const max = [info.stacks[own] + startingWagers[0], info.stacks[other] + startingWagers[1]];

  function terminal(wagers, folded = null) {
    const cost = wagers[0] - startingWagers[0];
    const contributions = [...info.contributions];
    seats.forEach((seat, index) => { contributions[seat] += wagers[index] - startingWagers[index]; });
    const uncalled = returnUncalled(contributions);
    if (uncalled) contributions[uncalled.seat] -= uncalled.amount;
    const eligible = folded === null ? seats : seats.filter((_, index) => index !== folded);
    const payoffs = [];
    for (const outcome of [-1, 0, 1]) {
      const strengths = Array(6).fill(0);
      strengths[own] = outcome + 1;
      strengths[other] = 1;
      payoffs.push((awardPots(contributions, eligible, strengths, info.button).payouts[own] +
        (uncalled?.seat === own ? uncalled.amount : 0) - cost) / info.bb);
    }
    return { payoffs };
  }

  function branch(player, wagers, increment, aggression, checked, prescribed = null) {
    const rival = 1 - player;
    const largest = wagers[rival];
    const owing = Math.max(0, largest - wagers[player]);
    const amount = Math.min(owing, max[player] - wagers[player]);
    const actions = prescribed ?? (owing ? [{ type: 'fold' }, { type: 'call' }] : [{ type: 'check' }]);
    if (!prescribed && aggression < 2 && max[player] > largest && max[rival] > largest) {
      const ceiling = Math.min(max[player], max[rival]);
      const minimum = Math.min(ceiling, largest + increment);
      const pot = startingPot + wagers[0] + wagers[1] - startingWagers[0] - startingWagers[1] + amount;
      const sizes = [minimum, largest + Math.round(pot * .66), ceiling];
      for (const to of new Set(sizes.map(size => Math.max(minimum, Math.min(ceiling, size))))) actions.push({ type: 'raise', to });
    }
    const children = actions.map(action => {
      if (action.type === 'fold') return terminal(wagers, player);
      const changed = [...wagers];
      if (action.type === 'call') {
        changed[player] += amount;
        return terminal(changed);
      }
      if (action.type === 'check') {
        return checked || max[rival] <= wagers[rival]
          ? terminal(changed) : branch(rival, changed, increment, aggression, true);
      }
      changed[player] = action.to;
      return branch(rival, changed, Math.max(increment, action.to - largest), aggression + 1, false);
    });
    return {
      actions, children, player, regrets: new Float64Array(BUCKETS * actions.length),
      average: new Float64Array(BUCKETS * actions.length)
    };
  }

  const checked = info.history.some(move => move.street === 3 && move.seat === other && move.type === 'check');
  return branch(0, startingWagers, info.legal.increment, 0, checked, rootChoices);
}

function distribution(node, bucket, averaged) {
  const weights = averaged ? node.average : node.regrets;
  const offset = bucket * node.actions.length;
  const strategy = node.actions.map((_, index) => Math.max(0, weights[offset + index]));
  const total = strategy.reduce((sum, weight) => sum + weight, 0);
  return total > 0 ? strategy.map(weight => weight / total) : strategy.fill(1 / strategy.length);
}

function update(node, buckets, outcome, ownReach, otherReach, accumulate) {
  if (node.payoffs) return node.payoffs[outcome];
  const player = node.player;
  const strategy = distribution(node, buckets[player], false);
  const own = player === 0;
  const values = node.children.map((child, index) => update(child, buckets, outcome,
    own ? ownReach * strategy[index] : ownReach, own ? otherReach : otherReach * strategy[index], accumulate));
  const value = values.reduce((sum, utility, index) => sum + strategy[index] * utility, 0);
  const offset = buckets[player] * strategy.length;
  for (let index = 0; index < strategy.length; index++) {
    node.regrets[offset + index] = Math.max(0, node.regrets[offset + index] +
      (values[index] - value) * (own ? otherReach : -ownReach));
    if (accumulate) node.average[offset + index] += strategy[index] * (own ? ownReach : otherReach);
  }
  return value;
}

function expectation(node, buckets, outcome) {
  if (node.payoffs) return node.payoffs[outcome];
  const strategy = distribution(node, buckets[node.player], true);
  return node.children.reduce((sum, child, index) => sum + strategy[index] * expectation(child, buckets, outcome), 0);
}

export function solveRiver(info, choices, weightedRange, ranks, random) {
  if (info.street !== 3 || info.rivals.length !== 1 || choices.length < 2) return null;
  const other = info.rivals[0];
  const board = new Set(info.board);
  const ranges = [info.seat, other].map(seat => bucketRange(weightedRange(info, seat, board), info.board));
  const root = makeTree(info, info.seat, other, choices);
  for (let step = 0; step < ITERATIONS; step++) {
    const own = sample(ranges[0], random);
    const rival = sample(ranges[1], random);
    if (own.cards.some(card => rival.cards.includes(card))) continue;
    update(root, [own.bucket, rival.bucket], 1 + Math.sign(own.score - rival.score), 1, 1, step >= 800);
  }
  const ownScore = rankHand([...info.hole, ...info.board]);
  const ownBucket = ranges[0].buckets.get(ownScore);
  const scenarios = ranks.map(row => ({
    buckets: [ownBucket, ranges[1].buckets.get(row[other])],
    outcome: 1 + Math.sign(ownScore - row[other])
  }));
  const policy = distribution(root, ownBucket, true);
  const rows = root.children.map((child, index) => ({
    action: root.actions[index],
    ev: scenarios.reduce((sum, scenario) => sum + expectation(child, scenario.buckets, scenario.outcome), 0) * info.bb / scenarios.length,
    frequency: policy[index]
  }));
  let draw = random();
  const mixed = rows.find(row => (draw -= row.frequency) <= 0)?.action ?? rows.at(-1).action;
  return { rows, mixed };
}
