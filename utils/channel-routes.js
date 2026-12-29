const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');
const { AIService } = require('./ai-service');
const { getChannelSettings, saveChannelSettings } = require('./channel-settings');
const { VIDEO_FORMATS } = require('./video-formats');
const { LANGUAGES, normalizeLanguage } = require('./language');

const PRIVACY = ['private', 'unlisted', 'public'];
const CONNECT_TIMEOUT_MS = 15 * 60 * 1000;
const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/yt-analytics.readonly'
];

const badRequest = message => Object.assign(new Error(message), { status: 400 });

const handler = action => async (req, res) => {
  try {
    const result = await action(req, res);
    if (!res.headersSent) res.json(result ?? { ok: true });
  } catch (error) {
    if (!res.headersSent) res.status(error.status || 500).json({ error: error.message });
  }
};

function optionalText(value, name, limit) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > limit) throw badRequest(`Invalid ${name}`);
  return value.trim() || undefined;
}

function optionalTime(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) throw badRequest('Invalid publish time');
  return time.toISOString();
}

function optionalChoice(value, choices, name) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!choices.includes(value)) throw badRequest(`Invalid ${name}`);
  return value;
}

function videoView(production, entry) {
  const { assets } = production;
  const finalVideo = assets.finalVideo;
  const hasVideo = Boolean(finalVideo && !finalVideo.simulated);
  return {
    id: production.id,
    title: assets.title || production.id,
    description: assets.seo?.description || '',
    tags: assets.seo?.tags || [],
    status: production.status,
    hasVideo,
    hasThumbnail: Boolean(hasVideo && assets.thumbnail?.path),
    seconds: finalVideo?.durationSeconds || null,
    madeWith: finalVideo?.generatedWith || null,
    problem: hasVideo ? null : assets.studioError || null,
    narrationProblem: assets.narrationError || null,
    createdAt: production.timeline.created,
    queue: entry ? { id: entry.id, status: entry.status } : null
  };
}

const queueView = entry => ({
  id: entry.id,
  productionId: entry.productionId,
  title: entry.title,
  publishTime: entry.publishTime,
  status: entry.status,
  privacy: entry.metadata.privacyStatus || null,
  youtubeUrl: entry.youtubeUrl,
  publishedAt: entry.publishedAt,
  error: entry.error
});

