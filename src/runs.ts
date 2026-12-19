import type { FakeModel, ModelOptions, Token } from './model.ts';

export type RunEvent = { type: 'token'; token: Token } | { type: 'done' };
type Listener = (e: RunEvent) => void;

type Run = {
  tokens: Token[];
  done: boolean;
  cancelled: boolean;
  controller: AbortController;
  listeners: Set<Listener>;
  grace?: NodeJS.Timeout;
};

/**
 * One generation per run id, kept apart from the connection that asked for
 * it. A reconnect with Last-Event-ID replays what it missed instead of
 * asking the model again; a run nobody listens to is stopped after
 * `graceMs`; a cancel stops it at once.
 */
export class Runs {
  #runs = new Map<string, Run>();
  #model: FakeModel;
  #graceMs: number;
  #modelOptions: ModelOptions;

  constructor(model: FakeModel, graceMs = 5000, modelOptions = {}) {
    this.#model = model;
    this.#graceMs = graceMs;
    this.#modelOptions = modelOptions;
  }

  // #region subscribe
  /** Sends every token after `after`, then the live ones. Returns unsubscribe. */
  subscribe(id: string, after: number, send: Listener): () => void {
    const run = this.#runs.get(id) ?? this.#start(id);
    clearTimeout(run.grace);
    for (const token of run.tokens) if (token.index > after) send({ type: 'token', token });
    if (run.done) send({ type: 'done' });
    else run.listeners.add(send);
    return () => {
      run.listeners.delete(send);
      if (!run.done && run.listeners.size === 0)
        run.grace = setTimeout(() => run.controller.abort(), this.#graceMs);
    };
  }

  cancel(id: string) {
    const run = this.#runs.get(id);
    if (!run) return;
    run.cancelled = true;
    run.controller.abort();
  }
  // #endregion subscribe

  /** True when a run was cancelled, or finished and the client has its last token. */
  nothingAfter(id: string, after: number): boolean {
    const run = this.#runs.get(id);
    if (!run) return false;
    return run.cancelled || (run.done && after >= run.tokens.length - 1);
  }

  #start(id: string): Run {
    const run: Run = {
      tokens: [],
      done: false,
      cancelled: false,
      controller: new AbortController(),
      listeners: new Set(),
    };
    this.#runs.set(id, run);
    this.#pump(run);
    return run;
  }

  async #pump(run: Run) {
    try {
      for await (const token of this.#model.generate(run.controller.signal, this.#modelOptions)) {
        run.tokens.push(token);
        for (const send of run.listeners) send({ type: 'token', token });
      }
      run.done = true;
      for (const send of run.listeners) send({ type: 'done' });
      run.listeners.clear();
    } catch (err) {
      if ((err as Error).name !== 'AbortError') throw err;
    }
  }
}
