const fs = require('fs');
const express = require('express');
const path = require('path');
const { openFactoryDb, createRepo } = require('./db');
const approval = require('./approval');
const settings = require('./settings');
const errors = require('./errors');
const niches = require('./niches');
const learn = require('./learn');
const { SHOT_DIR } = require('./publish/aliasmode/common');

const SHOT_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

// Only image files that really live inside SHOT_DIR (after resolving symlinks).
function safeScreenshot(p) {
  if (!SHOT_TYPES[path.extname(p).toLowerCase()]) return null;
  let real, root;
  try {
    real = fs.realpathSync(path.resolve(p));
    root = fs.realpathSync(SHOT_DIR);
  } catch { return null; }
  const rel = path.relative(root, real);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return fs.statSync(real).isFile() ? real : null;
}

function createFactoryRouter(repo) {
  const router = express.Router();

  const handler = fn => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  };
  const missing = (res, what) => res.status(404).json({ error: what + ' not found' });

  router.get('/api/clients', handler(async (req, res) => res.json(await repo.listClients())));
  router.post('/api/clients', handler(async (req, res) => res.status(201).json(await repo.createClient(req.body || {}))));
  router.get('/api/clients/:id', handler(async (req, res) => {
    const c = await repo.getClient(req.params.id);
    c ? res.json(c) : missing(res, 'client');
  }));
  router.patch('/api/clients/:id', handler(async (req, res) => {
    const c = await repo.updateClient(req.params.id, req.body || {});
    c ? res.json(c) : missing(res, 'client');
  }));
  router.delete('/api/clients/:id', handler(async (req, res) => {
    (await repo.deleteClient(req.params.id)) ? res.json({ ok: true }) : missing(res, 'client');
  }));

  router.get('/api/accounts', handler(async (req, res) => res.json(await repo.listAccounts(req.query.clientId))));
  router.post('/api/accounts', handler(async (req, res) => res.status(201).json(await repo.createAccount(req.body || {}))));
  router.get('/api/accounts/:id', handler(async (req, res) => {
    const a = await repo.getAccount(req.params.id);
    a ? res.json(a) : missing(res, 'account');
  }));
  router.patch('/api/accounts/:id', handler(async (req, res) => {
    const a = await repo.updateAccount(req.params.id, req.body || {});
    a ? res.json(a) : missing(res, 'account');
  }));
  router.delete('/api/accounts/:id', handler(async (req, res) => {
    (await repo.deleteAccount(req.params.id)) ? res.json({ ok: true }) : missing(res, 'account');
  }));

  const web = file => handler(async (req, res) => {
    const html = await fs.promises.readFile(path.join(__dirname, '..', '..', 'web', file), 'utf8');
    const current = '/factory/' + path.basename(file, '.html');
    const links = [
      ['/', '← Trang chính'],
      ['/factory/accounts', 'Tài khoản'],
      ['/factory/approval', 'Hàng chờ duyệt'],
      ['/factory/schedule', 'Lịch'],
      ['/factory/errors', 'Lỗi'],
      ['/factory/insights', 'Báo cáo'],
      ['/factory/settings', 'Cài đặt']
    ];
    const nav = '<style>body > nav { display: flex; flex-wrap: wrap; gap: 8px 16px; } body > nav a { margin-right: 0; } body > nav a[aria-current="page"] { font-weight: 700; color: #111; text-underline-offset: 4px; text-decoration-thickness: 2px; }</style>'
      + '<nav>' + links.map(([href, label]) => '<a ' + (href === current ? 'aria-current="page" ' : '') + 'href="' + href + '">' + label + '</a>').join('') + '</nav>';
    res.send(html.replace('<nav></nav>', () => nav));
  });

  router.get('/approval', web('approval.html'));
  router.get('/api/approval', handler(async (req, res) => res.json(await approval.queue(repo))));
  router.post('/api/videos/:id/approve', handler(async (req, res) => res.json(await approval.approve(repo, req.params.id))));
  router.post('/api/videos/:id/reject', handler(async (req, res) => res.json(await approval.reject(repo, req.params.id))));
  router.get('/api/videos/:id/file', handler(async (req, res) => {
    const v = await repo.getVideo(req.params.id);
    if (!v || !v.mp4Path) return missing(res, 'video');
    res.sendFile(path.resolve(v.mp4Path));
  }));

  router.get('/errors', web('errors.html'));
  router.get('/schedule', web('schedule.html'));
  router.get('/api/errors', handler(async (req, res) => res.json(await errors.listErrors(repo))));
  router.post('/api/videos/:id/review', handler(async (req, res) => res.json(await errors.resolveReview(repo, req.params.id, req.body || {}))));
  router.get('/api/attempts/:id/screenshot', handler(async (req, res) => {
    const a = await repo.getPostAttempt(req.params.id);
    const file = a && a.screenshotPath ? safeScreenshot(a.screenshotPath) : null;
    if (!file) return missing(res, 'screenshot');
    res.type(SHOT_TYPES[path.extname(file).toLowerCase()]);
    res.sendFile(file);
  }));
  router.get('/api/schedule', handler(async (req, res) => {
    const videos = (await repo.listVideos({ status: 'scheduled' })).filter(v => v.scheduledAt);
    res.json(videos.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt)));
  }));

  router.get('/api/niches', handler(async (req, res) => res.json(await niches.listNiches(repo))));
  router.get('/api/niches/:id', handler(async (req, res) => {
    const n = await niches.getNiche(repo, req.params.id);
    n ? res.json(n) : missing(res, 'niche');
  }));
  router.put('/api/niches/:id', handler(async (req, res) => res.json(await niches.upsertNiche(repo, { ...(req.body || {}), id: req.params.id }))));

  router.get('/insights', web('insights.html'));
  // One stats block per (niche, platform) that has posted videos with metrics, or the requested filter.
  router.get('/api/insights', handler(async (req, res) => {
    const { nicheId, platform } = req.query;
    const pairs = await repo.db.all(
      `SELECT DISTINCT a.nicheId, a.platform FROM videos v JOIN accounts a ON a.id = v.accountId JOIN metrics m ON m.videoId = v.id
       WHERE (? IS NULL OR a.nicheId = ?) AND (? IS NULL OR a.platform = ?) ORDER BY a.nicheId, a.platform`,
      [nicheId || null, nicheId || null, platform || null, platform || null]);
    const out = [];
    for (const p of pairs) out.push(await learn.computeStats(repo, { nicheId: p.nicheId, platform: p.platform }));
    res.json(out);
  }));

  router.get('/settings', web('settings.html'));
  router.get('/accounts', web('accounts.html'));
  router.get('/api/settings', handler(async (req, res) => res.json(settings.getSettings())));
  router.put('/api/settings', handler(async (req, res) => res.json(settings.saveSettings(req.body || {}))));

  return router;
}

async function mountFactory(app) {
  const repo = createRepo(await openFactoryDb());
  app.use('/factory', express.json(), createFactoryRouter(repo));
  return repo;
}

module.exports = { createFactoryRouter, mountFactory };
