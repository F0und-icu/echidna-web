import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer, request} from 'node:http';
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {buffer} from 'node:stream/consumers';
import test from 'node:test';
import {gzipSync} from 'node:zlib';
import {parse} from 'smol-toml';
import {Capture, proxyFor} from '../dist/server/provider/capture.js';
import {ResponseSummaries} from '../dist/server/provider/response-summary.js';
import {Workbench} from '../dist/server/workbench.js';
import {Archive} from '../dist/server/storage/archive.js';

const readConfig = async path => parse(await readFile(path, 'utf8'), {integersAsBigInt:'asNeeded'});
const secret = 'FAKE-API-KEY';
const subscribe = 'codex_subscription = { account = "fixture", auth_store = "/unused" }';
async function config(t, base, {vision, provider = 'api_key = "' + secret + '"'} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'echidna-web-capture-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const source = join(dir, 'profile.toml');
  const text = [
    'active_agent_profile = "operator"', 'agent_definition = "../persona/agent.toml"',
    'exact = 9223372036854775807', '[prompts]', 'project_file = "fixture/prompt.md"',
    'personal_file = "/absolute.md"', '[mcp_servers.local]', 'command = "./relative/tool"',
    'args = ["./from-cwd"]', '[mcp_servers.search]', 'command = "node"', 'cwd = "relative"',
    '[agent_profiles.operator]', 'primary = "p"', ...(vision ? ['vision = "' + vision + '"'] : []),
    '[providers.p]', 'model = "text-v1"', 'base_url = "' + base + '"', provider,
    ...(vision === 'v' ? ['[providers.v]', 'model = "vision-v1"', 'base_url = "https://sub.invalid"', subscribe] : []),
  ].join('\n');
  await writeFile(source, text);
  return source;
}
async function listen(t, listener) {
  const server = createServer(listener);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const stopped = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await stopped;
  });
  return {server, base:'http://127.0.0.1:' + server.address().port};
}
async function routed(t, source, {env = {}, onSummary} = {}) {
  const wires = [];
  const capture = await Capture.open(source, wire => wires.push(wire), onSummary, env);
  t.after(capture.close);
  const url = (await readConfig(capture.config)).providers.p.base_url + '/responses';
  return {url, wires, capture};
}
function exchange(url, body = '{}', headers = {}, method = 'POST') {
  const req = request(url, {headers, method, agent:false});
  const response = once(req, 'response').then(([res]) => res);
  req.end(body);
  return {req, response};
}
async function response(url, body, headers, method) {
  const res = await exchange(url, body, headers, method).response;
  return {status:res.statusCode, headers:res.headers, bytes:await buffer(res)};
}

test('startup and capture report invalid config locations without exposing any TOML source text', async t => {
  const source = await config(t, 'https://example.invalid');
  const dir = dirname(source), archive = new Archive(join(dir, 'display.sqlite3'));
  t.after(() => archive.close());
  const malformed = Buffer.from('api_key = "' + secret + '" extra tokens here\n');
  for (const [bytes, expected] of [[malformed, /at line \d+, column \d+\.$/],
    [Buffer.concat([Buffer.from('api_key = "' + secret), Buffer.from([0xff])]), /configuration\.$/]]) {
    await writeFile(source, bytes);
    const safe = error => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.stack, /FAKE-API-KEY|api_key|extra tokens/);
      return true;
    };
    await assert.rejects(Capture.open(source, assert.fail, undefined, {}), safe);
    assert.throws(() => new Workbench(process.execPath, dir, source, archive), safe);
  }
  await writeFile(source, 'runtime = "' + secret + '"');
  assert.throws(() => new Workbench(process.execPath, dir, source, archive), {message:'Expected a runtime configuration table.'});
});

