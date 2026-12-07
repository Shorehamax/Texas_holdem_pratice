import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { randomStream } from '../web/cards.js';
import { MonteCarloCfr } from '../web/cfr.js';
import { applyAction, createSession, informationSet, legalActions } from '../web/engine.js';
import { analyze } from '../web/strategy.js';

const terminal = payoff => ({ player: null, payoff });
const node = (player, name, ...children) => ({ player, name, children });
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

function kuhnGame() {
  const showdown = stake => terminal((deal, seat) => deal[seat] > deal[1 - seat] ? stake : -stake);
  const fold = who => terminal((_, seat) => seat === who ? -1 : 1);
  const root = node(0, 'start',
    node(1, 'checked', showdown(1), node(0, 'facing', fold(0), showdown(2))),
    node(1, 'facing', fold(1), showdown(2)));
  const deals = [0, 1, 2].flatMap(a => [0, 1, 2].filter(b => a !== b).map(b => [a, b]));
  return { root, deals, seats: 2 };
}

// Each seat acts at most once: the opener checks or bets one ante, the
// remaining five seats fold or call in public order, with split showdowns.
function sixPlayerGame() {
  const payoff = (active, bets) => terminal((deal, seat) => {
    const best = Math.max(...active.map(index => deal[index]));
    const winners = active.filter(index => deal[index] === best);
    return (winners.includes(seat) ? (6 + bets.length) / winners.length : 0) - 1 - Number(bets.includes(seat));
  });
  function response(seat, called) {
    if (seat === 6) return payoff(called, called);
    return node(seat, 'follow-' + called.join(''), response(seat + 1, called), response(seat + 1, [...called, seat]));
  }
  const root = node(0, 'start', payoff([0, 1, 2, 3, 4, 5], []), response(1, [0]));
  const deals = Array.from({ length: 3 ** 6 }, (_, deal) =>
    Array.from({ length: 6 }, (_, seat) => Math.floor(deal / 3 ** seat) % 3));
  return { root, deals, seats: 6 };
}

const key = (position, deal) => position.player + ':' + position.name + ':' + deal[position.player];

function exactValue(position, deal, seat, policy) {
  if (position.player === null) return position.payoff(deal, seat);
  return position.children.reduce((sum, child, index) => sum +
    policy(position, deal)[index] * exactValue(child, deal, seat, policy), 0);
}

function kuhnBestResponse(game, seat, policy) {
  const states = new Set();
  function collect(position, deal) {
    if (position.player === null) return;
    if (position.player === seat) states.add(key(position, deal));
    position.children.forEach(child => collect(child, deal));
  }
  game.deals.forEach(deal => collect(game.root, deal));
  const index = new Map([...states].map((state, id) => [state, id]));
  let best = -Infinity;
  for (let bits = 0; bits < 2 ** states.size; bits++) {
    const deviation = (position, deal) => position.player !== seat ? policy(position, deal) :
      bits & (1 << index.get(key(position, deal))) ? [0, 1] : [1, 0];
    best = Math.max(best, mean(game.deals.map(deal => exactValue(game.root, deal, seat, deviation))));
  }
  return best;
}

function sixPlayerBestResponse(game, seat, policy) {
  const values = new Map();
  let noAction = 0;
  function visit(position, deal, reach) {
    if (position.player === null) {
      noAction += reach * position.payoff(deal, seat);
      return;
    }
    if (position.player === seat) {
      const info = key(position, deal);
      const tally = values.get(info) ?? [0, 0];
      position.children.forEach((child, index) => { tally[index] += reach * exactValue(child, deal, seat, policy); });
      values.set(info, tally);
      return;
    }
    const probabilities = policy(position, deal);
    position.children.forEach((child, index) => visit(child, deal, reach * probabilities[index]));
  }
  game.deals.forEach(deal => visit(game.root, deal, 1 / game.deals.length));
  return noAction + [...values.values()].reduce((total, outcomes) => total + Math.max(...outcomes), 0);
}

