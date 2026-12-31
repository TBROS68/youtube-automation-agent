// v2 review round 4 fix 6: leading news tags and emoji are removed before extracting the hook keyword.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { slotOf, buildHook } = require('../src/factory/variants');
const { SEED } = require('../src/factory/niches');

test('leading news tags and emoji do not enter the hook keyword', () => {
  const cases = [
    ['BREAKING: Bitcoin is back above $100K', 'Bitcoin'],
    ['BREAKING Bitcoin', 'Bitcoin'],
    ['JUST IN 🚨 Ethereum is releasing a new wallet', 'Ethereum'],
    ['🚀🚀 Bitcoin', 'Bitcoin'],
    ['👨‍👩‍👧‍👦 🔥 [BREAKING] 🚨 $SOL hits a new high', '$SOL'],
    ['TIN NÓNG: Thị trường crypto', 'Thị trường crypto'],
    ['🇻🇳 Bitcoin', 'Bitcoin']
  ];
  for (const [topic, expected] of cases) assert.equal(slotOf({ topic }), expected, topic);
  for (const topic of ['🚀🚀', 'BREAKING', '🚨 JUST IN']) {
    assert.equal(slotOf({ topic }), null, topic);
    const h = buildHook({ topic }, SEED[0]);
    assert.ok(!/BREAKING|🚀|JUST IN/.test(h), h);
  }
});

test('meaningful uppercase names and tickers stay', () => {
  assert.equal(slotOf({ topic: 'DEX aggregators now' }), 'DEX aggregators');
  assert.equal(slotOf({ topic: 'AI agents now' }), 'AI agents');
  assert.equal(slotOf({ topic: 'Ethereum BREAKING records' }), 'Ethereum BREAKING records');
  assert.equal(slotOf({ topic: '$BTC hits a high' }), '$BTC');
});
