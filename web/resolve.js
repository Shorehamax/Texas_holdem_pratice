import { legalActions, potLayers, potSize, returnUncalled, searchPosition, searchStep } from './engine.js';
import { randomStream } from './cards.js';
import { MonteCarloCfr, samplePolicy } from './cfr.js';

function continuationActions(position, raises) {
  const { hand, bb } = position;
  const legal = legalActions(position);
  const actions = legal.toCall ? [{ type: 'fold' }, { type: 'call' }] : [{ type: 'check' }];
  if (!legal.canRaise || raises >= 2) return actions;
  const afterCall = potSize(hand.contributions) + legal.toCall;
  const caps = hand.seats.filter(seat => seat !== hand.actor && !hand.folded[seat])
    .map(seat => position.players[seat].stack + hand.wagers[seat]);
  const maximum = Math.min(legal.maxTo, Math.max(...caps));
  const minimum = Math.min(legal.maxTo, legal.minTo);
  const regular = hand.street === 0
    ? (legal.current <= bb ? 2.5 * bb : (legal.current < 8 * bb ? 3 : 2.25) * legal.current)
    : legal.current + .65 * afterCall;
  const extra = hand.street === 0
    ? maximum <= Math.max(15 * bb, legal.current * 2.55)
    : maximum - legal.current <= 1.3 * afterCall || hand.street === 3 && maximum - legal.current <= 2 * afterCall;
  const offered = [Math.round(regular)];
  if (extra) offered.push(maximum);
  for (const to of new Set(offered.map(amount => Math.max(minimum, Math.min(maximum, amount))))) {
    actions.push({ type: 'raise', to });
  }
  return actions;
}

function terminalUtility(position, startingStacks) {
  const { hand, button, bb } = position;
  const live = hand.seats.filter(seat => !hand.folded[seat]);
  const amounts = [...hand.contributions];
  const refund = returnUncalled(amounts);
  if (refund) amounts[refund.seat] -= refund.amount;
  const layers = potLayers(amounts, live).map(({ size, eligible }) => ({
    size, eligible: eligible.sort((a, b) => (a - button + 5) % 6 - (b - button + 5) % 6)
  }));
  const balance = position.players.map(({ stack }, seat) =>
    stack - startingStacks[seat] + (refund?.seat === seat ? refund.amount : 0));
  return (deal, seat) => {
    let value = balance[seat];
    for (const { size, eligible } of layers) {
      if (!eligible.includes(seat)) continue;
      const ours = deal.ranks[seat];
      let ties = 0;
      let earlier = 0;
      for (const candidate of eligible) {
        const rank = deal.ranks[candidate];
        if (rank > ours) { ties = 0; break; }
        if (rank === ours) {
          if (candidate === seat) earlier = ties;
          ties++;
        }
      }
      if (ties) value += Math.floor(size / ties) + Number(earlier < size % ties);
    }
    return value / bb;
  };
}

function treeFor(info, rootActions) {
  let sequence = 0;
  const maxStreet = Math.min(3, info.street + 1);
  function build(position, raises, depth, actions = null) {
    const { hand } = position;
    // Finish the current betting round before taking a showdown estimate.
    if (hand.actor === null || hand.street > maxStreet ||
        (depth >= 14 && hand.street > info.street && hand.wagers.every(wager => wager === 0))) {
      return { player: null, utility: terminalUtility(position, info.stacks) };
    }
    return {
      position, raises, depth, player: hand.actor, id: sequence++,
      actions: actions ?? continuationActions(position, depth < 12 ? raises : 2),
      children: [], street: hand.street, pot: potSize(hand.contributions),
      price: legalActions(position).toCall, liveCount: hand.seats.filter(seat => !hand.folded[seat]).length
    };
  }
  const root = build(searchPosition(info), 0, 0, rootActions);
  function child(node, index) {
    if (node.children[index]) return node.children[index];
    const move = node.actions[index];
    const after = searchStep(node.position, move);
    const raises = after.hand.street === node.street ? node.raises + Number(move.type === 'raise') : 0;
    const next = build(after, raises, node.depth + 1);
    node.children[index] = next;
    return next;
  }
  return { root, child };
}

