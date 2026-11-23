export interface Wire {
  provider: string;
  roles: string[];
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

const visibleHeaders = new Set(['accept', 'content-type', 'content-length', 'user-agent', 'accept-encoding']);

export function displayHeaders(headers: Record<string, unknown>): Record<string, string> {
  const visible: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (visibleHeaders.has(name) && typeof value === 'string') visible[name] = value;
  }
  return visible;
}
