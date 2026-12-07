import { analyze, reviewDecision } from './strategy.js';

let bridgeSequence = 0;
const pending = new Map();

function nativeRank(cards) {
  return new Promise(resolve => {
    const request = ++bridgeSequence;
    pending.set(request, resolve);
    postMessage({ type: 'rank', request, cards });
  });
}

self.addEventListener('message', async ({ data }) => {
  if (data.type === 'rank-result') {
    pending.get(data.request)?.(data.result);
    pending.delete(data.request);
    return;
  }
  if (data.type !== 'analyze') return;
  try {
    const result = await analyze(data.info, data.action, data.native ? nativeRank : undefined);
    postMessage({ type: 'result', id: data.id, result, feedback: data.action ? reviewDecision(data.action, result) : null });
  } catch (error) {
    postMessage({ type: 'failure', id: data.id, message: error.message });
  }
});
