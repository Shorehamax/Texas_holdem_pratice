import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { actionKey, applyAction, createSession, informationSet, potSize } from '../web/engine.js';

const [rawSeats, rawFirst, rawDeals, policyPath = 'web/strategy.js'] = process.argv.slice(2);
const [seats, first, deals] = [rawSeats, rawFirst, rawDeals].map(Number);
assert.ok(Number.isInteger(seats) && seats >= 2 && seats <= 6 && Number.isInteger(first) && first > 0 && deals >= 2 && Number.isInteger(deals),
  'Pass table seats (2–6), first seed, and number of independent duplicate deals.');
const command = JSON.parse(process.env.RIVERLINE_REFERENCE_COMMAND ?? 'null');
assert.ok(Array.isArray(command) && command.length > 0, 'Set RIVERLINE_REFERENCE_COMMAND to a JSON argv array.');
const { analyze } = await import(pathToFileURL(resolve(policyPath)));
const bot = spawn(command[0], command.slice(1), {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: { ...process.env, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' }
});
const lines = createInterface({ input: bot.stdout })[Symbol.asyncIterator]();
const exited = new Promise(resolveExit => {
  bot.once('error', error => resolveExit({ error }));
  bot.once('exit', (code, signal) => resolveExit({ code, signal }));
});

const referenceSources = {};
let request = 0;
async function reference(info, seed) {
  const id = ++request;
  bot.stdin.write(JSON.stringify({ id, info, seed }) + '\n');
  const answer = await Promise.race([lines.next(), exited]);
  assert.ok(!answer.done && answer.value, 'Reference process ended before returning an action.');
  const result = JSON.parse(answer.value);
  assert.ok(result.ok && result.id === id, result.error ?? 'Reference reply did not match the request.');
  const action = result.action;
  referenceSources[result.source] = (referenceSources[result.source] ?? 0) + 1;
  const { legal } = info;
  assert.ok(action.type === 'raise' ? legal.canRaise && Number.isSafeInteger(action.to) && action.to >= legal.minTo && action.to <= legal.maxTo :
    (legal.toCall ? ['fold', 'call'].includes(action.type) : action.type === 'check'),
  'Reference returned an illegal action: ' + actionKey(action));
  return action;
}

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const byStreet = Array.from({ length: 4 }, () => ({ decisions: 0, folds: 0, calls: 0, checks: 0, raises: 0, allIns: 0 }));
const showdowns = { count: 0, reachedFlop: 0, netBb: 0, nonShowdownBb: 0 };
const clusters = [];
let outlier = { gainBb: 0, seed: 0, place: 0, history: [] };
try {
  for (let seed = first; seed < first + deals; seed++) {
    const scores = [];
    for (let place = 0; place < seats; place++) {
      const game = createSession({ mode: 'simulation', target: 1_000_000, opponents: seats - 1, seed });
      const start = 100 * game.bb;
      for (const id of game.hand.seats) game.players[id].stack = start - game.hand.wagers[id];
      for (let turns = 0; !game.hand.result; turns++) {
        assert.ok(turns < 140, 'Hand exceeded the sanity limit.');
        const info = informationSet(game);
        const action = info.seat === place ? (await analyze(info)).mix :
          await reference(info, (Math.imul(seed, 0x85ebca6b) ^ Math.imul(info.seat + 1, 0x632be5ab) ^ turns) >>> 0);
        if (info.seat === place) {
          const tally = byStreet[info.street];
          tally.decisions++;
          tally[action.type === 'check' ? 'checks' : action.type + 's']++;
          if (action.type === 'raise' && action.to === info.legal.maxTo) tally.allIns++;
        }
        applyAction(game, action);
      }
      assert.equal(potSize(game.players.map(player => player?.stack ?? 0)), seats * start);
      const gainBb = (game.players[place].stack - start) / game.bb;
      const reached = game.hand.board.length >= 3;
      const showed = game.hand.result.showdown && game.hand.result.revealed.includes(place);
      showdowns.count += Number(showed);
      showdowns.reachedFlop += Number(reached);
      showdowns[showed ? 'netBb' : 'nonShowdownBb'] += gainBb;
      scores.push(gainBb);
      if (gainBb < outlier.gainBb) outlier = { gainBb, seed, place, hole: game.hand.hole[place],
        board: game.hand.board, history: game.hand.history.map(move => [move.seat, move.street, move.type, move.to / game.bb]) };
    }
    clusters.push(mean(scores) * 100);
  }
  const score = mean(clusters);
  const se = Math.sqrt(clusters.reduce((sum, value) => sum + (value - score) ** 2, 0) / ((deals - 1) * deals));
  console.log(JSON.stringify({ seats, first, deals, hands: deals * seats, bbPer100: score, se, byStreet, showdowns, referenceSources, outlier, clusters }, null, 2));
} finally {
  bot.stdin.end();
  await exited;
}