function priorPolicy(node, deal) {
  const strength = deal.strength[node.street][node.player];
  const price = node.price / Math.max(1, node.pot + node.price);
  const preflop = node.street === 0;
  const strengthToContinue = (preflop ? .46 : .22) + price * .72 +
    Math.max(0, node.liveCount - 2) * (preflop ? .018 : .026);
  const call = 1 / (1 + Math.exp((strengthToContinue - strength) * 13));
  const aggression = 1 / (1 + Math.exp(((preflop ? .72 : .61) - strength) * 13));
  const passive = node.price ? call * (1 - .54 * aggression) : 1 - .67 * aggression;
  const aggressive = node.price ? call * .54 * aggression : .67 * aggression;
  const raises = node.actions.filter(action => action.type === 'raise').length;
  const bets = node.actions.map(action => action.type === 'raise' ? aggressive / raises :
    action.type === 'fold' ? 1 - call : passive);
  const sum = bets.reduce((total, value) => total + value, 0);
  return Float64Array.from(bets, value => value / sum);
}

export function resolvePoker(info, options, train, evaluate, validation, random, iterations) {
  const { root, child } = treeFor(info, options);
  const learner = new MonteCarloCfr({
    key: (node, deal) => node.id * 4096 + deal.texture[node.street] * 32 + Math.min(31, Math.floor(deal.strength[node.street][node.player] * 32)),
    actions: node => node.actions,
    child,
    payoff: (node, deal, seat) => node.utility(deal, seat),
    prior: priorPolicy
  });
  const traversers = [info.seat, ...info.rivals].filter(seat => info.stacks[seat] > 0);
  for (let index = 0; index < iterations; index++) {
    const seat = traversers[index % traversers.length];
    const deal = train[Math.floor(random() * train.length)];
    const weight = 1 + Math.floor(index / 256);
    learner.train(root, deal, seat, random, weight, index < iterations / 5 ? 0 : weight);
  }

  function estimate(deals) {
    const means = Array(options.length).fill(0);
    const samples = options.map(() => []);
    for (const deal of deals) {
      const seed = Math.floor(random() * 2 ** 32);
      for (let action = 0; action < options.length; action++) {
        const value = learner.rollout(child(root, action), deal, info.seat, randomStream(seed));
        means[action] += value / deals.length;
        samples[action].push(value);
      }
    }
    return { means, samples };
  }

  const { means, samples } = estimate(evaluate);
  const learned = learner.average(root, evaluate[0]);
  const best = means.indexOf(Math.max(...means));
  const probabilities = learned.map((probability, index) => {
    if (index === best) return probability;
    const delta = means[best] - means[index];
    const variance = samples[index].reduce((sum, value, sample) =>
      sum + (samples[best][sample] - value - delta) ** 2, 0) / Math.max(1, evaluate.length - 1);
    const tolerance = .25 + 1.64 * Math.sqrt(variance / evaluate.length);
    return probability * Math.exp(-Math.max(0, delta - tolerance) / Math.max(.15, tolerance));
  });
  const mass = probabilities.reduce((sum, probability) => sum + probability, 0);
  probabilities[best] += Math.max(0, 1 - mass);

  let audit = null;
  if (validation.length) {
    const scores = estimate(validation).means;
    audit = {
      trainingHands: train.length, holdoutHands: validation.length, iterations,
      deviationBb: scores[best] - scores.reduce((sum, value, index) => sum + probabilities[index] * value, 0),
      priorDeviationBb: scores[best] - scores.reduce((sum, value, index) => sum + priorPolicy(root, evaluate[0])[index] * value, 0)
    };
  }
  return {
    rows: options.map((action, index) => ({ action, ev: means[index] * info.bb, frequency: probabilities[index] })),
    mixed: options[samplePolicy(probabilities, random())],
    audit
  };
}
