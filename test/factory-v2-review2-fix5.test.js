// v2 review round 2 fix 5: each scene renders once, and temporary concat folders are removed on success and failure.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-r2f5-'));
process.env.TMPDIR = tmp;
const studio = require('./helpers/stub-studio').stubStudio();
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { saveIdeas } = require('../src/factory/ideas/store');
const { generateBatch } = require('../src/factory/batch');
const { makeVariant } = require('../src/factory/variants');
const { getNiche } = require('../src/factory/niches');

after(() => { studio.restore(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('batch renders each scene once at its final length and removes temp folders', async () => {
  const db = await openFactoryDb(path.join(tmp, 'factory.db'));
  const repo = createRepo(db);
  const made = [];
  try {
    assert.equal(os.tmpdir(), tmp);
    const c = await repo.createClient({ name: 'R2F5' });
    const a = await repo.createAccount({ clientId: c.id, platform: 'instagram', handle: '@r2f5', nicheId: 'ai-tools', postWindows: ['07:00-09:00'], styleIds: ['poster'] });
    await saveIdeas(repo, [{ nicheId: 'ai-tools', source: 'llm', topic: 'AI coding assistants compared on a real bug fix' }]);
    const left = () => fs.readdirSync(tmp).filter(f => f.startsWith('factory-variant-'));

    let [v] = await generateBatch(repo, a.id, 1);
    made.push(v);
    assert.equal(v.status, 'awaiting_approval', v.error || '');
    assert.ok(fs.existsSync(v.mp4Path), 'final video is kept');
    const niche = await getNiche(repo, 'ai-tools');
    const variant = makeVariant({ topic: 'AI coding assistants compared on a real bug fix', hookTemplate: niche.hookTemplates[0] }, niche, 'instagram');
    // A scene at its native 10 s is rendered by make itself; a stretched scene by make --no-render + render.
    const renders = studio.calls.filter(c => (c.cmd === 'make' && !c.deferred) || c.cmd === 'render')
      .map(c => ({ ...c, duration: c.cmd === 'make' ? 10 : c.duration }));
    assert.equal(renders.length, variant.scenes.length, JSON.stringify(studio.calls.map(c => c.cmd)));
    for (const r of renders) {
      assert.ok(r.cmd === 'render' || r.cmd === 'make');
      assert.equal(r.duration, Math.round(variant.targetSec / variant.scenes.length * 100) / 100);
    }
    assert.deepEqual(left(), []);

    [v] = await generateBatch(repo, a.id, 1, {
      render: async (...args) => {
        const r = await require('../src/factory/variants').renderVariant(...args);
        return { ...r, mp4: path.join(path.dirname(r.mp4), 'missing.mp4') };
      }
    });
    made.push(v);
    assert.equal(v.status, 'failed', 'copy failure');
    assert.deepEqual(left(), []);

    studio.failConcat = true;
    [v] = await generateBatch(repo, a.id, 1);
    made.push(v);
    assert.equal(v.status, 'failed');
    assert.match(v.error, /stub concat failed/);
    assert.deepEqual(left(), []);
    studio.failConcat = false;

    // The real CLI prepares a starter scene without rendering it.
    const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'studio', 'cli.mjs'), 'make', '--starter', 'poster',
      '--title', 'AI đang thay đổi cách làm việc ra sao?', '--lines', 'Một công cụ AI mới', '--cta', 'Theo dõi để xem thêm', '--no-render', '--json'], { encoding: 'utf8' });
    const job = JSON.parse(out);
    studio.jobs.push(job.paths.dir);
    assert.equal(job.status, 'queued');
    assert.ok(fs.existsSync(job.paths.sceneHtml));
    assert.ok(!fs.existsSync(job.paths.mp4));
  } finally {
    for (const v of made) if (v.mp4Path) fs.rmSync(v.mp4Path, { force: true });
    await db.close();
  }
});
