// v2 minor fix 4: remove leading news tags regardless of case, but keep the same words when they belong to the subject.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { slotOf } = require('../src/factory/variants');

test('known news tags are removed regardless of case', () => {
  const cases = [
    ['Breaking: Bitcoin is back', 'Bitcoin'],
    ['breaking - Bitcoin is back', 'Bitcoin'],
    ['Update | Ethereum is releasing a wallet', 'Ethereum'],
    ['new: Bitcoin', 'Bitcoin'],
    ['Alert:Ethereum is releasing a wallet', 'Ethereum'],
    ['Just in - $SOL hits a new high', '$SOL'],
    ['[update] Bitcoin', 'Bitcoin'],
    ['BREAKING Bitcoin', 'Bitcoin'],
    ['Breaking 🚨 Bitcoin', 'Bitcoin'],
    ['tin nóng: Thị trường crypto', 'Thị trường crypto'],
    ['UPDATE:', null],
    ['NEW:', null]
  ];
  for (const [topic, expected] of cases) assert.equal(slotOf({ topic }), expected, topic);
});

test('words that belong to the subject are not removed', () => {
  const cases = [
    ['NEW YORK is growing', 'NEW YORK'],
    ['New York is growing', 'New York'],
    ['NEW JERSEY hits record', 'NEW JERSEY'],
    ['HOT WHEELS launches', 'HOT WHEELS launches'],
    ['News Corp is growing', 'News Corp'],
    ['Update Labs is growing', 'Update Labs'],
    ['Alert-System is growing', 'Alert-System']
  ];
  for (const [topic, expected] of cases) assert.equal(slotOf({ topic }), expected, topic);
});
