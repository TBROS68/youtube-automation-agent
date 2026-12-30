// v2 review fix 5: TikTok hashtags match the niche on word boundaries, and no match gives no ideas.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ideasFromHashtags } = require('../src/factory/ideas/tiktok-trends');
const { SEED } = require('../src/factory/niches');

const crypto = SEED.find(n => n.id === 'crypto-defi');
const ai = SEED.find(n => n.id === 'ai-tools');
const rows = tags => tags.map(t => ({ tag: t, url: 'https://example.com/' + t, posts: '1K' }));

test('no hashtag matches the niche: no ideas, not every hashtag', () => {
  assert.deepEqual(ideasFromHashtags(rows(['dance', 'cooking', 'travel']), crypto), []);
  assert.deepEqual(ideasFromHashtags(rows(['dance', 'cooking', 'travel']), ai), []);
});

test('"ai" does not match inside another word', () => {
  const tags = ideasFromHashtags(rows(['said', 'daily', 'chair', 'rain', 'ai', 'aitools']), ai).map(i => i.topic);
  assert.deepEqual(tags.sort(), ['#ai', '#aitools']);
});

test('niche hashtags are kept, off-niche ones dropped', () => {
  const tags = ideasFromHashtags(rows(['crypto', 'bitcoin', 'cryptonews', 'eth_news', 'cooking']), crypto).map(i => i.topic);
  assert.deepEqual(tags.sort(), ['#bitcoin', '#crypto', '#cryptonews', '#eth_news']);
});
