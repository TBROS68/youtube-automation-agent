// v2 review fix 1: hooks are complete Vietnamese sentences that fit the title, body is the idea's own content,
// and length comes from a sequence of starter scenes stretched at most 1.5x.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeVariant, completeTemplate, PLATFORMS } = require('../src/factory/variants');
const { SEED } = require('../src/factory/niches');

const crypto = SEED.find(n => n.id === 'crypto-defi');
const ai = SEED.find(n => n.id === 'ai-tools');
const FILLER = ['Vì sao điều này đáng chú ý', 'Cần kiểm tra gì trước khi thử', 'Lưu lại để xem sau', 'Why it matters now', 'Save this for later'];
const VI = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

// Same shape as the step 6 ideas: X posts stored with the template filled with the whole English topic.
const xIdea = topic => ({ topic, hook: crypto.hookTemplates[0].replace('{topic}', topic), angle: topic });

test('hook is one complete Vietnamese sentence that fits, never cut with …', () => {
  const ideas = [
    [crypto, xIdea('Stablecoin payments are quietly becoming the default for cross-border payouts')],
    [crypto, xIdea('New lending vault caps explained: why utilization spikes liquidations')],
    [crypto, xIdea('A wallet drainer campaign is spreading through fake airdrop links')],
    [ai, { topic: 'This AI tool turns meeting notes into tasks automatically', angle: 'This AI tool turns meeting notes into tasks automatically' }],
    [crypto, { topic: '#bitcoin', hook: 'bitcoin: giải thích trong 60 giây', angle: '8.4M posts on TikTok' }]
  ];
  for (const [niche, idea] of ideas) {
    for (const tpl of niche.hookTemplates) {
      for (const p of PLATFORMS) {
        const v = makeVariant({ ...idea, hookTemplate: tpl }, niche, p);
        assert.ok(!v.title.includes('…') && !v.title.includes('...'), v.title);
        assert.ok([...v.title].length <= 48, v.title);
        assert.match(v.title, VI, 'Vietnamese hook: ' + v.title);
        assert.ok(!v.script.includes('…'), v.script);
        for (const s of v.scenes) assert.ok(!s.title.includes('…') && s.lines.every(l => !l.includes('…')), JSON.stringify(s));
      }
    }
  }
  const v = makeVariant({ ...xIdea('Stablecoin payments are quietly becoming the default for cross-border payouts'), hookTemplate: crypto.hookTemplates[0] }, crypto, 'tiktok');
  assert.equal(v.title, '3 điều ít ai để ý về Stablecoin payments');
});

test('a chosen template that does not fit is replaced by a shorter one', () => {
  const niche = { ...crypto, hookTemplates: ['Đừng dùng {topic} trước khi biết điều này và cả những điều khác nữa', '{topic}: giải thích trong 60 giây'] };
  const v = makeVariant({ topic: 'abcdefghijklmnopqrst', hookTemplate: niche.hookTemplates[0] }, niche, 'tiktok');
  assert.equal(v.title, 'abcdefghijklmnopqrst: giải thích trong 60 giây');
});

test('body comes from the idea content, no filler lines', () => {
  const idea = { topic: 'pool thanh khoản', hook: 'Pool thanh khoản là gì', angle: 'Nơi gửi token; Người giao dịch trả phí; Phí chia cho người gửi; Rủi ro khi giá lệch.' };
  for (const p of PLATFORMS) {
    const v = makeVariant(idea, crypto, p);
    for (const f of FILLER) assert.ok(!v.script.includes(f), p + ' filler: ' + f);
    for (const l of v.lines) assert.ok(idea.topic.includes(l) || idea.angle.includes(l), 'line not from idea: ' + l);
  }
  // English idea: body beats are Vietnamese keyword sentences, never English fragments.
  const x = makeVariant(xIdea('Restaking yields dropped again this week, here is what changed'), crypto, 'instagram');
  for (const f of FILLER) assert.ok(!x.script.includes(f));
  assert.ok(x.lines.length >= 1);
  for (const l of x.lines) assert.ok(VI.test(l) || xIdea('Restaking yields dropped again this week, here is what changed').angle.includes(l), 'beat: ' + l);
  assert.ok(x.lines.some(l => VI.test(l)), 'Vietnamese frame: ' + x.lines.join(' '));
});

test('length comes from several scenes, each stretched at most 1.5x, within the platform range', () => {
  for (const niche of SEED) {
    for (const idea of [xIdea('Stablecoin payments are quietly becoming the default for cross-border payouts'), { topic: '#eth', angle: '1.2M posts on TikTok' }]) {
      for (const p of PLATFORMS) {
        const v = makeVariant(idea, niche, p);
        const [min, max] = niche.lengths[p];
        assert.ok(v.targetSec >= min && v.targetSec <= max, `${p} ${v.targetSec}`);
        assert.ok(v.scenes.length >= 2, p);
        const per = v.targetSec / v.scenes.length;
        assert.ok(per <= 10 * 1.5 + 1e-9, `${p} stretch ${per / 10}`);
        for (const s of v.scenes) {
          assert.ok([...s.title].length <= 48 && s.lines.length >= 1 && s.lines.every(l => [...l].length <= 64), JSON.stringify(s));
        }
      }
    }
  }
});

test('hook templates that leave a dangling word are rejected, seed templates are complete', () => {
  for (const t of ['Ví này vừa {topic}', 'Sai lầm phổ biến khi {topic}', '3 công cụ AI thay {topic}', 'Tất cả về {topic} và']) {
    assert.equal(completeTemplate(t), false, t);
  }
  for (const niche of SEED) for (const t of niche.hookTemplates) assert.equal(completeTemplate(t), true, niche.id + ' ' + t);
  // A niche still storing an old dangling template gets a complete hook.
  const old = { ...crypto, hookTemplates: ['Ví này vừa {topic}', 'Sai lầm phổ biến khi {topic}'] };
  const v = makeVariant({ ...xIdea('Stablecoin payments are quietly becoming the default'), hookTemplate: 'Ví này vừa {topic}' }, old, 'tiktok');
  assert.ok(!/vừa/.test(v.title), v.title);
  assert.match(v.title, VI);
});

test('the disclaimer shows only on the last scene', () => {
  const v = makeVariant(xIdea('Layer 2 fees hit a new low after the latest upgrade'), crypto, 'tiktok');
  const withDisclaimer = v.scenes.filter(s => s.cta === crypto.disclaimer);
  assert.equal(withDisclaimer.length, 1);
  assert.equal(v.scenes[v.scenes.length - 1].cta, crypto.disclaimer);
});
