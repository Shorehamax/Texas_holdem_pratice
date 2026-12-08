import { RANKS, SUITS } from './cards.js';
import { TableAudio } from './audio.js';
import { animateDisclosure } from './disclosure.js';
import { HAND_GUIDE, chipBreakdown, normalizeSettings, playerCombination, tableMoney, winningCombinations } from './presentation.js';
import { CASH_BIG_BLIND, CASH_SMALL_BLIND, HERO, STREETS, actionKey, applyAction, createSession, informationSet, legalActions, nextHand, potSize, tableView } from './engine.js';

import { canReviewHoleCards, finishJournal, handNumber, pushHand, recordCalledHandReveal, recordedHoleCards, replayHand, retainLog, saveReview, startJournal } from './journal.js';
import { readJournalStore, writeJournalStore } from './journal-store.js';
import { createStatsPanel } from './stats-ui.js';

const $ = id => document.getElementById(id);
const KEY = 'riverline-session-v1';
const PREFERENCES = 'riverline-table-settings-v1';
const MONEY = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const CENTS = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
const dollar = cents => (cents % 100 === 0 ? MONEY : CENTS).format(cents / 100);
const signed = cents => (cents < 0 ? '−' : cents > 0 ? '+' : '') + dollar(Math.abs(cents));
const bbValue = value => (value >= 0 ? '+' : '−') + Math.abs(value).toFixed(2) + ' bb';
const escape = value => String(value).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
const seatColumns = [50, 12, 19, 50, 81, 88];
const colors = ['#365447', '#555242', '#4d5251', '#36585a', '#504335', '#4e5141'];

let session = null;
let runtime = '';
let generation = 0;
let processing = false;
let journal = null;
let archives = [];
let replay = null;
let storageError = '';
let statsPanel;
let replayTimer;
let boardKey = '';
const seatMarkupBySlot = new Map();
let collectedKey = '';
let guideKey = '';
let finishTimer;
let preferences = readPreferences();
const tableAudio = new TableAudio(preferences);
let potKey = '';
let chipMovement = null;
let error = '';
let requestId = 0;
let worker = null;
const pending = new Map();

function readPreferences() {
  try { return normalizeSettings(JSON.parse(localStorage.getItem(PREFERENCES))); }
  catch { return normalizeSettings(null); }
}

function storePreferences() {
  try { localStorage.setItem(PREFERENCES, JSON.stringify(preferences)); }
  catch { /* preferences still apply for the current tab */ }
}

function getWorker() {
  if (worker) return worker;
  const channel = new Worker(new URL('./strategy-worker.js', import.meta.url), { type: 'module' });
  worker = channel;
  channel.addEventListener('message', async ({ data }) => {
    if (worker !== channel) return;
    if (data.type === 'rank') {
      const recipient = channel;
      let result = null;
      try { result = await window.riverlineDesktop?.rank(data.cards); } catch { /* built-in CPU fallback */ }
      if (worker === recipient) recipient.postMessage({ type: 'rank-result', request: data.request, result });
      return;
    }
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if (data.type === 'failure') request.reject(new Error(data.message));
    else request.resolve(data);
  });
  channel.addEventListener('error', () => {
    if (worker !== channel) return;
    for (const request of pending.values()) request.reject(new Error('The strategy worker stopped.'));
    pending.clear();
    worker?.terminate();
    worker = null;
  });
  return worker;
}

function evaluate(info, action) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    pending.set(id, { resolve, reject });
    try { getWorker().postMessage({ type: 'analyze', id, info, action, native: Boolean(window.riverlineDesktop) }); }
    catch (error) { pending.delete(id); reject(error); }
  });
}

function persist(values) {
  return writeJournalStore(values).catch(() => {
    storageError = 'This browser could not save the stats. Export any logs you want to keep.';
    statsPanel?.refresh();
  });
}

function journalForStorage() {
  return journal?.outcome && !archives.some(log => log.id === journal.id) ? null : journal;
}

function save() {
  if (replay) return;
  const record = journal?.hands.at(-1);
  if (journal && !journal.outcome && session.status !== 'playing' && !record.pending) {
    archiveJournal(session.status);
  } else persist({ active: journalForStorage() });
}

function archiveJournal(outcome) {
  finishJournal(journal, outcome);
  const record = journal.hands.at(-1);
  if (record.pending) {
    record.unreviewed = (record.unreviewed ?? 0) + 1;
    delete record.pending;
  }
  archives = retainLog(archives, journal);
  return persist({ active: journal, logs: archives });
}

async function restore() {
  try {
    const saved = await readJournalStore();
    archives = saved.logs;
    journal = saved.active;
    if (journal) {
      session = replayHand(journal, journal.hands.length - 1);
      return;
    }
  } catch {
    storageError = 'Saved stats could not be loaded. You can still play and export new logs.';
    journal = null;
  }
  try {
    const old = JSON.parse(localStorage.getItem(KEY))?.session;
    if (old?.mode !== 'simulation' || !old.players?.[HERO] || !old.hand?.seats?.includes(HERO)) return;
    session = old;
    journal = startJournal(old, crypto.randomUUID());
    if (session.status !== 'playing') await archiveJournal(session.status);
    else await persist({ active: journal });
    if (!storageError) localStorage.removeItem(KEY);
  } catch { /* A damaged legacy save leaves the setup available. */ }
}

