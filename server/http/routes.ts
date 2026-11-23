import multipart from '@fastify/multipart';
import Fastify, {type FastifyInstance} from 'fastify';
import {constants as bufferLimits} from 'node:buffer';
import {createReadStream, readdirSync} from 'node:fs';
import {extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {BadRequest} from '../errors.js';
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
  const assets = ['index.html', 'style.css', 'panels.css', 'conversation.css', 'billing.css', 'mark.svg',
    ...readdirSync(join(root, 'assets'), {recursive:true, encoding:'utf8'}).filter(name => name.endsWith('.js')).map(name => 'assets/' + name)];
  for (const file of assets) {
    app.get('/' + file, (request, reply) => reply.type(types[extname(file)]).send(createReadStream(join(root, file))));
  }
  for (const page of ['/', '/billing']) {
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
  app.get('/api/state', async () => workbench.state());
  app.get('/api/events', (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {...headers, 'Content-Type':'text/event-stream'});
    workbench.events.subscribe(reply.raw);
  });
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
    workbench.runtime.beginShutdown();
    workbench.events.close();
  });
  app.addHook('onResponse', async () => {
    // server.close() reaps sockets already idle at shutdown. A pending CLI reply
    // can leave its socket idle later, with an entire keep-alive interval left.
    if (closing) app.server.closeIdleConnections();
  });
  app.post('/api/session', async request => {
    const {id} = payload(request.body);
    if (id !== null && typeof id !== 'string') throw new BadRequest('Expected a session ID or null for a new session.');
    await workbench.switch(id);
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
