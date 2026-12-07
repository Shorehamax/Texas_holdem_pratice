import { RANKS, SUITS } from './cards.js';
import { TableAudio } from './audio.js';
import { animateDisclosure } from './disclosure.js';
import { HAND_GUIDE, chipBreakdown, normalizeSettings, playerCombination, tableMoney, winningCombinations } from './presentation.js';
import { HERO, STREETS, actionKey, applyAction, createSession, informationSet, legalActions, nextHand, potSize, tableView } from './engine.js';

const $ = id => document.getElementById(id);
const KEY = 'riverline-session-v1';
const PREFERENCES = 'riverline-table-settings-v1';
const MONEY = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const CENTS = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
const dollar = cents => (cents % 100 === 0 ? MONEY : CENTS).format(cents / 100);
const signed = cents => (cents < 0 ? '−' : cents > 0 ? '+' : '') + dollar(Math.abs(cents));
const bbValue = value => (value >= 0 ? '+' : '−') + Math.abs(value).toFixed(2) + ' bb';
const escape = value => String(value).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
const locations = [[50, 90], [12, 63], [19, 25], [50, 15], [81, 25], [88, 63]];
const wagerLocations = [[66, 78], [26, 70], [33, 24], [64, 17], [67, 24], [74, 70]];
const colors = ['#365447', '#555242', '#4d5251', '#36585a', '#504335', '#4e5141'];

let mode = 'practice';
let session = null;
let runtime = '';
let generation = 0;
let processing = false;
let feedback = null;
let boardKey = '';
const seatMarkupBySlot = new Map();
const wagersBySlot = new Map();
let collectedKey = '';
let guideKey = '';
let finishTimer;
let preferences = readPreferences();
const tableAudio = new TableAudio(preferences);
let potKey = '';
let note = '';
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
  worker = new Worker(new URL('./strategy-worker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', async ({ data }) => {
    if (data.type === 'rank') {
      const recipient = worker;
      let result = null;
      try { result = await window.riverlineDesktop?.rank(data.cards); } catch { /* built-in CPU fallback */ }
      recipient?.postMessage({ type: 'rank-result', request: data.request, result });
      return;
    }
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if (data.type === 'failure') request.reject(new Error(data.message));
    else request.resolve(data);
  });
  worker.addEventListener('error', () => {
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
    getWorker().postMessage({ type: 'analyze', id, info, action, native: Boolean(window.riverlineDesktop) });
  });
}

function save() {
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify({ session, feedback }));
    else localStorage.removeItem(KEY);
  } catch { /* transient sessions still work when browser storage is unavailable */ }
}

function restore() {
  try {
    const data = JSON.parse(localStorage.getItem(KEY));
    if (!data?.session?.players?.[0] || !data.session.hand?.seats?.includes(HERO) || !['practice', 'simulation'].includes(data.session.mode)) return;
    session = data.session;
    feedback = data.feedback;
    mode = session.mode;
  } catch { /* start with a fresh lobby if the saved record cannot be read */ }
}

function actionText(action, info) {
  if (action.type !== 'raise') return action.type.charAt(0).toUpperCase() + action.type.slice(1);
  if (action.to === info.legal.maxTo) return 'All-in ' + dollar(action.to);
  return (info.legal.current ? 'Raise to ' : 'Bet ') + dollar(action.to);
}

function publicMove(move) {
  if (move.type === 'raise') return (move.paid === move.stack ? 'All-in to ' : move.faced ? 'Raise to ' : 'Bet ') + dollar(move.to);
  if (move.type === 'call') return (move.paid === move.stack ? 'All-in call ' : 'Call ') + dollar(move.paid);
  return move.type === 'check' ? 'Check' : 'Fold';
}