function publicMove(move) {
  if (move.type === 'raise') return (move.paid === move.stack ? 'All-in to ' : move.faced ? 'Raise to ' : 'Bet ') + dollar(move.to);
  if (move.type === 'call') return (move.paid === move.stack ? 'All-in call ' : 'Call ') + dollar(move.paid);
  return move.type === 'check' ? 'Check' : 'Fold';
}

function chipsMarkup(amount, context) {
  const piles = chipBreakdown(amount);
  if (!piles.length) return '';
  const description = piles.map(({ count, value }) => count + ' × ' + dollar(value)).join(', ');
  const label = context + ' ' + dollar(amount) + ' · ' + description;
  return '<span class="chip-tray" data-chip-cents="' + amount +
    '" role="img" aria-label="' + escape(label) + '" title="' + escape(label) + '">' +
    piles.map(pile => {
      const height = Math.min(pile.count, 5);
      return '<span class="denomination chip-tone-' + pile.color + '" data-denomination="' + pile.value +
        '" data-count="' + pile.count + '" style="--layers:' + height + '" aria-hidden="true">' +
        '<span class="chip-disc"></span>' + (pile.count > height ? '<span class="chip-count">×' + pile.count + '</span>' : '') +
        '</span>';
    }).join('') + '</span>';
}

function cardMarkup(card, kind = 'empty', index = null, highlight = '') {
  if (card === null && kind === 'empty') return '<span class="card empty" aria-hidden="true"></span>';
  if (card === null) return '<span class="card back" aria-label="Face-down card"></span>';
  const suit = Math.floor(card / 13);
  const value = RANKS[card % 13];
  const name = ({ T: 'Ten', J: 'Jack', Q: 'Queen', K: 'King', A: 'Ace' })[value] ?? value;
  const suitName = ['spades', 'hearts', 'diamonds', 'clubs'][suit];
  const classes = ['card', (suit === 1 || suit === 2) && 'red', index !== null && 'arrive',
    highlight && 'is-' + highlight].filter(Boolean).join(' ');
  return '<span class="' + classes + '"' + (index !== null ? ' style="--delay:' + (index * 52) + 'ms"' : '') +
    ' role="img" data-card-name="' + name + ' of ' + suitName + '" data-highlight="' + highlight + '" aria-label="' + name + ' of ' + suitName + highlightLabel(highlight) + '"><b>' + (value === 'T' ? '10' : value) +
    '</b><i class="card-corner" aria-hidden="true">' + SUITS[suit] + '</i><i class="card-pip" aria-hidden="true">' + SUITS[suit] + '</i></span>';
}

function highlightLabel(highlight) {
  return ({
    made: ', part of your combination',
    kicker: ', your kicker',
    'opponent-made': ', part of an opponent’s winning combination',
    'opponent-kicker': ', an opponent’s winning kicker',
    'shared-made': ', part of your combination and an opponent’s winning combination',
    'shared-kicker': ', shared kicker'
  })[highlight] ?? '';
}

function highlightOf(card, combo) {
  return combo?.made.includes(card) ? 'made' : combo?.cards.includes(card) ? 'kicker' : '';
}

function boardHighlight(card, combo, winners) {
  if (!preferences.highlight) return '';
  const own = highlightOf(card, combo);
  const hands = [...winners.values()];
  const opponent = hands.some(hand => hand.made.includes(card)) ? 'made' :
    hands.some(hand => hand.cards.includes(card)) ? 'kicker' : '';
  if (!opponent) return own;
  if (own) return own === 'made' || opponent === 'made' ? 'shared-made' : 'shared-kicker';
  return 'opponent-' + opponent;
}

function updateCardHighlight(card, highlight) {
  const previous = card.dataset.highlight ?? '';
  if (previous === highlight) return;
  if (previous) card.classList.remove('is-' + previous);
  if (highlight) card.classList.add('is-' + highlight);
  card.dataset.highlight = highlight;
  card.setAttribute('aria-label', card.dataset.cardName + highlightLabel(highlight));
}

function renderBoard(view, combo, winners, handKey) {
  const board = view?.board ?? [];
  const boardNode = $('board');
  if (handKey !== boardKey) boardNode.replaceChildren();
  for (let index = 0; index < 5; index++) {
    const card = board[index] ?? null;
    const highlight = boardHighlight(card, combo, winners);
    const existing = boardNode.children[index];
    if (existing?.dataset.card === String(card)) {
      updateCardHighlight(existing, highlight);
      continue;
    }
    const template = document.createElement('template');
    template.innerHTML = cardMarkup(card, 'empty', card !== null ? index : null, highlight);
    const next = template.content.firstChild;
    next.dataset.card = String(card);
    if (existing) existing.replaceWith(next);
    else boardNode.append(next);
  }
  boardKey = handKey;
}