test('each physical Responses POST observes the original bytes and streams before the provider finishes', async t => {
  const received = [];
  const first = Buffer.from('data: first\n\n'), last = Buffer.from('data: second\n\n');
  const provider = await listen(t, async (req, res) => {
    received.push({path:req.url, headers:req.headers, bytes:await buffer(req), finish:() => res.end(last)});
    res.writeHead(200, {'content-type':'text/event-stream'});
    res.write(first);
  });
  const {url, wires} = await routed(t, await config(t, provider.base + '/api/v1/', {vision:'p'}));
  const body = Buffer.from('{ "input" : "蛇\\n' + 'x'.repeat(1024 * 1024) + '" }\n');
  for (let i = 0; i < 2; i++) {
    const res = await exchange(url, body, {'Content-type':'application/json', Authorization:'Bearer ' + secret,
      Cookie:'private=fixture', 'X-Unrelated':'ignored'}).response;
    assert.equal(res.statusCode, 200);
    const chunks = res[Symbol.asyncIterator]();
    assert.deepEqual((await chunks.next()).value, first);
    received[i].finish();
    assert.deepEqual(await buffer(chunks), last);
    assert.deepEqual(received[i].bytes, body);
    assert.equal(received[i].path, '/api/v1/responses');
    assert.equal(received[i].headers.authorization, 'Bearer ' + secret);
    assert.equal(received[i].headers.cookie, undefined);
    assert.equal(received[i].headers['x-unrelated'], undefined);
    assert.deepEqual(wires[i], {provider:'p', roles:['primary', 'vision'], method:'POST', path:'/api/v1/responses',
      headers:{'content-type':'application/json','content-length':String(body.length)}, body:body.toString()});
  }
  assert.equal(wires.length, 2);
});

test('temporary config preserves source, relative paths, large integers and provider subscriptions', async t => {
  const source = await config(t, 'https://example.invalid', {vision:'v'});
  const original = await readFile(source);
  const {capture} = await routed(t, source);
  assert.deepEqual([...capture.unavailable], ['vision']);
  assert.deepEqual([...capture.selections], [['primary',{model:'text-v1',effort:null}],['vision',{model:'vision-v1',effort:null}]]);
  const newer = await Capture.open({bytes:Buffer.from(original.toString().replace('text-v1','text-v2')), origin:dirname(source)},
    assert.fail, undefined, {});
  t.after(newer.close);
  assert.equal(newer.selections.get('primary').model,'text-v2');
  assert.equal(capture.selections.get('primary').model,'text-v1');
  const cfg = await readConfig(capture.config), originalCfg = await readConfig(source);
  assert.equal(cfg.exact, 9223372036854775807n);
  assert.deepEqual(cfg.providers.v, originalCfg.providers.v);
  const dir = dirname(source);
  assert.equal(cfg.agent_definition, dir + '/../persona/agent.toml');
  assert.deepEqual({...cfg.prompts}, {project_file:dir + '/fixture/prompt.md', personal_file:'/absolute.md'});
  assert.deepEqual({...cfg.mcp_servers.local}, {command:dir + '/relative/tool', cwd:dir, args:['./from-cwd']});
  assert.deepEqual({...cfg.mcp_servers.search}, {command:'node', cwd:dir + '/relative'});
  assert.equal((await stat(capture.config)).mode & 0o777, 0o600);
  assert.equal((await stat(dirname(capture.config))).mode & 0o777, 0o700);
  await capture.close();
  await assert.rejects(stat(dirname(capture.config)), {code:'ENOENT'});
  assert.deepEqual(await readFile(source), original);
  const only = await config(t, 'https://example.invalid', {provider:subscribe});
  const untouched = await Capture.open(only, assert.fail, undefined, {});
  t.after(untouched.close);
  assert.equal(untouched.config, only);
  assert.deepEqual([...untouched.unavailable], ['primary']);
});

