// v2 review round 2 fix 1: the hook keyword is a meaningful phrase from the title (never cut by character count),
// template + keyword reads naturally, and English trends put their real content in the body.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeVariant, slotOf, PLATFORMS } = require('../src/factory/variants');
const { SEED } = require('../src/factory/niches');
const { ideasFromResponse } = require('../src/factory/ideas/x-trends');
const fx = require('./fixtures/x-recent-search.json');

const crypto = SEED.find(n => n.id === 'crypto-defi');
const ai = SEED.find(n => n.id === 'ai-tools');
const GENERIC_Q = ['Điều gì đang xảy ra với', 'Vì sao', 'Cần biết gì trước khi tìm hiểu', 'Những điểm chính về'];
const xIdea = topic => ({ topic, hook: crypto.hookTemplates[0].replace('{topic}', topic), angle: topic, source: 'x_trend' });

test('keyword is a meaningful phrase: stopwords and punctuation stripped, never a character cut', () => {
  assert.equal(slotOf(xIdea('DEX aggregators now')), 'DEX aggregators');
  assert.equal(slotOf(xIdea('Onchain treasuries:')), 'Onchain treasuries');
  assert.equal(slotOf(xIdea('Onchain treasuries: how DAOs track runway')), 'Onchain treasuries');
  assert.equal(slotOf(xIdea('DEX aggregators now route most stablecoin swaps')), 'DEX aggregators');
  assert.equal(slotOf(xIdea('3 things nobody tells you about MEV bots')), 'MEV bots');
  assert.equal(slotOf(xIdea('$SOL hits a new high')), '$SOL');
  for (const niche of SEED) {
    for (const idea of ideasFromResponse(fx[niche.id], niche, niche.hookTemplates)) {
      const slot = slotOf(idea);
      if (slot == null) continue;
      const topic = idea.topic.replace(/[^\p{L}\p{N}$-]/gu, ' ').replace(/\s+/g, ' ');
      assert.ok((' ' + topic + ' ').includes(' ' + slot + ' '), `slot not a whole phrase of the topic: ${slot} / ${idea.topic}`);
      assert.ok(!/\b(now|is|are|the|a|an)$/i.test(slot), 'trailing stopword: ' + slot);
      assert.ok(!/[:;,.!?]$/.test(slot), 'trailing punctuation: ' + slot);
    }
  }
});

test('hooks of every fixture idea are meaningful, with no cut English fragments', () => {
  const bad = [];
  for (const niche of SEED) {
    for (const idea of ideasFromResponse(fx[niche.id], niche, niche.hookTemplates)) {
      for (const tpl of niche.hookTemplates) {
        const v = makeVariant({ ...idea, hookTemplate: tpl }, niche, 'x');
        if (/\bnow\b|[:;,]\s*(\?|$)|\b(is|are|the)$/i.test(v.title)) bad.push(v.title);
        // "AI ... AI tool" duplication
        if ((v.title.match(/\bAI\b/g) || []).length > 1) bad.push(v.title);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('no clean phrase: generic niche hook without a keyword slot', () => {
  const v = makeVariant({ ...xIdea('something happened yesterday and people noticed'), hookTemplate: crypto.hookTemplates[1] }, crypto, 'x');
  assert.ok(!/something|happened|yesterday/.test(v.title), v.title);
  assert.ok(!v.title.includes('{topic}'));
  assert.match(v.title, /[à-ỹđ]/i);
});

test('English trend body carries the trend content, not only generic questions', () => {
  const ideas = ideasFromResponse(fx['crypto-defi'], crypto, crypto.hookTemplates);
  const dex = ideas.find(i => i.topic.startsWith('DEX aggregators'));
  for (const p of PLATFORMS) {
    const v = makeVariant(dex, crypto, p);
    const body = v.lines.join(' \n ');
    assert.ok(body.includes('DEX aggregators now route most stablecoin swaps'), p + ' missing trend text: ' + body);
    assert.ok(/@fixture_crypto_defi_\d+/.test(body), p + ' missing source handle: ' + body);
    const generic = v.lines.filter(l => GENERIC_Q.some(q => l.startsWith(q)));
    assert.ok(generic.length < v.lines.length, p + ' only generic questions: ' + body);
  }
  const aa = ideas.find(i => i.topic.startsWith('Account abstraction'));
  const v = makeVariant(aa, crypto, 'tiktok');
  assert.ok(v.lines.join(' ').includes('10M'), 'number from the trend missing: ' + v.lines.join(' / '));
});
