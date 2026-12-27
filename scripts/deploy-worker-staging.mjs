import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function getStagingOrigin() {
  const url = URL.parse(process.env.CLOUDFLARE_STAGING_URL ?? '');
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      url.pathname !== '/' || url.search || url.hash ||
      !/^gooddamn-staging\.[a-z0-9][a-z0-9-]*\.workers\.dev$/.test(url.hostname)) {
    throw new Error('CLOUDFLARE_STAGING_URL must be https://gooddamn-staging.<account-subdomain>.workers.dev');
  }
  return url.origin;
}

function main() {
  const flags = process.argv.slice(2);
  if (flags.some(flag => flag !== '--dry-run') || flags.length > 1) {
    throw new Error('Usage: npm run deploy:staging -- [--dry-run]');
  }
  const origin = getStagingOrigin();
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
  const args = [wrangler, 'deploy', '--env', 'staging', '--keep-vars', '--var', `CLIENT_ORIGIN:${origin}`,
    '--message', `Gooddamn staging ${revision}`];
  if (flags.includes('--dry-run')) args.push('--dry-run');
  if (process.env.CLOUDFLARE_STAGING_SECRETS_FILE) {
    args.push('--secrets-file', process.env.CLOUDFLARE_STAGING_SECRETS_FILE);
  }
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
