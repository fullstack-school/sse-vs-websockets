import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { FakeModel, type ModelOptions } from './model.ts';
import { Runs } from './runs.ts';

export type Mode = 'minimal' | 'careful';

export type ServerOptions = {
  mode: Mode;
  model?: FakeModel;
  modelOptions?: ModelOptions;
  /** Careful mode: a comment (SSE) or a ping (WebSocket) this often. */
  heartbeatMs?: number;
  /** Careful mode: how long a run nobody listens to keeps going. */
  graceMs?: number;
};

const PUBLIC = new URL('../public/', import.meta.url);
const STATIC: Record<string, string> = {
  '/': 'index.html',
  '/client.js': 'client.js',
};

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

// #region minimal
/** The handler most examples show: stream every token, then end. */
async function minimalStream(
  res: http.ServerResponse,
  model: FakeModel,
  modelOptions: ModelOptions,
) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
  });
  res.flushHeaders();
  const signal = new AbortController().signal;
  for await (const token of model.generate(signal, modelOptions))
    res.write(`data: ${token.text}\n\n`);
  res.end();
}
// #endregion minimal

// #region careful
/** The same stream, with what a proxy, a drop and a stop button need. */
function carefulStream(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  runs: Runs,
  run: string,
  heartbeatMs: number,
) {
  const lastId = req.headers['last-event-id'];
  const after = lastId === undefined ? -1 : Number(lastId);
  // Nothing left to send: 204 tells EventSource to stop reconnecting.
  if (runs.nothingAfter(run, after)) {
    res.writeHead(204).end();
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders();
  const heartbeat = setInterval(() => res.write(': ping\n\n'), heartbeatMs);
  const unsubscribe = runs.subscribe(run, after, (e) => {
    if (e.type === 'done') res.end('event: done\ndata:\n\n');
    else res.write(`id: ${e.token.index}\ndata: ${e.token.text}\n\n`);
  });
  res.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}
// #endregion careful

export function createServer(opts: ServerOptions) {
  const model = opts.model ?? new FakeModel();
  const modelOptions = opts.modelOptions ?? {};
  const heartbeatMs = opts.heartbeatMs ?? 15_000;
  const runs = new Runs(model, opts.graceMs ?? 5000, modelOptions);
  const careful = opts.mode === 'careful';

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const file = STATIC[url.pathname];
    if (req.method === 'GET' && file) {
      const type = file.endsWith('.js') ? 'text/javascript' : 'text/html';
      res.writeHead(200, { 'content-type': type });
      res.end(fs.readFileSync(new URL(file, PUBLIC)));
      return;
    }
    // EventSource: GET, the run id in the URL.
    if (req.method === 'GET' && url.pathname === '/sse') {
      const run = url.searchParams.get('run') ?? '';
      if (careful) carefulStream(req, res, runs, run, heartbeatMs);
      else await minimalStream(res, model, modelOptions);
      return;
    }
    // fetch: POST with a JSON body, the same event-stream format back.
    if (req.method === 'POST' && url.pathname === '/stream') {
      const { run } = JSON.parse(await readBody(req));
      if (careful) carefulStream(req, res, runs, run, heartbeatMs);
      else await minimalStream(res, model, modelOptions);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/cancel') {
      const { run } = JSON.parse(await readBody(req));
      if (careful) runs.cancel(run);
      res.writeHead(204).end();
      return;
    }
    // A GET /ws that reached us without its Upgrade header.
    if (url.pathname === '/ws') {
      res.writeHead(426, { 'content-type': 'text/plain' });
      res.end('expected a WebSocket upgrade\n');
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws) => {
    if (!careful) {
      ws.on('message', async () => {
        const signal = new AbortController().signal;
        for await (const token of model.generate(signal, modelOptions))
          ws.send(JSON.stringify({ text: token.text }));
        ws.close(1000);
      });
      return;
    }
    // #region carefulWs
    let unsubscribe = () => {};
    let run = '';
    const ping = setInterval(() => ws.ping(), heartbeatMs);
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data));
      if (msg.cancel) return runs.cancel(run);
      run = msg.run;
      unsubscribe = runs.subscribe(run, msg.after ?? -1, (e) => {
        if (e.type === 'done') ws.send(JSON.stringify({ done: true }));
        else ws.send(JSON.stringify(e.token));
      });
    });
    ws.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
    // #endregion carefulWs
  });

  return {
    model,
    server,
    async listen(port = 0): Promise<number> {
      await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
      return (server.address() as AddressInfo).port;
    },
    async close() {
      for (const ws of wss.clients) ws.terminate();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

if (import.meta.main) {
  const mode = (process.argv[2] ?? 'careful') as Mode;
  const app = createServer({ mode });
  const port = await app.listen(Number(process.env.PORT ?? 3000));
  console.log(`${mode} server on http://127.0.0.1:${port}`);
}
