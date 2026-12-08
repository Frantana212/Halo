// Calls Claude for the "Just ask" box. No dependencies.
// Uses the Anthropic API when ANTHROPIC_API_KEY is set, otherwise Claude on
// Amazon Bedrock when AWS_BEARER_TOKEN_BEDROCK is set.
import { httpError } from './duffel.js';

export const provider = () =>
  process.env.ANTHROPIC_API_KEY ? 'anthropic' : process.env.AWS_BEARER_TOKEN_BEDROCK ? 'bedrock' : null;
export const claudeReady = () => !!provider();

// Calls Claude and forces it to answer through one tool, so the reply is structured JSON.
export async function askWithTool({ system, user, tool, maxTokens = 1200, timeoutMs = 25000 }) {
  const p = provider();
  if (!p) throw httpError(503, 'The Halo assistant is not set up yet.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = p === 'anthropic' ? await anthropic({ system, user, tool, maxTokens, signal: ctrl.signal })
                            : await bedrock({ system, user, tool, maxTokens, signal: ctrl.signal });
  } catch (e) {
    throw httpError(504, e.name === 'AbortError' ? 'The assistant took too long. Try again.' : 'Could not reach the assistant.');
  } finally {
    clearTimeout(timer);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (json.error && json.error.message) || json.message || json.Message || '';
    console.error(`Claude (${p}) error`, res.status, String(msg).slice(0, 300));
    if (res.status === 429 || res.status === 529) throw httpError(429, 'The assistant is busy. Try again in a moment.');
    throw httpError(502, 'The assistant is unavailable right now.');
  }
  let input;
  if (p === 'anthropic') {
    const block = (json.content || []).find(c => c.type === 'tool_use' && c.name === tool.name);
    input = block && block.input;
  } else {
    const parts = (json.output && json.output.message && json.output.message.content) || [];
    const use = parts.find(c => c.toolUse && c.toolUse.name === tool.name);
    input = use && use.toolUse.input;
  }
  if (!input) throw httpError(502, 'The assistant gave an unexpected answer. Try rephrasing.');
  return input;
}

function anthropic({ system, user, tool, maxTokens, signal }) {
  return fetch((process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com') + '/v1/messages', {
    method: 'POST',
    signal,
    headers: {
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
      tools: [{ name: tool.name, description: tool.description, input_schema: tool.schema }],
      tool_choice: { type: 'tool', name: tool.name },
    }),
  });
}

function bedrock({ system, user, tool, maxTokens, signal }) {
  const region = process.env.BEDROCK_REGION || process.env.AWS_REGION || 'eu-west-2';
  const model = process.env.BEDROCK_MODEL_ID || 'eu.anthropic.claude-haiku-4-5-20251001-v1:0';
  const base = process.env.BEDROCK_ENDPOINT || `https://bedrock-runtime.${region}.amazonaws.com`;
  return fetch(`${base}/model/${encodeURIComponent(model)}/converse`, {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${process.env.AWS_BEARER_TOKEN_BEDROCK}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      system: [{ text: system }],
      messages: [{ role: 'user', content: [{ text: user }] }],
      inferenceConfig: { maxTokens },
      toolConfig: {
        tools: [{ toolSpec: { name: tool.name, description: tool.description, inputSchema: { json: tool.schema } } }],
        toolChoice: { tool: { name: tool.name } },
      },
    }),
  });
}
