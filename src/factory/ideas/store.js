const crypto = require('crypto');

function ideaFromRow(r) {
  return r || undefined;
}

// Save ideas, skipping ones whose sourceUrl is already stored for the niche. Returns the saved rows.
async function saveIdeas(repo, ideas) {
  const saved = [];
  for (const i of ideas) {
    if (i.sourceUrl) {
      const dup = await repo.db.get('SELECT id FROM ideas WHERE nicheId = ? AND sourceUrl = ?', [i.nicheId, i.sourceUrl]);
      if (dup) continue;
    }
    const id = 'idea_' + crypto.randomBytes(6).toString('hex');
    await repo.db.run(
      'INSERT INTO ideas (id, nicheId, source, sourceUrl, topic, hook, angle, score, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, i.nicheId, i.source, i.sourceUrl || null, i.topic, i.hook || '', i.angle || '', i.score || 0, i.status || 'new', new Date().toISOString()]);
    saved.push(await repo.db.get('SELECT * FROM ideas WHERE id = ?', [id]));
  }
  return saved;
}

async function listIdeas(repo, { nicheId, status, source } = {}) {
  const where = [];
  const params = [];
  for (const [k, v] of Object.entries({ nicheId, status, source })) if (v) { where.push(k + ' = ?'); params.push(v); }
  return repo.db.all('SELECT * FROM ideas' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY score DESC, createdAt, id', params);
}

module.exports = { saveIdeas, listIdeas, ideaFromRow };