function seatMarkup(player, index, slot, view, combo, winningHand, revealAll) {
  const style = ' data-slot="' + slot + '" style="--x:' + seatColumns[slot] + '%;--avatar:' + colors[index] + '"';
  if (!player) {
    return index === HERO
      ? '<div class="seat empty-seat"' + style + '><div class="seat-body"><span class="seat-name">Your seat</span></div></div>'
      : '';
  }
  const facing = view.actor === index;
  const paid = view.result?.payouts[index] ?? 0;
  const shown = player.cards ?? (!player.folded && !view.result ? [null, null] : null);
  const allIn = !view.result && !player.stack && !player.folded;
  const classes = ['seat', index === HERO && 'hero', facing && 'active', paid && 'winner', winningHand && 'opponent-winner', allIn && 'all-in',
    player.folded && 'folded', revealAll && 'cards-revealed', shown && 'has-cards'].filter(Boolean).join(' ');
  const role = player.role ? '<span class="seat-role" aria-label="' +
    ({ D: 'Dealer button', 'D/SB': 'Dealer button and small blind', SB: 'Small blind', BB: 'Big blind' })[player.role] +
    '">' + (player.role === 'D/SB' ? 'D' : player.role) + '</span>' : '';
  const resultLabel = player.folded ? 'Folded' : view.result?.names[index] ?? (view.result?.showdown && !player.cards ? 'Mucked' : null);
  const label = paid ? '+' + dollar(paid) + (winningHand ? ' · ' + winningHand.name : '') : view.result ? resultLabel :
    allIn ? player.latest?.type === 'call' ? 'All-in call' : 'All-in' : player.latest ? publicMove(player.latest) : null;
  const action = label ? '<span class="seat-action" title="' + escape(label) + '">' + escape(label) + '</span>' : '';
  const wagerAction = allIn ? 'All-in' : player.latest?.type === 'raise' ? (player.latest.faced ? 'Raise' : 'Bet') :
    player.latest?.type === 'call' ? 'Call' : player.folded ? 'Fold' : '';
  const wagerAmount = dollar(player.wager);
  const wager = player.wager ? '<div class="table-wager" data-slot="' + slot + '">' +
    (preferences.chips ? chipsMarkup(player.wager, player.name + ' wager') : '') +
    '<strong title="' + escape(label ?? wagerAmount) + '" aria-label="' +
    escape(player.name + (wagerAction ? ' · ' + wagerAction : ' wager') + ' ' + wagerAmount) + '">' +
    (wagerAction ? '<span class="wager-action">' + wagerAction + '</span>' : '') +
    '<span class="wager-amount' + (wagerAmount.length > 10 ? ' long-amount' : '') + '">' + wagerAmount + '</span></strong></div>' : '';
  const cards = shown ? '<div class="hole">' + shown.map(card => {
    const mark = preferences.highlight && highlightOf(card, index === HERO ? combo : winningHand);
    return cardMarkup(card, 'back', null, mark && index !== HERO ? 'opponent-' + mark : mark);
  }).join('') + '</div>' : '';
  const avatar = shown ? '' : '<span class="avatar" aria-hidden="true">' + escape(player.name[0]) + '</span>';
  const stack = dollar(player.stack);
  return '<div class="' + classes + '"' + style + '>' + cards + '<div class="seat-body">' + avatar +
    '<span class="seat-name">' + escape(player.name) + '</span><span class="seat-stack' + (stack.length > 10 ? ' long-amount' : '') + '">' + stack + '</span>' +
    role + '</div>' + (action || wager ? '<div class="seat-meta">' + action + wager + '</div>' : '') + '</div>';
}

function syncSeatPart(parent, current, next, before = null) {
  if (current?.isEqualNode(next)) return;
  if (!next) current?.remove();
  else if (current) current.replaceWith(next);
  else parent.insertBefore(next, before);
}

function updateSeat(current, next, newHand) {
  if (current.className !== next.className) current.className = next.className;
  if (current.style.cssText !== next.style.cssText) current.style.cssText = next.style.cssText;

  const hole = current.querySelector('.hole');
  const nextHole = next.querySelector('.hole');
  const nextCards = [...(nextHole?.children ?? [])];
  if (!newHand && hole && nextHole && hole.children.length === nextCards.length &&
      nextCards.every((card, index) => card.dataset.cardName === hole.children[index].dataset.cardName)) {
    nextCards.forEach((card, index) => updateCardHighlight(hole.children[index], card.dataset.highlight ?? ''));
  } else if (nextHole) {
    nextHole.classList.add('fresh-hole');
    if (hole) hole.replaceWith(nextHole);
    else current.prepend(nextHole);
  } else {
    hole?.remove();
  }

  syncSeatPart(current, current.querySelector('.seat-body'), next.querySelector('.seat-body'));
  const meta = current.querySelector('.seat-meta');
  const nextMeta = next.querySelector('.seat-meta');
  if (meta && nextMeta) {
    const wager = meta.querySelector('.table-wager');
    syncSeatPart(meta, meta.querySelector('.seat-action'), nextMeta.querySelector('.seat-action'), wager);
    syncSeatPart(meta, wager, nextMeta.querySelector('.table-wager'));
  } else {
    syncSeatPart(current, meta, nextMeta);
  }
}

function resultText(view) {
  const { result } = view;
  const winners = view.seats.filter((player, seat) => player && result.payouts[seat] > 0);
  if (!winners.length) return 'Hand complete';
  if (winners.length === 1) {
    const player = winners[0];
    const hand = result.names[player.seat];
    return player.name + (player.seat === HERO ? ' win ' : ' wins ') + dollar(result.payouts[player.seat]) + (hand ? ' · ' + hand : ' · uncontested');
  }
  return winners.map(player => player.name + ' ' + dollar(result.payouts[player.seat])).join(' · ');
}

