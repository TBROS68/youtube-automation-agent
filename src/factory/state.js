// Every video status change goes through transition().
const TRANSITIONS = {
  draft: ['rendered', 'failed'],
  rendered: ['awaiting_approval', 'approved', 'failed'],
  awaiting_approval: ['approved', 'rejected'],
  approved: ['scheduled'],
  scheduled: ['posting'],
  posting: ['posted', 'failed', 'needs_review'],
  failed: ['draft', 'scheduled'],
  posted: [],
  needs_review: ['posted', 'scheduled'],
  rejected: []
};

function transition(video, to) {
  const allowed = TRANSITIONS[video.status];
  if (!allowed) throw new Error(`Unknown video status: ${video.status}`);
  if (!allowed.includes(to)) throw new Error(`Invalid transition ${video.status} -> ${to}`);
  video.status = to;
  return video;
}

module.exports = { TRANSITIONS, transition };
