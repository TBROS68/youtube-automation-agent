// v2 step 11: every factory MCP tool called through a real MCP client over stdio.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { transition } = require('../src/factory/state');
const { saveIdeas } = require('../src/factory/ideas/store');
const { saveMetric } = require('../src/factory/metrics/collect');

const ROOT = path.join(__dirname, '..');
const load = p => import(pathToFileURL(path.join(ROOT, 'studio', 'node_modules', p)).href);

let dir, client, db, repo, log = [];
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-mcp-'));
  const { Client } = await load('@modelcontextprotocol/sdk/dist/esm/client/index.js');
  const { StdioClientTransport } = await load('@modelcontextprotocol/sdk/dist/esm/client/stdio.js');
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [path.join(ROOT, 'src', 'factory', 'mcp', 'server.js')], cwd: ROOT,
    env: { ...process.env, FACTORY_DB: path.join(dir, 'factory.db'), FACTORY_ENV_FILE: path.join(dir, 'none.env') }
  }));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
});
after(async () => {
  await client.close();
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.map(c => c.text).join('\n');
  log.push(`## ${name} ${JSON.stringify(args)}${r.isError ? '  [isError]' : ''}\n${text.length > 1500 ? text.slice(0, 1500) + '\n…' : text}`);
  return { isError: Boolean(r.isError), data: r.isError ? text : JSON.parse(text) };
}

// Rendering takes minutes: allow up to 15 min for this call.
async function callTool2(name, args) {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 15 * 60 * 1000 });
  const text = r.content.map(c => c.text).join('\n');
  log.push(`## ${name} ${JSON.stringify(args)}${r.isError ? '  [isError]' : ''}\n${text.length > 1500 ? text.slice(0, 1500) + '\n…' : text}`);
  return { isError: Boolean(r.isError), data: r.isError ? text : JSON.parse(text) };
}

async function setStatus(id, chain) {
  let v = await repo.getVideo(id);
  for (const to of chain) { transition(v, to); await repo.updateVideo(v.id, { status: v.status }); }
  return repo.getVideo(id);
}

test('lists the factory tools', async () => {
  const { tools } = await client.listTools();
  const names = tools.map(t => t.name).sort();
  for (const n of ['list_accounts', 'add_account', 'list_niches', 'upsert_niche', 'generate_batch', 'list_pending', 'approve', 'reject',
    'schedule_view', 'list_errors', 'retry', 'metrics_report', 'top_performers']) assert.ok(names.includes(n), n);
  log.push('## tools/list\n' + names.join(', '));
});

test('accounts and niches', async () => {
  const c = await repo.createClient({ name: 'MCP' });
  let r = await call('add_account', { clientId: c.id, platform: 'instagram', handle: '@mcp', nicheId: 'ai-tools', postWindows: ['08:00-10:00'] });
  assert.equal(r.data.platform, 'instagram');
  r = await call('list_accounts', { clientId: c.id });
  assert.equal(r.data.length, 1);
  r = await call('list_niches');
  assert.deepEqual(r.data.map(n => n.id), ['ai-tools', 'crypto-defi']);
  r = await call('upsert_niche', { id: 'ai-tools', voice: 'none' });
  assert.equal(r.data.voice, 'none');
  r = await call('add_account', { clientId: c.id, platform: 'x', handle: '@bad', nicheId: 'nope', postWindows: ['08:00-10:00'] });
  assert.equal(r.isError, true);
});

test('generate_batch renders from ideas, list_pending, approve, reject', async () => {
  const account = (await repo.listAccounts()).find(a => a.handle === '@mcp');
  await saveIdeas(repo, [1, 2, 3].map(i => ({ nicheId: 'ai-tools', source: 'llm', topic: 'mcp idea ' + i, angle: 'one; two', score: 1 })));
  let r = await call('list_ideas', { nicheId: 'ai-tools' });
  assert.equal(r.data.length, 3);
  r = await callTool2("generate_batch", { accountId: account.id, n: 2 });
  assert.equal(r.isError, false, r.data);
  assert.equal(r.data.length, 2);
  assert.ok(r.data.every(v => v.status === 'awaiting_approval' && v.ideaId), JSON.stringify(r.data.map(v => [v.status, v.error])));
  r = await call('list_pending');
  assert.equal(r.data.length, 2);
  const [a, b] = r.data;
  r = await call('approve', { videoId: a.id });
  assert.equal(r.data.video.status, 'approved');
  r = await call('reject', { videoId: b.id });
  assert.equal(r.data.video.status, 'rejected');
  r = await call('approve', { videoId: b.id });
  assert.equal(r.isError, true);

  await setStatus(a.id, ['scheduled']);
  await repo.updateVideo(a.id, { scheduledAt: '2026-12-31T01:00:00.000Z' });
  r = await call('schedule_view');
  assert.equal(r.data.length, 1);

  // failed video -> retry
  await setStatus(a.id, ['posting', 'failed']);
  await repo.updateVideo(a.id, { error: 'test failure' });
  r = await call('list_errors');
  assert.ok(r.data.configErrors.some(e => e.id === a.id));
  r = await call('retry', { videoId: a.id });
  assert.equal(r.data.status, 'scheduled');

  await setStatus(a.id, ['posting', 'posted']);
  await saveMetric(repo, a.id, 72, { views: 123 }, { fake: true });
  r = await call('metrics_report', { videoId: a.id });
  assert.equal(r.data[0].views, 123);
  r = await call('top_performers', { nicheId: 'ai-tools' });
  assert.equal(r.data.posts, 1);
  assert.equal(r.data.fake, true);
});

test('collect_ideas reports missing X token instead of inventing ideas', async () => {
  const r = await call('collect_ideas', { nicheId: 'crypto-defi', source: 'x' });
  if (!process.env.X_BEARER_TOKEN) {
    assert.equal(r.isError, true);
    assert.match(r.data, /X_BEARER_TOKEN/);
  }
  const proof = path.join(ROOT, '..', 'proof', 'v2');
  fs.mkdirSync(proof, { recursive: true });
  fs.writeFileSync(path.join(proof, 'step11-mcp-tools.txt'), 'Called through @modelcontextprotocol/sdk Client over stdio.\n\n' + log.join('\n\n') + '\n');
});
