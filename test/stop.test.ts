import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '../src/harness.ts';
import { noNginx, useBrowser } from './helpers.ts';

const browser = useBrowser();
const stop = { stopAfter: 10, watchMs: 3000 } as const;

for (const transport of ['sse', 'fetch', 'ws'] as const) {
  test(`${transport}: after stop, the minimal server lets the model make the other 30 tokens`, async () => {
    const r = await run(browser(), { transport, mode: 'minimal', front: 'direct', ...stop });
    assert.equal(r.shown, 10);
    assert.equal(r.madeAfterStop, 30);
  });

  test(`${transport}: an explicit cancel stops the model at once`, async () => {
    const r = await run(browser(), { transport, mode: 'careful', front: 'direct', ...stop });
    assert.equal(r.madeAfterStop, 0);
  });

  test(`${transport}: nginx passes the browser's close to a server that listens for it`, {
    skip: noNginx,
  }, async () => {
    const r = await run(browser(), {
      transport,
      mode: 'careful',
      careful: false,
      graceMs: 0,
      front: 'fixed',
      ...stop,
    });
    assert.equal(r.shown, 10);
    assert.equal(r.madeAfterStop, 0);
  });
}
