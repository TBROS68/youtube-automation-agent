// Local page that imitates TikTok Creative Center's popular hashtags list. FAKE hashtags and counts.
const http = require('node:http');

const rows = [
  ['crypto', '2.1M'], ['defi', '310K'], ['bitcoin', '8.4M'], ['web3', '950K'], ['cryptonews', '420K'], ['eth', '1.2M'],
  ['aitools', '1.8M'], ['chatgpt', '6.3M'], ['ai', '12M'], ['artificialintelligence', '3.3M'], ['aivideo', '740K'],
  ['cooking', '20M'], ['travel', '30M']
];
const page = `<!doctype html><body><h1>Popular hashtags</h1><ul>${rows.map(([t, p], i) =>
  `<li><a href="/business/creativecenter/inspiration/popular/hashtag/detail/${t}?countryCode=US">#${t} ${p} Posts</a></li>`).join('')}</ul></body>`;

async function startCreativeCenter() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/business/creativecenter/inspiration/popular/hashtag/pc/en`, close: () => new Promise(r => server.close(r)) };
}
module.exports = { startCreativeCenter };