function renderTableMoney(money) {
  $('pot-label').textContent = money?.awarded ? 'Awarded' : 'Total pot';
  const value = dollar(money?.total ?? 0);
  $('pot-value').textContent = value;
  $('pot-value').classList.toggle('long-amount', value.length > 10);
  const newPotKey = (session?.handNumber ?? '') + ':' + (money?.total ?? 0) + ':' + money?.awarded;
  if (newPotKey !== potKey) {
    $('pot').classList.remove('pulse');
    requestAnimationFrame(() => $('pot').classList.add('pulse'));
    potKey = newPotKey;
  }

  const collected = money?.collected ?? 0;
  const showCollectedLabel = collected > 0 && money.total !== collected;
  const showCollectedChips = collected > 0 && preferences.chips;
  const newCollectedKey = [collected, showCollectedLabel, showCollectedChips].join(':');
  if (newCollectedKey !== collectedKey) {
    const pile = $('collected-pile');
    pile.hidden = !showCollectedChips && !showCollectedLabel;
    pile.innerHTML = (showCollectedChips ? chipsMarkup(collected, 'Collected pot') : '') +
      (showCollectedLabel ? '<span>Collected ' + dollar(collected) + '</span>' : '');
    collectedKey = newCollectedKey;
  }
}

function animateWager(seat, paid) {
  if (!preferences.chips || typeof seat?.animate !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const origin = seat.querySelector('.seat-stack');
  const destination = seat.querySelector('.table-wager .chip-tray') ?? $('collected-pile').querySelector('.chip-tray') ?? $('pot');
  const table = $('pot').closest('.table-layout');
  const start = origin.getBoundingClientRect();
  const end = destination.getBoundingClientRect();
  const bounds = table.getBoundingClientRect();
  const dx = end.left + end.width / 2 - start.left - start.width / 2;
  const dy = end.top + end.height / 2 - start.top - start.height / 2;
  const lift = Math.min(20, 6 + Math.hypot(dx, dy) * .12);

  const [pile] = chipBreakdown(paid);
  const flight = document.createElement('span');
  flight.className = 'denomination wager-flight chip-tone-' + pile.color;
  flight.setAttribute('aria-hidden', 'true');
  flight.style.setProperty('--layers', Math.min(3, pile.count));
  flight.style.left = start.left + start.width / 2 - bounds.left - 7 + 'px';
  flight.style.top = start.top + start.height / 2 - bounds.top - 4 + 'px';
  const disc = document.createElement('span');
  disc.className = 'chip-disc';
  flight.append(disc);
  table.append(flight);

  const position = (x, y, angle, scale) => 'translate(' + x + 'px, ' + y + 'px) rotate(' + angle + 'deg) scale(' + scale + ')';
  const animation = flight.animate([
    { transform: position(0, 0, 0, .76), opacity: .45 },
    { offset: .52, transform: position(dx * .58, dy * .58 - lift, dx < 0 ? -13 : 13, 1), opacity: 1 },
    { offset: .88, transform: position(dx, dy - 1, 0, 1.06), opacity: .95 },
    { transform: position(dx, dy, 0, .95), opacity: 0 }
  ], { duration: 440, easing: 'cubic-bezier(.22,.56,.34,1)', fill: 'both' });
  animation.finished.then(() => {
    const landed = flight.isConnected && destination.isConnected && destination.classList.contains('chip-tray');
    flight.remove();
    if (landed) destination.animate([
      { transform: 'scale(1.08)' },
      { transform: 'scale(1)' }
    ], { duration: 170, easing: 'ease-out' });
  }, () => flight.remove());
}

function renderCombination(combo, view) {
  $('current-hand').hidden = !combo;
  if (combo) {
    if ($('current-hand-name').textContent !== combo.name) $('current-hand-name').textContent = combo.name;
    const detail = combo.boardPlays ? 'Playing the board' : combo.combinations.length ? 'Best five cards' : 'Preflop';
    if ($('current-hand-detail').textContent !== detail) $('current-hand-detail').textContent = detail;
  }
  const newGuideKey = view ? view.seats[HERO].cards.join(',') + ':' + view.board.join(',') : '';
  if (newGuideKey === guideKey) return;
  const combinations = combo?.combinations ?? [];
  $('combination-summary').textContent = 'Your five-card combinations' + (combinations.length ? ' · ' + combinations.length : '');
  $('combination-empty').hidden = Boolean(combinations.length);
  $('combination-list').innerHTML = combinations.map((hand, index) =>
    '<li' + (index === 0 ? ' class="best-combination"' : '') + '><div class="mini-cards">' +
    hand.cards.map(card => cardMarkup(card)).join('') + '</div><span>' + hand.name +
    (index === 0 ? ' · Best hand' : '') + '</span></li>').join('');
  guideKey = newGuideKey;
}

function renderTable() {
  const revealAll = replay ? canReviewHoleCards(session, replay.log, replay.index, replay.step) : false;
  const showCalledHand = !replay && journal?.hands.at(-1)?.calledHandShown === true;
  const view = session ? tableView(session, { revealAll, showCalledHand }) : null;
  const combo = view ? playerCombination(view.seats[HERO].cards, view.board) : null;
  const winners = winningCombinations(view);
  const boardCombo = winners.size && !view.result.payouts[HERO] ? null : combo;
  const money = view ? tableMoney(session.hand) : null;
  const logical = view?.seats ?? Array(6).fill(null);
  const order = view?.seats.filter(Boolean).map(player => player.seat) ?? [];
  const mapped = order.length === 2 ? [0, 3] : order.length === 3 ? [0, 2, 4] :
    order.length === 4 ? [0, 1, 3, 5] : order.length === 5 ? [0, 1, 2, 4, 5] : [0, 1, 2, 3, 4, 5];
  const handKey = session ? (replay ? 'replay:' + replay.log.id : 'live:' + (journal?.id ?? session.seed)) + ':' + session.handNumber : '';
  const newHand = boardKey !== handKey;
  for (const [slot] of seatColumns.entries()) {
    const seat = view ? order[mapped.indexOf(slot)] : slot;
    const markup = seat === undefined ? '' : seatMarkup(logical[seat], seat, slot, view, combo, winners.get(seat), revealAll);
    const previous = seatMarkupBySlot.get(slot);
    if (previous?.markup === markup && !newHand) continue;
    if (markup === '') {
      previous?.node.remove();
      seatMarkupBySlot.delete(slot);
      continue;
    }
    const template = document.createElement('template');
    template.innerHTML = markup;
    const next = template.content.firstChild;
    if (previous) {
      updateSeat(previous.node, next, newHand);
    } else {
      next.querySelector('.hole')?.classList.add('fresh-hole');
      $('seats').append(next);
    }
    seatMarkupBySlot.set(slot, { markup, node: previous?.node ?? next });
  }
  $('hand-number').textContent = session ? 'HAND ' + String(session.handNumber).padStart(2, '0') : 'TABLE READY';
  $('blinds').textContent = dollar(session?.sb ?? CASH_SMALL_BLIND) + ' / ' + dollar(session?.bb ?? CASH_BIG_BLIND) + ' BLINDS';
  $('street-name').textContent = view ? view.result ? view.result.showdown ? 'Showdown' : 'Hand complete' : STREETS[view.street] : 'Waiting for a session';
  renderBoard(view, boardCombo, winners, handKey);
  renderTableMoney(money);
  if (chipMovement) {
    const { actor, paid } = chipMovement;
    chipMovement = null;
    animateWager(seatMarkupBySlot.get(mapped[order.indexOf(actor)])?.node, paid);
  }
  renderCombination(combo, view);
  const roster = session?.handNumber > 1 && (
    [...session.leaves.map(item => item.name + (item.busted ? ' busted' : ' left')), ...session.joins.map(name => name + ' joined')].join(' · ')
  );
  const status = error || (view?.result ? resultText(view) : roster) ||
    (!view ? 'Choose your table settings to deal in.' : view.actor === HERO ? (replay ? 'Your recorded turn.' : 'Action is on you.') : view.seats[view.actor]?.name + (replay ? ' to act.' : ' is thinking…'));
  if ($('table-note').textContent !== status) $('table-note').textContent = status;
  return view;
}

function showSessionFinish(status) {
  const won = status === 'won';
  const title = won ? 'Bankroll goal reached' : 'Out of chips';
  const stack = dollar(session.players[HERO].stack);
  const overlay = $('session-finish');
  overlay.dataset.outcome = status;
  $('finish-icon').textContent = won ? '♠' : '♦';
  $('finish-title').textContent = title;
  $('finish-stack').textContent = 'Final stack ' + stack;
  $('finish-announcement').textContent = title + '. Final stack ' + stack + '.';
  overlay.hidden = false;
  finishTimer = setTimeout(() => { overlay.hidden = true; }, 1550);
  tableAudio.play(won ? 'session-win' : 'session-loss', .16);
}

function playTableMove(action) {
  const oldStatus = session.status;
  const actor = session.hand.actor;
  const oldStreet = session.hand.street;
  const money = tableMoney(session.hand);
  applyAction(session, action);
  const { paid } = session.hand.history.at(-1);
  if (paid > 0) chipMovement = { actor, paid };
  const record = journal.hands.at(-1);
  record.moves.push(action);
  if (session.hand.result) record.holeCards = recordedHoleCards(journal, journal.hands.length - 1, session);
  if (actor === HERO) record.pending = record.moves.length;
  tableAudio.play(action.type === 'raise' || action.type === 'call' ? 'chips' : action.type);
  if (session.hand.street !== oldStreet) {
    if (money.wagers.some(Boolean)) tableAudio.play('sweep', .12);
    tableAudio.play('deal', .24);
  }
  if (oldStatus !== session.status) showSessionFinish(session.status);
  else if (session.hand.result) {
    tableAudio.play(session.hand.result.payouts[HERO] ? 'win' : 'sweep', .30);
  }
}

function renderActions(view) {
  $('action-dock').hidden = Boolean(replay);
  $('replay-dock').hidden = !replay;
  if (replay) {
    renderReplay();
    return;
  }
  const legal = session && session.hand.actor === HERO && !processing ? legalActions(session) : null;
  const result = session?.hand.result;
  const noAction = !legal || Boolean(result);
  $('fold').hidden = Boolean(result);
  $('passive').hidden = Boolean(result);
  $('show-raise').hidden = Boolean(result);
  const calledHand = $('show-called-hand');
  calledHand.hidden = !view?.canShowCalledHand && !view?.calledHandShown;
  calledHand.disabled = Boolean(view?.calledHandShown);
  calledHand.textContent = view?.calledHandShown ? 'Called hand shown' : 'Show called hand';
  $('next-hand').hidden = !result || session.status !== 'playing' || processing;
  $('retry').hidden = !error || !session || session.hand.actor === HERO || Boolean(result);
  $('fold').disabled = noAction || !legal.toCall;
  $('passive').disabled = noAction;
  $('show-raise').disabled = noAction || !legal.canRaise;
  if (noAction || !legal.canRaise) $('raise-controls').hidden = true;
  const call = legal?.toCall;
  $('passive').firstChild.textContent = call ? 'Call ' + dollar(call) + ' ' : 'Check ';
  $('show-raise').firstChild.textContent = legal?.aggressive === 'bet' ? 'Bet ' : legal?.aggressive === 'raise' ? 'Raise ' : 'Bet / Raise ';
  $('action-label').textContent = session?.status === 'won' ? 'GOAL REACHED' : session?.status === 'busted' ? 'SESSION ENDED' : 'YOUR ACTION';
  $('action-status').textContent = !session ? 'Waiting to deal' : session.status === 'won' ? 'Target bankroll reached' :
    session.status === 'busted' ? 'Your stack is empty' : result ? 'Hand complete' :
    legal ? call ? dollar(call) + ' to call' : 'You can check or bet' :
    session.hand.actor === HERO ? 'Your turn' : 'Opponent to act';
}

function renderSidebar() {
  $('setup').hidden = Boolean(session);
  $('room-poster').hidden = Boolean(session);
  $('session-panel').hidden = !session;
  $('hand-log').hidden = !session;
  if (!session) return;

  const stack = session.players[HERO].stack;
  const change = stack - session.startingStack;
  $('stack-value').textContent = dollar(stack);
  $('stack-change').textContent = signed(change) + ' from start';
  $('stack-change').classList.toggle('down', change < 0);
  $('stats-caption').textContent = replay ? 'Recorded hand' : session.status === 'playing' ? 'Active table' :
    session.status === 'won' ? 'Target reached' : 'Finished';
  $('goal-block').hidden = !session.target;
  if (session.target) {
    $('goal-value').textContent = dollar(session.target);
    $('goal-progress').value = Math.min(100, stack / session.target * 100);
  }
  const options = [['Opponents', String(session.players.filter(Boolean).length - 1)],
    ['Starting stack', dollar(session.startingStack)], ['Peak stack', dollar(session.stats.peak)]];
  if (session.rake) {
    const { basisPoints, cap } = session.rake;
    options.push(['Rake', basisPoints && cap ? (basisPoints / 100) + '% · ' + dollar(cap) + ' cap' : 'Off']);
    if (session.hand.result?.rake) options.push(['Last hand rake', dollar(session.hand.result.rake)]);
  }
  $('session-stats').innerHTML = options.map(([label, value]) => '<div><dt>' + label + '</dt><dd>' + value + '</dd></div>').join('');
  $('log-items').innerHTML = session.hand.history.length
    ? session.hand.history.map(move => '<li>' + STREETS[move.street] + ' · ' + escape(move.name) + ' · ' + escape(publicMove(move)) + '</li>').join('')
    : '<li>No actions yet</li>';
}

function render() {
  $('room-title-lead').textContent = replay ? 'Session' : 'Bankroll';
  $('room-title-tail').textContent = replay ? 'replay' : 'simulation';
  $('replay-status').hidden = !replay;
  $('backend').textContent = runtime === 'CUDA' ? 'CUDA equity' : runtime === 'Native CPU' ? 'Native CPU' : 'CPU strategy';
  $('new-session').hidden = !session || Boolean(replay);
  $('new-session').textContent = session?.status === 'playing' ? 'End session' : 'New session';
  const view = renderTable();
  renderActions(view);
  renderSidebar();
  statsPanel?.refresh();
}

async function opponents() {
  if (replay || !session || processing || session.hand.result || session.hand.actor === HERO) return;
  const token = generation;
  processing = true;
  try {
    while (session && token === generation && session.hand.actor !== HERO && !session.hand.result) {
      render();
      const info = informationSet(session);
      const [{ result }] = await Promise.all([evaluate(info), new Promise(resolve => setTimeout(resolve, 270))]);
      if (token !== generation) return;
      runtime = result.backend;
      playTableMove(result.mix);
      save();
    }
  } catch (failure) {
    if (token === generation) error = 'Strategy interrupted. Resume the hand to retry. ' + failure.message;
  } finally {
    if (token === generation) {
      processing = false;
      render();
    }
  }
}

async function reviewPending(info) {
  const record = journal?.hands.at(-1);
  const step = record?.pending;
  if (!step) return;
  const token = generation;
  processing = true;
  render();
  try {
    const position = info ?? informationSet(replayHand(journal, journal.hands.length - 1, step - 1));
    const { result, feedback } = await evaluate(position, record.moves[step - 1]);
    if (token !== generation) return;
    runtime = result.backend;
    saveReview(record, step, position, result, feedback);
  } catch {
    if (token !== generation) return;
    delete record.pending;
    record.unreviewed = (record.unreviewed ?? 0) + 1;
  } finally {
    if (token === generation) {
      processing = false;
      save();
      render();
    }
  }
}

async function resumeTable() {
  const token = generation;
  await reviewPending();
  if (token === generation && !replay) {
    save();
    opponents();
  }
}

async function play(action) {
  if (replay || !session || processing || session.hand.actor !== HERO) return;
  error = '';
  const token = generation;
  try {
    const info = informationSet(session);
    playTableMove(action);
    save();
    await reviewPending(info);
    if (token === generation) opponents();
  } catch (failure) {
    if (token === generation) {
      error = 'Could not apply this move. ' + failure.message;
      render();
    }
  }
}

function stopWork() {
  generation++;
  const stopped = worker;
  worker = null;
  stopped?.terminate();
  for (const request of pending.values()) request.reject(new Error('The table changed.'));
  pending.clear();
  processing = false;
  chipMovement = null;
  document.querySelectorAll('.wager-flight').forEach(chips => chips.remove());
  clearTimeout(finishTimer);
  $('session-finish').hidden = true;
  $('finish-announcement').textContent = '';
  $('raise-controls').hidden = true;
  error = '';
}

function reset() {
  stopWork();
  if (journal && !journal.outcome) {
    const ending = session.status === 'playing' ? 'ended' : session.status;
    archiveJournal(ending);
  }
  session = null;
  journal = null;
  $('setup-error').hidden = true;
  persist({ active: null, logs: archives });
  render();
  $('opponents').focus({ preventScroll: true });
  $('setup').scrollIntoView({ block: 'nearest' });
}

function startReplay(log, index = 0, step = 0) {
  if (replay) stopReplayTimer();
  const live = replay ? replay.live : session;
  stopWork();
  replay = { log, live, index, step };
  $('replay-hand').replaceChildren(...log.hands.map((hand, index) =>
    new Option('Hand ' + handNumber(log, index), String(index))));
  moveReplay(index, step);
  document.querySelector('.table-box').scrollIntoView({ block: 'start' });
  $('replay-play').focus({ preventScroll: true });
}

function stopReplayTimer() {
  clearInterval(replayTimer);
  replayTimer = undefined;
}

function endReplay() {
  if (!replay) return;
  stopReplayTimer();
  session = replay.live;
  replay = null;
  render();
  $('open-stats').focus({ preventScroll: true });
  resumeTable();
}

function moveReplay(index, step) {
  replay.index = index;
  replay.step = step;
  session = replayHand(replay.log, index, step);
  render();
}

function advanceReplay(amount) {
  const { log, index, step } = replay;
  const end = log.hands[index].moves.length;
  if (step + amount >= 0 && step + amount <= end) moveReplay(index, step + amount);
  else if (amount > 0 && index + 1 < log.hands.length) moveReplay(index + 1, 0);
  else if (amount < 0 && index > 0) moveReplay(index - 1, log.hands[index - 1].moves.length);
  else {
    stopReplayTimer();
    renderReplay();
  }
}

function renderReplay() {
  const { log, index, step } = replay;
  const count = log.hands[index].moves.length;
  if (replay.streetIndex !== index) {
    const first = replayHand(log, index, 0);
    const last = replayHand(log, index);
    const streetSteps = new Map([[first.hand.street, 0]]);
    last.hand.history.slice(first.hand.history.length).forEach((move, step) => {
      if (!streetSteps.has(move.street)) streetSteps.set(move.street, step);
    });
    if (!streetSteps.has(last.hand.street)) streetSteps.set(last.hand.street, count);
    $('replay-streets').replaceChildren(...STREETS.map((name, street) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.dataset.street = street;
      button.disabled = !streetSteps.has(street);
      button.addEventListener('click', () => {
        stopReplayTimer();
        moveReplay(index, streetSteps.get(street));
      });
      return button;
    }));
    replay.streetIndex = index;
  }
  for (const button of $('replay-streets').children) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.street) === session.hand.street));
  }
  $('replay-position').textContent = 'Hand ' + handNumber(log, index) + ' · ' + STREETS[session.hand.street];
  $('replay-hand').value = index;
  $('replay-step').max = count;
  $('replay-step').value = step;
  $('replay-step').disabled = !count;
  $('replay-step-label').textContent = step + ' / ' + count;
  $('replay-prev').disabled = index === 0 && step === 0;
  $('replay-next').disabled = index === log.hands.length - 1 && step === count;
  $('replay-play').disabled = $('replay-next').disabled && !replayTimer;
  $('replay-play').textContent = replayTimer ? 'Pause' : 'Play';
}

