#!/usr/bin/env node
// MCP server (stdio) for the factory, so an agent can run the studio. Same shape as studio/mcp/server.mjs.
// stdout is the MCP protocol channel: logs go to stderr.
console.log = (...a) => console.error(...a);
const path = require('path');
const { pathToFileURL } = require('url');
const { openFactoryDb, createRepo } = require('../db');
const niches = require('../niches');
const approval = require('../approval');
const errors = require('../errors');
const learn = require('../learn');
const { generateBatch } = require('../batch');
const { listIdeas, saveIdeas } = require('../ideas/store');
const { transition } = require('../state');
const { loadSettings } = require('../settings');

const STUDIO_MODULES = path.join(__dirname, '..', '..', '..', 'studio', 'node_modules');
const load = p => import(pathToFileURL(path.join(STUDIO_MODULES, p)).href);

async function main() {
  require('../../../utils/env');
  loadSettings();
  const { McpServer } = await load('@modelcontextprotocol/sdk/dist/esm/server/mcp.js');
  const { StdioServerTransport } = await load('@modelcontextprotocol/sdk/dist/esm/server/stdio.js');
  const { z } = await load('zod/index.js');

  const repo = createRepo(await openFactoryDb());
  const server = new McpServer({ name: 'kenh-video-factory', version: '2.0.0' });
  const ok = data => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
  const tool = (name, description, inputSchema, fn) => server.registerTool(name, { description, inputSchema }, async args => {
    try {
      return ok(await fn(args || {}));
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: err.message }] };
    }
  });

  tool('list_accounts', 'List factory accounts, optionally for one client.', { clientId: z.string().optional() },
    ({ clientId }) => repo.listAccounts(clientId));

  tool('add_account', 'Add an account for a client. platform: tiktok | youtube | x | instagram. postWindows like ["07:00-09:00"]; with nicheId, leave empty to use the niche windows.',
    {
      clientId: z.string(), platform: z.enum(['tiktok', 'youtube', 'x', 'instagram']), handle: z.string(),
      postWindows: z.array(z.string()).optional(), nicheId: z.string().optional(), route: z.enum(['aliasmode', 'zernio']).optional(),
      aliasProfileId: z.string().optional(), zernioAccountId: z.string().optional(), lang: z.string().optional(),
      postsPerDay: z.number().int().optional(), timezone: z.string().optional(), styleIds: z.array(z.string()).optional()
    },
    args => repo.createAccount(args));

  tool('list_niches', 'List niche profiles.', {}, () => niches.listNiches(repo));

  tool('upsert_niche', 'Create or update a niche profile by id.',
    {
      id: z.string(), name: z.string().optional(), hookTemplates: z.array(z.string()).optional(), styleIds: z.array(z.string()).optional(),
      voice: z.string().optional(), lang: z.string().optional(), hashtags: z.array(z.string()).optional(),
      bannedClaims: z.array(z.string()).optional(), disclaimer: z.string().optional(), postWindows: z.array(z.string()).optional(),
      lengths: z.record(z.string(), z.array(z.number().int())).optional()
    },
    args => niches.upsertNiche(repo, args));

  tool('list_ideas', 'List topic ideas, optionally by niche, status or source.',
    { nicheId: z.string().optional(), status: z.enum(['new', 'used', 'dropped']).optional(), source: z.string().optional() },
    args => listIdeas(repo, args));

  tool('collect_ideas', 'Collect ideas for a niche from X trends (needs X_BEARER_TOKEN), TikTok Creative Center (needs profileId) or competitors (needs rea-video).',
    { nicheId: z.string(), source: z.enum(['x', 'tiktok', 'competitors']), profileId: z.string().optional() },
    async ({ nicheId, source, profileId }) => {
      const niche = await niches.getNiche(repo, nicheId);
      if (!niche) throw new Error('niche not found: ' + nicheId);
      let ideas;
      if (source === 'x') ideas = await require('../ideas/x-trends').xTrendIdeas(niche);
      else if (source === 'tiktok') ideas = await require('../ideas/tiktok-trends').tiktokTrendIdeas(niche, { profileId, repo });
      else {
        const comp = require('../ideas/competitors');
        ideas = await comp.competitorIdeas(niche, comp.loadCompetitors());
      }
      const saved = await saveIdeas(repo, ideas);
      return { found: ideas.length, saved: saved.length, ideas };
    });

  tool('generate_batch', 'Make n videos for an account from saved ideas and niche hooks (renders with lumreels).',
    { accountId: z.string(), n: z.number().int().min(1).max(10).default(1) },
    async ({ accountId, n }) => {
      const videos = await generateBatch(repo, accountId, n ?? 1);
      return videos.reason ? { videos, reason: videos.reason } : videos;
    });

  tool('list_pending', 'Videos waiting for manual approval.', {}, () => approval.queue(repo));

  tool('approve', 'Approve a video waiting for approval.', { videoId: z.string() }, ({ videoId }) => approval.approve(repo, videoId));
  tool('reject', 'Reject a video waiting for approval.', { videoId: z.string() }, ({ videoId }) => approval.reject(repo, videoId));

  tool('schedule_view', 'Videos scheduled to post, in time order.', {}, async () =>
    (await repo.listVideos({ status: 'scheduled' })).filter(v => v.scheduledAt).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt)));

  tool('list_errors', 'Videos needing review, failed videos, accounts needing login or missing post windows.', {}, () => errors.listErrors(repo));

  tool('retry', 'Retry a failed video: back to scheduled if it has an mp4 and a time, otherwise back to draft.', { videoId: z.string() },
    async ({ videoId }) => {
      const video = await repo.getVideo(videoId);
      if (!video) throw new Error('video not found');
      const to = video.mp4Path && video.scheduledAt ? 'scheduled' : 'draft';
      transition(video, to);
      const r = await repo.db.run("UPDATE videos SET status = ?, error = NULL WHERE id = ? AND status = 'failed'", [to, videoId]);
      if (r.changes !== 1) throw new Error('video is no longer failed');
      return repo.getVideo(videoId);
    });

  tool('metrics_report', 'Stored metric snapshots, optionally for one video.', { videoId: z.string().optional() }, ({ videoId }) =>
    videoId ? repo.db.all('SELECT * FROM metrics WHERE videoId = ? ORDER BY ageHours', [videoId])
      : repo.db.all('SELECT * FROM metrics ORDER BY takenAt, id'));

  tool('top_performers', 'Top hooks, styles and topics by median views for a niche and platform.',
    { nicheId: z.string().optional(), platform: z.string().optional() },
    args => learn.computeStats(repo, args));

  await server.connect(new StdioServerTransport());
  console.error('[factory mcp] ready (stdio)');
}

main().catch(err => {
  console.error('[factory mcp] ' + err.message);
  process.exit(1);
});
