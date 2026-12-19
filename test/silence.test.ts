import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Result, run, type Transport } from '../src/harness.ts';
import type { Mode } from '../src/server.ts';
import { noNginx, useBrowser } from './helpers.ts';

const browser = useBrowser();

// The same as nginx's 60 s default and a 70 s think, scaled down: the proxy
// gives up after 2 s of silence and the model thinks for 3 s.
const silent = (transport: Transport, mode: Mode): Promise<Result> =>
  run(browser(), {
    transport,
    mode,
    front: 'fixed',
    readTimeout: '2s',
    modelOptions: { thinkMs: 3000 },
    heartbeatMs: 500,
    watchMs: 7000,
  });

test('sse: nginx closes a silent stream and EventSource asks the minimal server again', {
  skip: noNginx,
}, async () => {
  const r = await silent('sse', 'minimal');
  assert.equal(r.shown, 0);
  assert.ok(r.generations >= 2, `${r.generations} generations`);
});

for (const transport of ['fetch', 'ws'] as const)
  test(`${transport}: nginx closes a silent stream and the minimal client gets nothing`, {
    skip: noNginx,
  }, async () => {
    const r = await silent(transport, 'minimal');
    assert.equal(r.shown, 0);
    assert.equal(r.generations, 1);
  });

for (const transport of ['sse', 'fetch', 'ws'] as const)
  test(`${transport}: a heartbeat keeps the silent stream open and the answer arrives`, {
    skip: noNginx,
  }, async () => {
    const r = await silent(transport, 'careful');
    assert.equal(r.opens, 1);
    assert.equal(r.generations, 1);
    assert.equal(r.complete, true);
  });