test('rejects foreign origins, unknown routes and malformed UTF-8; forwards status without redirect or cookies', async t => {
  const statuses = [429, 307];
  const {base} = await listen(t, (_req, res) => res.writeHead(statuses.shift(),
    {Location:'http://elsewhere.invalid', 'Retry-After':'10','Set-Cookie':'private=fixture'}).end('response'));
  const {url, wires} = await routed(t, await config(t, base));
  assert.equal((await response(url, '{}', {Origin:'http://elsewhere'})).status, 403);
  assert.equal((await response(url, '{}', {'Sec-Fetch-Mode':'cors'})).status, 403);
  assert.equal((await response(url + '?upstream=elsewhere')).status, 403);
  assert.equal((await response(url + '/unknown')).status, 404);
  assert.equal((await response(url, '', {}, 'GET')).status, 405);
  assert.equal((await response(url, Buffer.from([0xff]))).status, 400);
  for (const expected of [429, 307]) {
    const result = await response(url);
    assert.equal(result.status, expected);
    assert.equal(result.bytes.toString(), 'response');
    assert.equal(result.headers.location, undefined);
    assert.equal(result.headers['set-cookie'], undefined);
    assert.equal(result.headers['retry-after'], '10');
  }
  assert.equal(wires.length, 2);
});

test('truncation stays a transport failure without a replay', async t => {
  let count = 0;
  const {base} = await listen(t, (_req, res) => {
    count++;
    res.writeHead(200, {'Content-Length':32});
    res.write('only a prefix', () => res.destroy());
  });
  const {url, wires} = await routed(t, await config(t, base));
  await assert.rejects(response(url));
  assert.equal(count, 1);
  assert.equal(wires.length, 1);
});

test('client disconnect and capture teardown each cancel an upstream awaiting headers', {timeout:8000}, async t => {
  for (const stop of ['client', 'capture']) {
    const started = Promise.withResolvers(), disconnected = Promise.withResolvers();
    const {base} = await listen(t, async (req, res) => {
      res.once('close', disconnected.resolve);
      await buffer(req);
      started.resolve();
    });
    const {url, wires, capture} = await routed(t, await config(t, base));
    const {req, response} = exchange(url);
    const closed = assert.rejects(response);
    await started.promise;
    if (stop === 'client') req.destroy();
    else await capture.close();
    await Promise.all([closed, disconnected.promise]);
    assert.equal(wires.length, 1);
  }
});

test('HTTP proxy receives its own auth separately; failed CONNECT never sends provider credentials', async t => {
  const attempts = [];
  const proxy = await listen(t, async (req, res) => {
    attempts.push([req.url, req.headers.authorization, req.headers['proxy-authorization'], (await buffer(req)).toString()]);
    res.writeHead(202).end('accepted');
  });
  const httpProxy = proxy.base.replace('://', '://user:pass@') + '/ignored';
  const {url, wires} = await routed(t, await config(t, 'http://upstream.invalid/v1'),
    {env:{HTTP_PROXY:httpProxy, ALL_PROXY:'http://127.0.0.1:1'}});
  for (const auth of ['Bearer native-test', undefined]) {
    assert.equal((await response(url, '{ }', auth ? {Authorization:auth} : {})).status, 202);
  }
  assert.deepEqual(attempts, ['Bearer native-test', undefined].map(auth =>
    ['http://upstream.invalid/v1/responses', auth, 'Basic dXNlcjpwYXNz', '{ }']));
  assert.doesNotMatch(JSON.stringify(wires), /native-test|dXNlcjpwYXNz/);
  const tunnels = [];
  proxy.server.on('connect', (req, socket) => {
    tunnels.push([req.url, req.headers.authorization]);
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
  });
  const https = await routed(t, await config(t, 'https://unreachable.invalid/api'), {env:{https_proxy:proxy.base}});
  await assert.rejects(response(https.url, '{}', {Authorization:'Bearer native-test'}));
  assert.deepEqual(tunnels, [['unreachable.invalid:443', undefined]]);
  assert.deepEqual(https.wires.map(item => item.body), ['{}']);
});

