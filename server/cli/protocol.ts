import type { TokenCounts } from '../../shared/workbench.js';

export function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a CLI record.');
  return value as Record<string, unknown>;
}

export function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error('Expected CLI text field ' + key + '.');
  return value;
}

export function numberField(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Expected CLI count ' + key + '.');
  return value;
}

export function tokenCounts(raw: unknown): TokenCounts {
  const row = object(raw);
  const counts: TokenCounts = {input_tokens:numberField(row, 'input_tokens'), output_tokens:numberField(row, 'output_tokens')};
  for (const key of ['cached_input_tokens', 'reasoning_output_tokens'] as const) {
    if (key in row) counts[key] = row[key] == null ? null : numberField(row, key);
  }
  return counts;
}

export function parseRecord(text: string): Record<string, unknown> {
  return object(JSON.parse(text));
}
