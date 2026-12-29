const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { choosePort } = require('../scripts/launch');
const { withValue } = require('../scripts/set-env');
const { name } = require('../package.json');

const serve = (port, body) => new Promise(resolve => {
  const server = http.createServer((req, res) => res.end(JSON.stringify(body)));
  server.listen(port, '127.0.0.1', () => resolve(server));
});

test('the shortcut skips busy ports and opens this copy when it is already running', async t => {
  const other = await serve(0, { app: 'another' });
  t.after(() => other.close());
  const first = other.address().port;
  const chosen = await choosePort(first, '/here');
  assert.equal(chosen.running, false);
  assert.ok(chosen.port > first);

  const mine = await serve(chosen.port, { app: name, directory: '/here' });
  t.after(() => mine.close());
  assert.deepEqual(await choosePort(first, '/here'), { port: chosen.port, running: true });
  assert.equal((await choosePort(first, '/other-copy')).running, false);
});

test('saving one setting keeps the others', () => {
  const path = String.raw`C:\Users\Trần\voice\python.exe`;
  const once = withValue('PORT=3456', 'LUMREELS_PYTHON', path);
  assert.equal(once, `PORT=3456\nLUMREELS_PYTHON='${path}'\n`);
  assert.equal(withValue(once, 'LUMREELS_PYTHON', '/a'), "PORT=3456\nLUMREELS_PYTHON='/a'\n");
  assert.throws(() => withValue('', 'A', "x'\ny"), /quotes/);
});
