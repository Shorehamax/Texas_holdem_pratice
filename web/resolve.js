import { legalActions, potLayers, potSize, rakeAmount, returnUncalled, searchPosition, searchStep } from './engine.js';
import { randomStream } from './cards.js';
import { MonteCarloCfr, samplePolicy } from './cfr.js';
import { betSizes, hasPosition, sizingContext } from './sizing.js';

function continuationActions(context, raises, depth) {
  const { legal } = context;
  const actions = legal.toCall ? [{ type: 'fold' }, { type: 'call' }] : [{ type: 'check' }];
  if (!legal.canRaise || raises >= 2 || depth >= 12) return actions;
  for (const to of betSizes(context, false)) actions.push({ type: 'raise', to });
  return actions;
}

function terminalUtility(position, startingStacks) {
  const { hand, button, bb } = position;
  const live = hand.seats.filter(seat => !hand.folded[seat]);
  const amounts = [...hand.contributions];
  const refund = returnUncalled(amounts);
  if (refund) amounts[refund.seat] -= refund.amount;
  const rake = rakeAmount(potSize(amounts), hand.street, position.rake);
  const layers = potLayers(amounts, live, rake, position.mergePotLayers === true).map(({ size, eligible }) => ({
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
  const rootContext = sizingContext(info);
  function build(position, raises, streetRaises, calls, depth, actions = null) {
    const { hand } = position;
    // Finish the current betting round before taking a showdown estimate.
    if (hand.actor === null || hand.street > maxStreet ||
        (depth >= 14 && hand.street > info.street && hand.wagers.every(wager => wager === 0))) {
      return { player: null, utility: terminalUtility(position, info.stacks) };
    }
    const legal = legalActions(position);
    const rivals = hand.seats.filter(seat => seat !== hand.actor && !hand.folded[seat]);
    const inPosition = hasPosition(hand.actor, rivals.filter(seat => position.players[seat].stack > 0), position.button);
    const context = {
      legal, street: hand.street, bb: position.bb, rivals: rivals.length, inPosition,
      effectiveTo: Math.min(legal.maxTo, Math.max(...rivals.map(seat => position.players[seat].stack + hand.wagers[seat]))),
      pot: potSize(hand.contributions) + legal.toCall,
      raises: streetRaises, calls
    };
    const nodeActions = actions ?? continuationActions(context, raises, depth);
    return { position, raises, streetRaises, calls, depth, player: hand.actor, id: sequence++,
      actions: nodeActions, children: [], street: hand.street, pot: context.pot,
      price: legal.toCall, liveCount: rivals.length + 1, inPosition,
      qualities: nodeActions.map(move => move.type === 'raise'
        ? 1 / (1 + Math.max(0, (move.to - legal.current) / context.pot - .72) * 1.8) : 0)
    };
  }
  const root = build(searchPosition(info), 0, rootContext.raises, rootContext.calls, 0, rootActions);
  function child(node, index) {
    if (node.children[index]) return node.children[index];
    const move = node.actions[index];
    const after = searchStep(node.position, move);
    const sameStreet = after.hand.street === node.street;
    const raised = Number(move.type === 'raise');
    const raises = sameStreet ? node.raises + raised : 0;
    const streetRaises = sameStreet ? node.streetRaises + raised : 0;
    const calls = sameStreet && !raised ? node.calls + Number(move.type === 'call') : 0;
    const next = build(after, raises, streetRaises, calls, node.depth + 1);
    node.children[index] = next;
    return next;
  }
  return { root, child };
}

function priorPolicy(node, deal) {
  const strength = deal.strength[node.street][node.player];
  const price = node.price / Math.max(1, node.pot);
  const preflop = node.street === 0;
  const strengthToContinue = (preflop ? .46 : .22) + price * .72 +
    Math.max(0, node.liveCount - 2) * (preflop ? .021 : .032) + (node.inPosition ? 0 : .027);
  const call = 1 / (1 + Math.exp((strengthToContinue - strength) * 13));
  const aggression = 1 / (1 + Math.exp(((preflop ? .72 : .61) - strength) * 13));
  const passive = node.price ? call * (1 - .54 * aggression) : 1 - .67 * aggression;
  const aggressive = node.price ? call * .54 * aggression : .67 * aggression;
  const quality = node.qualities.reduce((sum, value) => sum + value, 0);
  const bets = node.actions.map((action, index) => action.type === 'raise' ? aggressive * node.qualities[index] / quality :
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
  // Expensive overbets need a paired EV edge over an ordinary line before
  // the sampling policy treats them as the best action.
  const volatile = options.map(action => action.type === 'raise' && action.to - info.legal.current >
    Math.max(12 * info.bb, 1.2 * root.pot));
  const reference = means.reduce((top, mean, index) => !volatile[index] && mean > means[top] ? index : top, 0);
  function pairedError(first, second) {
    const delta = means[first] - means[second];
    const variance = samples[second].reduce((total, value, sample) =>
      total + (samples[first][sample] - value - delta) ** 2, 0) / Math.max(1, evaluate.length - 1);
    return Math.sqrt(variance / evaluate.length);
  }
  const decisionValues = means.map((mean, index) => volatile[index] ? mean - 1.28 * pairedError(index, reference) : mean);
  const best = decisionValues.indexOf(Math.max(...decisionValues));
  const fold = options.findIndex(action => action.type === 'fold');
  const probabilities = learned.map((probability, index) => {
    if (index === best) return probability;
    if (fold >= 0 && index !== fold && means[index] - means[fold] + 1.96 * pairedError(index, fold) < -.15) return 0;
    const delta = decisionValues[best] - decisionValues[index];
    const tolerance = volatile[index] ? .25 : .25 + 1.64 * pairedError(best, index);
    return probability * Math.exp(-Math.max(0, delta - tolerance) / Math.max(.15, tolerance));
  });
  const mass = probabilities.reduce((sum, probability) => sum + probability, 0);
  probabilities[best] += Math.max(0, 1 - mass);

  let audit = null;
  if (validation.length) {
    const scores = estimate(validation).means;
    const deviation = means.indexOf(Math.max(...means));
    audit = {
      trainingHands: train.length, holdoutHands: validation.length, iterations,
      deviationBb: scores[deviation] - scores.reduce((sum, value, index) => sum + probabilities[index] * value, 0),
      priorDeviationBb: scores[deviation] - scores.reduce((sum, value, index) => sum + priorPolicy(root, evaluate[0])[index] * value, 0)
    };
  }
  return {
    rows: options.map((action, index) => ({ action, ev: means[index] * info.bb, frequency: probabilities[index] })),
    mixed: options[samplePolicy(probabilities, random())],
    audit
  };
}
