import { DECK, handName, randomStream, rankHand, shuffle } from './cards.js';

export const STREETS = ['Preflop', 'Flop', 'Turn', 'River'];
export const HERO = 0;
export const MAX_SEATS = 6;
export const MIN_TARGET = 1_000_000;
export const MAX_TARGET = 10_000_000_000;
export const CASH_STACK = 100_000;
export const CASH_SMALL_BLIND = 500;
export const CASH_BIG_BLIND = 1_000;
export const DEFAULT_RAKE = Object.freeze({ basisPoints: 500, cap: 500 });
const NAMES = ['Mira', 'Rowan', 'Jules', 'Vale', 'Sloane', 'Inez', 'Dorian', 'Sasha', 'Remy', 'Lane', 'Noor', 'Tess', 'Rafi', 'Quinn', 'Elias', 'Arden', 'Ari', 'River', 'Lena', 'Ren', 'Nico', 'Mika'];
const integer = (random, min, max) => min + Math.floor(random() * (max - min + 1));

export function validRake(rake) {
  return Boolean(rake && Number.isSafeInteger(rake.basisPoints) && rake.basisPoints >= 0 &&
    rake.basisPoints <= 10_000 && Number.isSafeInteger(rake.cap) && rake.cap >= 0);
}

export function createSession({ target, opponents, seed, rake = DEFAULT_RAKE }) {
  const random = randomStream(seed);
  const legacy = target !== undefined;
  if (legacy && (!Number.isSafeInteger(target) || target % 10 || target < MIN_TARGET || target > MAX_TARGET)) {
    throw new Error('Enter a target from $10,000 to $100,000,000 in whole dollars.');
  }
  if (!legacy && !validRake(rake)) throw new Error('Enter a rake rate from 0 to 100% and a nonnegative cap.');
  if (!Number.isInteger(opponents) || opponents < 1 || opponents > 5) {
    throw new Error('Choose one to five opponents.');
  }
  const maxOpponents = opponents;
  const bb = legacy ? Math.max(CASH_BIG_BLIND, Math.round(target / 1000)) : CASH_BIG_BLIND;
  const startingStack = legacy ? target / 10 : CASH_STACK;
  const session = {
    ...(legacy ? { mode: 'simulation', target } : { mode: 'cash', rake: { ...rake } }),
    mergePotLayers: true,
    maxOpponents, bb, sb: legacy ? Math.floor(bb / 2) : CASH_SMALL_BLIND, startingStack,
    seed: seed >>> 0, handNumber: 0, button: integer(random, 0, maxOpponents),
    players: Array(MAX_SEATS).fill(null), hand: null, nextIdentity: 0, status: 'playing',
    stats: { peak: startingStack }, joins: [], leaves: []
  };
  session.players[HERO] = { id: -1, name: 'You', stack: startingStack };
  const buyIn = legacy ? null : cashBuyIn(session);
  for (let seat = 1; seat <= maxOpponents; seat++) addNpc(session, seat, random, buyIn);
  dealHand(session);
  return session;
}

function cashBuyIn(session) {
  const stacks = session.players.filter(Boolean).map(player => player.stack);
  const average = potSize(stacks) / stacks.length;
  return { average, ceiling: Math.max(...stacks) };
}

function addNpc(session, seat, random, buyIn) {
  const id = session.nextIdentity++;
  const offset = session.seed % NAMES.length;
  const name = NAMES[(offset + id) % NAMES.length] + (id >= NAMES.length ? ' ' + (1 + Math.floor(id / NAMES.length)) : '');
  let stack;
  if (buyIn) {
    const { average, ceiling } = buyIn;
    const variation = random() < .045 ? .65 : .28;
    const low = Math.max(1, Math.round(average * (1 - variation)));
    const high = Math.min(ceiling, Math.round(average * (1 + variation)));
    stack = Math.round((integer(random, low, high) + integer(random, low, high)) / 2);
  } else {
    stack = session.bb * integer(random, 45, 160);
  }
  session.players[seat] = { id, name, stack };
  session.joins.push(name);
}

