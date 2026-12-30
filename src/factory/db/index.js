const { transition } = require('../state');
const sqlite3 = require('sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// postUrl is rendered as a link, so only http(s) URLs are ever stored.
function httpUrlOrNull(u) {
  if (u == null || u === '') return null;
  try { return ['http:', 'https:'].includes(new URL(String(u)).protocol) ? String(u) : null; } catch { return null; }
}

const DEFAULT_PATH = path.join(__dirname, '..', '..', '..', 'data', 'factory.db');

const MIGRATIONS = [
  `CREATE TABLE clients (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    clientId TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('tiktok','youtube','x')),
    handle TEXT NOT NULL,
    route TEXT NOT NULL DEFAULT 'aliasmode' CHECK (route IN ('aliasmode','zernio')),
    aliasProfileId TEXT,
    zernioAccountId TEXT,
    niche TEXT NOT NULL DEFAULT '',
    styleIds TEXT NOT NULL DEFAULT '[]',
    voice TEXT NOT NULL DEFAULT 'auto',
    lang TEXT NOT NULL DEFAULT 'vi',
    postsPerDay INTEGER NOT NULL DEFAULT 1,
    timezone TEXT NOT NULL DEFAULT 'Asia/Saigon',
    postWindows TEXT NOT NULL DEFAULT '[]',
    approvedCount INTEGER NOT NULL DEFAULT 0,
    autoPost INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','needs_login','paused'))
  );
  CREATE TABLE videos (
    id TEXT PRIMARY KEY,
    accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    topic TEXT NOT NULL DEFAULT '',
    script TEXT NOT NULL DEFAULT '',
    styleId TEXT NOT NULL DEFAULT '',
    mp4Path TEXT,
    caption TEXT NOT NULL DEFAULT '',
    hashtags TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'draft',
    scheduledAt TEXT,
    postUrl TEXT,
    error TEXT,
    createdAt TEXT NOT NULL
  );
  CREATE TABLE post_attempts (
    id TEXT PRIMARY KEY,
    videoId TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    route TEXT NOT NULL,
    startedAt TEXT NOT NULL,
    finishedAt TEXT,
    ok INTEGER,
    postUrl TEXT,
    error TEXT,
    screenshotPath TEXT
  );`,
  // postingStartedAt: lease for a video being posted (stuck -> needs_review).
  // factory_locks: cross-process lock, e.g. one aliasmode script at a time.
  `ALTER TABLE videos ADD COLUMN postingStartedAt TEXT;
  CREATE TABLE factory_locks (
    name TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    expiresAt INTEGER NOT NULL
  );`,
  // v2: niche profiles, and the niche an account belongs to.
  `CREATE TABLE niches (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    hookTemplates TEXT NOT NULL DEFAULT '[]',
    styleIds TEXT NOT NULL DEFAULT '[]',
    voice TEXT NOT NULL DEFAULT 'auto',
    lang TEXT NOT NULL DEFAULT 'vi',
    lengths TEXT NOT NULL,
    hashtags TEXT NOT NULL DEFAULT '[]',
    bannedClaims TEXT NOT NULL DEFAULT '[]',
    disclaimer TEXT NOT NULL DEFAULT '',
    postWindows TEXT NOT NULL DEFAULT '[]'
  );
  ALTER TABLE accounts ADD COLUMN nicheId TEXT;`,
  // v2: topic ideas from trends and competitors.
  `CREATE TABLE ideas (
    id TEXT PRIMARY KEY,
    nicheId TEXT NOT NULL REFERENCES niches(id),
    source TEXT NOT NULL CHECK (source IN ('x_trend','tiktok_trend','competitor','llm')),
    sourceUrl TEXT,
    topic TEXT NOT NULL,
    hook TEXT NOT NULL DEFAULT '',
    angle TEXT NOT NULL DEFAULT '',
    score REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','used','dropped')),
    createdAt TEXT NOT NULL
  );`,
  // v2: which idea, hook template and platform variant a video came from, and its length.
  `ALTER TABLE videos ADD COLUMN ideaId TEXT;
  ALTER TABLE videos ADD COLUMN hookId TEXT;
  ALTER TABLE videos ADD COLUMN variant TEXT;
  ALTER TABLE videos ADD COLUMN durationSec REAL;`,
  // v2: instagram accounts. SQLite cannot change a CHECK, so rebuild the table (foreign keys off while migrating).
  `CREATE TABLE accounts_new (
    id TEXT PRIMARY KEY,
    clientId TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('tiktok','youtube','x','instagram')),
    handle TEXT NOT NULL,
    route TEXT NOT NULL DEFAULT 'aliasmode' CHECK (route IN ('aliasmode','zernio')),
    aliasProfileId TEXT,
    zernioAccountId TEXT,
    niche TEXT NOT NULL DEFAULT '',
    styleIds TEXT NOT NULL DEFAULT '[]',
    voice TEXT NOT NULL DEFAULT 'auto',
    lang TEXT NOT NULL DEFAULT 'vi',
    postsPerDay INTEGER NOT NULL DEFAULT 1,
    timezone TEXT NOT NULL DEFAULT 'Asia/Saigon',
    postWindows TEXT NOT NULL DEFAULT '[]',
    approvedCount INTEGER NOT NULL DEFAULT 0,
    autoPost INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','needs_login','paused')),
    nicheId TEXT
  );
  INSERT INTO accounts_new SELECT id, clientId, platform, handle, route, aliasProfileId, zernioAccountId, niche, styleIds,
    voice, lang, postsPerDay, timezone, postWindows, approvedCount, autoPost, status, nicheId FROM accounts;
  DROP TABLE accounts;
  ALTER TABLE accounts_new RENAME TO accounts;`,
  // v2: post metrics snapshots (24h, 72h).
  `CREATE TABLE metrics (
    id TEXT PRIMARY KEY,
    videoId TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    takenAt TEXT NOT NULL,
    ageHours INTEGER NOT NULL,
    views INTEGER,
    likes INTEGER,
    comments INTEGER,
    shares INTEGER,
    saves INTEGER,
    followersGained INTEGER,
    fake INTEGER NOT NULL DEFAULT 0
  );`,
  // v2 review fix 2: one snapshot per video and age. Drop duplicates already stored, keeping the earliest.
  `DELETE FROM metrics WHERE rowid NOT IN (
    SELECT rowid FROM metrics m WHERE m.rowid = (
      SELECT x.rowid FROM metrics x WHERE x.videoId = m.videoId AND x.ageHours = m.ageHours ORDER BY x.takenAt, x.rowid LIMIT 1)
  );
  CREATE UNIQUE INDEX metrics_video_age ON metrics (videoId, ageHours);`,
  // v2 review fix minor: when a video was posted, by the worker or marked by hand.
  `ALTER TABLE videos ADD COLUMN postedAt TEXT;
  UPDATE videos SET postedAt = COALESCE(
    (SELECT MAX(p.finishedAt) FROM post_attempts p WHERE p.videoId = videos.id AND p.ok = 1),
    (SELECT MAX(p.finishedAt) FROM post_attempts p WHERE p.videoId = videos.id),
    scheduledAt, createdAt)
  WHERE status = 'posted';`,
  // v2 review round 3: remember that a video's hook/idea choice was based on fake (demo) metrics.
  `ALTER TABLE videos ADD COLUMN basedOnFakeData INTEGER NOT NULL DEFAULT 0;`,
];

function open(file = process.env.FACTORY_DB || DEFAULT_PATH) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new sqlite3.Database(file);
  const run = (sql, params = []) => new Promise((resolve, reject) =>
    db.run(sql, params, function (err) { err ? reject(err) : resolve(this); }));
  const get = (sql, params = []) => new Promise((resolve, reject) =>
    db.get(sql, params, (err, row) => err ? reject(err) : resolve(row)));
  const all = (sql, params = []) => new Promise((resolve, reject) =>
    db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows)));
  db.configure('busyTimeout', 5000);
  let chain = Promise.resolve();
  // Run fn with exclusive access to this connection, inside BEGIN IMMEDIATE.
  const transaction = fn => {
    const runTx = async () => {
      await run('BEGIN IMMEDIATE');
      try {
        const result = await fn();
        await run('COMMIT');
        return result;
      } catch (err) {
        await run('ROLLBACK');
        throw err;
      }
    };
    const next = chain.then(runTx, runTx);
    chain = next.catch(() => {});
    return next;
  };
  const exec = sql => new Promise((resolve, reject) => db.exec(sql, err => err ? reject(err) : resolve()));
  const close = () => new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve()));
  return { run, get, all, exec, close, transaction };
}

