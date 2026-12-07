import { RANKS, SUITS } from './cards.js';
import { HERO, STREETS, actionKey, applyAction, createSession, informationSet, legalActions, nextHand, potSize, tableView } from './engine.js';

const $ = id => document.getElementById(id);
const KEY = 'riverline-session-v1';
const MONEY = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const CENTS = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
const dollar = cents => (cents % 100 === 0 ? MONEY : CENTS).format(cents / 100);
const signed = cents => (cents < 0 ? '−' : cents > 0 ? '+' : '') + dollar(Math.abs(cents));
const bbValue = value => (value >= 0 ? '+' : '−') + Math.abs(value).toFixed(2) + ' bb';
const escape = value => String(value).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
const locations = [[50, 87], [13, 64], [19, 24], [50, 17], [81, 24], [87, 64]];
const colors = ['#526c59', '#5c6151', '#67514e', '#426768', '#5a536f', '#65534c'];

let mode = 'practice';
let session = null;
let runtime = '';
let generation = 0;
let processing = false;
let feedback = null;
let boardKey = '';
let potKey = '';
let note = '';
let error = '';
let requestId = 0;
let worker = null;
const pending = new Map();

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
  if (move.type === 'raise') return (move.faced ? 'Raise to ' : 'Bet ') + dollar(move.to);
  if (move.type === 'call') return 'Call ' + dollar(move.paid);
  return move.type === 'check' ? 'Check' : 'Fold';
}

function cardMarkup(card, kind = 'empty', index = null) {
  if (card === null && kind === 'empty') return '<span class="card empty" aria-hidden="true"></span>';
  if (card === null) return '<span class="card back" aria-label="Face-down card"></span>';
  const suit = Math.floor(card / 13);
  const value = RANKS[card % 13];
  const name = ({ T: 'Ten', J: 'Jack', Q: 'Queen', K: 'King', A: 'Ace' })[value] ?? value;
  const suitName = ['spades', 'hearts', 'diamonds', 'clubs'][suit];
  return '<span class="card' + ((suit === 1 || suit === 2) ? ' red' : '') +
    (index !== null ? ' arrive" style="--delay:' + (index * 55) + 'ms' : '') +
    '" role="img" aria-label="' + name + ' of ' + suitName + '"><b>' + (value === 'T' ? '10' : value) +
    '</b><i>' + SUITS[suit] + '</i></span>';
}

function renderBoard(view) {
  const board = view?.board ?? [];
  const key = (session?.handNumber ?? 0) + ':' + board.join(',');
  if (key === boardKey) return;
  const boardNode = $('board');
  const oldHand = boardKey.split(':')[0];
  const newHand = key.split(':')[0];
  if (oldHand !== newHand) boardNode.replaceChildren();
  for (let index = 0; index < 5; index++) {
    const card = board[index] ?? null;
    const existing = boardNode.children[index];
    if (existing && existing.dataset.card === String(card)) continue;
    const template = document.createElement('template');
    template.innerHTML = cardMarkup(card, 'empty', index);
    const next = template.content.firstChild;
    next.dataset.card = String(card);
    if (existing) existing.replaceWith(next);
    else boardNode.append(next);
  }
  boardKey = key;
}

