// The private launch fragment stays in this tab and is never part of a
// request URL, navigation history entry or a model request.
const inspectorKey='echidna.inspector';
export function acceptInspectorLink(){
  if(location.hash.startsWith('#inspector=')){
    sessionStorage.setItem(inspectorKey,location.hash.slice('#inspector='.length));
    history.replaceState(history.state,'',location.pathname+location.search);
  }
}

export async function request(path: string, method = 'GET', data?: unknown, signal?: AbortSignal): Promise<Response> {
  const init: RequestInit = {method, cache:'no-store', signal};
  if(path==='/api/capabilities'||path.startsWith('/api/capabilities?')){
    const key=sessionStorage.getItem(inspectorKey);
    if(key)init.headers={'X-Echidna-Inspector':key};
  }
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
  return response;
}

export async function api<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request(path, method, data);
  return response.json() as Promise<T>;
}
