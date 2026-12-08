import { MAX_SEATS, potSize } from './engine.js';

export function hasPosition(seat, rivals, button) {
  const order = id => (id - button + MAX_SEATS - 1) % MAX_SEATS;
  return rivals.every(id => order(id) < order(seat));
}

export function sizingContext(info) {
  const { legal, street, bb, rivals, history, stacks, wagers, contributions } = info;
  const effectiveTo = Math.min(legal.maxTo, Math.max(...rivals.map(seat => stacks[seat] + wagers[seat])));
  const raises = history.filter(move => move.street === street && move.type === 'raise');
  const calls = history.filter(move => move.street === street && move.type === 'call' &&
    (move.to === legal.current || !raises.length)).length;
  return {
    legal, street, bb, effectiveTo, raises: raises.length, calls,
    pot: potSize(contributions) + legal.toCall, rivals: rivals.length,
    inPosition: hasPosition(info.seat, rivals.filter(seat => stacks[seat] > 0), info.button)
  };
}

export function betSizes(context, detailed) {
  const { legal, street, bb, effectiveTo, pot, raises, calls, rivals, inPosition } = context;
  if (!legal.canRaise || effectiveTo <= legal.current) return [];
  if (street === 3 && !legal.current) {
    // One size per public situation lets value hands and bluffs share a price.
    if (effectiveTo < legal.minTo) return [];
    const fraction = rivals === 1 ? .72 : .55;
    return [Math.max(legal.minTo, Math.min(effectiveTo, Math.round(pot * fraction)))];
  }
  const increment = effectiveTo - legal.current;
  const maxRatio = street === 1 ? 1.25 : street === 2 ? 1.4 : rivals === 1 ? 2.25 : 1.5;
  const jam = street === 0
    ? effectiveTo <= 14 * bb || (raises >= 2 && increment <= pot * (raises >= 3 ? 1.5 : 1))
    : increment <= pot * maxRatio;
  const sizes = new Set();
  function offer(to) {
    const rounded = Math.max(legal.minTo, Math.round(to));
    if (rounded < effectiveTo) sizes.add(rounded);
  }

  if (street === 0) {
    if (!raises) {
      offer((2.5 + .8 * calls) * bb);
      if (detailed && calls < 2) offer((inPosition ? 2.25 : 3) * bb + .8 * calls * bb);
    } else {
      const multiplier = raises === 1 ? (inPosition ? 3 : 3.65) : (inPosition ? 2.15 : 2.4);
      offer(multiplier * legal.current + (raises === 1 ? .7 * calls * legal.current : 0));
      if (detailed) offer(legal.current + .65 * pot);
    }
  } else {
    if (detailed) offer(legal.minTo);
    const fraction = street === 1 ? .55 : .72;
    offer(legal.current + fraction * pot);
    if (detailed) {
      offer(legal.current + .33 * pot);
      offer(legal.current + (street === 3 && rivals === 1 ? 1.5 : 1) * pot);
    }
    if (street === 2 && rivals === 1 && !legal.toCall) {
      // Two equal pot fractions on turn and river can put the effective
      // stack in over both streets if the opponent calls each bet.
      const geometric = (Math.sqrt(1 + 2 * increment / pot) - 1) / 2;
      if (geometric >= 1 && geometric <= 1.6) offer(legal.current + geometric * pot);
    }
  }

  if (jam && effectiveTo >= legal.minTo) sizes.add(effectiveTo);
  // When the smallest legal raise already commits the effective stack, there
  // is no smaller legal sizing. Never manufacture a partially matched raise.
  if (!sizes.size && (legal.minTo < effectiveTo || jam)) sizes.add(legal.minTo);
  return [...sizes].sort((a, b) => a - b);
}
