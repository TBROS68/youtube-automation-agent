// v2 generation: videos come from saved ideas and the niche's hook templates, one platform variant per account.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { transition } = require('./state');
const { STARTERS } = require('./generate');
const { getNiche } = require('./niches');
const { listIdeas } = require('./ideas/store');
const { makeVariant, renderVariant } = require('./variants');
const { checkText } = require('./safety');

const VIDEO_DIR = path.join(__dirname, '..', '..', 'data', 'factory', 'videos');

function probeDuration(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Math.round(Number(String(out).trim()) * 100) / 100;
}

// Pick the hook template for the k-th video of an account: rotate, and prefer templates that won before (learn.js, step 9).
function pickHook(niche, account, k, prefer) {
  const hooks = niche.hookTemplates.length ? niche.hookTemplates : ['{topic}'];
  const idx = prefer ? prefer(hooks, k) : k % hooks.length;
  return { hookId: `${niche.id}:${idx}`, template: hooks[idx] };
}

async function generateBatch(repo, accountId, n, { render = renderVariant, preferHook } = {}) {
  const account = await repo.getAccount(accountId);
  if (!account) throw new Error(`Account not found: ${accountId}`);
  if (!account.nicheId) throw new Error(`account ${accountId} has no nicheId`);
  const niche = await getNiche(repo, account.nicheId);
  if (!niche) throw new Error('niche not found: ' + account.nicheId);
  const styles = account.styleIds.filter(s => STARTERS.includes(s));
  const nicheStyles = niche.styleIds.filter(s => STARTERS.includes(s));
  const pool = styles.length ? styles : nicheStyles.length ? nicheStyles : STARTERS;
  fs.mkdirSync(VIDEO_DIR, { recursive: true });

  // Learn from metrics when there are any: 80% best hook/style, 20% explore. Otherwise rotate.
  const plan = preferHook ? null : await require('./learn').planNextBatch(repo, account, n);
  const learn = require('./learn');
  const ideaStats = plan ? await learn.computeStats(repo, { nicheId: niche.id, realOnly: true }) : null;
  const demo = learn.allowFake(account);
  const fakeIdeaStats = ideaStats && !ideaStats.posts && demo ? await learn.computeStats(repo, { nicheId: niche.id }) : null;
  const ideaScore = new Map(ideaStats ? (fakeIdeaStats || ideaStats).ideas.map(s => [s.key, s.medianViews]) : []);
  const metricCount = await repo.db.get('SELECT COUNT(*) AS c FROM metrics' + (demo ? '' : ' WHERE fake = 0'));
  const learned = plan && metricCount.c > 0 ? plan.picks : null;
  const basedOnFakeData = Boolean(learned && (plan.fake || (fakeIdeaStats && fakeIdeaStats.fake && ideaScore.size)));

  // Ideas skipped before render by earlier versions are now dropped for every account in the niche.
  await repo.db.run(
    "UPDATE ideas SET status = 'dropped' WHERE nicheId = ? AND status <> 'dropped' AND id IN (SELECT ideaId FROM videos WHERE ideaId IS NOT NULL AND status = 'failed' AND error LIKE 'skipped before render:%')",
    [niche.id]);

  const made = [];
  let reason = null;
  for (let i = 0; i < n; i++) {
    const mine = await repo.listVideos({ accountId });
    const usedIdeas = new Set(mine.map(v => v.ideaId).filter(Boolean));
    const allIdeas = await listIdeas(repo, { nicheId: niche.id });
    const ideas = allIdeas.filter(x => x.status !== 'dropped');
    // Best scored idea this account has not used yet; when all are used, reuse by rotation.
    let fresh = ideas.filter(x => !usedIdeas.has(x.id));
    // Ideas that already did well (by their posted videos) go first when learning.
    if (learned && ideaScore.size) fresh = [...fresh].sort((a, b) => (ideaScore.get(b.id) ?? -1) - (ideaScore.get(a.id) ?? -1));
    const idea = fresh[0] || ideas[mine.length % Math.max(1, ideas.length)];
    if (!idea) {
      if (!allIdeas.length) throw new Error(`no ideas for niche ${niche.id}: collect ideas first`);
      reason = `no usable ideas for niche ${niche.id}: all ${allIdeas.length} ideas were dropped; collect more ideas`;
      console.warn('[batch] ' + accountId + ': ' + reason);
      break;
    }
    const k = mine.length;
    const hook = learned
      ? { hookId: learned[i].hookId, template: niche.hookTemplates[Number(learned[i].hookId.split(':').pop())] || '{topic}' }
      : pickHook(niche, account, k, preferHook);
    const v = makeVariant({ ...idea, hookTemplate: hook.template }, niche, account.platform, { lang: account.lang });
    const styleId = learned && pool.includes(learned[i].styleId) ? learned[i].styleId : pool[k % pool.length];
    let video = await repo.createVideo({ accountId, topic: idea.topic, script: v.script, styleId, caption: v.caption, hashtags: v.hashtags });
    // Store the hook template actually filled (it may differ from the one chosen).
    const ti = v.hookTemplate ? niche.hookTemplates.indexOf(v.hookTemplate) : -1;
    video = await repo.updateVideo(video.id, { ideaId: idea.id, hookId: ti >= 0 ? `${niche.id}:${ti}` : null, variant: account.platform, basedOnFakeData });
    const bad = checkText(v.script + '\n' + v.caption, niche);
    if (!bad.ok) {
      transition(video, 'failed');
      made.push(await repo.updateVideo(video.id, { status: video.status, error: 'blocked by safety filter: ' + bad.hits.join(', ') }));
      continue;
    }
    if (v.skip) {
      transition(video, 'failed');
      made.push(await repo.updateVideo(video.id, { status: video.status, error: 'skipped before render: ' + v.skip }));
      await repo.db.run("UPDATE ideas SET status = 'dropped' WHERE id = ?", [idea.id]);
      // Fill the same slot with another idea, if one remains.
      i--;
      continue;
    }
    let r;
    try {
      r = await render(styleId, { ...v, lang: account.lang, voice: niche.voice, styles: pool });
      // Store the style of the hook scene as rendered.
      if (r.styles && r.styles[0] !== styleId) video = await repo.updateVideo(video.id, { styleId: r.styles[0] });
      const mp4Path = path.join(VIDEO_DIR, video.id + '.mp4');
      fs.copyFileSync(r.mp4, mp4Path);
      transition(video, 'rendered');
      transition(video, account.autoPost ? 'approved' : 'awaiting_approval');
      video = await repo.updateVideo(video.id, { mp4Path, status: video.status, durationSec: probeDuration(mp4Path) });
    } catch (err) {
      transition(video, 'failed');
      video = await repo.updateVideo(video.id, { status: video.status, error: err.message });
    } finally {
      if (r && r.tempDir) fs.rmSync(r.tempDir, { recursive: true, force: true });
    }
    made.push(video);
  }
  const result = basedOnFakeData ? made.map(v => ({ ...v, basedOnFakeData: true })) : made;
  if (reason) result.reason = reason;
  return result;
}

module.exports = { generateBatch, probeDuration };
