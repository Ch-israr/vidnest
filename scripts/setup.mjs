#!/usr/bin/env node
/**
 * VidNest — one-command Cloudflare provisioning.
 *
 *   npm run setup      → check login, create D1 + R2, wire wrangler.json, migrate
 *   npm run launch     → same, then deploy the Worker
 *
 * Everything runs through the locally installed Wrangler, so the only manual
 * step is `npx wrangler login` the first time (or setting CLOUDFLARE_API_TOKEN).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const wranglerBin = path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const configPath = path.join(root, 'wrangler.json');
const deploy = process.argv.includes('--deploy');

const colors = process.stdout.isTTY;
const paint = (code, text) => (colors ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = (text) => paint('1', text);
const dim = (text) => paint('2', text);
const green = (text) => paint('32', text);
const red = (text) => paint('31', text);
const yellow = (text) => paint('33', text);
const cyan = (text) => paint('36', text);

const log = (...args) => console.log(...args);
const step = (text) => log(`\n${cyan('▸')} ${bold(text)}`);

function fail(message) {
  console.error(`\n${red('✖')} ${message}\n`);
  process.exit(1);
}

function wrangler(args, { capture = false } = {}) {
  const result = spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: root,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', WRANGLER_SEND_METRICS: 'false' },
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit',
    windowsHide: true,
  });
  if (result.error) fail(`Could not start Wrangler: ${result.error.message}`);
  return {
    status: result.status ?? 1,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    output: `${result.stdout || ''}\n${result.stderr || ''}`,
  };
}

function extractJson(text, open, close) {
  const start = text.indexOf(open);
  const end = text.lastIndexOf(close);
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function parseDatabaseId(text) {
  const patterns = [
    /database_id\s*=\s*"([0-9a-f-]{20,})"/i,
    /"database_id"\s*:\s*"([0-9a-f-]{20,})"/i,
    /database_id:\s*([0-9a-f-]{20,})/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return match[1];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Preconditions
// ---------------------------------------------------------------------------

if (!existsSync(wranglerBin)) {
  fail('Wrangler is not installed yet. Run "npm install" in the vidnest folder first.');
}
if (!existsSync(configPath)) fail('wrangler.json was not found next to this script.');

const config = JSON.parse(readFileSync(configPath, 'utf8'));
const workerName = config.name || 'vidnest';
const d1Config = config.d1_databases?.[0];
const r2Config = config.r2_buckets?.[0];
if (!d1Config || !r2Config) fail('wrangler.json must declare a D1 database and an R2 bucket.');

const dbName = d1Config.database_name;
const bucketName = r2Config.bucket_name;
const placeholderIds = new Set(['', '00000000-0000-0000-0000-000000000000', 'REPLACE_WITH_YOUR_D1_DATABASE_ID']);

log(`\n${bold('VidNest')} ${dim('·')} Cloudflare setup`);
log(dim(`  Worker: ${workerName}   D1: ${dbName}   R2: ${bucketName}`));

// ---------------------------------------------------------------------------
// 1. Authentication
// ---------------------------------------------------------------------------

step('Checking your Cloudflare login');

const whoami = wrangler(['whoami'], { capture: true });
const notLoggedIn =
  whoami.status !== 0 ||
  /not authenticated|not logged in|you are not logged in|no account|invalid.*token|authentication error/i.test(whoami.output);

if (notLoggedIn) {
  log(whoami.output.trim());
  fail(
    [
      'You are not logged in to Cloudflare yet.',
      '',
      'Run this once, finish the browser login, then run the setup again:',
      `  ${bold('npx wrangler login')}`,
      '',
      'On a server or CI (no browser) you can instead set an API token:',
      `  ${dim('$env:CLOUDFLARE_API_TOKEN="your-token"   # PowerShell')}`,
      `  ${dim('export CLOUDFLARE_API_TOKEN=your-token  # bash')}`,
      'The token needs the "Edit Cloudflare Workers" template plus D1 Edit and R2 Edit permissions.',
      '',
      'Then:',
      `  ${bold('npm run launch')}`,
    ].join('\n')
  );
}

log(`${green('✓')} Logged in to Cloudflare.`);

// ---------------------------------------------------------------------------
// 2. D1 database
// ---------------------------------------------------------------------------

step(`Making sure the D1 database "${dbName}" exists`);

function listD1() {
  const listed = wrangler(['d1', 'list', '--json'], { capture: true });
  if (listed.status !== 0) {
    log(listed.output.trim());
    fail('Could not list your D1 databases. Check your login/token permissions and try again.');
  }
  const parsed = extractJson(listed.stdout, '[', ']');
  if (!Array.isArray(parsed)) {
    log(listed.output.trim());
    fail('Wrangler returned an unexpected response while listing D1 databases.');
  }
  return parsed;
}

let databases = listD1();
let database = databases.find((item) => item?.name === dbName);

if (!database) {
  log(`  Creating D1 database ${bold(dbName)}…`);
  const created = wrangler(['d1', 'create', dbName], { capture: true });
  if (created.status !== 0) {
    log(created.output.trim());
    const combined = created.output;
    if (/already exists/i.test(combined)) {
      log('  Database already exists — reusing it.');
    } else {
      fail('Could not create the D1 database. Check your account permissions and try again.');
    }
  } else {
    log(created.output.trim().split('\n').filter(Boolean).map((line) => `  ${dim(line)}`).join('\n'));
  }

  databases = listD1();
  database = databases.find((item) => item?.name === dbName);
  if (!database) {
    const createdId = parseDatabaseId(created.output);
    if (createdId) database = { name: dbName, uuid: createdId };
  }
}

const databaseId = database?.uuid || database?.id;
if (!databaseId || !/^[0-9a-f-]{20,}$/i.test(databaseId)) {
  fail(`Could not find the database id for "${dbName}". Run "npx wrangler d1 list" and update wrangler.json manually.`);
}

if (d1Config.database_id !== databaseId) {
  d1Config.database_id = databaseId;
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  log(`  ${green('✓')} Saved database_id ${dim(databaseId)} into wrangler.json.`);
} else {
  log(`  ${green('✓')} wrangler.json already points at ${dim(databaseId)}.`);
}
if (placeholderIds.has(d1Config.database_id)) fail('wrangler.json still contains a placeholder database_id.');
log(`  ${green('✓')} D1 database ready.`);

// ---------------------------------------------------------------------------
// 3. R2 bucket
// ---------------------------------------------------------------------------

step(`Making sure the R2 bucket "${bucketName}" exists`);

const bucket = wrangler(['r2', 'bucket', 'create', bucketName], { capture: true });
if (bucket.status === 0) {
  log(`  ${green('✓')} Created R2 bucket ${bold(bucketName)}.`);
  if (bucket.output.trim()) log(dim(bucket.output.trim().split('\n').map((l) => `  ${l}`).join('\n')));
} else if (/already exists|already owned|you already have a bucket with this name|10004/i.test(bucket.output)) {
  log(`  ${green('✓')} R2 bucket ${bold(bucketName)} already exists — reusing it.`);
} else if (/enable r2|10042|subscription|billing|payment/i.test(bucket.output)) {
  log(bucket.output.trim());
  fail(
    [
      'R2 is not enabled on this Cloudflare account yet.',
      '',
      'Open the Cloudflare dashboard → R2 Object Storage and finish the (free-tier) activation.',
      'Then run:',
      `  ${bold('npm run launch')}`,
    ].join('\n')
  );
} else {
  log(bucket.output.trim());
  fail('Could not create the R2 bucket. Check your token permissions (R2 Edit) and try again.');
}

// ---------------------------------------------------------------------------
// 4. Database migrations
// ---------------------------------------------------------------------------

step(`Applying database migrations to the remote "${dbName}" database`);

const migrated = wrangler(['d1', 'migrations', 'apply', dbName, '--remote']);
if (migrated.status !== 0) {
  fail('Database migration failed. Nothing was deployed — fix the error above and run the setup again.');
}
log(`  ${green('✓')} Database schema is up to date.`);

// ---------------------------------------------------------------------------
// 5. Deploy
// ---------------------------------------------------------------------------

if (!deploy) {
  log(`\n${green('✓')} Cloudflare resources are ready.`);
  log(`\nNext steps:`);
  log(`  ${dim('•')} Set the three site-owner secrets (all three are needed for the studio):`);
  log(`      ${dim('npx wrangler secret put ADMIN_EMAIL')}   ${dim('(owner sign-in email)')}`);
  log(`      ${dim('npx wrangler secret put ADMIN_KEY')}     ${dim('(owner password)')}`);
  log(`      ${dim('npx wrangler secret put ADMIN_PATH')}    ${dim('(secret studio address, e.g. quiet-harbor-copper-fern)')}`);
  log(`  ${dim('•')} Optional: add Cloudflare Turnstile to /signin + /signup with TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY.`);
  log(`  ${dim('•')} Deploy the site:`);
  log(`      ${bold('npm run launch')}   ${dim('(or "npx wrangler deploy")')}`);
  log('');
  log(`  ${dim('Then open /signin on your site and sign in with ADMIN_EMAIL + ADMIN_KEY — the owner is taken straight to /<ADMIN_PATH>.')}`);
  log('');
  process.exit(0);
}

step(`Deploying the "${workerName}" Worker`);

const deployed = wrangler(['deploy']);
if (deployed.status !== 0) {
  fail(
    [
      'Deployment failed. Common causes:',
      '  • the R2 bucket name in wrangler.json does not exist on this account',
      '  • the API token is missing Workers Scripts: Edit permission',
      '  • the worker name is already taken on another account',
      '',
      'Fix the issue above and run "npm run launch" again.',
    ].join('\n')
  );
}

log(`\n${green('✓')} VidNest is live!`);
log(dim('Open your site, sign in at /signin with ADMIN_EMAIL + ADMIN_KEY, and the owner is taken straight to the Creator Studio at /<ADMIN_PATH>. Set ADMIN_EMAIL, ADMIN_KEY and ADMIN_PATH with "npx wrangler secret put <NAME>" if you have not already.'));
log('');