function syncRaise(to, legal) {
  const value = Math.max(legal.minTo, Math.min(legal.maxTo, to));
  $('raise-range').value = value;
  $('raise-amount').value = (value / 100).toFixed(2);
}

function openRaise() {
  const legal = !replay && session && !processing && legalActions(session);
  if (!legal?.canRaise || session.hand.actor !== HERO) return;
  const form = $('raise-controls');
  form.hidden = !form.hidden;
  if (form.hidden) return;
  $('raise-label').textContent = legal.aggressive === 'bet' ? 'Bet amount' : 'Raise to';
  $('raise-amount').min = (legal.minTo / 100).toFixed(2);
  $('raise-amount').max = (legal.maxTo / 100).toFixed(2);
  $('raise-range').min = legal.minTo;
  $('raise-range').max = legal.maxTo;
  const reference = potSize(session.hand.contributions) + legal.toCall;
  syncRaise(legal.current + Math.round(reference * .65), legal);
  $('raise-amount').focus();
}

const restartDialog = $('restart-dialog');
$('new-session').addEventListener('click', () => {
  if (session?.status !== 'playing') reset();
  else restartDialog.showModal();
});
$('keep-session').addEventListener('click', () => restartDialog.close());
$('confirm-restart').addEventListener('click', () => {
  restartDialog.close();
  reset();
});
$('end-replay').addEventListener('click', endReplay);
$('replay-hand').addEventListener('change', () => {
  stopReplayTimer();
  moveReplay(Number($('replay-hand').value), 0);
});
$('replay-step').addEventListener('input', () => {
  stopReplayTimer();
  moveReplay(replay.index, Number($('replay-step').value));
});
$('replay-prev').addEventListener('click', () => { stopReplayTimer(); advanceReplay(-1); });
$('replay-next').addEventListener('click', () => { stopReplayTimer(); advanceReplay(1); });
$('replay-play').addEventListener('click', () => {
  if (replayTimer) stopReplayTimer();
  else replayTimer = setInterval(() => advanceReplay(1), 680);
  renderReplay();
});

