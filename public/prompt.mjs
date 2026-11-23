// Echidna combines operator inputs, Core Memory and runtime context in the
// same user message. Only surface text also observed as operator dialogue.
const candidateMarker = 'TASK_CONTEXT_CANDIDATES_V1\n';

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function userPrompt(text, operatorTexts) {
  if (operatorTexts.has(text)) return text;
  if (!text.startsWith(candidateMarker)) return;

  // The selector may send only a prefix of a long operator input.
  const input = parseJson(text.slice(candidateMarker.length))?.input;
  if (input?.source_origin !== 'operator_input' || input.source_authority !== 'operator_assertion' ||
      typeof input.text !== 'string' || !input.text) return;
  if (operatorTexts.has(input.text)) return input.text;
  if (input.inspected_bytes < input.total_bytes) {
    for (const original of operatorTexts) {
      if (original.startsWith(input.text)) return input.text;
    }
  }
}

export function promptMessages(rawBody, transcript = []) {
  const request = typeof rawBody === 'string' && parseJson(rawBody);
  if (!request) return [];
  const messages = [];
  if (typeof request.instructions === 'string' && request.instructions.trim()) {
    messages.push({role: 'system', text: request.instructions});
  }
  const operatorTexts = new Set(transcript.filter(m => m.role === 'user').map(m => m.text));
  const input = typeof request.input === 'string'
    ? [{role: 'user', content: request.input}] : request.input;
  if (!Array.isArray(input)) return messages;

  for (const item of input) {
    if (!item || (item.type !== undefined && item.type !== 'message')) continue;
    const role = item.role;
    if (!['system', 'developer', 'user', 'assistant'].includes(role)) continue;
    const type = role === 'assistant' ? 'output_text' : 'input_text';
    const parts = typeof item.content === 'string' ? [{type, text: item.content}] : item.content;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (part?.type !== type || typeof part.text !== 'string') continue;
      const text = role === 'user' ? userPrompt(part.text, operatorTexts) : part.text;
      if (text?.trim()) messages.push({role, text});
    }
  }
  return messages;
}
