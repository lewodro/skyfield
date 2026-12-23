import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from '../server.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
let server;
let base;

before(async () => {
  server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('health endpoint reports the app version', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { ok: true, name: 'skyfield', version: pkg.version });
});

test('root serves the game page with import map and security headers', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const html = await res.text();
  assert.match(html, /<title>Skyfield/);
  assert.match(html, /"three": "\.\/vendor\/three\.module\.min\.js"/);
  assert.match(html, /src="\.\/src\/main\.js"/);
  assert.match(html, /id="stage"/);
  assert.match(html, /id="flyButton"/);
  assert.match(html, /id="stick"/);
  assert.match(html, /property="og:url" content="https:\/\/lewodro\.github\.io\/skyfield\/"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /data-setting="music"/);
});

test('module scripts and vendored libraries get JavaScript MIME types', async () => {
  const cases = [
    ['/src/main.js', /import \{ Game \}/],
    ['/src/game.js', /export class Game/],
    ['/vendor/three.module.min.js', /Three\.js Authors/],
    ['/vendor/fieldwork-core.js', /Fieldwork Core/]
  ];
  for (const [path, pattern] of cases) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), /^text\/javascript/, path);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.match(await res.text(), pattern);
  }
  const css = await fetch(`${base}/style.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /^text\/css/);
});

test('missing files, directories without an index and dotfiles are not served', async () => {
  for (const path of ['/missing.js', '/src/', '/.gitignore', '/.git/config', '/api/nope']) {
    const res = await fetch(base + path);
    assert.ok([403, 404].includes(res.status), `${path} returned ${res.status}`);
  }
  const api = await fetch(`${base}/api/nope`);
  assert.equal(api.status, 404);
  assert.match(api.headers.get('content-type'), /^application\/json/);
});

test('encoded traversal never escapes the project root', async () => {
  for (const path of ['/..%2f..%2fetc%2fpasswd', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd', '/src/..%2f..%2f..%2fetc%2fhosts']) {
    const res = await fetch(base + path);
    assert.ok([400, 403, 404].includes(res.status), `${path} returned ${res.status}`);
    const body = await res.text();
    assert.ok(!body.includes('root:'), 'must never leak system files');
  }
});

test('unsupported methods are rejected and HEAD omits the body', async () => {
  const post = await fetch(`${base}/`, { method: 'POST', body: 'x' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
  const put = await fetch(`${base}/api/health`, { method: 'PUT' });
  assert.equal(put.status, 405);

  const head = await fetch(`${base}/`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.match(head.headers.get('content-type'), /^text\/html/);
  assert.ok(Number(head.headers.get('content-length')) > 1000);
  assert.equal(await head.text(), '');
});
