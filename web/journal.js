import { applyAction, CASH_BIG_BLIND, CASH_SMALL_BLIND, CASH_STACK, HERO, MAX_SEATS, nextHand, potSize, rakeAmount, tableView, validRake } from './engine.js';

export const LOG_LIMIT = 10;
export const LOG_FORMAT = 'riverline-session-v1';
const checkpoints = new WeakMap();
const summaries = new WeakMap();

export function startJournal(session, id, started = Date.now()) {
  const log = { format: LOG_FORMAT, id, started, ended: null, outcome: null,
    origin: structuredClone(session), hands: [{ moves: [], reviews: [] }] };
  return log;
}

export function pushHand(log, session) {
  log.hands.push({ moves: [], reviews: [] });
  const frames = checkpoints.get(log);
  if (frames?.length === log.hands.length - 1) frames.push(structuredClone(session));
}

function playFrom(frame, record, step) {
  const session = structuredClone(frame);
  for (let index = 0; index < step; index++) applyAction(session, record.moves[index]);
  return session;
}

export function handNumber(log, index) {
  return log.origin.handNumber + index;
}

export function replayHand(log, index, step = log.hands[index].moves.length) {
  let frames = checkpoints.get(log);
  if (!frames) checkpoints.set(log, frames = [log.origin]);
  while (frames.length <= index) {
    const previous = log.hands[frames.length - 1];
    const next = playFrom(frames.at(-1), previous, previous.moves.length);
    if (!nextHand(next)) throw new Error('A recorded hand cannot be followed by another deal.');
    frames.push(next);
  }
  return playFrom(frames[index], log.hands[index], step);
}

export function canReviewHoleCards(session, log, index, step) {
  const record = log?.hands[index];
  return Boolean(session && record && step === record.moves.length && (session.hand.result || log.outcome));
}

export function recordCalledHandReveal(log, session) {
  const record = log?.hands.at(-1);
  if (!record || record.calledHandShown || !session || !tableView(session).canShowCalledHand) return false;
  record.calledHandShown = true;
  return true;
}

function dealtCards(session) {
  return session.hand.seats.map(seat => ({
    seat, name: session.players[seat].name, cards: [...session.hand.hole[seat]]
  }));
}

export function recordedHoleCards(log, index, session) {
  return log.hands[index].holeCards ?? dealtCards(session ?? replayHand(log, index, 0));
}

export function finishJournal(log, outcome, ended = Date.now()) {
  for (const [index, record] of log.hands.entries()) record.holeCards = recordedHoleCards(log, index);
  log.outcome = outcome;
  log.ended = ended;
}

export function exportJournal(log) {
  return JSON.stringify({ ...log, hands: log.hands.map((hand, index) => ({
    ...hand, holeCards: recordedHoleCards(log, index)
  })) });
}

export function retainLog(logs, log) {
  const ordered = logs.filter(item => item.id !== log.id);
  // Keep the file just opened at the top, even if it was exported long ago.
  return [log, ...ordered].slice(0, LOG_LIMIT);
}

export function saveReview(record, step, info, result, feedback) {
  const { rows, equity, model } = result;
  record.reviews.push({ step, street: info.street, pot: potSize(info.contributions),
    owed: info.legal.toCall, current: info.legal.current,
    equity, loss: feedback.loss, chosen: feedback.chosen, best: result.best, model,
    rows: rows.map(({ action, ev, frequency }) => ({ action, ev, frequency })) });
  delete record.pending;
}

export function handStats(session, record, step = record.moves.length) {
  const { hand, bb } = session;
  const moves = hand.history.filter(move => move.seat === HERO);
  const preflop = moves.filter(move => move.street === 0);
  const showdown = hand.result?.revealed.includes(HERO) ?? false;
  const flop = hand.board.length >= 3 && !preflop.some(move => move.type === 'fold');
  const end = session.players[HERO].stack;
  const paid = hand.result?.payouts[HERO] ?? 0;
  const refund = hand.result?.refund?.seat === HERO ? hand.result.refund.amount : 0;
  const net = hand.result ? paid - hand.contributions[HERO] : null;
  const start = end + hand.contributions[HERO] - paid;
  const reviews = record.reviews.filter(review => review.step <= step);
  return {
    bb, start, stack: end, net, paid, refund, flop, showdown,
    settled: Boolean(hand.result), vpip: preflop.some(move => ['call', 'raise'].includes(move.type)),
    pfr: preflop.some(move => move.type === 'raise'),
    raises: moves.filter(move => move.type === 'raise').length,
    calls: moves.filter(move => move.type === 'call').length,
    checks: moves.filter(move => move.type === 'check').length,
    folds: moves.filter(move => move.type === 'fold').length,
    street: hand.street, pot: potSize(hand.contributions), rake: hand.result?.rake ?? 0, reviews, actions: hand.history,
    evLoss: reviews.reduce((sum, review) => sum + review.loss, 0)
  };
}

