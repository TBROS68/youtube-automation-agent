// Regression tests for the fourth review round.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { transition } = require('../src/factory/state');
const { createFactoryRouter } = require('../src/factory/routes');
const { SHOT_DIR } = require('../src/factory/publish/aliasmode/common');

let dir, db, repo, client, server, base, browser;
const made = [];

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-review4-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
  client = await repo.createClient({ name: 'R4' });
  const app = express();
  app.use('/factory', express.json(), createFactoryRouter(repo));
  server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.on('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
});

after(async () => {
  await browser.close();
  server.close();
  await db.close();
  for (const f of made) fs.rmSync(f, { force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

async function reviewVideo(fields = {}) {
  const a = await repo.createAccount({ clientId: client.id, platform: 'tiktok', handle: '@r' + Math.random().toString(36).slice(2, 7), postWindows: ['07:00-09:00'] });
  const v = await repo.createVideo({ accountId: a.id, topic: 'r4' });
  for (const to of ['rendered', 'approved', 'scheduled', 'posting', 'needs_review']) { transition(v, to); await repo.updateVideo(v.id, { status: v.status }); }
  return repo.updateVideo(v.id, fields);
}

async function attemptWith(videoId, screenshotPath) {
  const att = await repo.createPostAttempt({ videoId, route: 'aliasmode' });
  await repo.finishPostAttempt(att.id, { ok: false, error: 'e', screenshotPath });
  return att;
}

const review = (id, body) => fetch(base + '/factory/api/videos/' + id + '/review', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('1: "Xếp lại" asks for confirmation; dismiss sends nothing, accept reschedules', async () => {
  const v = await reviewVideo();
  const page = await browser.newPage();
  const posts = [];
  page.on('request', r => { if (r.method() === 'POST') posts.push(r.url()); });
  let message = '';
  let accept = false;
  page.on('dialog', async d => { message = d.message(); accept ? await d.accept() : await d.dismiss(); });

  await page.goto(base + '/factory/errors');
  const button = page.locator('button', { hasText: 'Xếp lại' }).first();
  await button.click();
  await page.waitForTimeout(300);
  assert.match(message, /kiểm tra trên nền tảng/);
  assert.match(message, /CHƯA lên/);
  assert.equal(posts.length, 0, 'dismissed confirm must not send a request');
  assert.equal((await repo.getVideo(v.id)).status, 'needs_review');

  accept = true;
  await button.click();
  await page.waitForFunction(() => document.getElementById('msg').textContent.includes('scheduled'));
  assert.equal(posts.length, 1);
  assert.equal((await repo.getVideo(v.id)).status, 'scheduled');
  await page.close();
});

test('2: screenshot API only serves images inside SHOT_DIR', async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const tag = 'r4-' + process.pid;
  const good = path.join(SHOT_DIR, tag + '.png');
  fs.writeFileSync(good, Buffer.from('89504e470d0a1a0a', 'hex'));
  const htmlIn = path.join(SHOT_DIR, tag + '.html');
  fs.writeFileSync(htmlIn, '<script>alert(1)<\/script>');
  const secret = path.join(dir, 'secret.txt');
  fs.writeFileSync(secret, 'SECRET');
  const outsidePng = path.join(dir, 'outside.png');
  fs.writeFileSync(outsidePng, 'PNG');
  const traversal = path.join(SHOT_DIR, '..', '..', '..', path.relative(path.join(SHOT_DIR, '..', '..', '..'), outsidePng));
  const link = path.join(SHOT_DIR, tag + '-link.png');
  fs.symlinkSync(outsidePng, link);
  made.push(good, htmlIn, link);

  const v = await reviewVideo();
  const get = async p => {
    const att = await attemptWith(v.id, p);
    const res = await fetch(base + '/factory/api/attempts/' + att.id + '/screenshot');
    return { status: res.status, type: res.headers.get('content-type') || '', body: await res.text() };
  };

  const ok = await get(good);
  assert.equal(ok.status, 200);
  assert.match(ok.type, /^image\/png/);

  for (const p of [secret, outsidePng, traversal, link, htmlIn]) {
    const r = await get(p);
    assert.equal(r.status, 404, p);
    assert.ok(!r.body.includes('SECRET') && !r.body.includes('<script>'), p);
  }
});

test('3: postUrl must be http(s) on input, and non-http(s) renders as plain text', async () => {
  const bad = await reviewVideo();
  const res = await review(bad.id, { action: 'posted', postUrl: 'javascript:alert(1)' });
  assert.equal(res.status, 400);
  assert.equal((await repo.getVideo(bad.id)).status, 'needs_review');

  const good = await reviewVideo();
  assert.equal((await review(good.id, { action: 'posted', postUrl: 'https://example.test/p/1' })).status, 200);
  const shown = await reviewVideo({ postUrl: 'https://example.test/p/2' });

  // A bad URL already stored (e.g. written before this check) must not become a link.
  // The repo refuses to store it now, so write it straight to the db, as an old row would be.
  const stored = await reviewVideo();
  await db.run('UPDATE videos SET postUrl = ? WHERE id = ?', ['javascript:alert(document.domain)', stored.id]);
  const page = await browser.newPage();
  await page.goto(base + '/factory/errors');
  await page.waitForSelector('#review tr');
  const row = page.locator('#review tr', { hasText: stored.id });
  assert.equal(await row.locator('a[href^="javascript:"]').count(), 0);
  assert.match(await row.textContent(), /javascript:alert/);
  const okRow = page.locator('#review tr', { hasText: shown.id });
  assert.equal(await okRow.locator('a[href="https://example.test/p/2"]').count(), 1);
  await page.close();
});