async function migrate(db) {
  await db.run('PRAGMA foreign_keys = OFF'); // table rebuilds must not cascade; checked again at the end
  await db.run('CREATE TABLE IF NOT EXISTS factory_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)');
  const row = await db.get('SELECT MAX(version) AS v FROM factory_migrations');
  for (let v = (row.v || 0) + 1; v <= MIGRATIONS.length; v++) {
    await db.run('BEGIN');
    try {
      await db.exec(MIGRATIONS[v - 1]);
      await db.run('INSERT INTO factory_migrations (version, appliedAt) VALUES (?, ?)', [v, new Date().toISOString()]);
      await db.run('COMMIT');
    } catch (err) {
      await db.run('ROLLBACK');
      await db.run('PRAGMA foreign_keys = ON');
      throw err;
    }
  }
  await db.run('PRAGMA foreign_keys = ON');
  const broken = await db.all('PRAGMA foreign_key_check');
  if (broken.length) throw new Error('foreign key check failed after migration');
}

async function openFactoryDb(file) {
  const db = open(file);
  await migrate(db);
  await require('../niches').seedNiches({ db });
  return db;
}

const newId = prefix => prefix + '_' + crypto.randomBytes(6).toString('hex');

const bad = message => Object.assign(new Error(message), { status: 400 });

