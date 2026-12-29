const { TRANSITIONS } = require('./state');

const fail = (message, status) => Object.assign(new Error(message), { status });

// Status change + counter update happen in one transaction, and the UPDATE only
// matches a video still awaiting approval, so parallel calls cannot double count.
async function decide(repo, videoId, to) {
  if (!TRANSITIONS.awaiting_approval.includes(to)) throw new Error('bad decision ' + to);
  return repo.db.transaction(async () => {
    const video = await repo.getVideo(videoId);
    if (!video) throw fail('video not found', 404);
    const r = await repo.db.run("UPDATE videos SET status = ? WHERE id = ? AND status = 'awaiting_approval'", [to, videoId]);
    if (r.changes !== 1) throw fail(`Invalid transition ${video.status} -> ${to}`, 409);
    if (to === 'approved') {
      await repo.db.run(
        'UPDATE accounts SET approvedCount = approvedCount + 1, autoPost = (approvedCount + 1 >= 3) WHERE id = ?',
        [video.accountId]);
    }
    return { video: await repo.getVideo(videoId), account: await repo.getAccount(video.accountId) };
  });
}

async function approve(repo, videoId) {
  return decide(repo, videoId, 'approved');
}

async function reject(repo, videoId) {
  const { video } = await decide(repo, videoId, 'rejected');
  return { video };
}

async function queue(repo) {
  const videos = await repo.listVideos({ status: 'awaiting_approval' });
  const accounts = new Map();
  const out = [];
  for (const v of videos) {
    if (!accounts.has(v.accountId)) accounts.set(v.accountId, await repo.getAccount(v.accountId));
    const a = accounts.get(v.accountId);
    out.push({ ...v, account: a && { id: a.id, handle: a.handle, platform: a.platform, approvedCount: a.approvedCount, autoPost: a.autoPost } });
  }
  return out;
}

module.exports = { approve, reject, queue };
