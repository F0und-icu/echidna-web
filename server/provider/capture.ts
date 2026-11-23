import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {BlockList, isIP, type AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {stringify, type TomlTable, type TomlValue} from 'smol-toml';
import {Agent, ProxyAgent, request, type Dispatcher} from 'undici';
import {ResponseSummaries, type PublishSummary} from './response-summary.js';
import {configTable, parseConfig} from '../config.js';
import {displayHeaders, type Wire} from './observation.js';

const responseHeaders = ['content-type', 'content-length', 'content-encoding', 'retry-after'];
const profileError = 'Raw request capture requires a valid active model profile.';
const endpointError = 'Raw request capture requires an HTTP(S) model URL and valid timeouts.';

function bypassProxy(host: string, exclusions: string[]): boolean {
  const family = isIP(host);
  for (const entry of exclusions) {
    if (entry === '*') return true;
    if (!family) {
      const domain = entry.toLowerCase().replace(/^\./, '');
      if (domain && (host === domain || host.endsWith('.' + domain))) return true;
    } else {
      const [address, bits, extra] = entry.split('/');
      if (extra !== undefined || isIP(address) !== family) continue;
      const type = family === 4 ? 'ipv4' : 'ipv6';
      const block = new BlockList();
      if (bits === undefined) block.addAddress(address, type);
      else {
        const max = family === 4 ? 32 : 128;
        if (!/^\d+$/.test(bits) || Number(bits) > max) continue;
        block.addSubnet(address, Number(bits), type);
      }
      if (block.check(host, type)) return true;
    }
  }
  return false;
}

export function proxyFor(endpoint: URL, env: NodeJS.ProcessEnv): URL | undefined {
  if ('REQUEST_METHOD' in env) return;
  const value = (key: string) => env[key] ?? env[key.toLowerCase()] ?? '';
  const exclusions = value('NO_PROXY').split(',').map(entry => entry.trim());
  if (bypassProxy(endpoint.hostname.replace(/^\[|\]$/g, ''), [...exclusions, '127.0.0.1', 'localhost', '::1'])) return;
  for (const candidate of [value(endpoint.protocol === 'https:' ? 'HTTPS_PROXY' : 'HTTP_PROXY'), value('ALL_PROXY')]) {
    if (!candidate) continue;
    const proxy = URL.parse(candidate.includes('://') ? candidate : 'http://' + candidate);
    if (!proxy?.hostname) continue;
    if (proxy.protocol.startsWith('socks')) throw new Error('Raw request capture supports HTTP and HTTPS proxies.');
    if (proxy.protocol === 'http:' || proxy.protocol === 'https:') {
      proxy.pathname = '/';
      proxy.search = '';
      proxy.hash = '';
      return proxy;
    }
  }
}

interface Route {
  provider: string;
  roles: string[];
  settings: TomlTable;
  endpoint: URL;
  dispatcher: Dispatcher;
  readTimeout: number;
}

function timeout(value: TomlValue | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(endpointError);
  return value;
}

function routesFor(config: TomlTable, env: NodeJS.ProcessEnv) {
  const active = config.active_agent_profile;
  if (typeof active !== 'string') throw new Error(profileError);
  const profile = configTable(configTable(config.agent_profiles)[active]);
  const providers = configTable(config.providers);
  const rolesByProvider = new Map<string, string[]>();
  for (const role of profile.vision === undefined ? ['primary'] : ['primary', 'vision']) {
    const name = profile[role];
    if (typeof name !== 'string') throw new Error(profileError);
    rolesByProvider.set(name, [...(rolesByProvider.get(name) ?? []), role]);
  }
  const routes = new Map<string, Route>();
  const unavailable = new Set<string>();
  for (const [provider, roles] of rolesByProvider) {
    const settings = configTable(providers[provider]);
    if ('chatgpt_subscription' in settings || 'codex_subscription' in settings) {
      roles.forEach(role => unavailable.add(role));
      continue;
    }
    const base = typeof settings.base_url === 'string' ? URL.parse(settings.base_url) : null;
    if (!base || !['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
      throw new Error(endpointError);
    }
    base.pathname = base.pathname.replace(/\/+$/, '') + '/responses';
    const connect = {timeout: timeout(settings.connect_timeout_ms, 30000)};
    const readTimeout = timeout(settings.read_timeout_ms, 300000);
    const proxy = proxyFor(base, env);
    const token = proxy && (proxy.username || proxy.password)
      ? 'Basic ' + Buffer.from(decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)).toString('base64')
      : undefined;
    const dispatcher = proxy
      ? new ProxyAgent({uri:proxy.href, token, proxyTunnel:false, proxyTls:connect, requestTls:connect})
      : new Agent({connect});
    routes.set('/' + randomBytes(32).toString('base64url') + '/responses',
      {provider, roles, settings, endpoint:base, dispatcher, readTimeout});
  }
  return {routes, unavailable};
}

function rebasePaths(config: TomlTable, parent: string) {
  function rebase(settings: TomlTable, key: string) {
    const value = settings[key];
    if (typeof value === 'string' && value && !isAbsolute(value)) {
      // Keep ".." intact when a component of the configured path is a symlink.
      settings[key] = parent + '/' + value.replace(/^(?:\.\/)+/, '');
    }
  }
  rebase(config, 'agent_definition');
  if (config.prompts) {
    const prompts = configTable(config.prompts);
    rebase(prompts, 'personal_file');
    rebase(prompts, 'project_file');
  }
  if (config.mcp_servers) {
    for (const raw of Object.values(configTable(config.mcp_servers))) {
      const server = configTable(raw);
      if (typeof server.command !== 'string') continue;
      if (server.command.includes('/') || ['.', '..'].includes(server.command)) rebase(server, 'command');
      server.cwd ??= parent;
      rebase(server, 'cwd');
    }
  }
}

async function forward(req: IncomingMessage, res: ServerResponse, routes: Map<string, Route>,
                       observe: (wire: Wire) => void, publish?: PublishSummary) {
  const [path, query] = (req.url ?? '').split('?');
  const route = routes.get(path);
  if (!route) { res.writeHead(404).end(); return; }
  if (req.method !== 'POST') { res.writeHead(405, {Allow:'POST'}).end(); return; }
  if (query !== undefined || 'origin' in req.headers || 'sec-fetch-mode' in req.headers) {
    res.writeHead(403).end();
    return;
  }
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  let raw: string;
  try { raw = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(body); }
  catch { res.writeHead(400).end('Expected UTF-8 Responses JSON.'); return; }
  const visible = displayHeaders(req.headers);
  observe({provider:route.provider, roles:route.roles, method:'POST', path:route.endpoint.pathname, headers:visible, body:raw});
  const headers = {...visible};
  if (req.headers.authorization !== undefined) headers.authorization = req.headers.authorization;
  const upstream = await request(route.endpoint, {method:'POST', dispatcher:route.dispatcher,
    body, headers, headersTimeout:route.readTimeout, bodyTimeout:route.readTimeout,
    maxRedirections:0, signal:controller.signal});
  res.statusCode = upstream.statusCode;
  for (const name of responseHeaders) {
    const value = upstream.headers[name];
    if (value !== undefined) res.setHeader(name, value);
  }
  res.flushHeaders();
  const mime = String(upstream.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (publish && upstream.statusCode === 200 && mime === 'text/event-stream'
      && String(upstream.headers['content-encoding'] ?? 'identity').toLowerCase() === 'identity') {
    const summaries = new ResponseSummaries(publish);
    await pipeline(upstream.body, async function* (source) {
      for await (const chunk of source) {
        summaries.feed(chunk);
        yield chunk;
      }
    }, res);
  } else {
    await pipeline(upstream.body, res);
  }
}

export class Capture {
  private constructor(readonly config: string, readonly unavailable: Set<string>, readonly close: () => Promise<void>) {}

  static async open(source: string, observe: (wire: Wire) => void, publish?: PublishSummary,
                    env: NodeJS.ProcessEnv = process.env): Promise<Capture> {
    const path = resolve(source);
    const config = parseConfig(await readFile(path));
    const {routes, unavailable} = routesFor(config, env);
    if (!routes.size) return new Capture(path, unavailable, async () => {});
    const server = createServer((req, res) => {
      // Preserve failed and partial upstream exchanges as transport errors for the CLI.
      void forward(req, res, routes, observe, publish).catch(() => res.destroy());
    });
    let directory: string | undefined;
    let closing: Promise<void> | undefined;
    const close = () => closing ??= (async () => {
      const stopped = server.listening ? once(server, 'close') : Promise.resolve();
      server.close();
      server.closeAllConnections();
      try {
        await Promise.all([stopped, ...[...routes.values()].map(route => route.dispatcher.destroy())]);
      } finally {
        if (directory) await rm(directory, {recursive:true, force:true});
      }
    })();
    try {
      rebasePaths(config, dirname(path));
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const port = (server.address() as AddressInfo).port;
      for (const [path, route] of routes) {
        route.settings.base_url = 'http://127.0.0.1:' + port + path.slice(0, -'/responses'.length);
      }
      directory = await mkdtemp(join(tmpdir(), 'echidna-web-capture-'));
      const routed = join(directory, 'routed.toml');
      await writeFile(routed, stringify(config), {mode:0o600});
      return new Capture(routed, unavailable, close);
    } catch (error) {
      await close();
      throw error;
    }
  }
}
