import Anthropic from '@anthropic-ai/sdk';

/**
 * Model routing: easy questions go to a small, cheap model and work with tools goes to a strong one.
 * Each list is "first choice, then fallback".
 */
export const MODELS = {
  router: ['claude-haiku-5-5', 'claude-sonnet-5-6'],
  faq: ['claude-haiku-5-5', 'claude-sonnet-5-6'],
  agent: ['claude-opus-5-6', 'claude-sonnet-5-6'],
};

// No retries on the same model: the fallback model is the retry.
const client = new Anthropic({ maxRetries: 0, timeout: 25_000 });

/** Rate limited, overloaded, timed out or retired. A bad request (400) or a bad key (401) would fail on every model. */
const canFallBack = (err) =>
  err instanceof Anthropic.APIConnectionError || err.status === 404 || err.status === 429 || err.status >= 500;

/** Asks the first model. If it is unavailable or declines to answer, asks the next one. */
export async function callModel(models, request) {
  let problem;
  for (const model of models) {
    try {
      // parse() is create(), plus typed output for requests that ask for a fixed format.
      const response = await client.messages.parse({ ...request, model });
      console.info(`🤖 ${model}: ${response.usage.input_tokens} tokens in, ${response.usage.output_tokens} out`);
      if (response.stop_reason !== 'refusal') return response;
      problem = new Error(`${model} declined to answer`);
    } catch (err) {
      if (!canFallBack(err)) throw err;
      problem = err;
    }
    console.warn(`⚠ ${model} failed, trying the next model:`, problem.message);
  }
  throw problem;
}

export const textOf = (response) =>
  response.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