function nextSeat(from, seats) {
  for (let step = 1; step <= MAX_SEATS; step++) {
    const seat = (from + step) % MAX_SEATS;
    if (seats.includes(seat)) return seat;
  }
  return null;
}

function active(session) {
  return session.hand.seats.filter(seat => !session.hand.folded[seat]);
}

function able(session, seat) {
  return !session.hand.folded[seat] && session.players[seat].stack > 0;
}

function commit(session, seat, amount) {
  const player = session.players[seat];
  const used = Math.min(amount, player.stack);
  player.stack -= used;
  session.hand.wagers[seat] += used;
  session.hand.contributions[seat] += used;
}

function dealHand(session) {
  const seats = session.players.flatMap((player, seat) => player ? [seat] : []);
  const random = randomStream((session.seed + Math.imul(session.handNumber + 1, 0x9e3779b1)) >>> 0);
  const deck = shuffle([...DECK], random);
  const button = session.button;
  const small = seats.length === 2 ? button : nextSeat(button, seats);
  const big = nextSeat(small, seats);
  const hole = Array(MAX_SEATS).fill(null);
  for (const seat of seats) hole[seat] = [];
  for (let round = 0; round < 2; round++) {
    let seat = button;
    for (let index = 0; index < seats.length; index++) {
      seat = nextSeat(seat, seats);
      hole[seat].push(deck.pop());
    }
  }

  session.hand = {
    seats, hole, deck, board: [], street: 0, small, big, contributions: Array(MAX_SEATS).fill(0),
    wagers: Array(MAX_SEATS).fill(0), folded: Array(MAX_SEATS).fill(false),
    lastFaced: Array(MAX_SEATS).fill(null), latest: Array(MAX_SEATS).fill(null),
    current: session.bb, increment: session.bb, actor: null, pending: [], history: [], result: null
  };
  session.handNumber++;
  commit(session, small, session.sb);
  commit(session, big, session.bb);
  session.hand.pending = seats.filter(seat => able(session, seat));
  advance(session, big);
}

export function nextHand(session) {
  if (!session.hand.result || session.status !== 'playing') return false;
  const random = randomStream((session.seed ^ Math.imul(session.handNumber, 0x85ebca6b)) >>> 0);
  session.joins = [];
  session.leaves = [];
  for (let seat = 1; seat <= session.maxOpponents; seat++) {
    const player = session.players[seat];
    if (!player) continue;
    const voluntary = session.handNumber >= 3 &&
      random() < (player.stack < session.bb * 12 ? .19 : player.stack > session.bb * 220 ? .12 : .035);
    if (player.stack === 0 || voluntary) {
      session.leaves.push({ name: player.name, busted: player.stack === 0 });
      session.players[seat] = null;
    }
  }
  let remaining = session.players.filter(Boolean).length - 1;
  const buyIn = session.mode === 'cash' ? cashBuyIn(session) : null;
  for (let seat = 1; seat <= session.maxOpponents; seat++) {
    if (session.players[seat]) continue;
    if (!remaining || random() < .68) {
      addNpc(session, seat, random, buyIn);
      remaining++;
    }
  }
  const seats = session.players.flatMap((player, seat) => player ? [seat] : []);
  session.button = nextSeat(session.button, seats);
  dealHand(session);
  return true;
}

export function legalActions(session, seat = session.hand.actor) {
  const hand = session.hand;
  if (seat === null || seat !== hand.actor || hand.result) return null;
  const stack = session.players[seat].stack;
  const wager = hand.wagers[seat];
  const toCall = Math.min(stack, Math.max(0, hand.current - wager));
  const othersCanAct = active(session).some(other => other !== seat && able(session, other));
  const alreadyActed = hand.lastFaced[seat];
  const reopened = alreadyActed === null || hand.current - alreadyActed >= hand.increment;
  const maxTo = wager + stack;
  const canRaise = othersCanAct && reopened && maxTo > hand.current;
  const fullMin = hand.current + hand.increment;
  return {
    toCall, canRaise, minTo: canRaise ? Math.min(fullMin, maxTo) : null,
    maxTo, wager, current: hand.current, increment: hand.increment,
    aggressive: hand.current ? 'raise' : 'bet'
  };
}

