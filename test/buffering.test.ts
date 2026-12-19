import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '../src/harness.ts';
import { assertStreamed, noNginx, useBrowser } from './helpers.ts';

const browser = useBrowser();

for (const transport of ['sse', 'fetch', 'ws'] as const)
  test(`${transport}: streams token by token with no proxy`, async () => {
    assertStreamed(await run(browser(), { transport, mode: 'minimal', front: 'direct' }));
  });

for (const transport of ['sse', 'fetch'] as const) {
  test(`${transport}: a stock nginx holds the whole answer and sends it in one lump`, {
    skip: noNginx,
  }, async () => {
    const r = await run(browser(), {
      transport,
      mode: 'minimal',
      front: 'stock',
    });
    assert.equal(r.shown, 40);
    assert.equal(r.arrivals, 1);
    assert.ok((r.firstToken ?? 0) > 1900, `first token at ${r.firstToken} ms`);
    assert.throws(() => assertStreamed(r));
  });

  test(`${transport}: X-Accel-Buffering: no from the app streams through the same stock nginx`, {
    skip: noNginx,
  }, async () => {
    assertStreamed(await run(browser(), { transport, mode: 'careful', front: 'stock' }));
  });
}

test('ws: a stock nginx never opens the WebSocket, whatever the app sends', {
  skip: noNginx,
}, async () => {
  for (const mode of ['minimal', 'careful'] as const) {
    const r = await run(browser(), { transport: 'ws', mode, front: 'stock' });
    assert.equal(r.opens, 0);
    assert.equal(r.shown, 0);
    assert.equal(r.generations, 0);
    assert.equal(r.log.find((e) => e.kind === 'close')?.code, 1006);
  }
});

for (const transport of ['sse', 'fetch', 'ws'] as const)
  test(`${transport}: the fixed nginx config streams the minimal server`, {
    skip: noNginx,
  }, async () => {
    assertStreamed(await run(browser(), { transport, mode: 'minimal', front: 'fixed' }));
  });
