import { STREETS } from './engine.js';
import { animateDisclosure } from './disclosure.js';
import { canReviewHoleCards, exportJournal, handNumber, importJournal, LOG_LIMIT, recordedHoleCards, replayHand, retainLog, sessionStats } from './journal.js';

const $ = id => document.getElementById(id);
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const outcome = log => ({ won: 'Goal reached', busted: 'Bankrupt', ended: 'Ended early' })[log.outcome] ?? 'In progress';
const percentage = (count, total) => total ? Math.round(100 * count / total) + '%' : '—';
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function drawBankroll(canvas, values, dollar) {
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  const width = canvas.clientWidth || 600;
  const height = 142;
  const ratio = Math.min(devicePixelRatio || 1, 3);
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  ctx.scale(ratio, ratio);
  const low = values.reduce((low, value) => Math.min(low, value), Infinity);
  const high = values.reduce((high, value) => Math.max(high, value), -Infinity);
  const spread = Math.max(high - low, 1);
  const left = 7;
  const right = width - 8;
  const points = values.map((value, index) => [
    left + (right - left) * index / Math.max(1, values.length - 1),
    high === low ? 70 : 103 - (value - low) / spread * 92
  ]);
  ctx.strokeStyle = '#b793593c';
  ctx.lineWidth = 1;
  for (const y of [12, 42, 72, 104]) {
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }
  const path = new Path2D();
  points.forEach(([x, y], index) => index ? path.lineTo(x, y) : path.moveTo(x, y));
  if (points.length > 1) {
    const area = new Path2D(path);
    area.lineTo(right, 104);
    area.lineTo(left, 104);
    area.closePath();
    const gradient = ctx.createLinearGradient(0, 8, 0, 104);
    gradient.addColorStop(0, '#c49a534c');
    gradient.addColorStop(1, '#c49a5300');
    ctx.fillStyle = gradient;
    ctx.fill(area);
  }
  ctx.strokeStyle = '#e3bb7e';
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.stroke(path);
  const [x, y] = points.at(-1);
  ctx.fillStyle = '#f3d6a4';
  ctx.beginPath();
  ctx.arc(x, y, 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillStyle = '#c4c2af';
  ctx.fillText(dollar(values[0]), left, 130);
  const final = dollar(values.at(-1));
  ctx.fillText(final, Math.max(left, right - ctx.measureText(final).width), 130);
}

export function createStatsPanel({ getContext, startReplay, changeArchives, dollar, signed, escape, publicMove, cardMarkup }) {
  const dialog = $('stats-dialog');
  const body = $('stats-body');
  const message = $('stats-message');
  const input = $('import-log');
  const buttons = [...dialog.querySelectorAll('[data-stats-tab]')];
  let tab = 'hand';
  let openLog = null;
  let selectedHand = null;
  let remove = null;
  let notice = '';
  let stamp = '';
  let chart = null;
  let closing = null;
  const libraryStats = new WeakMap();

  const bb = (value, blind) => (value < 0 ? '−' : '+') + (Math.abs(value) / blind).toFixed(2) + ' bb';
  const actionLabel = (action, review) => action.type === 'raise' ? (review.current === 0 ? 'Bet ' : 'Raise to ') + dollar(action.to) :
    action.type === 'call' ? 'Call ' + dollar(review.owed) : action.type === 'fold' ? 'Fold' : 'Check';
  const metric = (name, value, note = '') => '<div class="stat-tile"><dt>' + name + '</dt><dd>' + value +
    '</dd>' + (note ? '<small>' + note + '</small>' : '') + '</div>';
  const btn = (id, label, kind = 'secondary') => '<button type="button" class="button ' +
    kind + '" data-stats-action="' + id + '">' + label + '</button>';
  const spot = (name, text) => '<div class="stats-empty"><strong>' + name + '</strong><p>' + text + '</p></div>';

  function selection(log, selected, includeCurrent = false) {
    return '<label class="stats-selector">Hand <select id="stats-hand-select">' +
      (includeCurrent ? '<option value="">' + includeCurrent + '</option>' : '') +
      log.hands.map((_, index) => '<option value="' + index + '"' +
        (index === selected ? ' selected' : '') + '>Hand ' + handNumber(log, index) + '</option>').join('') +
      '</select></label>';
  }

  function analysis(review, blind) {
    const best = actionLabel(review.best, review);
    const played = actionLabel(review.chosen, review);
    const edge = review.loss / blind;
    const reasons = {
      check: 'Checking keeps chips back while preserving the chance to win.',
      fold: 'At this price, giving up saved more chips in the solver’s model.',
      call: 'Calling had the highest estimated value at the offered price.',
      raise: 'This size had the highest estimated value across likely calls, folds, and payouts.'
    };
    const readout = edge >= .35 ? 'Higher-EV line · ' + best : 'Your play was close to the highest estimate.';
    const rows = review.rows.map((row, index) => '<tr' + (index === 0 ? ' class="best"' : '') + '><td>' +
      escape(actionLabel(row.action, review)) + '</td><td>' + Math.round(100 * row.frequency) + '%</td><td>' +
      bb(row.ev, blind) + '</td></tr>').join('');
    return '<details class="review-row"><summary><span><small>' + STREETS[review.street] +
      ' · Action ' + review.step + '</small><strong>' + escape(played) + '</strong></span><span class="' +
      (edge >= .35 ? 'stat-down' : 'stat-up') + '">' + (edge >= .35 ? '−' + edge.toFixed(2) + ' bb EV' : 'Close to best') +
      '</span></summary><div class="disclosure-content"><div class="review-detail"><strong>' + escape(readout) + '</strong><p>' +
      (edge >= .35 ? reasons[review.best.type] : 'Small model differences can vary across bet sizes and opponent ranges.') +
      '</p><p>' + percentage(review.equity, 1) + ' showdown equity' +
      (review.owed ? ' · ' + percentage(review.owed, review.pot + review.owed) + ' immediate pot odds' : '') +
      ' · ' + escape(review.model) + '</p><table class="ev-table"><thead><tr><th>Action</th><th>Solver mix</th><th>Est. EV</th></tr></thead><tbody>' +
      rows + '</tbody></table></div></div></details>';
  }

  function holeCardReview(log, index, state, step) {
    if (!canReviewHoleCards(state, log, index, step)) return '';
    const { hand } = state;
    const rows = recordedHoleCards(log, index, state).map(({ seat, name, cards }) => {
      const paid = hand.result?.payouts[seat] ?? 0;
      const status = paid ? 'Won ' + dollar(paid) : hand.folded[seat] ? 'Folded' :
        hand.result?.names[seat] ?? (hand.result ? 'Hand complete' : 'Session ended');
      return '<li class="revealed-seat"><span><strong>' + escape(name) + '</strong><small' +
        (paid ? ' class="stat-up"' : '') + '>' + escape(status) +
        '</small></span><span class="mini-cards">' + cards.map(card => cardMarkup(card)).join('') + '</span></li>';
    });
    return '<section class="stats-review"><h4>All players’ hole cards</h4><ul class="revealed-hands">' +
      rows.join('') + '</ul></section>';
  }

  function handSection(log, index, state, step, stats, isLive, inReplay = false) {
    const hand = stats.hand;
    const record = log.hands[index];
    const status = hand.settled ? 'Hand complete' : STREETS[hand.street];
    const message = record.pending && isLive ? 'Reviewing the last action…' :
      record.unreviewed ? 'Some decisions have no recorded solver review.' : 'No reviewed decisions at this point.';
    const reviewHtml = (hand.reviews.length ? hand.reviews.map(review => analysis(review, hand.bb)).join('') : '') +
      (record.pending || record.unreviewed || !hand.reviews.length ? '<p class="stats-muted">' + message + '</p>' : '');
    const history = hand.actions.length ? '<ol class="stats-timeline">' + hand.actions.map(move =>
      '<li><span>' + STREETS[move.street] + '</span><b>' + escape(move.name) +
      '</b><strong>' + escape(publicMove(move)) + '</strong></li>').join('') +
      '</ol>' : '<p class="stats-muted">Blinds posted. No decisions yet.</p>';
    return '<section class="stats-section"><div class="stats-section-head"><div><p class="kicker">' + status +
      '</p><h3>Hand ' + handNumber(log, index) + '</h3></div>' + selection(log, selectedHand ?? (isLive || inReplay ? null : index), isLive ? 'Current hand' : inReplay ? 'Replay position' : '') + '</div>' +
      '<dl class="stat-grid">' + metric('Net result', hand.settled ? signed(hand.net) : '—', hand.settled ? 'After settlement' : 'Betting in progress') +
      metric('Table pot', dollar(hand.pot)) + metric('Your stack', dollar(state.players[0].stack)) +
      (state.rake && hand.settled ? metric('Casino rake', dollar(hand.rake)) : '') +
      metric('Estimated EV missed', (hand.evLoss / hand.bb).toFixed(2) + ' bb', hand.reviews.length + ' reviewed actions') +
      '</dl>' + holeCardReview(log, index, state, step) + '<div class="stats-review"><h4>Decision review</h4>' + reviewHtml + '</div><details class="review-row stats-actions-log">' +
      '<summary><strong>Action history</strong><span>' + hand.actions.length + ' moves</span></summary>' +
      '<div class="disclosure-content"><div class="review-detail">' + history + '</div></div></details></section>';
  }

  function overview(log, stats, recorded) {
    const winRate = stats.dealt ? bb(stats.net * 100 / stats.dealt, stats.bb) : '—';
    const gap = (stats.evLoss / stats.bb).toFixed(2) + ' bb';
    chart = stats.pastStacks;
    const metricHtml = metric('Net from settled hands', signed(stats.net), winRate === '—' ? 'Win rate after first hand' : winRate + ' / 100 hands') +
      metric('Hands won', stats.wins + ' / ' + stats.dealt, 'Includes split pots') +
      metric('VPIP', percentage(stats.vpip, stats.dealt), 'Voluntary preflop entry') +
      metric('PFR', percentage(stats.pfr, stats.dealt), 'Hands raised preflop') +
      metric('Aggression factor', stats.calls ? (stats.raises / stats.calls).toFixed(2) : stats.raises ? '∞' : '—', stats.raises + ' bets or raises · ' + stats.calls + ' calls') +
      metric('Showdown rate', percentage(stats.showdown, stats.flop), 'Among hands where you saw the flop') +
      metric('Showdowns won', percentage(stats.showdownWins, stats.showdown), 'Includes split pots') +
      metric('Estimated EV missed', gap, stats.reviews + ' reviewed actions') +
      (log.origin.rake ? metric('Table rake', dollar(stats.rake), 'Across completed hands') : '');
    return '<section class="stats-section"><div class="stats-section-head"><div><p class="kicker">' +
      (recorded ? outcome(log) : 'Bankroll') + '</p><h3>' + dollar(stats.stack) + '</h3></div>' +
      '<span class="stats-muted">' + (log.origin.target ? 'Target ' + dollar(log.origin.target) :
        dollar(log.origin.sb) + ' / ' + dollar(log.origin.bb) + ' cash game') + '</span></div><div class="bankroll-chart">' +
      '<span class="kicker">BANKROLL BY HAND</span><canvas id="stats-chart" role="img" aria-label="Bankroll from ' +
      dollar(stats.pastStacks[0]) + ' to ' + dollar(stats.pastStacks.at(-1)) + ' after ' + stats.dealt +
      ' completed hands"></canvas></div><dl class="stat-grid session-metrics">' + metricHtml + '</dl>' +
      '<div class="stats-review"><h4>Biggest decisions to revisit</h4>' +
      (stats.leaks.length ? '<ol class="review-priorities">' + stats.leaks.map(review => '<li><button type="button" data-review-hand="' +
        review.index + '"><span>Hand ' + review.hand + ' · ' + STREETS[review.street] + '</span><strong>' +
        escape(actionLabel(review.chosen, review)) + '<small> Highest EV · ' + escape(actionLabel(review.best, review)) +
        '</small></strong><span class="stat-down">−' + (review.loss / stats.bb).toFixed(2) + ' bb EV</span></button></li>').join('') +
        '</ol>' : '<p class="stats-muted">' + (stats.reviews ? 'No reviewed move trailed by 0.35 big blinds or more.' :
        'Decision reviews appear after you act.') + '</p>') +
      '<p class="stats-muted">EV is a solver estimate. Results and decision quality are tracked separately.</p></div></section>';
  }

  function library(logs) {
    return '<div class="archive-tools"><div><h3>Saved sessions</h3><p>' + logs.length + ' / ' + LOG_LIMIT + ' saved on this device</p></div>' +
      btn('import', 'Open file') + '</div>' + (logs.length ? '<div class="archive-list">' + logs.map(log => {
        let stats = libraryStats.get(log);
      if (!stats) libraryStats.set(log, stats = sessionStats(log));
        return '<article class="archive-row"><button type="button" class="archive-open" data-open-log="' + escape(log.id) +
          '"><span class="archive-mark" data-outcome="' + log.outcome + '" aria-hidden="true">' +
          (log.outcome === 'won' ? '♠' : '♦') + '</span><span><strong>' + outcome(log) + '</strong><small>' +
          date.format(log.ended) + ' · ' + stats.dealt + ' hands</small></span><b class="' +
          (stats.net < 0 ? 'stat-down' : 'stat-up') + '">' + signed(stats.net) + '</b></button></article>';
      }).join('') + '</div><div class="archive-foot"><p>New logs replace the oldest when the list is full. Export a file to keep it.</p>' +
        btn('remove-all', 'Delete all', 'fold') + '</div>' :
      spot('No saved sessions', 'Completed sessions and early exits are saved here. Open an exported file to review it.'));
  }

  function refresh(force = false) {
    if (!dialog.open) return;
    const context = getContext();
    const { session, journal, replay, archives, storageError } = context;
    const archived = tab === 'logs' ? archives.find(log => log.id === openLog) : null;
    const log = archived ?? replay?.log ?? journal;
    const last = log ? log.hands.length - 1 : 0;
    const liveIndex = replay?.index ?? last;
    const index = archived ? selectedHand ?? last : tab === 'session' ? liveIndex : selectedHand ?? liveIndex;
    const record = log?.hands[index];
    const atCursor = !archived && index === liveIndex && selectedHand === null;
    const cursor = atCursor ? replay?.step ?? record?.moves.length : record?.moves.length;
    const nextStamp = [tab, openLog, remove, selectedHand, context.archives.map(item => item.id).join('|'), log?.id,
      index, cursor, record?.reviews.length, record?.pending, record?.unreviewed, log?.outcome, replay?.step].join('/');
    message.textContent = [notice, storageError].filter(Boolean).join(' ');
    if (!force && stamp === nextStamp) return;
    stamp = nextStamp;
    const opened = [...body.querySelectorAll('.stats-review .review-row[open]')].map(node => node.querySelector('small')?.textContent);
    chart = null;
    for (const button of buttons) button.setAttribute('aria-pressed', String(tab === button.dataset.statsTab));
    if (tab === 'logs' && !archived) body.innerHTML = library(archives);
    else if (!log || !record) body.innerHTML = spot('Take a seat', 'Your hand stats and decision review will appear here as you play.');
    else {
      const current = atCursor && session ? session : replayHand(log, index, cursor);
      const stats = sessionStats(log, index, current, cursor);
      const migrated = log.origin.handNumber > 1 || log.origin.hand.history.length
        ? '<p class="stats-muted">This recording starts from an earlier saved table. Previous hands are unavailable.</p>' : '';
      if (archived) {
        const full = index === last ? stats : sessionStats(log);
        body.innerHTML = '<div class="archive-tools archive-detail-tools"><div>' + btn('back', 'All logs') +
          '<p>' + date.format(log.ended) + '</p></div><div>' + btn('replay', 'Replay', 'primary') +
          btn('export', 'Export file') + btn('remove', 'Delete', 'fold') + '</div></div>' + migrated +
          overview(log, full, true) + handSection(log, index, current, cursor, stats, false);
      } else if (tab === 'session') body.innerHTML = migrated + overview(log, stats, Boolean(replay || log.outcome));
      else body.innerHTML = migrated + handSection(log, index, current, cursor, stats, !replay, Boolean(replay));
    }
    if (remove) {
      body.insertAdjacentHTML('afterbegin', '<section class="delete-confirm" aria-label="Confirm log deletion"><div><strong>' +
        (remove === 'all' ? 'Delete all saved logs?' : 'Delete this session log?') +
        '</strong><p>Export any sessions you want to keep.</p></div><div>' + btn('cancel-delete', 'Cancel') +
        btn('confirm-delete', 'Delete', 'fold') + '</div></section>');
    }
    for (const detail of body.querySelectorAll('.stats-review .review-row')) {
      if (opened.includes(detail.querySelector('small')?.textContent)) detail.open = true;
    }
    for (const row of body.querySelectorAll('.review-row')) animateDisclosure(row);
    if (chart) drawBankroll($('stats-chart'), chart, dollar);
  }

  function transition() {
    if (!reducedMotion()) body.animate?.([{ opacity: .35, transform: 'translateY(6px)' },
      { opacity: 1, transform: 'none' }], { duration: 210, easing: 'cubic-bezier(.22, 1, .36, 1)' });
  }

  function chooseTab(next) {
    tab = next;
    selectedHand = null;
    openLog = null;
    remove = null;
    notice = '';
    refresh(true);
    transition();
    dialog.scrollTop = 0;
  }

  function open(next) {
    if (!dialog.open) dialog.showModal();
    chooseTab(next);
  }

  function close(animate = true) {
    if (!dialog.open || closing) return;
    const end = () => {
      dialog.close();
      closing = null;
    };
    if (!animate || reducedMotion() || !dialog.animate) end();
    else {
      closing = dialog.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(8px)' }],
        { duration: 145, easing: 'ease-in', fill: 'both' });
      closing.onfinish = () => { closing.cancel(); end(); };
    }
  }

  const exportLog = log => {
    const href = URL.createObjectURL(new Blob([exportJournal(log)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = 'riverline-' + new Date(log.ended).toISOString().slice(0, 10) + '-' + log.id.slice(0, 8) + '.json';
    dialog.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 25_000);
  };

  $('open-stats').addEventListener('click', () => open(getContext().session ? 'hand' : 'logs'));
  $('open-hand-stats').addEventListener('click', () => open('hand'));
  $('close-stats').addEventListener('click', () => close());
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('click', event => { if (event.target === dialog) {
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) close();
  } });
  for (const button of buttons) button.addEventListener('click', () => chooseTab(button.dataset.statsTab));
  body.addEventListener('change', event => {
    if (event.target.id !== 'stats-hand-select') return;
    selectedHand = event.target.value === '' ? null : Number(event.target.value);
    refresh(true);
    $('stats-hand-select')?.focus({ preventScroll: true });
    transition();
  });
  body.addEventListener('click', event => {
    const control = event.target.closest('button');
    if (!control) return;
    if (control.dataset.openLog) {
      openLog = control.dataset.openLog;
      selectedHand = null;
      refresh(true);
      transition();
      dialog.scrollTop = 0;
      return;
    }
    if (control.dataset.reviewHand !== undefined) {
      selectedHand = Number(control.dataset.reviewHand);
      if (tab !== 'logs') tab = 'hand';
      refresh(true);
      transition();
      [...body.querySelectorAll('.stats-review')].at(-1)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const archives = getContext().archives;
    const log = archives.find(item => item.id === openLog);
    switch (control.dataset.statsAction) {
      case 'back': chooseTab('logs'); return;
      case 'import': input.click(); return;
      case 'export': if (log) exportLog(log); return;
      case 'replay':
        if (log) { close(false); startReplay(log, selectedHand ?? 0); }
        return;
      case 'remove': if (log) remove = log.id; break;
      case 'remove-all': remove = 'all'; break;
      case 'cancel-delete': remove = null; break;
      case 'confirm-delete':
        changeArchives(remove === 'all' ? [] : archives.filter(log => log.id !== remove));
        notice = remove === 'all' ? 'All saved logs deleted.' : 'Session log deleted.';
        if (openLog === remove || remove === 'all') openLog = null;
        remove = null;
        break;
      default: return;
    }
    refresh(true);
    if (remove) body.querySelector('[data-stats-action="cancel-delete"]')?.focus();
  });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    try {
      if (file.size > 64 * 1024 * 1024) throw new Error('Choose a log file smaller than 64 MB.');
      const log = importJournal(await file.text());
      changeArchives(retainLog(getContext().archives, log));
      tab = 'logs';
      openLog = log.id;
      selectedHand = null;
      remove = null;
      notice = 'Session file opened.';
    } catch (error) {
      notice = 'Could not open that log. ' + (error instanceof SyntaxError ? 'Choose a Riverline JSON export.' : error.message);
    }
    refresh(true);
    transition();
  });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
    const canvas = $('stats-chart');
    if (chart && canvas && Math.abs(canvas.width / Math.min(devicePixelRatio || 1, 3) - canvas.clientWidth) >= 1) {
      drawBankroll(canvas, chart, dollar);
    }
  }).observe(dialog);
  return { refresh };
}
