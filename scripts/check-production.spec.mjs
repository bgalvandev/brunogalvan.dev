import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { revision } from './build/revision.mjs';
import { checkSite, waitForCommit } from './check-production.mjs';

const secure = {
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
};
const page = '<h1>Hi</h1><script src="/_astro/a.js"></script>';

// A host that behaves; each test breaks one answer of it.
async function host(t, broken = {}) {
  const server = createServer((request, response) => {
    const origin = `http://${request.headers.host}`;
    const answers = {
      '/': [301, { location: '/en/' }, ''],
      '/en/': [200, secure, page],
      '/es/': [200, secure, page],
      '/_astro/a.js': [
        200,
        { 'cache-control': 'public, max-age=31536000, immutable' },
        '',
      ],
      '/sitemap-0.xml': [
        200,
        {},
        `<loc>${origin}/en/</loc><loc>${origin}/es/</loc>`,
      ],
      '/revision.txt': [200, {}, 'abc123\n'],
      ...broken,
    };
    const [status, headers, body] = answers[request.url] ??
      broken.missing ?? [404, {}, ''];
    response.writeHead(status, headers).end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

const soon = () => ({ deadline: Date.now() + 60, interval: 20 });

test('accepts a host that serves the commit, the pages and the assets', async (t) => {
  const origin = await host(t);
  assert.deepEqual(await waitForCommit(origin, 'abc123', soon()), []);
  assert.deepEqual(await checkSite(origin), {
    problems: [],
    pages: 2,
    assets: 1,
  });
});

test('waits for the commit to be deployed', async (t) => {
  const broken = { '/revision.txt': [200, {}, 'old\n'] };
  const origin = await host(t, broken);
  setTimeout(() => (broken['/revision.txt'] = [200, {}, 'new\n']), 50);
  const wait = { deadline: Date.now() + 5_000, interval: 20 };
  assert.deepEqual(await waitForCommit(origin, 'new', wait), []);
});

test('reports a host that keeps an older version, or one without a revision', async (t) => {
  const old = await host(t);
  assert.deepEqual(await waitForCommit(old, 'def456', soon()), [
    'the live site is not at def456: it serves abc123',
  ]);
  const without = await host(t, { '/revision.txt': [404, {}, ''] });
  assert.deepEqual(await waitForCommit(without, 'def456', soon()), [
    'the live site is not at def456: it serves no revision.txt (HTTP 404)',
  ]);
});

test('reports each thing only the host can break', async (t) => {
  const cases = [
    [{ '/': [200, {}, page] }, '/ answers 200'],
    [{ '/': [301, { location: '/es/' }, ''] }, 'not 301 to /en/'],
    [{ missing: [200, secure, page] }, 'an unknown page answers 200'],
    [{ '/es/': [500, secure, page] }, '/es/ answers 500'],
    [{ '/es/': [200, secure, ''] }, '/es/ has no main heading'],
    [{ '/es/': [200, {}, page] }, '/es/ lacks its security headers'],
    [
      { '/es/': [200, secure, `${page}cloudflareinsights`] },
      'analytics beacon',
    ],
    [{ '/_astro/a.js': [404, {}, ''] }, '/_astro/a.js answers 404'],
    [{ '/_astro/a.js': [200, {}, ''] }, 'not cached as immutable'],
    [{ '/sitemap-0.xml': [200, {}, ''] }, 'the sitemap lists no page'],
  ];
  for (const [broken, expected] of cases) {
    const { problems } = await checkSite(await host(t, broken));
    assert.ok(
      problems.some((problem) => problem.includes(expected)),
      `missing "${expected}" in:\n${problems.join('\n')}`,
    );
  }
});

test('a build names its commit only when the host deploys it', () => {
  assert.equal(revision({ CF_PAGES_COMMIT_SHA: 'abc123' }), 'abc123');
  assert.equal(revision({}), 'local');
});
