// The dashboard's API, from a finished LumReels video to a YouTube upload.
// LumReels, the AI and YouTube are stand-ins; nothing leaves this machine.
process.env.AI_PROVIDER = 'openai';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const express = require('express');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { Database } = require('../database/db');
const { CredentialManager } = require('../utils/credential-manager');
const { SEOOptimizerAgent } = require('../agents/seo-optimizer-agent');
const { ProductionManagementAgent } = require('../agents/production-management-agent');
const { PublishingSchedulingAgent } = require('../agents/publishing-scheduling-agent');
const { createChannelRouter } = require('../utils/channel-routes');
const { localOnly, studioProxy } = require('../utils/studio-proxy');
const { studioJobFromScript, narrationPlan, fitNarration, chooseTemplate, captionsFromNarration } = require('../utils/studio-content');
const { schemaProblem, extractJSON } = require('../utils/ai-service');

let dir, db, app, server, studioServer, uploads, studioRequests;
const made = [];

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'channel-test-'));
  const clip = path.join(dir, 'clip.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=180x320:d=1', '-pix_fmt', 'yuv420p', clip]);

  studioRequests = [];
  studioServer = http.createServer((req, res) => {
    studioRequests.push({ url: req.url, host: req.headers.host, origin: req.headers.origin });
    res.end(req.url === '/' ? '<header class="top">LumReels</header>' : 'from studio');
  });
  await new Promise(resolve => studioServer.listen(0, '127.0.0.1', resolve));

  const studio = {
    ready: true,
    error: null,
    port: studioServer.address().port,
    sceneEngine: async () => 'api',
    hasVoice: async () => true,
    listTemplates: async () => [],
    listVideos: async () => [{
      ref: 'edit/1', kind: 'edit', title: 'Clip của tôi', caption: 'Mô tả clip', mp4: '/x.mp4', durationS: 1, aspect: '9:16'
    }],
    download: async (route, output) => { fs.copyFileSync(clip, output); made.push(output); }
  };

  db = new Database();
  db.dbPath = path.join(dir, 'test.db');
  await db.initialize();
  const credentials = new CredentialManager();
  credentials.credentialsPath = path.join(dir, 'credentials.json');
  credentials.tokensPath = path.join(dir, 'tokens.json');

  uploads = [];
  const publishing = new PublishingSchedulingAgent(db, credentials);
  publishing.setupYouTubeAPI = async () => {};
  await publishing.initialize();
  publishing.youtube = {
    videos: {
      insert: async ({ requestBody, media }) => {
        for await (const chunk of media.body) void chunk;
        uploads.push(requestBody);
        return { data: { id: 'yt_1' } };
      }
    },
    thumbnails: { set: async () => ({}) }
  };

  const web = express();
  app = {
    db, credentials, studio, port: 0,
    agents: { publishing, production: new ProductionManagementAgent(db, credentials, studio), seoOptimizer: new SEOOptimizerAgent(db, credentials) },
    pipeline: { isRunning: false }
  };
  web.use(localOnly(() => app.port));
  web.use('/channel', express.json(), createChannelRouter(app));
  web.use(studioProxy(studio));
  server = web.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  app.port = server.address().port;
});

after(async () => {
  server.close();
  studioServer.close();
  await db.close();
  for (const file of made) {
    fs.rmSync(file, { force: true });
    const name = path.basename(file).replace('_final.mp4', '_thumbnail.jpg');
    fs.rmSync(path.join(__dirname, '..', 'data', 'assets', name), { force: true });
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

async function call(route, body) {
  const response = await fetch(`http://127.0.0.1:${app.port}/channel${route}`, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}

async function finishedTask() {
  for (let i = 0; i < 200; i++) {
    const { task } = (await call('/task')).data;
    if (task.status !== 'running') return task;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('the task did not finish');
}

// Raw request, because fetch does not let a test set Host
function raw(headers, { method = 'GET', url = '/channel/task' } = {}) {
  return new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port: app.port, method, path: url, headers }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject).end();
  });
}

test('a studio video is imported, scheduled, paused, resumed and uploaded once', async () => {
  assert.equal((await call('/import', { ref: 'edit/none' })).status, 202);
  assert.match((await finishedTask()).error, /not in the studio/);

  await call('/import', { ref: 'edit/1' });
  const task = await finishedTask();
  assert.equal(task.status, 'done', task.error);
  assert.equal((await call('/studio-videos')).data[0].inChannel, true);

  const [video] = (await call('/videos')).data;
  assert.equal(video.title, 'Clip của tôi');
  assert.equal(video.hasVideo, true);

  assert.equal((await call(`/videos/${video.id}/schedule`, { publishTime: 'soon' })).status, 400);
  assert.equal((await call(`/videos/${video.id}/schedule`, { privacy: 'everyone' })).status, 400);
  const scheduled = await call(`/videos/${video.id}/schedule`, { publishTime: '2099-01-01T00:00:00Z', privacy: 'unlisted' });
  assert.equal(scheduled.data.status, 'scheduled');
  assert.equal((await call(`/videos/${video.id}/schedule`, {})).status, 409);

  const { id } = scheduled.data;
  assert.equal((await call(`/queue/${id}/pause`, {})).data.status, 'paused');
  const resumed = (await call(`/queue/${id}/resume`, { publishTime: '2098-01-01T00:00:00Z' })).data;
  assert.deepEqual([resumed.status, resumed.publishTime], ['scheduled', '2098-01-01T00:00:00.000Z']);

  await call(`/queue/${id}/publish`, {});
  const published = await finishedTask();
  assert.equal(published.status, 'done', published.error);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].snippet.title, 'Clip của tôi');
  assert.equal(uploads[0].status.privacyStatus, 'unlisted');

  assert.equal((await call('/queue')).data[0].status, 'published');
  assert.equal((await call(`/queue/${id}/cancel`, {})).status, 409);
});