function pick(input, fields) {
  const out = {};
  for (const f of fields) if (input[f] !== undefined) out[f] = input[f];
  return out;
}

function text(value, name, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw bad(`${name} is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw bad(`${name} must be a string`);
  const t = value.trim();
  if (required && !t) throw bad(`${name} is required`);
  return t;
}

function choice(value, choices, name) {
  if (value !== undefined && !choices.includes(value)) throw bad(`${name} must be one of ${choices.join(', ')}`);
  return value;
}

function stringList(value, name) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some(v => typeof v !== 'string')) throw bad(`${name} must be a list of strings`);
  return JSON.stringify(value);
}

const WINDOW = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
function windows(value, allowEmpty = false) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !WINDOW.test(v))) {
    throw bad('postWindows must be a list like "07:00-09:00"');
  }
  if (!value.length && !allowEmpty) throw bad('postWindows needs at least one window, e.g. "07:00-09:00"');
  if (value.some(v => v.slice(0, 5) === v.slice(6, 11))) throw bad('postWindows start and end must differ');
  return JSON.stringify(value);
}

function timezone(value) {
  if (value === undefined) return undefined;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
  } catch {
    throw bad('Invalid timezone');
  }
  return value;
}

function clientFromRow(r) {
  return r && { id: r.id, name: r.name, note: r.note };
}

function accountFromRow(r) {
  if (!r) return r;
  return {
    ...r,
    styleIds: JSON.parse(r.styleIds),
    postWindows: JSON.parse(r.postWindows),
    autoPost: Boolean(r.autoPost)
  };
}

function attemptFromRow(r) {
  return r && { ...r, ok: r.ok === null ? null : Boolean(r.ok) };
}

function videoFromRow(r) {
  return r && { ...r, hashtags: JSON.parse(r.hashtags), ...('basedOnFakeData' in r ? { basedOnFakeData: Boolean(r.basedOnFakeData) } : {}) };
}

const CLIENT_FIELDS = ['name', 'note'];
const ACCOUNT_FIELDS = ['clientId', 'platform', 'handle', 'route', 'aliasProfileId', 'zernioAccountId', 'niche', 'nicheId',
  'styleIds', 'voice', 'lang', 'postsPerDay', 'timezone', 'postWindows', 'status'];

function cleanClient(input, creating) {
  const c = pick(input, CLIENT_FIELDS);
  if (creating || c.name !== undefined) c.name = text(c.name, 'name', { required: true });
  if (c.note !== undefined) c.note = text(c.note, 'note') ?? '';
  return c;
}

function cleanAccount(input, creating, hasNiche = Boolean(input.nicheId)) {
  const a = pick(input, ACCOUNT_FIELDS);
  if (creating || a.clientId !== undefined) a.clientId = text(a.clientId, 'clientId', { required: true });
  if (creating || a.platform !== undefined) {
    a.platform = choice(text(a.platform, 'platform', { required: true }), ['tiktok', 'youtube', 'x', 'instagram'], 'platform');
  }
  if (creating || a.handle !== undefined) a.handle = text(a.handle, 'handle', { required: true });
  a.route = choice(a.route, ['aliasmode', 'zernio'], 'route');
  a.status = choice(a.status, ['active', 'needs_login', 'paused'], 'status');
  for (const f of ['aliasProfileId', 'zernioAccountId', 'niche', 'nicheId', 'voice', 'lang']) {
    if (a[f] !== undefined) a[f] = text(a[f], f) ?? '';
  }
  if (a.styleIds !== undefined) a.styleIds = stringList(a.styleIds, 'styleIds');
  if (creating && a.postWindows === undefined && !hasNiche) throw bad('postWindows is required, e.g. ["07:00-09:00"]');
  // An account with a niche may have no windows: the scheduler then uses the niche's windows.
  if (a.postWindows !== undefined) a.postWindows = windows(a.postWindows, hasNiche);
  if (a.timezone !== undefined) a.timezone = timezone(text(a.timezone, 'timezone', { required: true }));
  if (a.postsPerDay !== undefined && (!Number.isInteger(a.postsPerDay) || a.postsPerDay < 0)) {
    throw bad('postsPerDay must be a whole number >= 0');
  }
  for (const k of Object.keys(a)) if (a[k] === undefined) delete a[k];
  return a;
}

async function update(db, table, id, fields) {
  const keys = Object.keys(fields);
  if (keys.length) {
    await db.run(`UPDATE ${table} SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`, [...keys.map(k => fields[k]), id]);
  }
}

function createRepo(db) {
  const repo = {
    db,

    async createClient(input) {
      const c = cleanClient(input, true);
      const id = newId('cli');
      await db.run('INSERT INTO clients (id, name, note) VALUES (?, ?, ?)', [id, c.name, c.note ?? '']);
      return repo.getClient(id);
    },
    async getClient(id) {
      return clientFromRow(await db.get('SELECT * FROM clients WHERE id = ?', [id]));
    },
    async listClients() {
      return (await db.all('SELECT * FROM clients ORDER BY name')).map(clientFromRow);
    },
    async updateClient(id, input) {
      if (!(await repo.getClient(id))) return undefined;
      await update(db, 'clients', id, cleanClient(input, false));
      return repo.getClient(id);
    },
    async deleteClient(id) {
      return (await db.run('DELETE FROM clients WHERE id = ?', [id])).changes > 0;
    },

    async createAccount(input) {
      const a = cleanAccount(input, true);
      if (!(await repo.getClient(a.clientId))) throw bad('clientId does not exist');
      if (a.nicheId && !(await db.get('SELECT id FROM niches WHERE id = ?', [a.nicheId]))) throw bad('nicheId does not exist');
      const id = newId('acc');
      const keys = ['id', ...Object.keys(a)];
      await db.run(`INSERT INTO accounts (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, [id, ...Object.values(a)]);
      return repo.getAccount(id);
    },
    async getAccount(id) {
      return accountFromRow(await db.get('SELECT * FROM accounts WHERE id = ?', [id]));
    },
    async listAccounts(clientId) {
      const rows = clientId
        ? await db.all('SELECT * FROM accounts WHERE clientId = ? ORDER BY handle', [clientId])
        : await db.all('SELECT * FROM accounts ORDER BY handle');
      return rows.map(accountFromRow);
    },
    async updateAccount(id, input) {
      const current = await repo.getAccount(id);
      if (!current) return undefined;
      const a = cleanAccount(input, false, Boolean(input.nicheId !== undefined ? input.nicheId : current.nicheId));
      if (a.clientId && !(await repo.getClient(a.clientId))) throw bad('clientId does not exist');
      if (a.nicheId && !(await db.get('SELECT id FROM niches WHERE id = ?', [a.nicheId]))) throw bad('nicheId does not exist');
      await update(db, 'accounts', id, a);
      return repo.getAccount(id);
    },
    async deleteAccount(id) {
      return (await db.run('DELETE FROM accounts WHERE id = ?', [id])).changes > 0;
    },
    // Only approval.js changes the approval counters.
    async setApproval(id, approvedCount) {
      await db.run('UPDATE accounts SET approvedCount = ?, autoPost = ? WHERE id = ?', [approvedCount, approvedCount >= 3 ? 1 : 0, id]);
      return repo.getAccount(id);
    },

    async createVideo(v) {
      const id = newId('vid');
      await db.run(
        `INSERT INTO videos (id, accountId, topic, script, styleId, mp4Path, caption, hashtags, status, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, v.accountId, v.topic ?? '', v.script ?? '', v.styleId ?? '', v.mp4Path ?? null, v.caption ?? '',
          JSON.stringify(v.hashtags ?? []), v.status ?? 'draft', new Date().toISOString()]);
      return repo.getVideo(id);
    },
    // scheduled -> posting, only if still scheduled. Returns false if another worker claimed it.
    async claimVideo(id, now = new Date()) {
      const video = await repo.getVideo(id);
      if (!video || video.status !== 'scheduled') return false;
      transition(video, 'posting');
      const token = now.toISOString() + '#' + crypto.randomBytes(4).toString('hex');
      const r = await db.run("UPDATE videos SET status = 'posting', postingStartedAt = ? WHERE id = ? AND status = 'scheduled'", [token, id]);
      return r.changes === 1 ? token : false;
    },
    // Cross-process lock. Takes it if free or expired. Returns true if this owner holds it.
    async acquireLock(name, owner, ttlMs, now = Date.now()) {
      const r = await db.run(
        `INSERT INTO factory_locks (name, owner, expiresAt) VALUES (?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET owner = excluded.owner, expiresAt = excluded.expiresAt
         WHERE factory_locks.expiresAt <= ?`,
        [name, owner, now + ttlMs, now]);
      // 1 only if this call inserted the row or took over an expired one; a live lock is never re-granted, even to the same owner.
      return r.changes === 1;
    },
    // Heartbeat: extend the lock only if this owner still holds it.
    async renewLock(name, owner, ttlMs, now = Date.now()) {
      return (await db.run('UPDATE factory_locks SET expiresAt = ? WHERE name = ? AND owner = ?', [now + ttlMs, name, owner])).changes === 1;
    },
    async holdsLock(name, owner) {
      const row = await db.get('SELECT owner FROM factory_locks WHERE name = ?', [name]);
      return Boolean(row && row.owner === owner);
    },
    // Status change only if the video is still posting under this claim token.
    async finishClaim(id, token, to, fields = {}) {
      const video = await repo.getVideo(id);
      if (!video || video.status !== 'posting' || video.postingStartedAt !== token) return null;
      transition(video, to);
      const sets = ['status = ?'];
      const params = [to];
      for (const f of ['postUrl', 'error', 'scheduledAt', 'postedAt']) {
        if (fields[f] !== undefined) { sets.push(f + ' = ?'); params.push(f === 'postUrl' ? httpUrlOrNull(fields[f]) : fields[f]); }
      }
      const r = await db.run(`UPDATE videos SET ${sets.join(', ')} WHERE id = ? AND status = 'posting' AND postingStartedAt = ?`, [...params, id, token]);
      return r.changes === 1 ? repo.getVideo(id) : null;
    },
    // Stuck sweep: posting -> needs_review only if still the same claim.
    async markStuck(id, token, error) {
      const r = await db.run("UPDATE videos SET status = 'needs_review', error = ? WHERE id = ? AND status = 'posting' AND postingStartedAt IS ?", [error, id, token]);
      return r.changes === 1;
    },

    async releaseLock(name, owner) {
      await db.run('DELETE FROM factory_locks WHERE name = ? AND owner = ?', [name, owner]);
    },

    async getVideo(id) {
      return videoFromRow(await db.get('SELECT * FROM videos WHERE id = ?', [id]));
    },
    async listVideos(filter = {}) {
      const where = [];
      const params = [];
      for (const f of ['accountId', 'status']) {
        if (filter[f]) { where.push(`${f} = ?`); params.push(filter[f]); }
      }
      const sql = 'SELECT * FROM videos' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY createdAt, id';
      return (await db.all(sql, params)).map(videoFromRow);
    },
    async updateVideo(id, fields) {
      if (fields.postUrl !== undefined) fields = { ...fields, postUrl: httpUrlOrNull(fields.postUrl) };
      await update(db, 'videos', id, pick(fields, ['topic', 'script', 'styleId', 'mp4Path', 'caption', 'status', 'scheduledAt', 'postUrl', 'error', 'postingStartedAt',
        'ideaId', 'hookId', 'variant', 'durationSec', 'postedAt', 'basedOnFakeData']));
      if (fields.hashtags) await db.run('UPDATE videos SET hashtags = ? WHERE id = ?', [JSON.stringify(fields.hashtags), id]);
      return repo.getVideo(id);
    },
    async deleteVideo(id) {
      return (await db.run('DELETE FROM videos WHERE id = ?', [id])).changes > 0;
    },

    async createPostAttempt(a) {
      const id = newId('att');
      await db.run('INSERT INTO post_attempts (id, videoId, route, startedAt) VALUES (?, ?, ?, ?)',
        [id, a.videoId, a.route, new Date().toISOString()]);
      return repo.getPostAttempt(id);
    },
    async finishPostAttempt(id, r) {
      await db.run('UPDATE post_attempts SET finishedAt = ?, ok = ?, postUrl = ?, error = ?, screenshotPath = ? WHERE id = ?',
        [new Date().toISOString(), r.ok ? 1 : 0, httpUrlOrNull(r.postUrl), r.error ?? null, r.screenshotPath ?? null, id]);
      return repo.getPostAttempt(id);
    },
    async getPostAttempt(id) {
      return attemptFromRow(await db.get('SELECT * FROM post_attempts WHERE id = ?', [id]));
    },
    async listPostAttempts(videoId) {
      const rows = videoId
        ? await db.all('SELECT * FROM post_attempts WHERE videoId = ? ORDER BY startedAt, id', [videoId])
        : await db.all('SELECT * FROM post_attempts ORDER BY startedAt, id');
      return rows.map(attemptFromRow);
    }
  };
  return repo;
}

module.exports = { openFactoryDb, createRepo, DEFAULT_PATH };