function seatMarkup(player, index, location, view) {
  const [x, y] = location;
  const style = ' style="--x:' + x + '%;--y:' + y + '%;--avatar:' + colors[index] + '"';
  if (!player) {
    return '<div class="seat empty-seat"' + style + '><div class="seat-body"><span class="seat-name">' +
      (index === HERO ? 'Your seat' : 'Open seat') + '</span></div></div>';
  }
  const facing = view.actor === index;
  const paid = view.result?.payouts[index] ?? 0;
  const folded = player.folded;
  const shown = player.cards ?? (!folded && !view.result ? [null, null] : null);
  const classes = ['seat', index === HERO && 'hero', facing && 'active', paid && 'winner', folded && 'folded', shown && 'has-cards'].filter(Boolean).join(' ');
  const role = player.role ? '<span class="seat-role" aria-label="' + ({ D: 'Dealer button', 'D/SB': 'Dealer button and small blind', SB: 'Small blind', BB: 'Big blind' })[player.role] + '">' + (player.role === 'D/SB' ? 'D' : player.role) + '</span>' : '';
  const label = paid ? '+' + dollar(paid) : view.result ? view.result.names[index] : player.latest ? publicMove(player.latest) : null;
  return '<div class="' + classes + '"' + style + '><div class="seat-body">' +
    (shown ? '<div class="hole">' + shown.map(card => cardMarkup(card, 'back')).join('') + '</div>' : '<span class="avatar" aria-hidden="true">' + escape(player.name[0]) + '</span>') +
    '<span class="seat-name">' + escape(player.name) + '</span><span class="seat-stack">' + dollar(player.stack) + '</span>' +
    role + '</div>' + (label ? '<span class="seat-action">' + escape(label) + '</span>' : '') + '</div>';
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

function renderTable() {
  const view = session ? tableView(session) : null;
  const logical = view?.seats ?? Array(6).fill(null);
  const order = view?.seats.filter(Boolean).map(player => player.seat) ?? [];
  const mapped = order.length === 2 ? [0, 3] : order.length === 3 ? [0, 2, 4] :
    order.length === 4 ? [0, 1, 3, 5] : order.length === 5 ? [0, 1, 2, 4, 5] : [0, 1, 2, 3, 4, 5];
  $('seats').innerHTML = locations.map((location, slot) => {
    const seat = view ? order[mapped.indexOf(slot)] : slot;
    return seat === undefined ? '' : seatMarkup(logical[seat], seat, location, view);
  }).join('');
  $('hand-number').textContent = session ? 'HAND ' + String(session.handNumber).padStart(2, '0') : 'TABLE READY';
  $('blinds').textContent = session ? dollar(session.sb) + ' / ' + dollar(session.bb) + ' BLINDS' : 'BLINDS ASSIGNED AT START';
  $('pot-value').textContent = dollar(view?.pot ?? 0);
  const newPotKey = (session?.handNumber ?? '') + ':' + (view?.pot ?? 0);
  if (newPotKey !== potKey) {
    $('pot').classList.remove('pulse');
    requestAnimationFrame(() => $('pot').classList.add('pulse'));
    potKey = newPotKey;
  }
  $('street-name').textContent = view ? view.result ? view.result.showdown ? 'Showdown' : 'Hand complete' : STREETS[view.street] : 'Waiting for a session';
  renderBoard(view);
  const roster = session?.handNumber > 1 && (
    [...session.leaves.map(item => item.name + (item.busted ? ' busted' : ' left')), ...session.joins.map(name => name + ' joined')].join(' · ')
  );
  $('table-note').textContent = error || (view?.result ? resultText(view) : note || roster) ||
    (!view ? 'Start a ' + mode + ' session to take your seat.' : view.actor === HERO ? 'Action is on you.' : view.seats[view.actor]?.name + ' is thinking…');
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
  $('room-title').textContent = mode === 'practice' ? 'Practice table' : 'Bankroll simulation';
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
      applyAction(session, result.mix);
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
      applyAction(session, assessment.applied);
      session.stats.decisions++;
      session.stats.evLoss += assessment.loss;
      if (assessment.corrected) {
        session.stats.corrections++;
        note = 'Coach applied ' + actionText(assessment.applied, info).toLowerCase() + '.';
      }
    } else applyAction(session, action);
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
  if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(event.target.tagName)) return;
  const control = ({ f: 'fold', c: 'passive', r: 'show-raise' })[event.key.toLowerCase()];
  if (control && !$(control).disabled && !$(control).hidden) {
    event.preventDefault();
    $(control).click();
  }
});

restore();
render();
opponents();
