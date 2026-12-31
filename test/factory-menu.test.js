// Shared factory menu and the link from the main page.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { createFactoryRouter } = require('../src/factory/routes');

test('every factory page shows the same menu, the main page link and its active page', async () => {
  const root = path.join(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-menu-'));
  const db = await openFactoryDb(path.join(dir, 'factory.db'));
  const app = express();
  app.use(express.static(path.join(root, 'dashboard')));
  app.use('/factory', createFactoryRouter(createRepo(db)));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const main = await fetch(base + '/');
    assert.equal(main.status, 200);
    assert.match(await main.text(), /<a href="\/factory\/accounts">Studio tự động<\/a>/);

    const expected = [
      ['/', '← Trang chính'],
      ['/factory/accounts', 'Tài khoản'],
      ['/factory/approval', 'Hàng chờ duyệt'],
      ['/factory/schedule', 'Lịch'],
      ['/factory/errors', 'Lỗi'],
      ['/factory/insights', 'Báo cáo'],
      ['/factory/settings', 'Cài đặt']
    ];
    const pages = fs.readdirSync(path.join(root, 'web')).filter(f => f.endsWith('.html'));
    assert.deepEqual(pages.map(f => '/factory/' + path.basename(f, '.html')).sort(), expected.slice(1).map(e => e[0]).sort());
    for (const file of pages) {
      const url = '/factory/' + path.basename(file, '.html');
      const res = await fetch(base + url);
      assert.equal(res.status, 200, url);
      const html = await res.text();
      const menus = html.match(/<nav>.*?<\/nav>/gs) || [];
      assert.equal(menus.length, 1, url);
      const links = [...menus[0].matchAll(/<a (aria-current="page" )?href="([^"]+)">([^<]+)<\/a>/g)];
      assert.deepEqual(links.map(m => [m[2], m[3]]), expected, url);
      assert.deepEqual(links.filter(m => m[1]).map(m => m[2]), [url], url);
    }
  } finally {
    await new Promise(r => server.close(r));
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