function chipsMarkup(amount, context, miniature = false) {
  const piles = chipBreakdown(amount);
  if (!piles.length) return '';
  const description = piles.map(({ count, value }) => count + ' × ' + dollar(value)).join(', ');
  const label = context + ' ' + dollar(amount) + ' · ' + description;
  return '<span class="chip-tray' + (miniature ? ' miniature' : '') + '" data-chip-cents="' + amount +
    '" role="img" aria-label="' + escape(label) + '" title="' + escape(label) + '">' +
    piles.map(pile => {
      const height = Math.min(pile.count, miniature ? 3 : 5);
      return '<span class="denomination chip-tone-' + pile.color + '" data-denomination="' + pile.value +
        '" data-count="' + pile.count + '" style="--layers:' + height + '" aria-hidden="true">' +
        '<span class="chip-disc"></span>' + (pile.count > height && !miniature ? '<span class="chip-count">×' + pile.count + '</span>' : '') +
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
    ' role="img" data-card-name="' + name + ' of ' + suitName + '" aria-label="' + name + ' of ' + suitName + highlightLabel(highlight) + '"><b>' + (value === 'T' ? '10' : value) +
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

function renderBoard(view, combo, winners) {
  const board = view?.board ?? [];
  const handKey = session ? session.seed + ':' + session.handNumber : '';
  const boardNode = $('board');
  if (handKey !== boardKey) boardNode.replaceChildren();
  for (let index = 0; index < 5; index++) {
    const card = board[index] ?? null;
    const highlight = boardHighlight(card, combo, winners);
    const existing = boardNode.children[index];
    if (existing?.dataset.card === String(card)) {
      const previous = existing.dataset.highlight;
      if (previous === highlight) continue;
      if (previous) existing.classList.remove('is-' + previous);
      if (highlight) existing.classList.add('is-' + highlight);
      existing.dataset.highlight = highlight;
      existing.setAttribute('aria-label', existing.dataset.cardName + highlightLabel(highlight));
      continue;
    }
    const template = document.createElement('template');
    template.innerHTML = cardMarkup(card, 'empty', card !== null ? index : null, highlight);
    const next = template.content.firstChild;
    next.dataset.card = String(card);
    next.dataset.highlight = highlight;
    if (existing) existing.replaceWith(next);
    else boardNode.append(next);
  }
  boardKey = handKey;
}

function seatMarkup(player, index, location, view, combo, winningHand) {
  const [x, y] = location;
  const style = ' style="--x:' + x + '%;--y:' + y + '%;--avatar:' + colors[index] + '"';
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
    player.folded && 'folded', shown && 'has-cards'].filter(Boolean).join(' ');
  const role = player.role ? '<span class="seat-role" aria-label="' +
    ({ D: 'Dealer button', 'D/SB': 'Dealer button and small blind', SB: 'Small blind', BB: 'Big blind' })[player.role] +
    '">' + (player.role === 'D/SB' ? 'D' : player.role) + '</span>' : '';
  const label = paid ? '+' + dollar(paid) + (winningHand ? ' · ' + winningHand.name : '') : view.result ? view.result.names[index] :
    allIn ? player.latest?.type === 'call' ? 'All-in call' : 'All-in' : player.latest ? publicMove(player.latest) : null;
  const bank = preferences.chips ? chipsMarkup(player.stack, player.name + ' available stack', true) : '';
  return '<div class="' + classes + '"' + style + '><div class="seat-body">' +
    (shown ? '<div class="hole">' + shown.map(card => {
      const mark = preferences.highlight && highlightOf(card, index === HERO ? combo : winningHand);
      return cardMarkup(card, 'back', null, mark && index !== HERO ? 'opponent-' + mark : mark);
    }).join('') +
      '</div>' : '<span class="avatar" aria-hidden="true">' + escape(player.name[0]) + '</span>') +
    '<span class="seat-name">' + escape(player.name) + '</span><span class="seat-stack">' + dollar(player.stack) + '</span>' +
    bank + role + '</div>' + (label ? '<span class="seat-action" title="' + escape(label) + '">' + escape(label) + '</span>' : '') + '</div>';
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

function renderTableMoney(money, view, mapped, order) {
  $('pot-label').textContent = money?.awarded ? 'Awarded' : 'Total pot';
  $('pot-value').textContent = dollar(money?.total ?? 0);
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
  for (const [slot, origin] of locations.entries()) {
    const seat = order[mapped.indexOf(slot)];
    const amount = money?.wagers[seat] ?? 0;
    const previous = wagersBySlot.get(slot);
    if (!amount) {
      previous?.node.remove();
      wagersBySlot.delete(slot);
      continue;
    }
    const name = view.seats[seat].name;
    const [x, y] = wagerLocations[slot];
    const dx = ((origin[0] - x) * .66).toFixed(2);
    const dy = ((origin[1] - y) * .66).toFixed(2);
    const markup = '<div class="table-wager" data-slot="' + slot + '" style="--x:' + x +
      '%;--y:' + y + '%;--from-x:' + dx + 'cqw;--from-y:' + dy + 'cqh">' +
      (preferences.chips ? chipsMarkup(amount, name + ' wager') : '') +
      '<strong aria-label="' + escape(name + ' wager ' + dollar(amount)) + '">' + dollar(amount) + '</strong></div>';
    if (previous?.markup === markup) continue;
    const template = document.createElement('template');
    template.innerHTML = markup;
    const node = template.content.firstChild;
    if (previous) previous.node.replaceWith(node);
    else $('wager-layer').append(node);
    wagersBySlot.set(slot, { markup, node });
  }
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
  const view = session ? tableView(session) : null;
  const combo = view ? playerCombination(view.seats[HERO].cards, view.board) : null;
  const winners = winningCombinations(view);
  const boardCombo = winners.size && !view.result.payouts[HERO] ? null : combo;
  const money = view ? tableMoney(session.hand) : null;
  const logical = view?.seats ?? Array(6).fill(null);
  const order = view?.seats.filter(Boolean).map(player => player.seat) ?? [];
  const mapped = order.length === 2 ? [0, 3] : order.length === 3 ? [0, 2, 4] :
    order.length === 4 ? [0, 1, 3, 5] : order.length === 5 ? [0, 1, 2, 4, 5] : [0, 1, 2, 3, 4, 5];
  for (const [slot, location] of locations.entries()) {
    const seat = view ? order[mapped.indexOf(slot)] : slot;
    const markup = seat === undefined ? '' : seatMarkup(logical[seat], seat, location, view, combo, winners.get(seat));
    const previous = seatMarkupBySlot.get(slot);
    if (previous?.markup === markup) continue;
    if (markup === '') {
      previous?.node.remove();
      seatMarkupBySlot.delete(slot);
      continue;
    }
    const template = document.createElement('template');
    template.innerHTML = markup;
    const node = template.content.firstChild;
    const oldCards = previous?.node.querySelector('.hole');
    const newCards = node.querySelector('.hole');
    if (oldCards && newCards && oldCards.innerHTML === newCards.innerHTML) newCards.replaceWith(oldCards);
    else if (newCards) newCards.classList.add('fresh-hole');
    if (previous) previous.node.replaceWith(node);
    else $('seats').append(node);
    seatMarkupBySlot.set(slot, { markup, node });
  }
  $('hand-number').textContent = session ? 'HAND ' + String(session.handNumber).padStart(2, '0') : 'TABLE READY';
  $('blinds').textContent = session ? dollar(session.sb) + ' / ' + dollar(session.bb) + ' BLINDS' : 'BLINDS ASSIGNED AT START';
  $('street-name').textContent = view ? view.result ? view.result.showdown ? 'Showdown' : 'Hand complete' : STREETS[view.street] : 'Waiting for a session';
  renderBoard(view, boardCombo, winners);
  renderTableMoney(money, view, mapped, order);
  renderCombination(combo, view);
  const roster = session?.handNumber > 1 && (
    [...session.leaves.map(item => item.name + (item.busted ? ' busted' : ' left')), ...session.joins.map(name => name + ' joined')].join(' · ')
  );
  const status = error || (view?.result ? resultText(view) : note || roster) ||
    (!view ? 'Start a ' + mode + ' session to take your seat.' : view.actor === HERO ? 'Action is on you.' : view.seats[view.actor]?.name + ' is thinking…');
  if ($('table-note').textContent !== status) $('table-note').textContent = status;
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
  const oldStreet = session.hand.street;
  const money = tableMoney(session.hand);
  applyAction(session, action);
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

function renderActions() {
  const legal = session && session.hand.actor === HERO && !processing ? legalActions(session) : null;
  const result = session?.hand.result;
  const noAction = !legal || Boolean(result);
  $('fold').hidden = Boolean(result);
  $('passive').hidden = Boolean(result);
  $('show-raise').hidden = Boolean(result);
  $('next-hand').hidden = !result || session.status !== 'playing';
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
    session.hand.actor === HERO ? 'Reviewing your decision…' : 'Opponent to act';
}

function renderSidebar() {
  $('setup').hidden = Boolean(session);
  $('room-poster').hidden = Boolean(session);
  $('session-panel').hidden = !session;
  $('practice-fields').hidden = mode !== 'practice';
  $('simulation-fields').hidden = mode !== 'simulation';
  $('target').disabled = mode !== 'simulation';
  $('opponents').disabled = mode !== 'simulation';
  $('setup-icon').textContent = mode === 'practice' ? '♠' : '♦';
  $('setup-heading').textContent = mode === 'practice' ? 'Practice session' : 'Bankroll simulation';
  $('setup-subheading').textContent = mode === 'practice' ? 'Coached play' : 'Unassisted play';
  $('launch').textContent = mode === 'practice' ? 'Start practice' : 'Start simulation';
  $('coach').hidden = !session || mode !== 'practice';
  $('hand-log').hidden = !session;
  if (!session) return;

  const stack = session.players[HERO].stack;
  const change = stack - session.startingStack;
  $('stack-value').textContent = dollar(stack);
  $('stack-change').textContent = signed(change) + ' from start';
  $('stack-change').classList.toggle('down', change < 0);
  $('stats-icon').textContent = mode === 'practice' ? '♠' : '♦';
  $('stats-title').textContent = mode === 'practice' ? 'Practice session' : 'Bankroll run';
  $('stats-caption').textContent = session.status === 'playing' ? 'Active table' : session.status === 'won' ? 'Target reached' : 'Finished';
  $('goal-block').hidden = !session.target;
  if (session.target) {
    $('goal-value').textContent = dollar(session.target);
    $('goal-progress').value = Math.min(100, stack / session.target * 100);
  }
  const options = [['Opponents', String(session.players.filter(Boolean).length - 1)]];
  if (mode === 'practice') {
    options.push(['Decisions reviewed', session.stats.decisions], ['Moves corrected', session.stats.corrections],
      ['Est. EV missed', (session.stats.evLoss / session.bb).toFixed(2) + ' bb']);
  } else options.push(['Starting stack', dollar(session.startingStack)], ['Peak stack', dollar(session.stats.peak)]);
  $('session-stats').innerHTML = options.map(([label, value]) => '<div><dt>' + label + '</dt><dd>' + value + '</dd></div>').join('');
  $('log-items').innerHTML = session.hand.history.length
    ? session.hand.history.map(move => '<li>' + STREETS[move.street] + ' · ' + escape(move.name) + ' · ' + escape(publicMove(move)) + '</li>').join('')
    : '<li>No actions yet</li>';
  renderCoach();
}

function renderCoach() {
  if (!feedback) {
    $('coach-model').textContent = 'Engine estimate';
    $('coach-body').innerHTML = '<p>Your next decision will appear here.</p>';
    return;
  }
  const { assessment, analysis, info } = feedback;
  const choice = actionText(assessment.chosen, info);
  const applied = actionText(assessment.applied, info);
  $('coach-model').textContent = STREETS[info.street] + ' · ' + analysis.model;
  const odds = info.legal.toCall / Math.max(1, potSize(info.contributions) + info.legal.toCall);
  let reason;
  if (assessment.applied.type === 'fold') reason = 'Continuing loses value against the estimated ranges and the price of the call.';
  else if (assessment.applied.type === 'call') reason = 'Calling captures more estimated value than folding or increasing the bet.';
  else if (assessment.applied.type === 'raise') reason = 'This size earns the most estimated value from likely calls, folds and showdown payouts.';
  else reason = 'Checking preserves more estimated value than committing additional chips here.';
  if (!assessment.corrected && actionKey(analysis.best) !== actionKey(assessment.chosen)) {
    reason = 'Your move is within the coaching margin. The estimated difference is small enough to play your choice.';
  }
  const equity = Math.round(100 * analysis.equity) + '% estimated showdown equity' +
    (info.legal.toCall ? ' · ' + Math.round(100 * odds) + '% immediate pot odds' : '');
  const selected = assessment.corrected ? choice + ' replaced with ' + applied : applied + ' accepted';
  const secondary = analysis.rows.some(row => row.frequency !== undefined);
  $('coach-body').innerHTML = '<div class="coach-feedback"><strong class="coach-label' +
    (assessment.corrected ? ' adjusted' : '') + '">' + escape(selected) + '</strong><p>' + escape(reason) +
    '</p><p>' + escape(equity) + '</p><table class="ev-table"><thead><tr><th>Action</th>' +
    (secondary ? '<th>Mix</th>' : '') + '<th>Est. EV</th></tr></thead><tbody>' +
    analysis.rows.map((row, index) => '<tr' + (index === 0 ? ' class="best"' : '') + '><td>' +
      escape(actionText(row.action, info)) + '</td>' + (secondary ? '<td>' + Math.round(row.frequency * 100) + '%</td>' : '') +
      '<td>' + bbValue(row.ev / info.bb) + '</td></tr>').join('') + '</tbody></table></div>';
}

function render() {
  $('room-title-lead').textContent = mode === 'practice' ? 'Practice' : 'Bankroll';
  $('room-title-tail').textContent = mode === 'practice' ? 'table' : 'simulation';
  $('backend').textContent = runtime === 'CUDA' ? 'CUDA equity' : runtime === 'Native CPU' ? 'Native CPU' : 'CPU strategy';
  $('new-session').hidden = !session;
  for (const button of document.querySelectorAll('[data-mode]')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  renderTable();
  renderActions();
  renderSidebar();
}

async function opponents() {
  if (!session || processing || session.hand.result || session.hand.actor === HERO) return;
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

async function play(action) {
  if (!session || processing || session.hand.actor !== HERO) return;
  const token = generation;
  error = '';
  note = '';
  processing = true;
  render();
  try {
    if (mode === 'practice') {
      const info = informationSet(session);
      const { result, feedback: assessment } = await evaluate(info, action);
      if (token !== generation) return;
      runtime = result.backend;
      feedback = { assessment, analysis: result, info };
      playTableMove(assessment.applied);
      session.stats.decisions++;
      session.stats.evLoss += assessment.loss;
      if (assessment.corrected) {
        tableAudio.play('coach', .12);
        session.stats.corrections++;
        note = 'Coach applied ' + actionText(assessment.applied, info).toLowerCase() + '.';
      }
    } else playTableMove(action);
    save();
  } catch (failure) {
    if (token === generation) error = 'Could not apply this move. ' + failure.message;
  } finally {
    if (token === generation) {
      processing = false;
      render();
      if (!error) opponents();
    }
  }
}

function reset(nextMode) {
  generation++;
  clearTimeout(finishTimer);
  $('session-finish').hidden = true;
  $('finish-announcement').textContent = '';
  session = null;
  mode = nextMode;
  feedback = null;
  processing = false;
  note = '';
  error = '';
  $('raise-controls').hidden = true;
  $('setup-error').hidden = true;
  save();
  render();
}

function syncRaise(to, legal) {
  const value = Math.max(legal.minTo, Math.min(legal.maxTo, to));
  $('raise-range').value = value;
  $('raise-amount').value = (value / 100).toFixed(2);
}

function openRaise() {
  const legal = session && !processing && legalActions(session);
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

document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => {
  if (button.dataset.mode !== mode) {
    if (session && session.status === 'playing' && !window.confirm('End the current session and switch modes?')) return;
    reset(button.dataset.mode);
  }
}));

$('new-session').addEventListener('click', () => {
  if (session?.status !== 'playing' || window.confirm('End the current session and return to setup?')) reset(mode);
});
$('setup').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const seed = crypto.getRandomValues(new Uint32Array(1))[0];
    session = createSession({ mode, target: Math.round($('target').valueAsNumber * 100), opponents: Number($('opponents').value), seed });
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
$('target').addEventListener('input', () => {
  const target = $('target').valueAsNumber;
  $('starting-preview').textContent = Number.isFinite(target) && target >= 10_000 ? dollar(target * 10) : '—';
});
$('fold').addEventListener('click', () => play({ type: 'fold' }));
$('passive').addEventListener('click', () => {
  if (session) play({ type: legalActions(session)?.toCall ? 'call' : 'check' });
});
$('show-raise').addEventListener('click', openRaise);
$('next-hand').addEventListener('click', () => {
  note = '';
  error = '';
  if (session && nextHand(session)) {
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
  const legal = legalActions(session);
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
  if ($('settings-dialog').open || event.altKey || event.ctrlKey || event.metaKey || event.repeat || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(event.target.tagName)) return;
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

restore();
render();
opponents();
