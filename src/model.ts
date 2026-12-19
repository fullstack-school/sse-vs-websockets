import { setTimeout as sleep } from 'node:timers/promises';

/** The answer the fake model streams, one word per token: 40 tokens. */
export const ANSWER =
  'Streaming works when every hop passes each token on as it arrives. ' +
  'A proxy that buffers, a reconnect that asks again, or a stop button ' +
  'that never reaches the model turns a fast answer into a slow or ' +
  'expensive one.';

export const TOKENS = ANSWER.split(' ');

export type ModelOptions = {
  /** Milliseconds between tokens. */
  intervalMs?: number;
  /** Milliseconds of silence before the first token (a model that thinks first). */
  thinkMs?: number;
};

export type Token = { index: number; text: string };

type TokenLog = { generation: number; index: number; at: number };

/**
 * A deterministic stand-in for an LLM API: the same 40 tokens at a fixed
 * rate, no key. It counts every generation and every token it makes,
 * because each one is something a real provider bills for.
 */
export class FakeModel {
  generations = 0;
  tokens: TokenLog[] = [];
  #onToken: ((t: TokenLog) => void)[] = [];

  // #region generate
  async *generate(
    signal: AbortSignal,
    { intervalMs = 50, thinkMs = 0 }: ModelOptions = {},
  ): AsyncGenerator<Token> {
    const generation = ++this.generations;
    if (thinkMs) await sleep(thinkMs, undefined, { signal });
    for (let index = 0; index < TOKENS.length; index++) {
      await sleep(intervalMs, undefined, { signal });
      const made = { generation, index, at: performance.now() };
      this.tokens.push(made);
      for (const fn of this.#onToken) fn(made);
      yield { index, text: TOKENS[index] };
    }
  }
  // #endregion generate

  /** Calls fn for every token any generation makes (the harness cuts connections on cue with it). */
  onToken(fn: (t: TokenLog) => void): () => void {
    this.#onToken.push(fn);
    return () => {
      this.#onToken = this.#onToken.filter((f) => f !== fn);
    };
  }

  /** Tokens made at or after a moment (performance.now() in this process). */
  tokensSince(at: number): number {
    return this.tokens.filter((t) => t.at >= at).length;
  }

  reset() {
    this.generations = 0;
    this.tokens = [];
  }
}
