// Minimal Claude-on-Amazon-Bedrock client (Converse API). No dependencies.
// Auth: a Bedrock API key in AWS_BEARER_TOKEN_BEDROCK (sent as a Bearer token).
import { httpError } from './duffel.js';

export const bedrockReady = () => !!process.env.AWS_BEARER_TOKEN_BEDROCK;
const region = () => process.env.BEDROCK_REGION || process.env.AWS_REGION || 'eu-west-2';
export const modelId = () => process.env.BEDROCK_MODEL_ID || 'global.anthropic.claude-haiku-4-5-20251001-v1:0';

// Calls Claude and forces it to answer through one tool, so the reply is structured JSON.
export async function askWithTool({ system, user, tool, maxTokens = 1200, timeoutMs = 20000 }) {
  if (!bedrockReady()) throw httpError(503, 'The Halo assistant is not set up yet.');
  const url = `${process.env.BEDROCK_ENDPOINT || `https://bedrock-runtime.${region()}.amazonaws.com`}/model/${encodeURIComponent(modelId())}/converse`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${process.env.AWS_BEARER_TOKEN_BEDROCK}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        system: [{ text: system }],
        messages: [{ role: 'user', content: [{ text: user }] }],
        inferenceConfig: { maxTokens, temperature: 0.4 },
        toolConfig: {
          tools: [{ toolSpec: { name: tool.name, description: tool.description, inputSchema: { json: tool.schema } } }],
          toolChoice: { tool: { name: tool.name } },
        },
      }),
    });
  } catch (e) {
    throw httpError(504, e.name === 'AbortError' ? 'The assistant took too long. Try again.' : 'Could not reach the assistant.');
  } finally {
    clearTimeout(timer);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('Bedrock error', res.status, json.message || json.Message || JSON.stringify(json).slice(0, 300));
    if (res.status === 429) throw httpError(429, 'The assistant is busy. Try again in a moment.');
    throw httpError(502, 'The assistant is unavailable right now.');
  }
  const parts = (json.output && json.output.message && json.output.message.content) || [];
  const use = parts.find(p => p.toolUse && p.toolUse.name === tool.name);
  if (!use) throw httpError(502, 'The assistant gave an unexpected answer. Try rephrasing.');
  return use.toolUse.input;
}
