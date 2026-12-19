import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '../src/harness.ts';
import { useBrowser } from './helpers.ts';

const browser = useBrowser();

test('sse: after a normal end, EventSource reconnects and the minimal server answers again', async () => {
  const r = await run(browser(), {
    transport: 'sse',
    mode: 'minimal',
    front: 'direct',
    watchMs: 7500,
  });
  assert.equal(r.generations, 2);
  assert.equal(r.shown, 80);
});

test('sse: an event: done that the client closes on ends it after one generation', async () => {
  const r = await run(browser(), {
    transport: 'sse',
    mode: 'careful',
    front: 'direct',
    watchMs: 7500,
  });
  assert.equal(r.generations, 1);
  assert.equal(r.complete, true);
  assert.ok(r.log.some((e) => e.kind === 'done'));
});

for (const transport of ['fetch', 'ws'] as const)
  test(`${transport}: a normal end is the end`, async () => {
    const r = await run(browser(), {
      transport,
      mode: 'minimal',
      front: 'direct',
      watchMs: 7500,
    });
    assert.equal(r.generations, 1);
    assert.equal(r.complete, true);
  });