test('matches reqwest proxy schemes, priorities, domains and address exclusions', () => {
  const env = {http_proxy:'http://lower:8040', HTTP_PROXY:'upper:8050', all_proxy:'http://fallback:8060',
    NO_PROXY:' .Example.invalid, 192.0.2.0/24, 2001:db8::/32 '};
  for (const [url, expected] of [
    ['http://outside.invalid','upper'], ['https://outside.invalid','fallback'], ['http://example.invalid',undefined],
    ['http://sub.EXAMPLE.invalid',undefined], ['http://notexample.invalid','upper'], ['http://192.0.2.10',undefined],
    ['http://[2001:db8::1]',undefined], ['https://[2001:db7::1]','fallback'], ['http://127.0.0.1',undefined],
    ['http://[::1]',undefined], ['https://localhost',undefined],
  ]) assert.equal(proxyFor(new URL(url), env)?.hostname, expected);
  const dest = new URL('http://outside.invalid');
  assert.equal(proxyFor(dest, {...env, REQUEST_METHOD:'GET'}), undefined);
  assert.equal(proxyFor(dest, {...env, NO_PROXY:'*'}), undefined);
  assert.throws(() => proxyFor(dest, {HTTP_PROXY:'socks5://outside.invalid'}), /HTTP and HTTPS/);
});

const event = (type, data) => ({type:'response.' + type, ...data});
const position = {output_index:0, summary_index:0};
const publicDone = event('reasoning_summary_text.done', {...position, text:'Public.'});
const frame = event => Buffer.from('data: ' + JSON.stringify(event) + '\n\n');

test('observes public summaries on identity SSE only, preserves compressed response bytes', async t => {
  const original = frame(publicDone), compressed = gzipSync(original);
  const replies = [
    [{'content-type':'Text/Event-Stream; charset=utf-8'}, original],
    [{'content-type':'text/event-stream', 'content-encoding':'gzip'}, compressed],
  ];
  const {base} = await listen(t, (_req, res) => {
    const [headers, bytes] = replies.shift();
    res.writeHead(200, headers).end(bytes);
  });
  const seen = [];
  const {url} = await routed(t, await config(t, base), {onSummary:(_key, text) => seen.push(text)});
  assert.deepEqual((await response(url)).bytes, original);
  assert.deepEqual((await response(url)).bytes, compressed);
  assert.deepEqual(seen, ['Public.']);
});

test('summary observer handles split UTF-8 and line terminators, deduplicates public parts and omits private text', () => {
  const seen = [];
  const summaries = new ResponseSummaries((key, text) => seen.push([key,text]));
  const item = {type:'reasoning', content:[{type:'reasoning_text',text:'PRIVATE'}],
    summary:[{type:'summary_text',text:'检查代码'}, {type:'summary_text',text:'Done'}]};
  const events = [event('reasoning_text.delta', {delta:'PRIVATE summary'}),
    event('reasoning_summary_text.delta', {...position, delta:'检查'}),
    event('reasoning_summary_text.delta', {...position, delta:'代码'}),
    event('reasoning_summary_text.done', {...position,text:'检查代码'}),
    event('reasoning_summary_part.done', {...position,part:item.summary[0]}),
    event('output_item.done', {output_index:0,item}), event('completed', {response:{output:[item]}})];
  summaries.feed(Buffer.from('data: nonsense summary\n\n'));
  events.forEach((event, i) => {
    const sep = ['\r', '\r\n', '\n'][i % 3];
    const data = JSON.stringify(event, null, 2).split('\n').map(line => 'data: ' + line).join(sep) + sep + sep;
    for (const byte of Buffer.from(data)) summaries.feed(Buffer.from([byte]));
  });
  assert.deepEqual(seen.map(([,text]) => text), ['检查','检查代码','Done']);
  assert.equal(seen[0][0], seen[1][0]);
  assert.notEqual(seen[0][0], seen[2][0]);
  summaries.feed(Buffer.alloc(2 * 1024 * 1024 + 1, 120));
  summaries.feed(Buffer.from('\n\n'));
  summaries.feed(frame(publicDone));
  assert.equal(seen.length, 3);
});