$('setup').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const seed = crypto.getRandomValues(new Uint32Array(1))[0];
    const rake = { basisPoints: Math.round($('rake-rate').valueAsNumber * 100), cap: Math.round($('rake-cap').valueAsNumber * 100) };
    session = createSession({ rake, opponents: Number($('opponents').value), seed });
    journal = startJournal(session, crypto.randomUUID());
    $('setup-error').hidden = true;
    tableAudio.play('deal', .09);
    tableAudio.play('chips', .20);
    save();
    render();
    opponents();
  } catch (failure) {
    $('setup-error').textContent = failure.message;
    $('setup-error').hidden = false;
  }
});
$('fold').addEventListener('click', () => play({ type: 'fold' }));
$('passive').addEventListener('click', () => {
  if (session) play({ type: legalActions(session)?.toCall ? 'call' : 'check' });
});
$('show-raise').addEventListener('click', openRaise);
$('show-called-hand').addEventListener('click', () => {
  if (replay || !recordCalledHandReveal(journal, session)) return;
  save();
  render();
  const next = $('next-hand');
  (next.hidden ? $('open-stats') : next).focus({ preventScroll: true });
});
$('next-hand').addEventListener('click', () => {
  error = '';
  if (!replay && session && !processing && nextHand(session)) {
    pushHand(journal, session);
    tableAudio.play('deal', .09);
    tableAudio.play('chips', .20);
    save();
    render();
    opponents();
  }
});
$('raise-range').addEventListener('input', () => { $('raise-amount').value = (Number($('raise-range').value) / 100).toFixed(2); });
$('raise-amount').addEventListener('input', () => { $('raise-range').value = Math.round($('raise-amount').valueAsNumber * 100); });
for (const button of document.querySelectorAll('[data-size]')) button.addEventListener('click', () => {
  const legal = !replay && session && legalActions(session);
  if (!legal?.canRaise) return;
  const size = button.dataset.size;
  const value = size === 'min' ? legal.minTo : size === 'max' ? legal.maxTo :
    legal.current + Math.round((potSize(session.hand.contributions) + legal.toCall) * Number(size));
  syncRaise(value, legal);
});
$('raise-controls').addEventListener('submit', event => {
  event.preventDefault();
  play({ type: 'raise', to: Math.round($('raise-amount').valueAsNumber * 100) });
});
$('retry').addEventListener('click', () => {
  if (error && session?.hand.actor !== HERO) {
    error = '';
    opponents();
  }
});
document.addEventListener('keydown', event => {
  if (replay || document.querySelector('dialog[open]') || event.altKey || event.ctrlKey || event.metaKey || event.repeat || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(event.target.tagName)) return;
  const control = ({ f: 'fold', c: 'passive', r: 'show-raise' })[event.key.toLowerCase()];
  if (control && !$(control).disabled && !$(control).hidden) {
    event.preventDefault();
    $(control).click();
  }
});

