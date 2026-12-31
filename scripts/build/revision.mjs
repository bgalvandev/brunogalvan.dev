import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Every build says which commit it is in /revision.txt, so a check can tell
// the live site from an older deployment that still answers correctly.
// Cloudflare Pages names the commit; any other build is not a deployment.
export const revisionFile = 'revision.txt';

export function revision(env = process.env) {
  return env.CF_PAGES_COMMIT_SHA || 'local';
}

export function writeRevision() {
  return {
    name: 'revision',
    hooks: {
      'astro:build:done': async ({ dir }) => {
        await writeFile(
          path.join(fileURLToPath(dir), revisionFile),
          `${revision()}\n`,
        );
      },
    },
  };
}
