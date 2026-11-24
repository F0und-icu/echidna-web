import multipart from '@fastify/multipart';
import Fastify, {type FastifyInstance} from 'fastify';
import {constants as bufferLimits} from 'node:buffer';
import {createReadStream, readdirSync} from 'node:fs';
import {extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Readable} from 'node:stream';
import {BadRequest, errorMessage} from '../errors.js';
import {deferred} from '../cli/process.js';
import {isVisionMode} from '../settings/composer.js';
import {uploadLimit, withImage} from './image-upload.js';
import type {Workbench} from '../workbench.js';

const headers = {
  'Cache-Control':'no-store',
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

function localBrowser(app: FastifyInstance) {
  app.addHook('onRequest', async (request, reply) => {
    reply.headers(headers);
    const {host, origin} = request.headers;
    const port = request.raw.socket.localPort;
    if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
      return reply.code(403).send({error:'Use the local workspace address.'});
    }
    if ((origin !== undefined && origin !== 'http://' + host) || request.headers['sec-fetch-site'] === 'cross-site') {
      return reply.code(403).send({error:'Cross-site workspace access is unavailable.'});
    }
    if (request.method !== 'POST' && request.method !== 'PUT') return;
    const type = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (type === 'application/json') return;
    if (type !== 'multipart/form-data' || request.method !== 'POST' || request.routeOptions.url !== '/api/message') {
      return reply.code(415).send({error:'Expected application/json.'});
    }
    if (origin !== 'http://' + host) return reply.code(403).send({error:'Image uploads require a same-origin request.'});
  });
}

function staticFiles(app: FastifyInstance) {
  const root = fileURLToPath(new URL('../../../public/', import.meta.url));
  const types: Record<string,string> = {'.css':'text/css', '.html':'text/html', '.svg':'image/svg+xml', '.js':'text/javascript'};
  const assets = ['index.html', 'style.css', 'panels.css', 'conversation.css', 'billing.css', 'configuration.css', 'guidance.css', 'mark.svg',
    ...readdirSync(join(root, 'assets'), {recursive:true, encoding:'utf8'}).filter(name => name.endsWith('.js')).map(name => 'assets/' + name)];
  for (const file of assets) {
    app.get('/' + file, (request, reply) => reply.type(types[extname(file)]).send(createReadStream(join(root, file))));
  }
  for (const page of ['/', '/billing', '/configuration', '/guidance']) {
    app.get(page, (request, reply) => reply.type('text/html').send(createReadStream(join(root, 'index.html'))));
  }
}

function payload(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequest('Expected a JSON object.');
  return input as Record<string, unknown>;
}

function memoryScope(scope: unknown) {
  if (scope !== 'project' && scope !== 'agent') throw new BadRequest('Select project or agent memory.');
  return scope;
}

type QueryValue = string | string[] | undefined;
type Query = {Querystring:Record<string,QueryValue>};
// A repeated URL parameter uses its first value, as in the existing HTTP API.
const first = (value: QueryValue) => Array.isArray(value) ? value[0] : value;