export function actionKey(action) {
  return action.type === 'raise' ? 'raise:' + action.to : action.type;
}

export function applyAction(session, action) {
  applyBettingAction(session, action, false);
}

function applyBettingAction(session, action, searching) {
  const hand = session.hand;
  const seat = hand.actor;
  const legal = legalActions(session);
  if (!legal) throw new Error('There is no pending action.');
  const { type, to } = action;
  if (type === 'check' && legal.toCall || type === 'call' && !legal.toCall ||
      type === 'raise' && (!legal.canRaise || !Number.isSafeInteger(to) || to < legal.minTo || to > legal.maxTo) ||
      !['fold', 'check', 'call', 'raise'].includes(type)) throw new Error('That action is unavailable.');

  const before = searching ? 0 : potSize(hand.contributions);
  const stack = session.players[seat].stack;
  const faced = legal.toCall;
  hand.pending = hand.pending.filter(other => other !== seat);
  if (type === 'fold') hand.folded[seat] = true;
  if (type === 'call') commit(session, seat, faced);
  if (type === 'raise') {
    commit(session, seat, to - hand.wagers[seat]);
    hand.increment = Math.max(hand.increment, to - hand.current);
    hand.current = to;
    hand.pending = hand.seats.filter(other => other !== seat && able(session, other) && hand.wagers[other] < to);
  }
  hand.lastFaced[seat] = hand.current;
  if (!searching) {
    const item = {
      seat, name: session.players[seat].name, street: hand.street, type, to: hand.wagers[seat],
      paid: stack - session.players[seat].stack, pot: before, faced, stack
    };
    hand.history.push(item);
    hand.latest[seat] = item;
  }
  advance(session, seat, searching);
}

function finishBetting(session, searching) {
  if (searching) session.hand.actor = null;
  else settle(session);
}

function advance(session, after, searching = false) {
  const hand = session.hand;
  if (active(session).length === 1) return finishBetting(session, searching);
  const actors = active(session).filter(seat => able(session, seat));
  hand.pending = hand.pending.filter(seat => actors.includes(seat));
  if (actors.length <= 1) {
    const liveWager = Math.max(...active(session).filter(seat => seat !== actors[0]).map(seat => hand.wagers[seat]));
    if (actors.length === 1 && hand.wagers[actors[0]] < liveWager) {
      hand.current = liveWager;
      hand.actor = actors[0];
      return;
    }
    if (searching) hand.street = 3;
    else while (hand.street < 3) reveal(hand);
    return finishBetting(session, searching);
  }
  if (hand.pending.length) {
    hand.actor = nextSeat(after, hand.pending);
    return;
  }
  if (hand.street === 3) return finishBetting(session, searching);
  if (searching) hand.street++;
  else reveal(hand);
  hand.wagers.fill(0);
  hand.lastFaced.fill(null);
  if (!searching) hand.latest.fill(null);
  hand.current = 0;
  hand.increment = session.bb;
  hand.pending = actors;
  hand.actor = nextSeat(session.button, actors);
}

function reveal(hand) {
  hand.street++;
  hand.deck.pop();
  const count = hand.street === 1 ? 3 : 1;
  for (let index = 0; index < count; index++) hand.board.push(hand.deck.pop());
}

export const potSize = contributions => contributions.reduce((sum, amount) => sum + amount, 0);

export function rakeAmount(gross, street, rake) {
  if (!rake || street === 0) return 0;
  const full = Math.floor(gross / 10_000) * rake.basisPoints;
  const remainder = Math.floor((gross % 10_000) * rake.basisPoints / 10_000);
  return Math.min(rake.cap, full + remainder);
}

