// The browser side of every run. window.stream(transport, options) starts one, window.stop() is the
// stop button, and window.state holds what arrived and when (milliseconds since the start).
// careful: false is the client most examples show; careful: true resumes a dropped fetch or WebSocket
// stream from the last id and sends an explicit cancel on stop.

const answerEl = document.getElementById('answer');
const statusEl = document.getElementById('status');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

window.state = null;

function now() {
  return Math.round((performance.now() - window.state.start) * 10) / 10;
}

function log(kind, extra = {}) {
  window.state.log.push({ t: now(), kind, ...extra });
  statusEl.textContent = kind;
}

function token(text, id) {
  if (id !== undefined && id !== '') window.state.lastId = Number(id);
  log('token', { text, id });
  window.state.answer.push(text);
  answerEl.textContent = window.state.answer.join(' ');
  if (window.state.answer.length === window.state.stopAfter) window.stop();
}

// #region eventsource
function viaEventSource() {
  const s = window.state;
  const es = new EventSource(`/sse?run=${s.run}`);
  s.close = () => es.close();
  es.onopen = () => log('open');
  es.onmessage = (e) => token(e.data, e.lastEventId);
  es.addEventListener('done', () => {
    log('done');
    s.done = true;
    es.close();
  });
  // Fires on a drop and on a normal end; EventSource reconnects after both.
  es.onerror = () => log('error', { readyState: es.readyState });
}
// #endregion eventsource

/** Reads an event stream body: id, event and data fields, comments skipped. */
async function readEvents(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let end = buffer.indexOf('\n\n');
    while (end !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf('\n\n');
      const fields = {};
      for (const line of frame.split('\n')) {
        if (line.startsWith(':')) continue;
        const i = line.indexOf(':');
        fields[line.slice(0, i)] = line.slice(i + 1).replace(/^ /, '');
      }
      if (fields.event === 'done') {
        log('done');
        window.state.done = true;
      } else if ('data' in fields) token(fields.data, fields.id);
    }
  }
}

// #region fetchStream
async function viaFetch() {
  const s = window.state;
  const controller = new AbortController();
  s.close = () => controller.abort();
  const attempts = s.careful ? 4 : 1;
  for (let attempt = 0; attempt < attempts && !s.done; attempt++) {
    if (attempt) {
      await sleep(1000);
      log('retry');
    }
    const headers = { 'content-type': 'application/json' };
    if (s.lastId >= 0) headers['last-event-id'] = String(s.lastId);
    try {
      const res = await fetch('/stream', {
        method: 'POST',
        headers,
        body: JSON.stringify({ run: s.run }),
        signal: controller.signal,
      });
      log('open', { status: res.status });
      if (res.status === 204) return;
      await readEvents(res.body);
      log('end');
    } catch (err) {
      if (controller.signal.aborted) return;
      log('error', { message: String(err) });
    }
  }
}
// #endregion fetchStream

function viaWebSocket() {
  const s = window.state;
  let closedByUs = false;
  const connect = (attempt) => {
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`);
    s.close = () => {
      closedByUs = true;
      if (s.careful && ws.readyState === 1)
        ws.send(JSON.stringify({ cancel: true }));
      ws.close();
    };
    ws.onopen = () => {
      log('open');
      ws.send(JSON.stringify({ run: s.run, after: s.lastId }));
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.done) {
        log('done');
        s.done = true;
        closedByUs = true;
        ws.close();
      } else token(msg.text, msg.index);
    };
    ws.onclose = (e) => {
      log('close', { code: e.code });
      if (s.careful && !closedByUs && !s.done && attempt < 3)
        setTimeout(() => {
          log('retry');
          connect(attempt + 1);
        }, 1000);
    };
  };
  connect(0);
}

window.stream = (transport, { careful = false, stopAfter = 0 } = {}) => {
  window.state = {
    transport,
    careful,
    stopAfter,
    run: crypto.randomUUID(),
    start: performance.now(),
    log: [],
    answer: [],
    lastId: -1,
    done: false,
    close: () => {},
  };
  answerEl.textContent = '';
  if (transport === 'sse') viaEventSource();
  else if (transport === 'fetch') viaFetch();
  else viaWebSocket();
};

// #region stop
window.stop = () => {
  const s = window.state;
  log('stop');
  // Closing the connection is all a server sees from EventSource.close() or
  // an aborted fetch, and a drop looks the same. Say "cancel" out loud.
  if (s.careful && s.transport !== 'ws')
    fetch('/cancel', {
      method: 'POST',
      body: JSON.stringify({ run: s.run }),
      keepalive: true,
    });
  s.close();
};
// #endregion stop
