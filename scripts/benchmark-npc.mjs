import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyAction, createSession, HERO, informationSet, legalActions, nextHand, potSize } from '../web/engine.js';

const [strategyFile = 'web/strategy.js', rawFirst = '1201', rawSessions = '6', rawHands = '12', mode = 'cash'] = process.argv.slice(2);
const { analyze } = await import(pathToFileURL(resolve(strategyFile)));
const first = Number(rawFirst);
const sessions = Number(rawSessions);
const hands = Number(rawHands);
assert.ok([first, sessions, hands].every(value => Number.isSafeInteger(value) && value > 0));
assert.ok(['cash', 'no-rake', 'legacy'].includes(mode));

const results = { mode, sessions, hands: 0, npcDecisions: 0, npcFacingBet: 0, npcFolds: 0, rake: 0, handsWithShove: 0, sessionsWithShove: 0,
  handsWithDeepShove: 0, sessionsWithDeepShove: 0, shovesByStreet: [0, 0, 0, 0],
  deepShovesByStreet: [0, 0, 0, 0], shoveCalls: 0, npcAllInCalls: 0, showdowns: 0 };
for (let seed = first; seed < first + sessions; seed++) {
  const opponents = mode === 'legacy' ? (seed % 3 === 0 ? 1 : 5) : seed % 5 + 1;
  const rules = mode === 'legacy' ? { target: 1_000_000 } : mode === 'no-rake' ? { rake: { basisPoints: 0, cap: 0 } } : {};
  const session = createSession({ ...rules, opponents, seed });
  let sessionShove = false;
  let sessionDeepShove = false;
  for (let deal = 0; deal < hands; deal++) {
    const chips = potSize(session.hand.contributions) + session.players.reduce((total, player) => total + (player?.stack ?? 0), 0);
    let handShove = false;
    let handDeepShove = false;
    let lastShove = null;
    for (let moves = 0; !session.hand.result; moves++) {
      assert.ok(moves < 160, 'Expected a finished Hold’em hand');
      const info = informationSet(session);
      const legal = legalActions(session);
      let action;
      let shoved = false;
      if (info.seat === HERO) {
        // Exercise both an aggressive opening style and a passive one, with
        // a finite call budget so the benchmark includes multi-hand sessions.
        const raised = info.history.some(move => move.street === info.street && move.type === 'raise');
        const open = seed % 2 === 0 && !raised && legal.canRaise && info.street === 0;
        action = open ? { type: 'raise', to: Math.max(legal.minTo, Math.min(legal.maxTo, info.bb * 3)) } :
          { type: !legal.toCall ? 'check' : legal.toCall <= 8 * info.bb ? 'call' : 'fold' };
      } else {
        results.npcDecisions++;
        results.npcFacingBet += Number(legal.toCall > 0);
        action = (await analyze(info)).mix;
        results.npcFolds += Number(action.type === 'fold');
        if (action.type === 'raise') {
          const cap = Math.min(legal.maxTo, Math.max(...info.rivals.map(id => info.wagers[id] + info.stacks[id])));
          if (action.to >= cap) {
            handShove = true;
            results.shovesByStreet[info.street]++;
            shoved = true;
            const additional = cap - legal.current;
            const potAfterCall = potSize(info.contributions) + legal.toCall;
            if (additional > 18 * info.bb && additional > potAfterCall * 1.5) {
              results.deepShovesByStreet[info.street]++;
              handDeepShove = true;
            }
          }
        }
        if (action.type === 'call' && legal.toCall === info.stacks[info.seat]) results.npcAllInCalls++;
      }
      if (action.type === 'raise') lastShove = shoved ? info.street : null;
      if (action.type === 'call' && lastShove === info.street) {
        results.shoveCalls++;
        lastShove = null;
      }
      applyAction(session, action);
    }
    const rake = session.hand.result.rake ?? 0;
    assert.equal(session.players.reduce((total, player) => total + (player?.stack ?? 0), 0) + rake, chips);
    results.rake += rake;
    results.hands++;
    results.handsWithShove += Number(handShove);
    results.handsWithDeepShove += Number(handDeepShove);
    results.showdowns += Number(session.hand.result.showdown);
    sessionShove ||= handShove;
    sessionDeepShove ||= handDeepShove;
    if (deal + 1 < hands && !nextHand(session)) break;
  }
  results.sessionsWithShove += Number(sessionShove);
  results.sessionsWithDeepShove += Number(sessionDeepShove);
}
console.log(JSON.stringify(results, null, 2));