export function returnUncalled(contributions) {
  const sorted = contributions.map((amount, seat) => ({ amount, seat })).sort((a, b) => b.amount - a.amount);
  const amount = sorted[0].amount - sorted[1].amount;
  if (!amount) return null;
  return { seat: sorted[0].seat, amount };
}

export function potLayers(contributions, activeSeats, rake = 0, merge = true) {
  const layers = [];
  const levels = [...new Set(contributions.filter(Boolean))].sort((a, b) => a - b);
  let previous = 0;
  const gross = rake ? potSize(contributions) : 0;
  let total = 0;
  let taken = 0;
  for (const level of levels) {
    const participants = contributions.map((amount, seat) => amount >= level ? seat : null).filter(seat => seat !== null);
    const eligible = participants.filter(seat => activeSeats.includes(seat));
    const size = (level - previous) * participants.length;
    previous = level;
    if (!eligible.length) throw new Error('Pot has no eligible player.');
    total += size;
    const nextTaken = rake ? (total === gross ? rake : Math.floor(rake * (total / gross))) : 0;
    const net = size - (nextTaken - taken);
    const last = layers.at(-1);
    // Eligibility only shrinks, so equal counts mean both layers belong to the same pot.
    if (merge && last?.eligible.length === eligible.length) last.size += net;
    else layers.push({ size: net, eligible });
    taken = nextTaken;
  }
  return layers;
}

export function awardPots(contributions, activeSeats, ranks, button, rake = 0, merge = true) {
  const payouts = contributions.map(() => 0);
  const pots = [];
  for (const { size, eligible } of potLayers(contributions, activeSeats, rake, merge)) {
    const best = Math.max(...eligible.map(seat => ranks[seat]));
    const winners = eligible.filter(seat => ranks[seat] === best);
    winners.sort((a, b) => ((a - button + MAX_SEATS - 1) % MAX_SEATS) - ((b - button + MAX_SEATS - 1) % MAX_SEATS));
    winners.forEach((seat, index) => {
      payouts[seat] += Math.floor(size / winners.length) + Number(index < size % winners.length);
    });
    pots.push({ size, winners });
  }
  return { payouts, pots };
}

function settle(session) {
  const hand = session.hand;
  const left = active(session);
  const showdown = left.length > 1;
  const ranks = hand.contributions.map(() => 0);
  if (showdown) for (const seat of left) ranks[seat] = rankHand([...hand.hole[seat], ...hand.board]);

  const refund = returnUncalled(hand.contributions);
  if (refund) {
    session.players[refund.seat].stack += refund.amount;
    hand.contributions[refund.seat] -= refund.amount;
  }
  const rake = rakeAmount(potSize(hand.contributions), hand.street, session.rake);
  // Older recordings reconstruct stack sizes from their original payouts.
  const { payouts, pots } = awardPots(hand.contributions, left, ranks, session.button, rake, session.mergePotLayers === true);
  for (const seat of hand.seats) session.players[seat].stack += payouts[seat];
  hand.actor = null;
  hand.pending = [];
  hand.result = { showdown, payouts, pots, refund, ranks, revealed: showdown ? left : [], names: ranks.map(rank => rank ? handName(rank) : null) };
  if (session.rake) hand.result.rake = rake;
  const stack = session.players[HERO].stack;
  session.stats.peak = Math.max(session.stats.peak, stack);
  if (session.target && stack >= session.target) session.status = 'won';
  if (!stack) session.status = 'busted';
}