/** The dashboard's API, mounted at /channel. */
function createChannelRouter(app) {
  const { db, agents, credentials, studio, pipeline } = app;
  const router = express.Router();
  const ai = new AIService(credentials);
  // The one video being made, or the last one, so a reloaded page can show it again
  let task = null;

  const youtubeState = () => ({
    hasApp: credentials.hasYouTubeApp(),
    connected: credentials.isYouTubeConfigured()
  });

  function startTask(kind, title, work) {
    if (task?.status === 'running' || pipeline.isRunning) {
      throw Object.assign(new Error('Another video is being made. Wait for it to finish.'), { status: 409 });
    }
    const current = {
      id: crypto.randomUUID(), kind, title, status: 'running', step: null, detail: null,
      startedAt: new Date().toISOString()
    };
    task = current;
    work((step, detail) => Object.assign(current, { step, detail: detail || null }))
      .then(result => Object.assign(current, { status: 'done', result }))
      .catch(error => Object.assign(current, { status: 'error', error: error.message }))
      .finally(() => { current.finishedAt = new Date().toISOString(); });
    return current;
  }

  router.get('/state', handler(async () => {
    const settings = await getChannelSettings(db);
    const aiStatus = await ai.status().catch(error => ({ ready: false, label: null, error: error.message }));
    return {
      youtube: youtubeState(),
      ai: aiStatus,
      studio: {
        ready: studio.ready,
        error: studio.error,
        engine: studio.ready ? await studio.sceneEngine().catch(() => null) : null,
        voice: studio.ready
          ? await studio.hasVoice(normalizeLanguage(settings.contentLanguage)).catch(() => false)
          : false
      },
      settings,
      stats: await db.getStats(),
      task
    };
  }));

  router.get('/videos', handler(async () => {
    const [productions, schedule] = await Promise.all([db.getRecentProductions(50), db.getScheduleHistory(200)]);
    const entryOf = id => schedule.find(entry => entry.productionId === id && entry.status !== 'cancelled');
    return productions.map(production => videoView(production, entryOf(production.id)));
  }));

  router.get('/videos/:id/:file(video|thumbnail)', (req, res) => {
    db.getProduction(req.params.id).then(production => {
      const asset = req.params.file === 'video' ? production?.assets.finalVideo : production?.assets.thumbnail;
      if (!asset?.path || asset.simulated || !fs.existsSync(asset.path)) {
        return res.status(404).json({ error: 'File not found' });
      }
      res.sendFile(path.resolve(asset.path));
    }).catch(error => res.status(500).json({ error: error.message }));
  });

  router.post('/videos/:id/schedule', handler(async req => {
    const production = await db.getProduction(req.params.id);
    if (!production) throw Object.assign(new Error('Video not found'), { status: 404 });
    const { finalVideo } = production.assets;
    if (!finalVideo || finalVideo.simulated) throw badRequest('There is no finished video to publish');
    const existing = (await db.getScheduleHistory(1000))
      .find(entry => entry.productionId === production.id && entry.status !== 'cancelled');
    if (existing) throw Object.assign(new Error('That video is already in the publishing list'), { status: 409 });

    const settings = await getChannelSettings(db);
    const entry = await agents.publishing.scheduleContent({
      id: production.id,
      script: { title: production.assets.title },
      seo: production.assets.seo,
      assets: production.assets,
      priority: production.priority,
      scheduledPublishTime: optionalTime(req.body.publishTime) || new Date().toISOString()
    }, {
      privacyStatus: optionalChoice(req.body.privacy, PRIVACY, 'privacy') || settings.defaultPrivacy
    });
    return queueView(entry);
  }));

  router.get('/queue', handler(async () => (await db.getScheduleHistory(50)).map(queueView)));

  router.post('/queue/:id/:action(publish|pause|resume|cancel)', handler(async req => {
    const { id, action } = req.params;
    const { publishing } = agents;
    if (action === 'publish') {
      const entry = await publishing.findEntry(id);
      return startTask('publish', entry.title, async () => {
        const published = await publishing.publishContent(id);
        return { youtubeUrl: published.youtubeUrl };
      });
    }
    const status = { pause: 'paused', resume: 'scheduled', cancel: 'cancelled' }[action];
    return queueView(await publishing.changeEntry(id, {
      status, publishTime: optionalTime(req.body.publishTime)
    }));
  }));

  router.post('/generate', handler(async (req, res) => {
    const body = req.body || {};
    const options = {
      topic: optionalText(body.topic, 'topic', 300),
      format: optionalChoice(body.format, Object.keys(VIDEO_FORMATS), 'format'),
      language: optionalChoice(body.language, Object.keys(LANGUAGES), 'language'),
      templateId: optionalText(body.templateId, 'style', 100),
      schedule: body.schedule === true
    };
    if (!options.topic && !(await getChannelSettings(db)).channelNiche) {
      throw badRequest('Give a topic, or set the channel niche first');
    }
    if (!(await ai.status()).ready) {
      throw Object.assign(new Error('No AI is set up. Open the video studio and choose "Kiểm tra máy"'), { status: 409 });
    }
    res.status(202);
    return startTask('generate', options.topic, async onStep => {
      const { production, script, simulated, scheduled } = await pipeline.run(options, onStep);
      if (simulated) {
        throw new Error(production.assets.studioError || 'No real video was made');
      }
      return { productionId: production.id, title: script.title, scheduled: Boolean(scheduled) };
    });
  }));

  router.get('/task', handler(async () => ({ task })));

  router.get('/studio-videos', handler(async () => {
    const [videos, productions] = await Promise.all([studio.listVideos(), db.getRecentProductions(200)]);
    const taken = new Set(productions.map(production => production.assets.studioJob?.ref));
    return videos.map(({ ref, kind, title, poster, durationS, aspect }) => (
      { ref, kind, title, poster, durationS, aspect, inChannel: taken.has(ref) }
    ));
  }));
  router.get('/templates', handler(async () => (await studio.listTemplates())
    .filter(item => item.hasGuidance)
    .map(({ id, name, blurb, narration, difficulty }) => ({ id, name, blurb, narration, difficulty }))));

  router.post('/import', handler(async (req, res) => {
    const body = req.body || {};
    const ref = optionalText(body.ref, 'video', 100);
    if (!ref) throw badRequest('Choose a video');
    const settings = await getChannelSettings(db);
    const title = optionalText(body.title, 'title', 100);
    const description = optionalText(body.description, 'description', 4900);
    res.status(202);
    return startTask('import', title || ref, async () => {
      const production = await agents.production.importFromStudio(
        { ref, title, description, language: settings.contentLanguage }, agents.seoOptimizer
      );
      return { productionId: production.id, title: production.assets.title };
    });
  }));

  router.post('/settings', handler(req => saveChannelSettings(db, req.body)));

  router.post('/youtube/connect', handler(async req => {
    const clientId = optionalText(req.body.clientId, 'client ID', 300);
    const clientSecret = optionalText(req.body.clientSecret, 'client secret', 300);
    if (clientId || clientSecret) {
      if (!clientId || !clientSecret) throw badRequest('Enter both the client ID and the client secret');
      credentials.credentials.youtube = {
        client_id: clientId, client_secret: clientSecret, redirect_uris: [redirectUri(app)]
      };
      await credentials.saveCredentials();
    }
    if (!credentials.hasYouTubeApp()) throw badRequest('Enter the client ID and the client secret');

    const state = crypto.randomBytes(24).toString('hex');
    app.youtubeConnect = { state, expires: Date.now() + CONNECT_TIMEOUT_MS };
    return {
      url: oauthClient(app).generateAuthUrl({
        access_type: 'offline', prompt: 'consent', scope: YOUTUBE_SCOPES, state
      })
    };
  }));

  router.use((req, res) => res.status(404).json({ error: 'Not found' }));
  return router;
}

const redirectUri = app => `http://localhost:${app.port}/oauth2callback`;

function oauthClient(app) {
  const { client_id: id, client_secret: secret } = app.credentials.credentials.youtube;
  return new google.auth.OAuth2(id, secret, redirectUri(app));
}

/** Google sends the browser here after sign-in. */
function youtubeCallback(app) {
  return async (req, res) => {
    const pending = app.youtubeConnect;
    app.youtubeConnect = null;
    const answer = message => res.redirect(`/?youtube=${encodeURIComponent(message)}`);

    if (!pending || pending.expires < Date.now() || req.query.state !== pending.state) return answer('expired');
    if (typeof req.query.code !== 'string') return answer('denied');
    try {
      const { tokens } = await oauthClient(app).getToken(req.query.code);
      app.credentials.tokens.youtube = tokens;
      await app.credentials.saveTokens();
      await app.agents.publishing.setupYouTubeAPI();
      // Read again by the agents that fetched nothing while YouTube was not connected
      app.agents.strategy.analyzeTrends();
      await app.agents.analytics.setupAnalyticsAPI();
      answer('connected');
    } catch (error) {
      app.agents.publishing.logger.error('YouTube sign-in failed:', error);
      answer('failed');
    }
  };
}

module.exports = { createChannelRouter, youtubeCallback };