export function application(workbench: Workbench) {
  const app = Fastify({logger:false, bodyLimit:bufferLimits.MAX_STRING_LENGTH});
  localBrowser(app);
  app.register(multipart, {throwFileSizeLimit:false, limits:{fileSize:uploadLimit, fieldSize:uploadLimit}});
  app.setErrorHandler((error: Error & {statusCode?:number}, request, reply) => {
    reply.code(error.statusCode ?? 500).send({error:error.message});
  });
  staticFiles(app);
  const shutdown = new AbortController();
  app.get<Query>('/api/subscription', async request => {
    const provider = first(request.query.provider);
    if (!provider) throw new BadRequest('Choose a subscription provider.');
    return workbench.subscription(first(request.query.session), provider, shutdown.signal);
  });
  app.post('/api/subscription/login', async (request, reply) => {
    const {session,provider,revision,kind,create = false,presentation = 'link'} = payload(request.body);
    if (typeof provider !== 'string' || !provider || typeof revision !== 'string') throw new BadRequest('Expected the provider and settings revision.');
    if ((kind !== undefined && kind !== 'chatgpt_subscription' && kind !== 'codex_subscription')
        || typeof create !== 'boolean' || presentation !== 'link') throw new BadRequest('Expected a subscription sign-in link request.');
    const client = new AbortController(), link = deferred<string>();
    reply.raw.once('close', () => client.abort());
    const result = workbench.login(session,{provider,revision,kind,create},AbortSignal.any([client.signal,shutdown.signal]),link.resolve);
    // Native failures before a link exists remain ordinary HTTP errors.
    const authorizeUrl = await Promise.race([link.promise, result.then(() => { throw new Error('Missing subscription sign-in link.'); })]);
    async function* frames() {
      yield JSON.stringify({authorizeUrl}) + '\n';
      try { yield JSON.stringify({status:await result}) + '\n'; }
      catch (error) { yield JSON.stringify({error:errorMessage(error)}) + '\n'; }
    }
    return reply.type('application/x-ndjson').send(Readable.from(frames()));
  });
  app.get<Query>('/api/settings', async request => workbench.settings(request.query.session));
  app.post('/api/mcp/test', async request => {
    const {session, revision, server, changes} = payload(request.body);
    if (typeof revision !== 'string' || typeof server !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(server)) {
      throw new BadRequest('Expected an MCP server name and settings revision.');
    }
    return workbench.testMcp(session, revision, server, changes);
  });
  app.put('/api/settings', async request => {
    const {session, revision, changes} = payload(request.body);
    if (typeof revision !== 'string') throw new BadRequest('Expected the settings revision.');
    return workbench.settings(session, {revision, changes});
  });
  app.get<Query>('/api/composer', async request => workbench.composer(first(request.query.session)));
  app.put('/api/composer', async request => {
    const {session, revision, role, mode, provider, model, effort} = payload(request.body);
    if (typeof revision !== 'string') throw new BadRequest('Expected the settings revision.');
    if (role === 'vision') {
      if (!isVisionMode(mode) || (provider !== null && typeof provider !== 'string') ||
          (model !== undefined && typeof model !== 'string') || (effort != null && typeof effort !== 'string')) {
        throw new BadRequest('Expected an image route and a vision model selection.');
      }
      return workbench.composer(session, {role, revision, mode, provider, model, effort});
    }
    if ((role !== undefined && role !== 'text') || typeof provider !== 'string' || typeof model !== 'string' ||
        (effort !== null && typeof effort !== 'string')) throw new BadRequest('Expected a model selection and its settings revision.');
    return workbench.composer(session, {revision,provider,model,effort});
  });
  app.get<Query>('/api/guidance', async request => workbench.guidanceCatalog(request.query.session));
  app.get<Query & {Params:{id:string}}>('/api/guidance/:id', async request =>
    workbench.guidanceDocument(request.query.session, request.params.id));
  app.put<{Params:{id:string}}>('/api/guidance/:id', async request => {
    const {session, text, revision} = payload(request.body);
    if (typeof text !== 'string' || typeof revision !== 'string') throw new BadRequest('Expected Markdown text and its revision.');
    return workbench.guidanceDocument(session, request.params.id, {text, revision});
  });
  app.get('/api/state', async () => workbench.state());
  app.get<Query>('/api/usage/tasks', async request => workbench.taskUsage(first(request.query.session)));
  app.get<Query>('/api/usage/daily', async request => {
    const days = first(request.query.days) ?? '7', zone = first(request.query.time_zone) ?? 'UTC';
    if (days !== '7' && days !== '30') throw new BadRequest('Choose a range of 7 or 30 days.');
    try { new Intl.DateTimeFormat('en', {timeZone:zone}); }
    catch (error) {
      if (error instanceof RangeError) throw new BadRequest('Choose a valid time zone.');
      throw error;
    }
    return workbench.archive.dailyUsage(Number(days), zone);
  });
  app.get('/api/events', (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {...headers, 'Content-Type':'text/event-stream'});
    workbench.events.subscribe(reply.raw);
  });
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
    shutdown.abort();
    workbench.runtime.beginShutdown();
    workbench.events.close();
  });
  app.addHook('onResponse', async () => {
    // server.close() reaps sockets already idle at shutdown. A pending CLI reply
    // can leave its socket idle later, with an entire keep-alive interval left.
    if (closing) app.server.closeIdleConnections();
  });
  app.post('/api/session', async request => {
    const {id, reopen} = payload(request.body);
    if (id !== null && typeof id !== 'string') throw new BadRequest('Expected a session ID or null for a new session.');
    if (reopen !== undefined && typeof reopen !== 'boolean') throw new BadRequest('Expected a boolean reopen flag.');
    await workbench.switch(id, reopen);
    return {ok:true};
  });
  app.post('/api/message', async request => {
    if (request.isMultipart()) {
      await withImage(request, data => workbench.send(data.session, data.text, data.image));
    } else {
      const {session,text} = payload(request.body);
      if (typeof text !== 'string') throw new BadRequest('Expected a text message.');
      await workbench.send(session, text);
    }
    return {ok:true};
  });
  app.get<Query>('/api/request', async (request, reply) => {
    return workbench.archive.request(workbench.runtime.session, first(request.query.id) ?? '')
      ?? reply.code(404).send({error:'Request not found in the active session.'});
  });
  app.get<Query>('/api/command-output', async (request, reply) => {
    const child = first(request.query.child);
    if (child !== undefined && (!/^\d{1,2}$/.test(child) || Number(child) >= 32)) {
      throw new BadRequest('Expected a zero-based subcommand index from 0 to 31.');
    }
    return await workbench.output(first(request.query.session), first(request.query.call) ?? '', child === undefined ? null : Number(child))
      ?? reply.code(404).send({error:'No retained output record for this command.'});
  });
  app.get<Query>('/api/memory', async request => workbench.document(memoryScope(first(request.query.scope))));
  app.put('/api/memory', async request => {
    const {scope, session, text, revision} = payload(request.body);
    if (typeof text !== 'string' || typeof revision !== 'string') throw new BadRequest('Expected Markdown text and its document revision.');
    return workbench.document(memoryScope(scope), {session,text,revision});
  });
  return app;
}
