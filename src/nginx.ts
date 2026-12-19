import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const CANDIDATES = [
  process.env.NGINX,
  '/usr/sbin/nginx',
  '/usr/local/sbin/nginx',
  '/opt/homebrew/bin/nginx',
  '/usr/local/bin/nginx',
];

export function nginxPath(): string | undefined {
  return CANDIDATES.find((p) => p && fs.existsSync(p));
}

export function nginxVersion(): string {
  const bin = nginxPath();
  if (!bin) return 'none';
  const r = spawnSync(bin, ['-v'], { encoding: 'utf8' });
  return `${r.stdout}${r.stderr}`.replace(/^nginx version: (nginx\/)?/, '').trim();
}

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as net.AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

export type NginxOptions = {
  /** Adds `proxy_read_timeout` to the location (the tests use a short one). */
  readTimeout?: string;
};

/** Runs nginx in the foreground with one of the configs in nginx/, in front of `upstream`. */
export async function startNginx(
  config: 'stock' | 'fixed',
  upstream: number,
  opts: NginxOptions = {},
) {
  const bin = nginxPath();
  if (!bin) throw new Error('No nginx found: install it or set NGINX');
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'sse-nginx-'));
  const port = await freePort();
  let site = fs
    .readFileSync(new URL(`../nginx/${config}.conf`, import.meta.url), 'utf8')
    .replace('listen 8080;', `listen 127.0.0.1:${port};`)
    .replace('http://127.0.0.1:3000', `http://127.0.0.1:${upstream}`);
  if (opts.readTimeout)
    site = site.replace(
      /(proxy_pass [^;]+;)/,
      `$1\n        proxy_read_timeout ${opts.readTimeout};`,
    );
  // Everything nginx writes goes under a temp prefix, so it runs without root.
  const temp = ['client_body', 'proxy', 'fastcgi', 'uwsgi', 'scgi']
    .map((t) => `${t}_temp_path ${prefix}/${t};`)
    .join(' ');
  fs.writeFileSync(
    path.join(prefix, 'nginx.conf'),
    `daemon off; pid ${prefix}/nginx.pid; error_log ${prefix}/error.log info;
events {}
http { access_log off; ${temp}
${site}
}
`,
  );
  const child: ChildProcess = spawn(
    bin,
    ['-p', prefix, '-c', path.join(prefix, 'nginx.conf'), '-e', `${prefix}/error.log`],
    { stdio: 'ignore' },
  );
  for (let i = 0; i < 100; i++) {
    const up = await new Promise<boolean>((r) => {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => {
        s.destroy();
        r(true);
      });
      s.on('error', () => r(false));
    });
    if (up) break;
    await sleep(50);
  }
  return {
    port,
    errorLog: () => fs.readFileSync(`${prefix}/error.log`, 'utf8'),
    async close() {
      if (child.exitCode === null) {
        const exited = new Promise((r) => child.once('exit', r));
        child.kill('SIGTERM');
        await Promise.race([exited, sleep(3000)]);
        child.kill('SIGKILL');
      }
      fs.rmSync(prefix, { recursive: true, force: true });
    },
  };
}