export function sessionStats(log, index = log.hands.length - 1, current, step) {
  let cached = summaries.get(log);
  if (!cached) summaries.set(log, cached = []);
  for (let hand = cached.length; hand < index; hand++) {
    const record = log.hands[hand];
    cached.push(handStats(replayHand(log, hand), record));
  }
  const record = log.hands[index];
  const latest = handStats(current ?? replayHand(log, index, step), record, step);
  const hands = [...cached.slice(0, index), latest];
  const completed = hands.filter(hand => hand.settled);
  const count = key => completed.reduce((sum, hand) => sum + Number(hand[key]), 0);
  const sum = key => hands.reduce((total, hand) => total + hand[key], 0);
  const annotated = hands.flatMap((hand, index) => hand.reviews.map(review => ({
    ...review, hand: handNumber(log, index), index
  })));
  return {
    hand: latest, hands: hands.length, dealt: completed.length, start: hands[0].start,
    stack: latest.stack, net: count('net'), bb: latest.bb, rake: sum('rake'), wins: completed.filter(hand => hand.paid > 0).length,
    pastStacks: [hands[0].start, ...completed.map(hand => hand.stack)],
    vpip: count('vpip'), pfr: count('pfr'), flop: count('flop'), showdown: count('showdown'),
    showdownWins: completed.filter(hand => hand.showdown && hand.paid > 0).length,
    raises: sum('raises'), calls: sum('calls'), checks: sum('checks'), folds: sum('folds'),
    reviews: annotated.length, evLoss: sum('evLoss'),
    leaks: annotated.filter(review => review.loss >= .35 * latest.bb).sort((a, b) => b.loss - a.loss).slice(0, 5)
  };
}

