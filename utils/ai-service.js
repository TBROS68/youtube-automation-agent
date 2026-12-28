const OpenAI = require('openai');
const { Logger } = require('./logger');

const DEFAULT_MODEL = 'gpt-6.2-sol';

// Offered by the setup wizard. The first entry is the default.
const MODEL_CHOICES = [DEFAULT_MODEL, 'gpt-6.3-astra', 'gpt-6-luna'];

// Earlier versions of the setup wizard saved these names. OpenAI has shut them down.
const RETIRED_MODELS = [
  'gpt-4-turbo-preview',
  'gpt-4',
  'gpt-3.5-turbo',
  'gpt-3.5-turbo-16k'
];

// Values shipped in .env.example, config/credentials.example.json and the README.
const PLACEHOLDER_KEYS = [
  'YOUR_OPENAI_API_KEY',
  'your-openai-api-key-here',
  'your-key-here'
];

// Includes the model's reasoning tokens as well as the text it returns.
const MAX_COMPLETION_TOKENS = 16000;

/**
 * Text generation through OpenAI. Settings are read on each call, so a key
 * added after the agents are created is picked up.
 */
class AIService {
  constructor(credentialManager) {
    this.credentialManager = credentialManager;
    this.logger = new Logger('AIService');
  }

  getApiKey() {
    const candidates = [
      this.credentialManager?.credentials?.openai?.apiKey,
      process.env.OPENAI_API_KEY
    ];

    return candidates
      .map(key => (key || '').trim())
      .find(key => key && !PLACEHOLDER_KEYS.includes(key));
  }

  isConfigured() {
    return Boolean(this.getApiKey());
  }

  getModel() {
    const configured = process.env.OPENAI_MODEL
      || this.credentialManager?.credentials?.openai?.model
      || DEFAULT_MODEL;

    if (RETIRED_MODELS.includes(configured)) {
      this.logger.warn(`OpenAI has retired ${configured}; using ${DEFAULT_MODEL} instead`);
      return DEFAULT_MODEL;
    }

    return configured;
  }

  /**
   * Ask the model for an object that matches a JSON schema.
   * Returns { data, model }.
   */
  async generateJSON({ system, user, schemaName, schema }) {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error(
        'No OpenAI API key is set, so the script cannot be written. ' +
        'Run "npm run credentials:setup" and choose OpenAI, or set the OPENAI_API_KEY environment variable. ' +
        'A Gemini key is not used for scripts yet.'
      );
    }

    const model = this.getModel();
    const client = new OpenAI({ apiKey });

    let completion;
    try {
      completion = await client.chat.completions.create({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: schemaName, strict: true, schema }
        },
        max_completion_tokens: MAX_COMPLETION_TOKENS
      });
    } catch (error) {
      throw this.describeRequestError(error, model);
    }

    const choice = completion.choices?.[0];

    if (choice?.message?.refusal) {
      throw new Error(`The AI model declined the request: ${choice.message.refusal}`);
    }
    if (choice?.finish_reason === 'length') {
      throw new Error('The AI model ran out of output tokens before it finished');
    }
    if (choice?.finish_reason === 'content_filter') {
      throw new Error('OpenAI\'s content filter stopped the response');
    }

    try {
      return { data: JSON.parse(choice.message.content), model };
    } catch (error) {
      throw new Error('The AI model did not return valid JSON');
    }
  }

  describeRequestError(error, model) {
    if (error.status === 401) {
      return new Error('OpenAI rejected the API key. Check it, or run "npm run credentials:setup" to replace it.');
    }
    if (error.status === 404) {
      return new Error(`OpenAI model "${model}" is not available to this API key. Set OPENAI_MODEL to another model.`);
    }
    return new Error(`The OpenAI request failed: ${error.message}`);
  }
}

module.exports = { AIService, DEFAULT_MODEL, MODEL_CHOICES };
