import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function productionOrigin(value) {
  const url = URL.parse(value ?? '');
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      url.pathname !== '/' || url.search || url.hash ||
      !/^gooddamn-production\.[a-z0-9][a-z0-9-]*\.workers\.dev$/.test(url.hostname)) {
    throw new Error('CLOUDFLARE_PRODUCTION_URL must be the isolated gooddamn-production workers.dev origin.');
  }
  return url.origin;
}

function main() {
  const flags = process.argv.slice(2);
  if (flags.some(flag => flag !== '--dry-run') || flags.length > 1) {
    throw new Error('Usage: npm run deploy:production -- [--dry-run]');
  }
  const dryRun = flags.includes('--dry-run');
  const origin = productionOrigin(process.env.CLOUDFLARE_PRODUCTION_URL);
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (!dryRun && (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main' ||
      process.env.GITHUB_SHA !== revision)) {
    throw new Error('Production deployment requires GitHub Actions on the checked-out main SHA.');
  }
  if (!dryRun && !process.env.ADMIN_PASSWORD?.trim()) throw new Error('ADMIN_PASSWORD is required.');
  const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
  const args = [wrangler, 'deploy', '--env', 'production', '--keep-vars', '--var',
    `CLIENT_ORIGIN:https://gooddamn.rj-tw.com,${origin}`, '--message', `Gooddamn production ${revision}`];
  let temporaryDirectory;
  try {
    if (dryRun) args.push('--dry-run');
    else {
      temporaryDirectory = mkdtempSync(join(tmpdir(), 'gooddamn-deploy-'));
      const secretFile = join(temporaryDirectory, 'secrets.json');
      writeFileSync(secretFile, JSON.stringify({ ADMIN_PASSWORD: process.env.ADMIN_PASSWORD }), { mode: 0o600 });
      args.push('--secrets-file', secretFile);
    }
    const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