const isInt = (value, min, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && value >= min && value <= max;
const seatId = seat => isInt(seat, 0, MAX_SEATS - 1);
const cardId = card => isInt(card, 0, 51);
const action = item => item && ['fold', 'check', 'call', 'raise'].includes(item.type) &&
  (item.type !== 'raise' || isInt(item.to, 1));
const boundedText = (value, max) => typeof value === 'string' && value.length <= max;
const slots = (list, check) => Array.isArray(list) && list.length === MAX_SEATS && list.every(check);
const amount = value => isInt(value, 0);
const nullableAmount = value => value === null || amount(value);

function validOrigin(session) {
  if (!session) return false;
  const cash = session.mode === 'cash';
  const validRules = cash ? session.target === undefined && session.status !== 'won' && validRake(session.rake) &&
    session.bb === CASH_BIG_BLIND && session.sb === CASH_SMALL_BLIND && session.startingStack === CASH_STACK :
    session.mode === 'simulation' && isInt(session.target, 1_000_000, 10_000_000_000) && session.rake === undefined;
  if (!validRules || (session.mergePotLayers !== undefined && typeof session.mergePotLayers !== 'boolean') ||
      !['playing', 'won', 'busted'].includes(session.status) || !isInt(session.seed, 0, 0xffffffff) ||
      !isInt(session.bb, 1) || !isInt(session.sb, 1, session.bb) ||
      !isInt(session.startingStack, 1) || !isInt(session.handNumber, 1) ||
      !isInt(session.maxOpponents, 1, MAX_SEATS - 1) || !isInt(session.nextIdentity, 0) ||
      !session.stats || !amount(session.stats.peak) || !Array.isArray(session.joins) || !Array.isArray(session.leaves) ||
      !slots(session.players, player => player === null || player && isInt(player.id, -1) &&
        boundedText(player.name, 40) && amount(player.stack)) || !session.players[HERO]) return false;
  const h = session.hand;
  if (!h || !Array.isArray(h.seats) || h.seats.length < 2 || !h.seats.includes(HERO) ||
      new Set(h.seats).size !== h.seats.length ||
      !h.seats.every(seat => seatId(seat) && session.players[seat]) ||
      session.players.some((player, seat) => player && !h.seats.includes(seat)) ||
      ![session.button, h.small, h.big].every(seat => h.seats.includes(seat)) ||
      !isInt(h.street, 0, 3) || !amount(h.current) || !isInt(h.increment, 1) ||
      !Array.isArray(h.pending) || !h.pending.every(seat => h.seats.includes(seat)) ||
      !(h.actor === null || h.seats.includes(h.actor)) ||
      !slots(h.folded, value => typeof value === 'boolean') ||
      !slots(h.contributions, amount) || !slots(h.wagers, amount) || !slots(h.lastFaced, nullableAmount) ||
      !slots(h.latest, value => value === null || validMove(value)) ||
      !Array.isArray(h.history) || !h.history.every(validMove) ||
      !Array.isArray(h.deck) || !Array.isArray(h.board) || h.board.length !== [0, 3, 4, 5][h.street] ||
      !slots(h.hole, (value, seat) => h.seats.includes(seat) ? Array.isArray(value) && value.length === 2 : value === null)) return false;
  const cards = [...h.deck, ...h.board, ...h.hole.filter(Boolean).flat()];
  if (!cards.every(cardId) || new Set(cards).size !== cards.length) return false;
  const result = h.result;
  return result === null && h.actor !== null && session.status === 'playing' ||
    result && h.actor === null && typeof result.showdown === 'boolean' && slots(result.payouts, amount) &&
    Array.isArray(result.revealed) && result.revealed.every(seat => h.seats.includes(seat)) &&
    slots(result.names, name => name === null || boundedText(name, 40)) &&
    (!cash || result.rake === rakeAmount(potSize(h.contributions), h.street, session.rake) &&
      potSize(result.payouts) + result.rake === potSize(h.contributions)) &&
    (result.refund === null || result.refund && seatId(result.refund.seat) && amount(result.refund.amount));
}

function validMove(move) {
  return action(move) && seatId(move.seat) && isInt(move.street, 0, 3) &&
    boundedText(move.name, 40) && ['to', 'paid', 'pot', 'faced', 'stack'].every(key => amount(move[key]));
}

function validReview(review) {
  return review && isInt(review.street, 0, 3) && amount(review.pot) && amount(review.owed) &&
    (review.current === undefined || amount(review.current)) &&
    Number.isFinite(review.equity) && review.equity >= 0 && review.equity <= 1 &&
    Number.isFinite(review.loss) && review.loss >= 0 && action(review.chosen) && action(review.best) &&
    boundedText(review.model, 80) && Array.isArray(review.rows) && review.rows.length <= 20 &&
    review.rows.every(row => row && action(row.action) && Number.isFinite(row.ev) &&
      Number.isFinite(row.frequency) && row.frequency >= 0 && row.frequency <= 1);
}

export function importJournal(text) {
  const log = JSON.parse(text);
  if (!log || log.format !== LOG_FORMAT || typeof log.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(log.id) ||
      !isInt(log.started, 0, 8.64e15) || !isInt(log.ended, log.started, 8.64e15) ||
      !['won', 'busted', 'ended'].includes(log.outcome) || !validOrigin(log.origin) ||
      !Array.isArray(log.hands) || !log.hands.length) throw new Error('This file is not a Riverline session log.');
  let last;
  for (const [index, hand] of log.hands.entries()) {
    if (!hand || !Array.isArray(hand.moves) || !hand.moves.every(action) ||
        (hand.calledHandShown !== undefined && typeof hand.calledHandShown !== 'boolean') ||
        !Array.isArray(hand.reviews) || !hand.reviews.every(review =>
          validReview(review) && isInt(review.step, 1, hand.moves.length))) {
      throw new Error('The log contains an invalid hand or decision.');
    }
    delete hand.pending;
    last = replayHand(log, index);
    if (!last.hand.deck.every(cardId) || last.hand.history.some(move => !validMove(move))) {
      throw new Error('The log contains an invalid replay.');
    }
    const expected = dealtCards(last);
    if (hand.holeCards !== undefined && (!Array.isArray(hand.holeCards) ||
        hand.holeCards.length !== expected.length ||
        expected.some((row, index) => {
          const saved = hand.holeCards[index];
          return !saved || saved.seat !== row.seat || saved.name !== row.name ||
            !Array.isArray(saved.cards) || saved.cards.length !== 2 ||
            row.cards.some((card, index) => card !== saved.cards[index]);
        }))) throw new Error('The recorded hole cards do not match the replay.');
    hand.holeCards = expected;
  }
  if (log.outcome !== 'ended' && last.status !== log.outcome) throw new Error('The replay does not match the recorded outcome.');
  return log;
}
