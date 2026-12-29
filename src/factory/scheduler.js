const { transition } = require('./state');

const JITTER_MIN = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// Videos that take up one of the day's postsPerDay slots.
const COUNTED = ['scheduled', 'posting', 'posted'];

// Offset (ms) of a timezone from UTC at the given instant.
function tzOffset(date, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(date).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// Local calendar date (YYYY-MM-DD) of an instant in a timezone.
function localDate(date, timeZone) {
  return new Date(date.getTime() + tzOffset(date, timeZone)).toISOString().slice(0, 10);
}

// Instant of local midnight starting the given local date.
function localMidnight(ymd, timeZone) {
  const guess = Date.parse(ymd + 'T00:00:00Z');
  let t = guess - tzOffset(new Date(guess), timeZone);
  t = guess - tzOffset(new Date(t), timeZone);
  return t;
}

const nextDate = ymd => new Date(Date.parse(ymd + 'T00:00:00Z') + DAY_MS).toISOString().slice(0, 10);
const toMin = hhmm => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

// Candidate slots for one local day: postsPerDay slots spread evenly over the windows,
// each moved by a random jitter in [-7, +7] minutes but kept inside its window.
function slotsForDay(account, ymd, random = Math.random) {
  const midnight = localMidnight(ymd, account.timezone);
  const windows = account.postWindows
    .map(w => [toMin(w.slice(0, 5)), toMin(w.slice(6, 11))])
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0]);
  const total = windows.reduce((sum, [a, b]) => sum + (b - a), 0);
  const n = account.postsPerDay;
  const slots = [];
  for (let i = 0; i < n && total > 0; i++) {
    let pos = ((i + 0.5) * total) / n;
    let [a, b] = windows[windows.length - 1];
    for (const w of windows) {
      if (pos < w[1] - w[0]) { [a, b] = w; break; }
      pos -= w[1] - w[0];
    }
    const base = a + pos;
    const jitter = (random() * 2 - 1) * JITTER_MIN;
    const minute = Math.min(Math.max(base + jitter, a), b - 1 / 60);
    slots.push(new Date(midnight + Math.round(minute * 60) * 1000));
  }
  return slots.sort((x, y) => x - y);
}

// Give each approved video of each active account a slot. Returns the scheduled videos.
async function scheduleApproved(repo, { now = new Date(), random = Math.random } = {}) {
  const scheduled = [];
  for (const account of await repo.listAccounts()) {
    if (account.status !== 'active') continue;
    const videos = await repo.listVideos({ accountId: account.id });
    const pending = videos.filter(v => v.status === 'approved');
    if (!pending.length) continue;

    const used = new Map();
    const taken = new Set();
    for (const v of videos) {
      if (!COUNTED.includes(v.status) || !v.scheduledAt) continue;
      const at = new Date(v.scheduledAt);
      const day = localDate(at, account.timezone);
      used.set(day, (used.get(day) || 0) + 1);
      taken.add(at.getTime());
    }

    let day = localDate(now, account.timezone);
    for (let d = 0; pending.length && d < 60; d++, day = nextDate(day)) {
      for (const slot of slotsForDay(account, day, random)) {
        if (!pending.length) break;
        if (slot <= now || taken.has(slot.getTime())) continue;
        if ((used.get(day) || 0) >= account.postsPerDay) break;
        const video = pending.shift();
        transition(video, 'scheduled');
        video.scheduledAt = slot.toISOString();
        await repo.updateVideo(video.id, { status: video.status, scheduledAt: video.scheduledAt });
        used.set(day, (used.get(day) || 0) + 1);
        taken.add(slot.getTime());
        scheduled.push(video);
      }
    }
  }
  return scheduled;
}

module.exports = { scheduleApproved, slotsForDay, localDate, JITTER_MIN };