export function informationSet(session, seat = session.hand.actor) {
  const hand = session.hand;
  if (seat === null || seat !== hand.actor) throw new Error('An information set is available only for the acting player.');
  return {
    seat, hole: [...hand.hole[seat]], board: [...hand.board], street: hand.street, bb: session.bb,
    button: session.button, seats: [...hand.seats], rivals: active(session).filter(other => other !== seat).sort((a, b) => (a - seat + MAX_SEATS) % MAX_SEATS - (b - seat + MAX_SEATS) % MAX_SEATS),
    stacks: session.players.map(player => player?.stack ?? 0), wagers: [...hand.wagers],
    contributions: [...hand.contributions], legal: legalActions(session),
    rake: session.rake ? { ...session.rake } : undefined,
    mergePotLayers: session.mergePotLayers === true,
    pending: [...hand.pending], lastFaced: [...hand.lastFaced],
    handNumber: session.handNumber, history: hand.history.map(record => ({ ...record }))
  };
}

function calledRiverSeat(hand, revealed) {
  if (!hand.result?.showdown || !hand.result.revealed.includes(HERO)) return null;
  const index = hand.history.findLastIndex(move => move.street === 3 && move.type === 'raise');
  const bet = hand.history[index];
  if (!bet || bet.seat === HERO || revealed.includes(bet.seat) || !hand.result.revealed.includes(bet.seat)) return null;
  const called = hand.history.slice(index + 1).some(move => move.seat === HERO && move.type === 'call');
  return called ? bet.seat : null;
}

export function tableView(session, { revealAll = false, showCalledHand = false } = {}) {
  const hand = session.hand;
  const { result } = hand;
  const showdownSeats = result?.showdown ? result.revealed : [];
  // Stacks already include payouts. Exclude those to check for a matched all-in.
  const calledAllIn = showdownSeats.some(seat => session.players[seat].stack === result.payouts[seat]);
  const automatic = calledAllIn ? showdownSeats : showdownSeats.filter(seat => result.payouts[seat] > 0);
  const calledSeat = calledAllIn || revealAll ? null : calledRiverSeat(hand, automatic);
  const calledHandShown = showCalledHand && calledSeat !== null;
  const revealed = calledHandShown ? [...automatic, calledSeat] : automatic;
  const seats = session.players.map((player, seat) => player ? {
    ...player, seat, folded: hand.folded[seat], wager: result ? 0 : hand.wagers[seat], latest: hand.latest[seat],
    cards: revealAll || seat === HERO || revealed.includes(seat) ? [...hand.hole[seat]] : null,
    role: seat === session.button ? seat === hand.small ? 'D/SB' : 'D' : seat === hand.small ? 'SB' : seat === hand.big ? 'BB' : null
  } : null);
  const visibleResult = result && {
    ...result, revealed,
    names: result.names.map((name, seat) => seats[seat]?.cards ? name : null),
    ranks: result.names.map((_, seat) => seats[seat]?.cards ? result.ranks?.[seat] ?? 0 : 0)
  };
  return { seats, pot: potSize(hand.contributions), board: [...hand.board], street: hand.street, actor: hand.actor,
    result: visibleResult, canShowCalledHand: calledSeat !== null && !calledHandShown, calledHandShown };
}

// Public betting state for a search branch. No hole cards or deck are involved.
export function searchPosition(info) {
  const live = [info.seat, ...info.rivals];
  return {
    bb: info.bb, button: info.button, rake: info.rake, mergePotLayers: info.mergePotLayers,
    players: info.stacks.map(stack => ({ stack })),
    hand: {
      seats: info.seats, actor: info.seat, street: info.street, pending: info.pending,
      lastFaced: info.lastFaced, current: info.legal.current, increment: info.legal.increment,
      contributions: info.contributions, wagers: info.wagers,
      folded: info.stacks.map((_, seat) => !live.includes(seat))
    }
  };
}

export function searchStep(position, action) {
  const hand = position.hand;
  const branch = {
    ...position, players: position.players.map(player => ({ stack: player.stack })),
    hand: { ...hand, contributions: [...hand.contributions], wagers: [...hand.wagers],
      folded: [...hand.folded], lastFaced: [...hand.lastFaced] }
  };
  applyBettingAction(branch, action, true);
  return branch;
}
