// npm run measure [-- group ...]: the scenarios at real settings (nginx's own 60 s read timeout, a model that
// thinks for 70 s), printed as tables. Groups: buffering, drop, end, stop, silence (all by default, about two and
// a half minutes). A full run also saves results/<date>/measure.json.
import fs from 'node:fs';
import os from 'node:os';
import { Browser } from './browser.ts';
import { type Result, run, type Scenario } from './harness.ts';
import { nginxPath, nginxVersion } from './nginx.ts';

const TRANSPORTS = ['sse', 'fetch', 'ws'] as const;
const MODES = ['minimal', 'careful'] as const;
const NAME = { sse: 'EventSource', fetch: 'fetch POST', ws: 'WebSocket' };
const GROUPS = ['buffering', 'drop', 'end', 'stop', 'silence'];

const asked = process.argv.slice(2).filter((a) => GROUPS.includes(a));
const groups = asked.length ? asked : GROUPS;

if (!nginxPath()) {
  console.error('No nginx found: install it or set NGINX');
  process.exit(1);
}

const each = <T>(list: readonly T[], fn: (x: T) => Scenario[]) => list.flatMap(fn);

const SCENARIOS: Record<string, Scenario[]> = {
  buffering: each(['direct', 'stock', 'fixed'] as const, (front) =>
    each(TRANSPORTS, (transport) => MODES.map((mode) => ({ transport, mode, front }))),
  ),
  // Every connection is cut when the model makes its 11th token.
  drop: each(TRANSPORTS, (transport) =>
    MODES.map((mode) => ({
      transport,
      mode,
      front: 'relay' as const,
      dropAt: 10,
      watchMs: 8000,
    })),
  ),
  end: each(TRANSPORTS, (transport) =>
    MODES.map((mode) => ({
      transport,
      mode,
      front: 'direct' as const,
      watchMs: 10_000,
    })),
  ),
  stop: each(['direct', 'fixed'] as const, (front) =>
    each(TRANSPORTS, (transport) => [
      { transport, mode: 'minimal' as const, front, stopAfter: 10 },
      // Stops the model when the connection closes, no explicit cancel.
      {
        transport,
        mode: 'careful' as const,
        careful: false,
        graceMs: 0,
        front,
        stopAfter: 10,
      },
      { transport, mode: 'careful' as const, front, stopAfter: 10 },
    ]),
  ),
  // The model thinks for 70 s; nginx keeps its 60 s proxy_read_timeout.
  silence: each(TRANSPORTS, (transport) =>
    MODES.map((mode) => ({
      transport,
      mode,
      front: 'fixed' as const,
      modelOptions: { thinkMs: 70_000 },
      watchMs: 140_000,
    })),
  ),
};

const browser = await Browser.launch();
const results: Record<string, Result[]> = {};
// The silence runs mostly wait, so they run side by side while the rest run one at a time.
const silence = groups.includes('silence')
  ? Promise.all(SCENARIOS.silence.map((s) => run(browser, s)))
  : Promise.resolve([]);
for (const g of groups.filter((g) => g !== 'silence')) {
  results[g] = [];
  for (const s of SCENARIOS[g]) results[g].push(await run(browser, s));
}
if (groups.includes('silence')) results.silence = await silence;
await browser.close();

const ms = (v: number | null) => (v === null ? '-' : `${Math.round(v)} ms`);
const table = (head: string[], rows: (string | number)[][]) => {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  for (const r of [head, ...rows])
    console.log(
      r
        .map((c, i) => String(c).padEnd(widths[i]))
        .join('  ')
        .trimEnd(),
    );
};
const server = (r: Result) =>
  r.mode === 'minimal' ? 'minimal' : r.careful === false ? 'on close' : 'careful';
const yes = (b: boolean) => (b ? 'yes' : 'no');
const lostAt = (r: Result) =>
  r.log.find((e) => e.kind === 'error' || (e.kind === 'close' && e.code === 1006));

const printers: Record<string, () => void> = {
  buffering: () => {
    console.log('Buffering: 40 tokens, one every 50 ms');
    table(
      ['front', 'transport', 'server', 'first token', 'last token', 'arrivals'],
      results.buffering.map((r) => [
        r.front,
        NAME[r.transport],
        server(r),
        ms(r.firstToken),
        ms(r.lastToken),
        r.opens ? r.arrivals : 'never opened',
      ]),
    );
  },
  drop: () => {
    console.log('Drop: every connection cut as the model makes token 11');
    table(
      ['transport', 'server', 'shown', 'complete', 'opens', 'model runs'],
      results.drop.map((r) => [
        NAME[r.transport],
        server(r),
        r.shown,
        yes(r.complete),
        r.opens,
        r.generations,
      ]),
    );
  },
  end: () => {
    console.log('Normal end: watched for 10 s from the start');
    table(
      ['transport', 'server', 'shown', 'complete', 'opens', 'model runs'],
      results.end.map((r) => [
        NAME[r.transport],
        server(r),
        r.shown,
        yes(r.complete),
        r.opens,
        r.generations,
      ]),
    );
  },
  stop: () => {
    console.log('Stop pressed after 10 tokens');
    table(
      ['front', 'transport', 'server', 'tokens made after stop'],
      results.stop.map((r) => [r.front, NAME[r.transport], server(r), r.madeAfterStop ?? '-']),
    );
  },
  silence: () => {
    console.log('Silence: the model thinks 70 s, nginx proxy_read_timeout 60 s (default)');
    table(
      ['transport', 'server', 'connection lost', 'shown', 'model runs'],
      results.silence.map((r) => {
        const lost = lostAt(r);
        return [NAME[r.transport], server(r), lost ? ms(lost.t) : 'never', r.shown, r.generations];
      }),
    );
  },
};
groups.forEach((g, i) => {
  if (i) console.log('');
  printers[g]();
});

if (!asked.length) {
  const on = {
    date: new Date().toISOString().slice(0, 10),
    chrome: browser.version,
    nginx: nginxVersion(),
    node: process.version,
    os: `${os.type()} ${os.release()}`,
    cpu: os.cpus()[0]?.model ?? 'unknown',
  };
  const dir = new URL(`../results/${on.date}/`, import.meta.url);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(new URL('measure.json', dir), `${JSON.stringify({ on, results }, null, 1)}\n`);
  console.log(`\n${on.chrome}, nginx ${on.nginx}, Node ${on.node}, ${on.os}, ${on.cpu}`);
}
