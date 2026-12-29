// Runs the publishing agent against a fake YouTube server on this machine.
// Nothing here contacts YouTube or needs credentials.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { google } = require('googleapis');
const { Database } = require('../database/db');
const { PublishingSchedulingAgent } = require('../agents/publishing-scheduling-agent');

// The fake server speaks plain HTTP on this machine. Every HTTPS request is refused,
// so a mistake in this file cannot reach the real YouTube.
https.request = https.get = () => {
  throw new Error('Tests must not contact outside services');
};
for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) {
  delete process.env[name];
}

const PAST = '2020-01-01T14:00:00.000Z';
const FUTURE = '2099-01-01T14:00:00.000Z';

let dir, server, uploads, respond, openDatabases, savedPrivacy;

beforeEach(async () => {
  savedPrivacy = process.env.DEFAULT_PRIVACY_STATUS;
  delete process.env.DEFAULT_PRIVACY_STATUS;
  
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publishing-test-'));
  openDatabases = [];
  uploads = [];
  respond = (res, count) => sendJson(res, 200, { id: `yt_${count}` });
  
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => {});
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      if (!req.url.startsWith('/upload/youtube/v3/videos')) {
        return sendJson(res, 200, {});
      }
      uploads.push(parseUpload(req.headers['content-type'], Buffer.concat(chunks)));
      respond(res, uploads.length);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  for (const db of openDatabases) await db.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
  if (savedPrivacy === undefined) delete process.env.DEFAULT_PRIVACY_STATUS;
  else process.env.DEFAULT_PRIVACY_STATUS = savedPrivacy;
});

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

// Splits a multipart/related upload into its JSON metadata and its file bytes
function parseUpload(contentType, body) {
  const boundary = `--${contentType.split('boundary=')[1]}`;
  const mediaStart = body.indexOf(boundary, boundary.length);
  const metadataPart = body.subarray(0, mediaStart).toString();
  const media = body.subarray(mediaStart);
  return {
    metadata: JSON.parse(metadataPart.slice(metadataPart.indexOf('\r\n\r\n') + 4)),
    file: media.subarray(media.indexOf('\r\n\r\n') + 4, media.lastIndexOf(`\r\n${boundary}--`))
  };
}

// The real API client, aimed at the fake server. Uploads only honour a rootUrl
// that is given with the call, not one given to google.youtube().
function fakeYouTube(rootUrl) {
  const client = google.youtube({ version: 'v3' });
  const insert = client.videos.insert.bind(client.videos);
  return {
    videos: { insert: (params, options) => insert(params, { ...options, rootUrl }) }
  };
}

// A new agent on the same database file is what a restart of the app does
async function startAgent() {
  const db = new Database();
  db.dbPath = path.join(dir, 'test.db');
  await db.initialize();
  openDatabases.push(db);
  
  const agent = new PublishingSchedulingAgent(db, null);
  agent.setupYouTubeAPI = async () => {
    agent.youtube = fakeYouTube(`http://127.0.0.1:${server.address().port}/`);
  };
  await agent.initialize();
  return agent;
}

function writeVideo(size = 300 * 1024) {
  const videoPath = path.join(dir, 'final.mp4');
  const bytes = crypto.randomBytes(size);
  fs.writeFileSync(videoPath, bytes);
  return { path: videoPath, bytes };
}

function production(video, overrides = {}) {
  return {
    id: 'prod_1',
    script: { title: 'Test video' },
    scheduledPublishTime: PAST,
    priority: 50,
    seo: {
      title: 'Test video',
      description: 'Description',
      tags: ['test'],
      metadata: { category: 22, language: 'en' }
    },
    assets: { thumbnail: null, finalVideo: video, captions: null },
    ...overrides
  };
}

function savedRow(agent) {
  return agent.db.getRow('SELECT * FROM publish_schedule');
}

test('sends the bytes of the video file and then marks it published', async () => {
  const agent = await startAgent();
  const video = writeVideo();
  await agent.scheduleContent(production({ path: video.path }));
  
  assert.equal(await agent.processPublishQueue(), 1);
  
  assert.equal(uploads.length, 1);
  assert.ok(uploads[0].file.equals(video.bytes), 'uploaded bytes differ from the file');
  const row = await savedRow(agent);
  assert.equal(row.status, 'published');
  assert.equal(row.youtube_id, 'yt_1');
});

test('uploads as private with no publishAt by default', async () => {
  const agent = await startAgent();
  await agent.scheduleContent(production({ path: writeVideo().path }));
  await agent.processPublishQueue();
  
  assert.equal(uploads[0].metadata.status.privacyStatus, 'private');
  assert.equal('publishAt' in uploads[0].metadata.status, false);
});

test('uses the configured privacy, and private for an unknown value', async () => {
  const agent = await startAgent();
  process.env.DEFAULT_PRIVACY_STATUS = 'unlisted';
  assert.equal(agent.getPrivacyStatus(), 'unlisted');
  process.env.DEFAULT_PRIVACY_STATUS = 'everyone';
  assert.equal(agent.getPrivacyStatus(), 'private');
});

test('a rejected upload is marked failed, not published', async () => {
  const agent = await startAgent();
  respond = res => sendJson(res, 403, { error: { code: 403, message: 'quotaExceeded' } });
  await agent.scheduleContent(production({ path: writeVideo().path }));
  
  assert.equal(await agent.processPublishQueue(), 0);
  
  const row = await savedRow(agent);
  assert.equal(row.status, 'failed');
  assert.match(row.error_message, /quotaExceeded/);
  assert.equal(row.youtube_id, null);
  assert.equal(row.published_at, null);
});