const settingsDialog = $('settings-dialog');
const tabs = [$('preferences-tab'), $('rules-tab')];

function selectSettingsTab(selected, moveFocus = false) {
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !active;
  }
  if (moveFocus) selected.focus();
}

$('open-settings').addEventListener('click', () => {
  selectSettingsTab(tabs[0]);
  settingsDialog.showModal();
});
$('close-settings').addEventListener('click', () => settingsDialog.close());
settingsDialog.addEventListener('click', event => {
  const box = settingsDialog.getBoundingClientRect();
  if (event.target === settingsDialog && (event.clientX < box.left || event.clientX > box.right ||
      event.clientY < box.top || event.clientY > box.bottom)) settingsDialog.close();
});
for (const tab of tabs) {
  tab.addEventListener('click', () => selectSettingsTab(tab));
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs.find(other => other !== tab);
    selectSettingsTab(next, true);
  });
}
for (const input of document.querySelectorAll('[data-preference]')) {
  const key = input.dataset.preference;
  input.checked = preferences[key];
  input.addEventListener('change', () => {
    preferences = { ...preferences, [key]: input.checked };
    tableAudio.configure(preferences);
    tableAudio.unlock();
    storePreferences();
    render();
  });
}
document.addEventListener('click', event => {
  const action = event.target.closest('button:not(:disabled), summary, input[data-preference], select');
  if (action) tableAudio.unlock().then(() => tableAudio.play('click'));
});
document.addEventListener('pointerdown', () => tableAudio.unlock(), { once: true, capture: true });
document.addEventListener('keydown', () => tableAudio.unlock(), { once: true, capture: true });

$('rank-guide').innerHTML = HAND_GUIDE.map(item =>
  '<li><div><strong>' + item.name + '</strong><p>' + item.description + '</p></div><div class="mini-cards">' +
  item.cards.map(card => cardMarkup(card)).join('') + '</div></li>').join('');

for (const details of document.querySelectorAll('[data-animated-disclosure]')) animateDisclosure(details);

statsPanel = createStatsPanel({
  getContext: () => ({ session, journal, archives, replay, storageError }),
  startReplay,
  changeArchives: logs => { archives = logs; persist({ logs, active: journalForStorage() }); },
  dollar, signed, escape, publicMove, cardMarkup
});
render();
await restore();
$('launch').disabled = false;
$('open-stats').disabled = false;
render();
resumeTable();
