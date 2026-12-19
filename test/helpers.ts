import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { Browser } from '../src/browser.ts';
import type { Result } from '../src/harness.ts';
import { nginxPath } from '../src/nginx.ts';

/** On CI nginx must be there; on a laptop without it, the nginx tests skip. */
export const noNginx = !nginxPath() && !process.env.CI ? 'no nginx: set NGINX to run these' : false;

export function useBrowser(): () => Browser {
  let browser: Browser;
  before(async () => {
    browser = await Browser.launch();
  });
  after(async () => {
    await browser.close();
  });
  return () => browser;
}

// #region assertStreamed
/**
 * Fails when the browser got the answer in a few lumps instead of token by
 * token: the check that catches a buffering proxy. 40 tokens 50 ms apart
 * should arrive at 40 separate moments, the first one well before the end.
 */
export function assertStreamed(r: Result) {
  assert.equal(r.shown, 40, 'every token arrived');
  assert.ok(
    r.arrivals >= 30,
    `tokens arrived at ${r.arrivals} separate moments, expected 30 or more`,
  );
  assert.ok(
    (r.firstToken ?? Infinity) < 500,
    `first token at ${r.firstToken} ms, expected under 500 ms`,
  );
}
// #endregion assertStreamed