test('a response without a video ID is marked failed', async () => {
  const agent = await startAgent();
  respond = res => sendJson(res, 200, {});
  await agent.scheduleContent(production({ path: writeVideo().path }));
  await agent.processPublishQueue();
  
  const row = await savedRow(agent);
  assert.equal(row.status, 'failed');
  assert.match(row.error_message, /did not return a video ID/);
});

test('a manual publish that fails is not marked published', async () => {
  const agent = await startAgent();
  respond = res => sendJson(res, 500, { error: { code: 500, message: 'backendError' } });
  await agent.scheduleContent(production({ path: writeVideo().path }));
  
  await assert.rejects(agent.publishContent('prod_1'), /backendError/);
  assert.equal((await savedRow(agent)).status, 'scheduled');
});

test('missing, empty and placeholder videos are never sent', async () => {
  const emptyPath = path.join(dir, 'empty.mp4');
  const placeholderPath = path.join(dir, 'final.mp4.assembly.json');
  fs.writeFileSync(emptyPath, '');
  fs.writeFileSync(placeholderPath, '{"message":"placeholder"}');
  
  const agent = await startAgent();
  const videos = [
    undefined,
    { path: path.join(dir, 'missing.mp4') },
    { path: emptyPath },
    { path: placeholderPath },
    { path: writeVideo().path, simulated: true }
  ];
  for (const [i, video] of videos.entries()) {
    await agent.scheduleContent(production(video, { id: `prod_${i}` }));
  }
  
  assert.equal(await agent.processPublishQueue(), 0);
  assert.equal(uploads.length, 0);
  const rows = await agent.db.getAllRows('SELECT status FROM publish_schedule');
  assert.deepEqual(rows.map(row => row.status), videos.map(() => 'failed'));
});

test('a read error during the upload fails it instead of hanging', async () => {
  const agent = await startAgent();
  const getVideoStream = agent.getVideoStream;
  agent.getVideoStream = async video => {
    const stream = await getVideoStream.call(agent, video);
    stream.once('data', () => stream.destroy(new Error('disk error')));
    return stream;
  };
  await agent.scheduleContent(production({ path: writeVideo().path }));
  await agent.processPublishQueue();
  
  const row = await savedRow(agent);
  assert.equal(row.status, 'failed');
  assert.match(row.error_message, /disk error/);
  assert.equal(uploads.length, 0);
});

test('a queued video publishes after a restart', async () => {
  const video = writeVideo();
  const before = await startAgent();
  await before.scheduleContent(production({ path: video.path }));
  await before.db.close();
  openDatabases = [];
  
  const after = await startAgent();
  assert.equal(after.publishQueue.length, 1);
  assert.equal(await after.processPublishQueue(), 1);
  assert.ok(uploads[0].file.equals(video.bytes));
  assert.equal((await savedRow(after)).status, 'published');
  
  const again = await startAgent();
  assert.equal(again.publishQueue.length, 0);
});

test('paused videos and changed publish times survive a restart', async () => {
  const before = await startAgent();
  await before.scheduleContent(production({ path: writeVideo().path }));
  await before.pauseScheduledContent('prod_1');
  
  const paused = await startAgent();
  assert.equal(paused.publishQueue[0].status, 'paused');
  assert.equal(await paused.processPublishQueue(), 0);
  await paused.resumeScheduledContent('prod_1', FUTURE);
  
  const resumed = await startAgent();
  assert.equal(resumed.publishQueue[0].publishTime, FUTURE);
  assert.equal(await resumed.processPublishQueue(), 0);
  assert.equal(uploads.length, 0);
});

test('overlapping queue runs upload a video once', async () => {
  const agent = await startAgent();
  await agent.scheduleContent(production({ path: writeVideo().path }));
  await agent.scheduleContent(production({ path: writeVideo().path }, { id: 'prod_2' }));
  
  const counts = await Promise.all([agent.processPublishQueue(), agent.processPublishQueue()]);
  
  assert.equal(counts[0] + counts[1], 2);
  assert.equal(uploads.length, 2);
  const rows = await agent.db.getAllRows('SELECT status FROM publish_schedule');
  assert.deepEqual(rows.map(row => row.status), ['published', 'published']);
});

test('a queue run during the save of an upload leaves that video alone', async () => {
  const agent = await startAgent();
  await agent.scheduleContent(production({ path: writeVideo().path }));
  const update = agent.db.updateScheduleEntry.bind(agent.db);
  let saves = 0;
  let overlappingCount;
  agent.db.updateScheduleEntry = async entry => {
    if (++saves === 1) overlappingCount = await agent.processPublishQueue();
    await update(entry);
  };
  
  assert.equal(await agent.processPublishQueue(), 1);
  
  assert.equal(overlappingCount, 0);
  assert.equal(saves, 1);
  assert.equal(uploads.length, 1);
});

test('a failed database save after the upload does not upload again', async () => {
  const agent = await startAgent();
  await agent.scheduleContent(production({ path: writeVideo().path }));
  const update = agent.db.updateScheduleEntry;
  agent.db.updateScheduleEntry = async () => { throw new Error('database is locked'); };
  await agent.processPublishQueue();
  
  agent.db.updateScheduleEntry = update;
  await agent.processPublishQueue();
  
  assert.equal(uploads.length, 1);
  assert.equal((await savedRow(agent)).status, 'published');
});
