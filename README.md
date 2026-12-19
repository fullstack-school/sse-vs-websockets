# sse-vs-websockets

[![ci](https://github.com/fullstack-school/sse-vs-websockets/actions/workflows/ci.yml/badge.svg)](https://github.com/fullstack-school/sse-vs-websockets/actions/workflows/ci.yml) [![Node 24.7+](https://img.shields.io/badge/node-24.7%2B-2f6f4f)](https://nodejs.org) [![Article](https://img.shields.io/badge/article-fullstack.school-2f6f4f)](https://fullstack.school/sse-vs-websockets/) [![Open in Codespaces](https://img.shields.io/badge/open_in-Codespaces-24292f?logo=github&logoColor=white)](https://codespaces.new/fullstack-school/sse-vs-websockets)

A fake LLM streams the same 40-token answer over EventSource, a fetch POST and a WebSocket to headless Chrome, direct and through nginx, while the harness drops the connection, presses stop or keeps the model silent for 70 s.

```console
$ npm run measure --silent -- buffering drop
Buffering: 40 tokens, one every 50 ms
front   transport    server   first token  last token  arrivals
direct  EventSource  minimal  53 ms        2015 ms     40
direct  EventSource  careful  54 ms        2013 ms     40
direct  fetch POST   minimal  54 ms        2011 ms     40
direct  fetch POST   careful  53 ms        2016 ms     40
direct  WebSocket    minimal  57 ms        2020 ms     40
direct  WebSocket    careful  55 ms        2019 ms     40
stock   EventSource  minimal  2013 ms      2013 ms     1
stock   EventSource  careful  54 ms        2014 ms     40
stock   fetch POST   minimal  2018 ms      2018 ms     1
stock   fetch POST   careful  54 ms        2012 ms     40
stock   WebSocket    minimal  -            -           never opened
stock   WebSocket    careful  -            -           never opened
fixed   EventSource  minimal  53 ms        2017 ms     40
fixed   EventSource  careful  53 ms        2016 ms     40
fixed   fetch POST   minimal  53 ms        2012 ms     40
fixed   fetch POST   careful  53 ms        2013 ms     40
fixed   WebSocket    minimal  55 ms        2018 ms     40
fixed   WebSocket    careful  55 ms        2016 ms     40

Drop: every connection cut as the model makes token 11
transport    server   shown  complete  opens  model runs
EventSource  minimal  50     no        2      2
EventSource  careful  40     yes       2      1
fetch POST   minimal  10     no        1      1
fetch POST   careful  40     yes       2      1
WebSocket    minimal  10     no        1      1
WebSocket    careful  40     yes       2      1
```

## What it shows

Measured on 19 December 2026 with Chromium 156.0.8078.149 (headless), nginx 1.26.3, Node 24.23.0, Linux 6.12 on an AMD EPYC 7B13. The article is [SSE vs WebSockets for LLM streams, tested behind nginx](https://fullstack.school/sse-vs-websockets/).

- A stock `proxy_pass` holds a streamed answer until it ends: all 40 tokens reach the browser in one read at about 2,013 ms, against a first token at 54 ms direct. `X-Accel-Buffering: no` from the app, or `proxy_buffering off` in nginx, brings back 40 separate arrivals.
- The same stock config never opens a WebSocket: nginx drops the `Upgrade` header, the app answers 426 and the browser reports close code 1006.
- EventSource reconnects 3 s after any lost stream, a drop or a normal end. Against a server that doesn't replay by `Last-Event-ID`, every reconnect runs the model again: 50 tokens shown after a drop, 80 after a normal end.
- When the server doesn't listen for the client going away, stop leaves the model making the other 30 tokens on all three transports. nginx passes the browser's close straight to a server that does listen: 0 tokens after stop.
- A model that thinks for 70 s loses its stream at 60 s, nginx's default `proxy_read_timeout`. EventSource then asks again, so in 140 s the model ran three times and the browser showed nothing. A comment every 15 s (a ping for the WebSocket) kept all three open.

## Run it

Needs Node 24.7 or later, Chrome or Chromium (`CHROME` sets the binary) and nginx (`NGINX` sets the binary; nginx runs as your user from a temp folder, no root and no system config). Without nginx the nginx tests skip.

<!-- run -->
```console
$ npm test
…
ℹ pass 36
ℹ fail 0
…
```

`npm run measure` runs every group at the real settings and saves [`results/2026-12-19/measure.json`](results/2026-12-19/measure.json); name groups (`buffering`, `drop`, `end`, `stop`, `silence`) to run only those. `npm start careful` (or `minimal`) serves the page on port 3000.

## Use it in your project

The server side of a stream that survives a proxy, a drop and a stop button: send headers at once, tell nginx not to buffer, number every event, keep the connection busy, and end with an event the client closes on.

<!-- include: src/server.ts#careful -->
```ts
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
```

Keep the generation apart from the connection, as [`src/runs.ts`](src/runs.ts) does, so a reconnect replays instead of asking the model again and a run nobody comes back for stops after a grace period.

If you run nginx yourself, fix it there too:

<!-- include: nginx/fixed.conf#fixed -->
```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 8080;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_buffering off;
    }
}
```

## How it works

| File | What it does |
|---|---|
| [`src/model.ts`](src/model.ts) | The fake model: 40 fixed tokens, one every 50 ms, after an optional think. It counts every run and every token, since a real provider bills for each |
| [`src/server.ts`](src/server.ts) | The `minimal` server (stream, then end) and the `careful` one, on `/sse` (GET), `/stream` (POST), `/cancel` and `/ws` |
| [`src/runs.ts`](src/runs.ts) | The careful server's runs: one generation per run id, replay after `Last-Event-ID`, a grace period, cancel |
| [`public/client.js`](public/client.js) | The page: each transport, a stop button, and a log of when every token arrived |
| [`nginx/`](nginx) | `stock.conf` (`proxy_pass` and `Host`) and `fixed.conf`; [`src/nginx.ts`](src/nginx.ts) runs either in front of the app |
| [`src/relay.ts`](src/relay.ts) | A TCP relay that drops every open connection on cue |
| [`src/harness.ts`](src/harness.ts), [`src/browser.ts`](src/browser.ts) | One run: server, front, Chrome over the DevTools protocol, the fault, the numbers |

The careful client (`careful: true`) also retries a dropped fetch or WebSocket stream from its last id after 1 s, and sends a cancel before closing on stop. EventSource needs no client code to reconnect; it always does.

## What the tests prove

- `test/buffering.test.ts`: each transport streams with no proxy; through stock nginx, EventSource and fetch arrive in one lump and fail `assertStreamed`, `X-Accel-Buffering: no` fixes both, the WebSocket never opens; the fixed config streams all three.
- `test/drop.test.ts`: after a drop, EventSource reconnects and the minimal server runs the model twice; the careful server replays and runs it once; fetch and WebSocket clients stop at 10 tokens unless they resume.
- `test/end.test.ts`: EventSource reconnects after a normal end and gets the answer twice; `event: done` stops it; fetch and WebSocket end once.
- `test/stop.test.ts`: the minimal server makes 30 tokens after stop; an explicit cancel makes 0; through nginx, a server that listens for the close makes 0.
- `test/silence.test.ts`: with nginx's read timeout at 2 s and a 3 s think, the silent stream is cut and EventSource runs the model again; a heartbeat keeps each transport open.

## Limits

- One proxy. Cloudflare, AWS load balancers and Kubernetes ingress controllers have their own buffering and idle timeouts; point `startNginx` at your own config, or put your proxy where the relay sits.
- One browser, Chromium. Its 3 s EventSource reconnect delay is its own choice: the HTML Standard leaves it to the browser, and a `retry:` field changes it.
- HTTP/1.1 between Chrome and nginx. Over HTTP/2 the six-connection limit on EventSource goes away; buffering and timeouts don't.
- The model is fake and the network is loopback, so times are the proxy's and the browser's, not a provider's.

MIT licence. Questions and corrections: [open an issue](https://github.com/fullstack-school/sse-vs-websockets/issues).
