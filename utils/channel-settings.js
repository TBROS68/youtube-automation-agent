const { isConfigured } = require('./env');
const { VIDEO_FORMATS } = require('./video-formats');
const { LANGUAGES } = require('./language');

const oneOf = values => value => values.includes(value);
const text = limit => value => value.length <= limit;

// Settings the dashboard can change: how each is stored, checked, and what applies until it is set
const DEFINITIONS = {
  channelName: { key: 'channel_name', accepts: text(100), fallback: () => fromEnv('CHANNEL_NAME') },
  channelNiche: { key: 'channel_niche', accepts: text(500), fallback: () => '' },
  channelAudience: { key: 'channel_audience', accepts: text(300), fallback: () => fromEnv('TARGET_AUDIENCE') },
  contentLanguage: { key: 'content_language', accepts: oneOf(['', ...Object.keys(LANGUAGES)]), fallback: () => '' },
  videoFormat: { key: 'video_format', accepts: oneOf(['', ...Object.keys(VIDEO_FORMATS)]), fallback: () => '' },
  studioTemplate: { key: 'studio_template', accepts: text(100), fallback: () => '' },
  defaultPrivacy: { key: 'default_privacy', accepts: oneOf(['', 'private', 'unlisted', 'public']), fallback: () => '' },
  autoGenerate: { key: 'auto_generate', accepts: oneOf(['true', 'false']), fallback: () => 'false' }
};

function fromEnv(name) {
  const value = process.env[name];
  return isConfigured(value) ? value : '';
}

async function getChannelSettings(db) {
  const stored = await db.getAllSettings();
  const settings = {};
  for (const [name, { key, fallback }] of Object.entries(DEFINITIONS)) {
    settings[name] = stored[key] || fallback();
  }
  settings.autoGenerate = settings.autoGenerate === 'true';
  return settings;
}

async function saveChannelSettings(db, changes) {
  const accepted = [];
  for (const [name, value] of Object.entries(changes || {})) {
    const definition = Object.hasOwn(DEFINITIONS, name) ? DEFINITIONS[name] : null;
    const cleaned = String(value ?? '').trim();
    if (!definition || !definition.accepts(cleaned)) {
      throw Object.assign(new Error(`Invalid setting: ${name}`), { status: 400 });
    }
    accepted.push([definition.key, cleaned]);
  }
  for (const [key, value] of accepted) await db.setSetting(key, value);
  return getChannelSettings(db);
}

module.exports = { getChannelSettings, saveChannelSettings };
