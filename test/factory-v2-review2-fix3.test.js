// v2 review round 2 fix 3: scenes use only the account's chosen styles, and the stored hookId/styleId are what was rendered.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const studio = require('./helpers/stub-studio').stubStudio();
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { saveIdeas } = require('../src/factory/ideas/store');
const { generateBatch } = require('../src/factory/batch');
const { getNiche } = require('../src/factory/niches');

after(() => studio.restore());

function matches(template, hook) {
  if (!template.includes('{topic}')) return template === hook;
  const [before, after] = template.split('{topic}');
  return hook.length > before.length + after.length && hook.startsWith(before) && hook.endsWith(after);
}

test('scenes cycle only within the chosen styles, stored styleId and hookId match the render', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-r2f3-'));
  const db = await openFactoryDb(path.join(dir, 'factory.db'));
  const repo = createRepo(db);
  const made = [];
  try {
    const c = await repo.createClient({ name: 'R2F3' });
    const topics = ['This AI tool turns meeting notes into tasks automatically', 'Account abstraction wallets pass 10M installs', 'something happened yesterday'];
    await saveIdeas(repo, topics.map((topic, i) => ({ nicheId: 'ai-tools', source: 'x_trend', sourceUrl: 'https://x.com/fx/status/' + i, topic, angle: topic, score: 3 - i })));
    const niche = await getNiche(repo, 'ai-tools');
    let swapped = 0;
    for (const chosen of [['chat', 'poster'], ['terminal']]) {
      const a = await repo.createAccount({ clientId: c.id, platform: 'x', handle: '@r2f3' + chosen.length, nicheId: 'ai-tools', postWindows: ['07:00-09:00'], styleIds: chosen });
      for (let k = 0; k < topics.length; k++) {
        studio.calls.length = 0;
        const vids = await generateBatch(repo, a.id, 1);
        made.push(...vids);
        const v = await repo.getVideo(vids[0].id);
        assert.equal(v.status, 'awaiting_approval', v.error || '');
        const scenes = studio.calls.filter(c => c.cmd === 'make');
        assert.ok(scenes.length >= 2, 'several scenes');
        const styles = scenes.map(s => s.style);
        for (const s of styles) assert.ok(chosen.includes(s), 'unchosen style rendered: ' + styles.join(','));
        assert.equal(v.styleId, styles[0], 'stored styleId is the hook scene style');
        const hook = styles[0] === 'chat' ? scenes[0].lines[0] : scenes[0].title;
        if (v.hookId) {
          const t = niche.hookTemplates[Number(v.hookId.split(':').pop())];
          assert.ok(matches(t, hook), `stored ${v.hookId} (${t}) but rendered "${hook}"`);
          if (v.hookId !== `ai-tools:${k}`) swapped++;
        } else {
          // Hooks outside the niche templates must not be recorded as a niche hook.
          assert.ok(!niche.hookTemplates.some(t => matches(t, hook)), 'hookId null but a niche template rendered: ' + hook);
          assert.ok(['Công cụ AI nào đáng thử tuần này?', 'Vì sao AI tool được chú ý tuần này?', 'Điều gì đang xảy ra với AI tool?'].includes(hook), hook);
        }
      }
    }
    assert.ok(swapped > 0, 'the test exercises a replaced hook template');
  } finally {
    for (const v of made) if (v.mp4Path) fs.rmSync(v.mp4Path, { force: true });
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
