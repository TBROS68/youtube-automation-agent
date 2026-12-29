// The agent must not pick up an AI signed in on this computer
process.env.AI_PROVIDER = 'openai';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

const { ScriptWriterAgent } = require('../agents/script-writer-agent');
const { ProductionManagementAgent } = require('../agents/production-management-agent');
const { SEOOptimizerAgent } = require('../agents/seo-optimizer-agent');

// A local stand-in for the OpenAI API. The agent uses the real OpenAI SDK against it.
let server;
let requests;
let respond;

const topicOf = body => body.messages[1].content.match(/^Topic: (.*)$/m)[1];

function modelScript(topic) {
  return {
    title: `${topic} explained`,
    hook: `Here is a puzzle about ${topic}.`,
    introduction: {
      greeting: 'Hello.',
      topicIntro: `This video is about ${topic}.`,
      valueProposition: `You will be able to describe ${topic}.`
    },
    sections: [
      { title: `How ${topic} starts`, narration: `First part on ${topic}.\n\nSecond paragraph.`, visuals: ['Diagram'] },
      { title: `Where ${topic} goes wrong`, narration: `Mistakes with ${topic}.`, visuals: [] }
    ],
    conclusion: { recap: [`We covered ${topic}.`], finalThought: 'Try it yourself.' },
    callToAction: { subscribe: 'Subscribe.', like: 'Like.', comment: `What puzzles you about ${topic}?` }
  };
}

const completion = (content, extra = {}) => ({
  status: 200,
  body: { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content }, ...extra }] }
});

const strategyFor = (topic, contentType = 'Explainer') => ({
  topic,
  contentType,
  angle: `${topic}: What Nobody Is Telling You`,
  targetAudience: 'Curious beginners',
  keywords: topic.toLowerCase().split(' ')
});

function createAgent(credentials = { openai: { apiKey: 'test-key' } }) {
  const saved = [];
  const db = { saveScript: async script => saved.push(script), saveSEOData: async () => {} };
  return { agent: new ScriptWriterAgent(db, { credentials }), saved, db };
}

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      requests.push({ url: req.url, authorization: req.headers.authorization, body });
      const reply = respond(body);
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
});

after(() => server.close());

beforeEach(() => {
  requests = [];
  respond = body => completion(JSON.stringify(modelScript(topicOf(body))));
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_MODEL;
});

test('different topics produce distinct scripts through the model', async () => {
  const { agent, saved } = createAgent();

  const volcanoes = await agent.generateScript(strategyFor('Volcanoes'));
  const sourdough = await agent.generateScript(strategyFor('Sourdough Bread', 'Tutorial'));

  assert.deepStrictEqual(requests.map(r => topicOf(r.body)), ['Volcanoes', 'Sourdough Bread']);
  assert.notStrictEqual(requests[0].body.messages[1].content, requests[1].body.messages[1].content);
  assert.strictEqual(requests[0].url, '/v1/chat/completions');
  assert.strictEqual(requests[0].authorization, 'Bearer test-key');

  assert.strictEqual(volcanoes.title, 'Volcanoes explained');
  assert.strictEqual(sourdough.title, 'Sourdough Bread explained');
  volcanoes.mainContent.sections.forEach((section, i) => {
    assert.notStrictEqual(section.content, sourdough.mainContent.sections[i].content);
  });
  assert.ok(!volcanoes.fullScript.includes('Sourdough'));
  assert.deepStrictEqual(saved, [volcanoes, sourdough]);
});

test('the script adds no wording of its own around the model output', async () => {
  const { agent } = createAgent();
  const script = await agent.generateScript(strategyFor('Volcanoes'));

  assert.ok(!/\d+%|1 in 10|billions|months researching|hundreds of people/i.test(JSON.stringify(script)));
});

test('the model is told not to invent facts', async () => {
  const { agent } = createAgent();
  await agent.generateScript(strategyFor('Volcanoes'));

  const system = requests[0].body.messages[0];
  assert.strictEqual(system.role, 'system');
  assert.match(system.content, /Never invent facts/);
  assert.match(system.content, /statistics/);
});

test('a missing or placeholder key gives a clear error and calls nothing', async () => {
  for (const credentials of [{}, { openai: { apiKey: 'YOUR_OPENAI_API_KEY' } }, { gemini: { apiKey: 'g' } }]) {
    const { agent, saved } = createAgent(credentials);
    await assert.rejects(agent.generateScript(strategyFor('Volcanoes')), /No AI is set up.*OPENAI_API_KEY/);
    assert.strictEqual(saved.length, 0);
  }
  assert.strictEqual(requests.length, 0);
});

test('the key and model can come from the environment', async () => {
  process.env.OPENAI_API_KEY = 'env-key';
  process.env.OPENAI_MODEL = 'some-model';
  const { agent } = createAgent({});
  const script = await agent.generateScript(strategyFor('Volcanoes'));

  assert.strictEqual(requests[0].authorization, 'Bearer env-key');
  assert.strictEqual(requests[0].body.model, 'some-model');
  assert.strictEqual(script.metadata.model, 'some-model');
});

test('a retired model saved by an earlier setup is replaced', async () => {
  const { agent } = createAgent({ openai: { apiKey: 'test-key', model: 'gpt-4-turbo-preview' } });
  await agent.generateScript(strategyFor('Volcanoes'));

  assert.strictEqual(requests[0].body.model, 'gpt-6.2-sol');
});

test('failed and unusable responses are reported and not saved', async () => {
  const empty = { ...modelScript('Volcanoes'), sections: [] };
  const cases = [
    [{ status: 401, body: { error: { message: 'Incorrect API key provided: test-key' } } }, /rejected the API key/],
    [{ status: 404, body: { error: { message: 'no such model' } } }, /"gpt-6.2-sol" is not available/],
    [completion('not json'), /valid JSON/],
    [completion('{"title":', { finish_reason: 'length' }), /ran out of output tokens/],
    [completion(null, { message: { role: 'assistant', content: null, refusal: 'No.' } }), /declined the request: No\./],
    [completion(JSON.stringify(empty)), /no title or no content/]
  ];

  for (const [reply, expected] of cases) {
    respond = () => reply;
    const { agent, saved } = createAgent();
    await assert.rejects(agent.generateScript(strategyFor('Volcanoes')), expected);
    assert.strictEqual(saved.length, 0);
  }
});

test('the narration, caption and SEO steps can read the script', async () => {
  const { agent, db } = createAgent();
  const strategy = strategyFor('Volcanoes');
  const script = await agent.generateScript(strategy);

  const production = new ProductionManagementAgent(db, { credentials: {} });
  const narration = production.formatScriptForTTS(script);
  const captions = await production.createSRTCaptions({ script });
  const seo = await new SEOOptimizerAgent(db, { credentials: {} }).optimize(script, strategy);

  assert.match(narration, /First part on Volcanoes/);
  for (const output of [narration, captions, script.fullScript, seo.description, JSON.stringify(seo.chapters)]) {
    assert.ok(!/undefined|NaN|\[object/.test(output));
  }
  // Every caption block is an index, a time range and its text.
  for (const block of captions.trim().split('\n\n')) {
    assert.match(block, /^\d+\n\d\d:\d\d:\d\d,\d{3} --> /);
  }
});
