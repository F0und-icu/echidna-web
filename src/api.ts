export async function api<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const init: RequestInit = {method, cache:'no-store'};
  if (data instanceof FormData) init.body = data;
  else if (data !== undefined) {
    init.headers = {'Content-Type':'application/json'};
    init.body = JSON.stringify(data);
  }
  const response = await fetch(path, init);
  if (!response.ok) {
    const message = response.headers.get('Content-Type')?.includes('application/json')
      ? (await response.json()).error : await response.text();
    throw Object.assign(new Error(message || 'HTTP ' + response.status), {status: response.status});
  }
  return response.json() as Promise<T>;
}
