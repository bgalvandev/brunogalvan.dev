import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { site } from '../src/config/site.ts';
import { defaultLocale } from '../src/i18n/locales.ts';
import { revisionFile } from './build/revision.mjs';

// Checks the live site after a push to main: first that it serves the pushed
// commit, because a host that stopped deploying keeps answering with the last
// version it built, and then what only the host can do (ADR 0007): the root
// redirect, the 404 status, the headers of `_headers` and every page and asset.
const get = (url) =>
  fetch(url, {
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });

async function liveRevision(origin) {
  try {
    const response = await get(`${origin}/${revisionFile}`);
    if (!response.ok) return `no ${revisionFile} (HTTP ${response.status})`;
    return (await response.text()).trim();
  } catch (error) {
    return `no answer (${error.message})`;
  }
}

export async function waitForCommit(
  origin,
  commit,
  { deadline, interval = 10_000 },
) {
  for (;;) {
    const live = await liveRevision(origin);
    if (live === commit) return [];
    if (Date.now() + interval > deadline) {
      return [`the live site is not at ${commit}: it serves ${live}`];
    }
    await sleep(interval);
  }
}

export async function checkSite(origin) {
  const problems = [];
  const expect = (condition, problem) => {
    if (!condition) problems.push(problem);
  };
  const header = (response, name) => response.headers.get(name) ?? '';

  const home = `/${defaultLocale}/`;
  const root = await get(`${origin}/`);
  expect(
    root.status === 301 &&
      new URL(header(root, 'location') || '/', origin).pathname === home,
    `/ answers ${root.status} to "${header(root, 'location')}", not 301 to ${home}`,
  );
  const missing = await get(`${origin}/no-such-page/`);
  expect(
    missing.status === 404,
    `an unknown page answers ${missing.status}, not 404`,
  );

  const sitemap = await (await get(`${origin}/sitemap-0.xml`)).text();
  const pages = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    ([, url]) => new URL(url).pathname,
  );
  expect(pages.length > 0, 'the sitemap lists no page');

  const assets = new Set();
  for (const page of pages) {
    const response = await get(origin + page);
    const html = await response.text();
    expect(response.status === 200, `${page} answers ${response.status}`);
    expect(/<h1[\s>]/.test(html), `${page} has no main heading`);
    expect(
      header(response, 'content-security-policy').includes(
        "default-src 'self'",
      ) && header(response, 'x-content-type-options') === 'nosniff',
      `${page} lacks its security headers`,
    );
    expect(
      !html.includes('cloudflareinsights'),
      `${page} carries the analytics beacon the policy blocks (ADR 0012)`,
    );
    for (const [asset] of html.matchAll(/\/_astro\/[\w./-]+\.\w+/g)) {
      assets.add(asset);
    }
  }
  expect(assets.size > 0, 'the pages reference no build asset');
  await Promise.all(
    [...assets].map(async (asset) => {
      const response = await get(origin + asset);
      await response.arrayBuffer();
      expect(response.status === 200, `${asset} answers ${response.status}`);
      expect(
        header(response, 'cache-control').includes('immutable'),
        `${asset} is not cached as immutable`,
      );
    }),
  );
  return { problems, pages: pages.length, assets: assets.size };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const { values } = parseArgs({
    options: {
      commit: { type: 'string' },
      minutes: { type: 'string', default: '10' },
    },
  });
  if (!values.commit) throw new Error('--commit is required');
  const problems = await waitForCommit(site.url, values.commit, {
    deadline: Date.now() + Number(values.minutes) * 60_000,
  });
  const live = await checkSite(site.url);
  problems.push(...live.problems);
  console.log(`checked ${live.pages} pages and ${live.assets} assets`);
  if (problems.length > 0) {
    console.error(
      `production check failed:\n${problems.map((problem) => `- ${problem}`).join('\n')}`,
    );
    process.exitCode = 1;
  } else {
    console.log(`${site.url} serves ${values.commit}`);
  }
}
