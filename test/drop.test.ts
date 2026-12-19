import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '../src/harness.ts';
import { useBrowser } from './helpers.ts';

const browser = useBrowser();
// Every connection is cut when the model makes token 10 (0-based): the browser has 10.
const drop = { front: 'relay', dropAt: 10, watchMs: 7000 } as const;

test('sse: EventSource reconnects and the minimal server runs the model again', async () => {
  const r = await run(browser(), { transport: 'sse', mode: 'minimal', ...drop });
  assert.equal(r.opens, 2);
  assert.equal(r.generations, 2);
  assert.equal(r.tokensMade, 80);
  // The first 10 tokens, then the whole answer again after them.
  assert.equal(r.shown, 50);
  assert.equal(r.complete, false);
  assert.ok((r.reconnectAfter ?? 0) >= 2500, `reconnected after ${r.reconnectAfter} ms`);
});

test('sse: the careful server replays from Last-Event-ID and runs the model once', async () => {
  const r = await run(browser(), { transport: 'sse', mode: 'careful', ...drop });
  assert.equal(r.opens, 2);
  assert.equal(r.generations, 1);
  assert.equal(r.complete, true);
});

for (const transport of ['fetch', 'ws'] as const) {
  test(`${transport}: the minimal client stops at 10 tokens while the model makes all 40`, async () => {
    const r = await run(browser(), { transport, mode: 'minimal', ...drop });
    assert.equal(r.opens, 1);
    assert.equal(r.shown, 10);
    assert.equal(r.generations, 1);
    assert.equal(r.tokensMade, 40);
  });

  test(`${transport}: a client that resumes from the last id gets the rest from one generation`, async () => {
    const r = await run(browser(), { transport, mode: 'careful', ...drop });
    assert.equal(r.opens, 2);
    assert.equal(r.generations, 1);
    assert.equal(r.complete, true);
  });
}