test('making a video without an AI is refused with a clear message', async () => {
  delete process.env.OPENAI_API_KEY;
  const answer = await call('/generate', { topic: 'Ngủ ngon' });
  assert.equal(answer.status, 409);
  assert.match(answer.data.error, /No AI is set up/);
});

test('settings are checked and saved, and daily making is off until turned on', async () => {
  assert.equal((await call('/state')).data.settings.autoGenerate, false);
  assert.equal((await call('/settings', { videoFormat: 'square' })).status, 400);
  assert.equal((await call('/settings', { constructor: 'x' })).status, 400);
  await call('/settings', { channelNiche: 'Sức khoẻ', autoGenerate: 'true' });
  const { settings } = (await call('/state')).data;
  assert.deepEqual([settings.channelNiche, settings.autoGenerate], ['Sức khoẻ', true]);
});

test('the YouTube secret is never sent to the page', async () => {
  const { data } = await call('/youtube/connect', { clientId: 'my-id', clientSecret: 'my-secret' });
  const url = new URL(data.url);
  assert.equal(url.hostname, 'accounts.google.com');
  assert.equal(url.searchParams.get('redirect_uri'), `http://localhost:${app.port}/oauth2callback`);
  assert.doesNotMatch(JSON.stringify([data, (await call('/state')).data]), /my-secret/);
});

test('other websites cannot reach the app or LumReels', async () => {
  const host = `localhost:${app.port}`;
  assert.equal((await raw({ host })).status, 200);
  assert.equal((await raw({ host: 'evil.example' })).status, 421);
  assert.equal((await raw({ host, origin: 'https://evil.example' }, { method: 'POST', url: '/api/jobs' })).status, 403);
  assert.equal((await raw({ host, 'sec-fetch-site': 'cross-site' }, { method: 'POST', url: '/api/jobs' })).status, 403);
  assert.deepEqual(studioRequests, []);
});

test('LumReels is served at /studio with a way back, and its other files pass through', async () => {
  const host = `localhost:${app.port}`;
  assert.match((await raw({ host }, { url: '/studio' })).body, /<header class="top"><a href="\/"/);
  assert.equal((await raw({ host, origin: `http://${host}` }, { url: '/app.js?v=1' })).body, 'from studio');
  const { port } = studioServer.address();
  assert.deepEqual(studioRequests.at(-1), { url: '/app.js?v=1', host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` });
});

test('a script becomes a LumReels order with every spoken line', () => {
  const script = {
    title: 'Ngủ ngon', language: 'vi', format: 'short', durationSeconds: 40,
    hook: { text: 'Mở đầu.' }, introduction: { greeting: 'Chào.' },
    mainContent: { sections: [{ title: 'Ánh sáng', content: 'Tắt đèn sớm.', visuals: ['Đèn'] }] },
    conclusion: { recap: ['Tóm lại.'], finalThought: 'Hết.' }, callToAction: { subscribe: 'Đăng ký.' }
  };
  const job = studioJobFromScript(script, { templateId: '001', channelName: 'Kênh A' });
  assert.equal(job.aspect, '9:16');
  for (const line of ['Mở đầu.', 'Tắt đèn sớm.', 'Tóm lại.', 'Đăng ký.']) assert.ok(job.content.includes(line), line);

  const plan = narrationPlan(script);
  assert.ok(job.durationS >= plan.seconds);
  assert.deepEqual(plan.lines.map(line => line.text).slice(0, 3), ['Mở đầu.', 'Chào.', 'Tắt đèn sớm.']);
  assert.deepEqual(fitNarration(plan, 60), plan.lines);
  assert.ok(fitNarration(plan, plan.seconds * 0.95).at(-1).t < plan.lines.at(-1).t);
  assert.equal(fitNarration(plan, plan.seconds / 2), null);

  script.mainContent.sections[0].content = 'dài '.repeat(2000);
  assert.throws(() => studioJobFromScript(script), /more than the 4000/);
});

test('the style fits the topic and heavy styles are left out', () => {
  const style = (id, blurb, extra = {}) => ({
    id, blurb, hasGuidance: true, source: 'builtin', narration: true, category: 'faceless', difficulty: 2, ...extra
  });
  const templates = [style('a', 'đại dương xanh'), style('b', 'lịch sử cổ đại'), style('c', 'lịch sử chiến tranh thế giới', { difficulty: 5 })];
  assert.equal(chooseTemplate(templates, 'Lịch sử chiến tranh').id, 'b');
});

test('captions follow the narration', () => {
  const srt = captionsFromNarration([{ t: 0, text: 'Một' }, { t: 2.5, text: 'Hai' }], 5);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:02,500\nMột\n/);
  assert.match(srt, /2\n00:00:02,500 --> 00:00:05,000\nHai/);
});

test('answers from other AI providers are checked against the schema', () => {
  const schema = {
    type: 'object', required: ['tags'], properties: { tags: { type: 'array', items: { type: 'string' } } }
  };
  assert.deepEqual(extractJSON('Đây:\n```json\n{"tags":["a"]}\n```'), { tags: ['a'] });
  assert.equal(schemaProblem({ tags: ['a'] }, schema), null);
  assert.match(schemaProblem({ tags: [1] }, schema), /tags\[0\] is not a string/);
  assert.match(schemaProblem({}, schema), /tags is not a list/);
});
