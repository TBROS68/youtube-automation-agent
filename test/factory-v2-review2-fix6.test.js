// v2 review round 2 fix 6: fake metrics are used only in explicit demo mode for accounts without auto-posting.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { saveMetric } = require('../src/factory/metrics/collect');
const { planNextBatch } = require('../src/factory/learn');
const { generateBatch } = require('../src/factory/batch');
const { saveIdeas } = require('../src/factory/ideas/store');
const { transition } = require('../src/factory/state');
const { fixtureMp4 } = require('./helpers/fixture-mp4');

const ROOT = path.join(__dirname, '..');
const load = p => import(pathToFileURL(path.join(ROOT, 'studio', 'node_modules', p)).href);

test('fake metrics need demo mode, never affect auto-posting, and label batch and MCP results', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-r2f6-'));
  const dbFile = path.join(dir, 'factory.db');
  const db = await openFactoryDb(dbFile);
  const repo = createRepo(db);
  const previous = process.env.FACTORY_DEMO;
  const outputs = [];
  let client;
  try {
    const c = await repo.createClient({ name: 'R2F6' });
    const account = async (handle, platform = 'tiktok') => repo.createAccount({
      clientId: c.id, platform, handle, nicheId: 'crypto-defi', postWindows: ['07:00-09:00'], styleIds: ['poster', 'terminal', 'chat']
    });
    const source = await account('@source');
    const [first, second] = await saveIdeas(repo, [
      { nicheId: 'crypto-defi', source: 'llm', topic: 'Bitcoin', score: 2 },
      { nicheId: 'crypto-defi', source: 'llm', topic: 'Ethereum', score: 1 }
    ]);
    const posted = async (acc, fake) => {
      const v = await repo.createVideo({ accountId: acc.id, topic: 'Ethereum', styleId: 'chat' });
      for (const to of ['rendered', 'approved', 'scheduled', 'posting', 'posted']) {
        transition(v, to);
        await repo.updateVideo(v.id, { status: v.status });
      }
      await repo.updateVideo(v.id, { hookId: 'crypto-defi:3', ideaId: second.id });
      await saveMetric(repo, v.id, 72, { views: 5000 }, { fake });
    };
    await posted(source, true);

    const render = async () => ({ mp4: fixtureMp4() });
    const batch = async acc => {
      const vids = await generateBatch(repo, acc.id, 1, { render });
      outputs.push(...vids);
      assert.notEqual(vids[0].status, 'failed', vids[0].error || '');
      return vids[0];
    };

    let n = 0;
    const normal = async demo => {
      if (demo === undefined) delete process.env.FACTORY_DEMO; else process.env.FACTORY_DEMO = demo;
      const acc = await account('@off' + n++);
      const plan = await planNextBatch(repo, acc, 1);
      assert.equal(plan.fake, false);
      const v = await batch(acc);
      assert.equal(v.hookId, 'crypto-defi:0');
      assert.equal(v.styleId, 'poster');
      assert.equal(v.ideaId, first.id);
      assert.ok(!v.basedOnFakeData);
    };
    await normal(undefined);
    await normal('0');

    process.env.FACTORY_DEMO = '1';
    const demoAccount = await account('@demo');
    assert.equal((await planNextBatch(repo, demoAccount, 1)).fake, true);
    const demo = await batch(demoAccount);
    assert.equal(demo.hookId, 'crypto-defi:3');
    assert.equal(demo.styleId, 'chat');
    assert.equal(demo.ideaId, second.id);
    assert.equal(demo.basedOnFakeData, true);

    const auto = await account('@auto');
    await db.run('UPDATE accounts SET autoPost = 1 WHERE id = ?', [auto.id]);
    const autoPlan = await planNextBatch(repo, await repo.getAccount(auto.id), 1);
    assert.equal(autoPlan.fake, false);
    const autoVideo = await batch(auto);
    assert.equal(autoVideo.status, 'approved');
    assert.equal(autoVideo.hookId, 'crypto-defi:0');
    assert.equal(autoVideo.ideaId, first.id);
    assert.ok(!autoVideo.basedOnFakeData);

    // MCP through a real stdio client; only the studio renderer is replaced.
    const manifest = path.join(dir, 'manifest.json');
    const preload = path.join(dir, 'preload.cjs');
    fs.writeFileSync(preload,
      'const fs = require("fs");\n' +
      'const s = require(' + JSON.stringify(path.join(__dirname, 'helpers', 'stub-studio.js')) + ').stubStudio();\n' +
      'const cp = require("child_process"); const f = cp.execFile;\n' +
      'cp.execFile = (...a) => { const r = f(...a); setImmediate(() => fs.writeFileSync(' + JSON.stringify(manifest) + ', JSON.stringify(s.jobs))); return r; };\n');
    const { Client } = await load('@modelcontextprotocol/sdk/dist/esm/client/index.js');
    const { StdioClientTransport } = await load('@modelcontextprotocol/sdk/dist/esm/client/stdio.js');
    client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ['--require', preload, path.join(ROOT, 'src', 'factory', 'mcp', 'server.js')], cwd: ROOT,
      env: { ...process.env, FACTORY_DEMO: '1', FACTORY_DB: dbFile, FACTORY_ENV_FILE: path.join(dir, 'none.env') }
    }));
    const mcp = async acc => {
      const r = await client.callTool({ name: 'generate_batch', arguments: { accountId: acc.id, n: 1 } });
      const text = r.content.map(c => c.text).join('\n');
      assert.ok(!r.isError, text);
      const vids = JSON.parse(text);
      outputs.push(...vids);
      assert.notEqual(vids[0].status, 'failed', vids[0].error || '');
      return vids[0];
    };
    const mcpDemo = await mcp(await account('@mcpdemo'));
    assert.equal(mcpDemo.basedOnFakeData, true);
    assert.equal(mcpDemo.hookId, 'crypto-defi:3');
    const mcpAuto = await mcp(auto);
    assert.ok(!mcpAuto.basedOnFakeData);

    // Real data on another platform of the same niche replaces fake data.
    const x = await account('@x', 'x');
    await posted(x, false);
    assert.equal((await planNextBatch(repo, demoAccount, 1)).fake, false);
    const real = await batch(await account('@real', 'x'));
    assert.equal(real.hookId, 'crypto-defi:3');
    assert.ok(!real.basedOnFakeData);
  } finally {
    if (client) await client.close();
    if (previous === undefined) delete process.env.FACTORY_DEMO; else process.env.FACTORY_DEMO = previous;
    for (const v of outputs) if (v.mp4Path) fs.rmSync(v.mp4Path, { force: true });
    const manifest = path.join(dir, 'manifest.json');
    if (fs.existsSync(manifest)) for (const d of JSON.parse(fs.readFileSync(manifest, 'utf8'))) fs.rmSync(d, { recursive: true, force: true });
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
