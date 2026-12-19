import { setTimeout as sleep } from 'node:timers/promises';
import type { Browser } from './browser.ts';
import { ANSWER, FakeModel, type ModelOptions, TOKENS } from './model.ts';
import { startNginx } from './nginx.ts';
import { startRelay } from './relay.ts';
import { createServer, type Mode } from './server.ts';

export type Transport = 'sse' | 'fetch' | 'ws';
export type Front = 'direct' | 'relay' | 'stock' | 'fixed';

export type Scenario = {
  transport: Transport;
  /** The server: the handler most examples show, or the careful one. */
  mode: Mode;
  /** The client resumes and cancels out loud (defaults to the server's mode). */
  careful?: boolean;
  front: Front;
  /** Drop every connection when the model makes this token (0-based), first generation only. */
  dropAt?: number;
  /** Press stop when the browser has shown this many tokens. */
  stopAfter?: number;
  /** How long to watch the page before reading it. */
  watchMs?: number;
  modelOptions?: ModelOptions;
  heartbeatMs?: number;
  graceMs?: number;
  readTimeout?: string;
};

type LogEntry = {
  t: number;
  kind: string;
  text?: string;
  code?: number;
  status?: number;
  message?: string;
};

export type Result = Scenario & {
  /** ms from the start to the first token at the browser. */
  firstToken: number | null;
  /** ms from the start to the last token at the browser. */
  lastToken: number | null;
  /** How many separate moments tokens arrived in (40 for a real stream, 1 when held back). */
  arrivals: number;
  /** Each token's arrival time, in order. */
  tokenTimes: number[];
  shown: number;
  complete: boolean;
  opens: number;
  generations: number;
  tokensMade: number;
  /** Tokens the model made after the browser pressed stop. */
  madeAfterStop: number | null;
  /** ms the browser waited between losing the stream and opening it again. */
  reconnectAfter: number | null;
  log: LogEntry[];
};

export async function run(browser: Browser, s: Scenario): Promise<Result> {
  const model = new FakeModel();
  const app = createServer({
    mode: s.mode,
    model,
    modelOptions: s.modelOptions,
    heartbeatMs: s.heartbeatMs,
    graceMs: s.graceMs,
  });
  const appPort = await app.listen();
  const relay = s.front === 'relay' ? await startRelay(appPort) : null;
  const nginx =
    s.front === 'stock' || s.front === 'fixed'
      ? await startNginx(s.front, appPort, { readTimeout: s.readTimeout })
      : null;
  const port = relay?.port ?? nginx?.port ?? appPort;
  const off = model.onToken((t) => {
    if (t.generation === 1 && t.index === s.dropAt) relay?.cut();
  });
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    const careful = s.careful ?? s.mode === 'careful';
    await page.run(
      `stream(${JSON.stringify(s.transport)}, ${JSON.stringify({ careful, stopAfter: s.stopAfter ?? 0 })})`,
    );
    await sleep(s.watchMs ?? 3000);
    const state = await page.run<{ log: LogEntry[]; answer: string[] }>(
      '({ log: state.log, answer: state.answer })',
    );
    return { ...s, ...summarize(state.log, state.answer, model) };
  } finally {
    off();
    await page.close().catch(() => {});
    await nginx?.close();
    await relay?.close();
    await app.close();
  }
}

function summarize(log: LogEntry[], answer: string[], model: FakeModel) {
  const tokenTimes = log.filter((e) => e.kind === 'token').map((e) => e.t);
  let arrivals = 0;
  let prev = Number.NEGATIVE_INFINITY;
  for (const t of tokenTimes) {
    if (t - prev > 5) arrivals++;
    prev = t;
  }
  const stopAt = log.findIndex((e) => e.kind === 'stop');
  const shownAtStop =
    stopAt === -1 ? null : log.slice(0, stopAt).filter((e) => e.kind === 'token').length;
  const lost = log.find((e) => e.kind === 'error' || e.kind === 'close');
  const reopen = lost ? log.find((e) => e.kind === 'open' && e.t > lost.t) : undefined;
  return {
    firstToken: tokenTimes[0] ?? null,
    lastToken: tokenTimes.at(-1) ?? null,
    arrivals,
    tokenTimes,
    shown: answer.length,
    complete: answer.join(' ') === ANSWER,
    opens: log.filter((e) => e.kind === 'open').length,
    generations: model.generations,
    tokensMade: model.tokens.length,
    madeAfterStop: shownAtStop === null ? null : model.tokens.length - shownAtStop,
    reconnectAfter: lost && reopen ? Math.round(reopen.t - lost.t) : null,
    log,
  };
}

export const TOKEN_COUNT = TOKENS.length;
