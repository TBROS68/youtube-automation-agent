const { LANGUAGES, normalizeLanguage } = require('./language');

// "long" stays under the 4,000 characters of content the studio accepts for one video
const VIDEO_FORMATS = {
  short: { aspect: '9:16', seconds: 45 },
  medium: { aspect: '16:9', seconds: 120 },
  long: { aspect: '16:9', seconds: 200 }
};
const DEFAULT_FORMAT = 'medium';

function normalizeFormat(value) {
  return Object.hasOwn(VIDEO_FORMATS, value) ? value : DEFAULT_FORMAT;
}

// The word range a script should have to fill the format
function targetWords(format, language) {
  const words = VIDEO_FORMATS[normalizeFormat(format)].seconds
    * LANGUAGES[normalizeLanguage(language)].wordsPerSecond;
  const round = value => Math.round(value / 10) * 10;
  return { min: round(words * 0.85), max: round(words) };
}

module.exports = { VIDEO_FORMATS, DEFAULT_FORMAT, normalizeFormat, targetWords };
