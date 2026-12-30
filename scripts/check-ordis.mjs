#!/usr/bin/env node
/**
 * Issue #1 review helper. Run from a checkout with pnpm install completed.
 *   node scripts/check-ordis.mjs            # all groups
 *   node scripts/check-ordis.mjs channels  # one group
 *   node scripts/check-ordis.mjs --list    # inventory only
 *
 * Passing means these regression tests passed. Controlled providers and
 * transports do not demonstrate live account delivery or production rollout.
 * Record the tested SHA, skipped cases and full pnpm test result separately.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const groups = {
  // Interactive capacity with concurrent providers, status on serial ones.
  availability: ['b-saturation'],
  // Per-principal history and supervision, including legacy behavior.
  isolation: ['a-supervision', 'd-fcl02-principal-scoped-context'],
  // Idempotency, cancellation, deadline and budget conservation.
  delegation: ['b-delegation', 'd-rg-runtime-guarantees'],
  // Restart, subscription authority and terminal event provenance.
  recovery: ['c-notifications', 'e-rc04-mission-channel'],
  // Verified identity, Telegram and WhatsApp gateway paths.
  channels: ['e-w03-sender-binding', 'e-w07-central-witness', 'whatsapp-real-gateway-witness'],
};

const args = process.argv.slice(2);
const list = args.length === 1 && args[0] === '--list';
const selected = list || !args.length ? Object.keys(groups) : [...new Set(args)];
const files = [];
for (const name of selected) {
  if (!Object.hasOwn(groups, name)) {
    console.error('Unknown group. Choose from', Object.keys(groups).join(', '));
    process.exit(2);
  }
  for (const suffix of groups[name]) {
    const file = 'packages/gateway/test/ordis-' + suffix + '.test.ts';
    if (list) console.log(name, file);
    files.push(file);
  }
}
process.chdir(root);
const missing = files.filter(file => !existsSync(file));
if (missing.length) {
  console.error('Missing suites. Check the development branch:', ...missing);
  process.exit(2);
}
if (!list) {
  const result = spawnSync(process.execPath, [
    '--experimental-strip-types', '--no-warnings', '--test', '--test-force-exit', ...files,
  ], { stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  if (result.signal) console.error('Test runner terminated by', result.signal);
  process.exitCode = result.status ?? 1;
}