function measure(game, bestResponse, iterations) {
  const learner = new MonteCarloCfr({
    key, actions: position => position.children, child: (position, index) => position.children[index],
    payoff: (position, deal, seat) => position.payoff(deal, seat)
  });
  const policy = (position, deal) => learner.average(position, deal);
  function nashConv() {
    const gains = Array.from({ length: game.seats }, (_, seat) =>
      bestResponse(game, seat, policy) - mean(game.deals.map(deal => exactValue(game.root, deal, seat, policy))));
    return gains.reduce((total, gain) => total + gain, 0);
  }
  const uniform = nashConv();
  const random = randomStream(492839);
  for (let index = 0; index < iterations; index++) {
    const seat = index % game.seats;
    const weight = 1 + Math.floor(index / 1024);
    learner.train(game.root, game.deals[Math.floor(random() * game.deals.length)], seat, random, weight, weight);
  }
  return { exactUniformNashConv: uniform, exactTrainedNashConv: nashConv(), iterations };
}

const kuhn = measure(kuhnGame(), kuhnBestResponse, 180_000);
const six = measure(sixPlayerGame(), sixPlayerBestResponse, 245_000);
assert.ok(Math.abs(kuhn.exactUniformNashConv - 11 / 12) < 1e-9);
assert.ok(Math.abs(six.exactUniformNashConv - 3.3318887174211316) < 1e-9);
assert.ok(kuhn.exactTrainedNashConv < .04);
assert.ok(six.exactTrainedNashConv < .15);
console.log(JSON.stringify({ exactReducedGames: { kuhn, sixSeatOneBet: six } }, null, 2));

if (process.argv.includes('--reduced-only')) process.exit(0);

function fixture(seats, street, sample) {
  const seed = seats * 10000 + street * 1000 + sample;
  const rules = process.argv.includes('--legacy') ? { target: 1_000_000 } : {};
  const game = createSession({ ...rules, opponents: seats - 1, seed });
  if (street && sample % 2) applyAction(game, { type: 'raise', to: 3 * game.bb });
  while (game.hand.street < street) applyAction(game, { type: legalActions(game).toCall ? 'call' : 'check' });
  if (sample % 3 === 1) {
    const legal = legalActions(game);
    const to = street ? 2 * game.bb : 3 * game.bb;
    applyAction(game, { type: 'raise', to: Math.max(legal.minTo, Math.min(legal.maxTo, to)) });
  } else if (sample % 3 === 2) {
    applyAction(game, { type: legalActions(game).toCall ? 'call' : 'check' });
  }
  return informationSet(game);
}

const results = [];
for (const seats of [2, 3, 4, 5, 6]) {
  for (let street = 0; street < 4; street++) {
    const gaps = [];
    const prior = [];
    const timings = [];
    let holdoutDealsPerSpot;
    for (let sample = 0; sample < 12; sample++) {
      const info = fixture(seats, street, sample);
      const start = performance.now();
      const answer = await analyze(info, null, null, { audit: true });
      timings.push(performance.now() - start);
      holdoutDealsPerSpot = answer.audit.holdoutHands;
      gaps.push(answer.audit.deviationBb);
      prior.push(answer.audit.priorDeviationBb);
      assert.ok(answer.rows.every(row => Number.isFinite(row.ev)));
      assert.ok(Math.abs(answer.rows.reduce((total, row) => total + row.frequency, 0) - 1) < 1e-9);
    }
    timings.sort((a, b) => a - b);
    const estimate = mean(gaps);
    results.push({ seats, street, spots: gaps.length, holdoutDealsPerSpot, deviationBb: estimate,
      spotStandardErrorBb: Math.sqrt(gaps.reduce((sum, gap) => sum + (gap - estimate) ** 2, 0) / ((gaps.length - 1) * gaps.length)),
      priorDeviationBb: mean(prior), medianMs: timings[6], maxMs: timings.at(-1) });
  }
}
console.log(JSON.stringify({ holdEm: results }, null, 2));
