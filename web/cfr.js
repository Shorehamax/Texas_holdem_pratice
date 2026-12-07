export function samplePolicy(policy, draw) {
  for (let index = 0; index < policy.length - 1; index++) {
    draw -= policy[index];
    if (draw < 0) return index;
  }
  return policy.length - 1;
}

function normalize(values, fallback) {
  let sum = 0;
  for (const value of values) sum += Math.max(0, value);
  return sum > 0 ? values.map(value => Math.max(0, value) / sum) : fallback;
}

// External-sampling, linearly weighted CFR. Only the updating seat branches;
// chance and the other seats' actions are sampled. A policy prior handles
// unvisited information sets and is discarded once positive regret exists.
export class MonteCarloCfr {
  constructor({ key, actions, child, payoff, prior = (_, __, size) => new Float64Array(size).fill(1 / size) }) {
    Object.assign(this, { key, actions, child, payoff, prior });
    this.infosets = new Map();
  }

  entry(node, deal, create = false) {
    const id = this.key(node, deal);
    let entry = this.infosets.get(id);
    if (!entry && create) {
      const size = this.actions(node).length;
      entry = { regret: new Float64Array(size), sum: new Float64Array(size),
        prior: Float64Array.from(this.prior(node, deal, size)) };
      this.infosets.set(id, entry);
    }
    return entry;
  }

  average(node, deal) {
    const entry = this.entry(node, deal);
    return entry ? normalize(entry.sum, entry.prior) : this.prior(node, deal, this.actions(node).length);
  }

  train(root, deal, seat, random, weight = 1, averagingWeight = weight) {
    const visit = (node, ownReach, sampleReach) => {
      if (node.player === null) return this.payoff(node, deal, seat);
      const entry = this.entry(node, deal, true);
      const policy = normalize(entry.regret, entry.prior);
      if (node.player !== seat) {
        const chosen = samplePolicy(policy, random());
        return visit(this.child(node, chosen), ownReach, sampleReach * policy[chosen]);
      }
      let value = 0;
      const utilities = policy.map((probability, index) => {
        const result = visit(this.child(node, index), ownReach * probability, sampleReach);
        value += probability * result;
        return result;
      });
      // With more than two seats, account for sample reach when accumulating
      // own-reach averages. Bound extreme weights to keep finite runs stable.
      const average = averagingWeight * ownReach * Math.min(64, 1 / sampleReach);
      for (let index = 0; index < policy.length; index++) {
        entry.regret[index] += weight * (utilities[index] - value);
        entry.sum[index] += average * policy[index];
      }
      return value;
    };
    return visit(root, 1, 1);
  }

  rollout(node, deal, seat, random) {
    while (node.player !== null) {
      const chosen = samplePolicy(this.average(node, deal), random());
      node = this.child(node, chosen);
    }
    return this.payoff(node, deal, seat);
  }
}
