// Echidna combines operator inputs, Core Memory and runtime context in the
// same user message. Only surface text also observed as operator dialogue.
const candidateMarker = 'TASK_CONTEXT_CANDIDATES_V1\n';

const roles = ['system', 'developer', 'user', 'assistant'] as const;
type Role = typeof roles[number];

export interface PromptMessage {
  role: Role;
  text: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function userPrompt(text: string, operatorTexts: ReadonlySet<string>): string | undefined {
  if (operatorTexts.has(text)) return text;
  if (!text.startsWith(candidateMarker)) return;

  // The selector may send only a prefix of a long operator input.
  const candidates = parseJson(text.slice(candidateMarker.length));
  const input = isObject(candidates) ? candidates.input : undefined;
  if (!isObject(input) || input.source_origin !== 'operator_input' || input.source_authority !== 'operator_assertion' ||
      typeof input.text !== 'string' || !input.text) return;
  if (operatorTexts.has(input.text)) return input.text;
  if (typeof input.inspected_bytes === 'number' && typeof input.total_bytes === 'number' &&
      input.inspected_bytes < input.total_bytes) {
    for (const original of operatorTexts) {
      if (original.startsWith(input.text)) return input.text;
    }
  }
}

export function promptMessages(rawBody: unknown, transcript: readonly {role: string; text: string}[] = []): PromptMessage[] {
  const request = typeof rawBody === 'string' ? parseJson(rawBody) : null;
  if (!isObject(request)) return [];
  const messages: PromptMessage[] = [];
  if (typeof request.instructions === 'string' && request.instructions.trim()) {
    messages.push({role: 'system', text: request.instructions});
  }
  const operatorTexts = new Set(transcript.filter(m => m.role === 'user').map(m => m.text));
  const input = typeof request.input === 'string'
    ? [{role: 'user', content: request.input}] : request.input;
  if (!Array.isArray(input)) return messages;

  for (const item of input) {
    if (!isObject(item) || (item.type !== undefined && item.type !== 'message')) continue;
    const role = roles.find(r => r === item.role);
    if (!role) continue;
    const type = role === 'assistant' ? 'output_text' : 'input_text';
    const parts = typeof item.content === 'string' ? [{type, text: item.content}] : item.content;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (!isObject(part) || part.type !== type || typeof part.text !== 'string') continue;
      const text = role === 'user' ? userPrompt(part.text, operatorTexts) : part.text;
      if (text?.trim()) messages.push({role, text});
    }
  }
  return messages;
}
