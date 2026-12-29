const { transition } = require('./state');

const fail = (message, status) => Object.assign(new Error(message), { status });

async function decide(repo, videoId, to) {
  const video = await repo.getVideo(videoId);
  if (!video) throw fail('video not found', 404);
  try {
    transition(video, to);
  } catch (err) {
    throw fail(err.message, 409);
  }
  return repo.updateVideo(videoId, { status: video.status });
}

async function approve(repo, videoId) {
  const video = await decide(repo, videoId, 'approved');
  const account = await repo.getAccount(video.accountId);
  const updated = await repo.setApproval(account.id, account.approvedCount + 1);
  return { video, account: updated };
}

async function reject(repo, videoId) {
  return { video: await decide(repo, videoId, 'rejected') };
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
