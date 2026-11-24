import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {json} from 'node:stream/consumers';
import test from 'node:test';
import {promisify} from 'node:util';
import {stringify} from 'smol-toml';
import {testMcp} from '../dist/server/cli/mcp-test.js';
import {mcpTestConfig} from '../dist/server/settings/index.js';
import {ConfigurationFile} from '../dist/server/storage/configuration.js';

const binary = process.env.ECHIDNA_BIN;
test('legacy HTTP discovery uses the selected bearer, session header and SSE response',
  {skip:!binary && 'Set ECHIDNA_BIN for native discovery'}, async () => {
    const observed = [];
    const peer = createServer(async (req,res) => {
      const {method,id} = await json(req);
      observed.push([method, req.headers.authorization, req.headers['mcp-session-id']]);
      if (method === 'notifications/initialized') return res.writeHead(202).end();
      const init = method === 'initialize';
      const result = init ? {protocolVersion:'2025-11-25',capabilities:{tools:{}}} : {tools:[]};
      const message = JSON.stringify({jsonrpc:'2.0',id,result});
      if (init) res.writeHead(200,{'content-type':'application/json','mcp-session-id':'local-session'}).end(message);
      else res.writeHead(200,{'content-type':'text/event-stream'}).end('event: message\ndata: ' + message + '\n\n');
    });
    peer.listen(0,'127.0.0.1');
    await once(peer,'listening');
    try {
      const key = 'CYBER_AGENT_MCP_FIXTURE_API_KEY', token = 'local-test-only';
      const candidate = {mcp_servers:{peer:{url:'http://127.0.0.1:' + peer.address().port + '/mcp',
        protocol_version:'2025-11-25',credential_ref:key}}};
      const module = new URL('../dist/server/cli/mcp-test.js', import.meta.url).href;
      const program = 'const {testMcp} = await import(process.argv[1]); await testMcp(process.argv[2],JSON.parse(process.argv[3]));';
      await promisify(execFile)(process.execPath,['--input-type=module','--eval',program,module,binary,JSON.stringify(candidate)],
        {env:{...process.env,[key]:token}});
      assert.deepEqual(observed, [['initialize','Bearer ' + token,undefined],
        ['notifications/initialized','Bearer ' + token,'local-session'], ['tools/list','Bearer ' + token,'local-session']]);
    } finally {
      const stopped = once(peer,'close');
      peer.close(); peer.closeAllConnections();
      await stopped;
    }
  });

test('native MCP discovery preserves hidden stdio inputs and relative paths, stops at discovery, reaps timed-out children',
  {skip:!binary && 'Set ECHIDNA_BIN for native discovery'}, async t => {
    const root = await mkdtemp(join(tmpdir(),'echidna-stdio-probe-test-'));
    t.after(() => rm(root,{recursive:true,force:true}));
    const dir = join(root,'files');
    await mkdir(dir);
    const script = `import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
if (process.env.FIXTURE_SECRET !== 'env-only-sentinel' || process.argv[2] !== 'argument-sentinel') process.exit(1);
for await (const line of createInterface({input:process.stdin})) {
  const {method,id}=JSON.parse(line);
  appendFileSync('events', JSON.stringify({method,pid:process.pid})+'\\n');
  if (process.env.FIXTURE_STALL || id === undefined) continue;
  const result = method === 'initialize' ? {protocolVersion:'2025-11-25',capabilities:{tools:{}}} : {tools:[]};
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}`;
    await writeFile(join(dir,'fixture.mjs'),script);
    const path = join(root,'config.toml');
    const initial = stringify({mcp_servers:{
      notes:{command:process.execPath,cwd:'./files',args:['fixture.mjs','argument-sentinel'],env:{FIXTURE_SECRET:'env-only-sentinel'},protocol_version:'2025-11-25'},
      unrelated:{command:'missing-unrelated-command',protocol_version:'2025-11-25'},
    }});
    await writeFile(path,initial);
    const file = new ConfigurationFile(path,binary,root), {revision} = file.read();
    const run = changes => testMcp(binary,mcpTestConfig(file,revision,'notes',changes));
    const edit = (key,value) => ({path:['mcp_servers','notes',key],value});
    const reports = async () => (await readFile(join(dir,'events'),'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.throws(() => mcpTestConfig(file,'stale','notes',[]), /changed on disk/);
    assert.throws(() => mcpTestConfig(file,revision,'notes',[{path:['mcp_servers','unrelated','command'],value:'other'}]), /selected MCP server/);
    assert.deepEqual(await run([edit('timeout_ms',5000)]), {connected:true});
    const success = await reports();
    assert.deepEqual(success.map(row => row.method), ['initialize','notifications/initialized','tools/list']);
    assert.throws(() => process.kill(success[0].pid,0), {code:'ESRCH'});
    await assert.rejects(run([edit('startup_timeout_ms',900),edit('env',{FIXTURE_STALL:'true'})]), error => {
      assert.doesNotMatch(error.message,/sentinel/);
      return /MCP connection failed while initializing/.test(error.message);
    });
    const stalled = (await reports()).at(-1);
    assert.equal(stalled.method,'initialize');
    assert.throws(() => process.kill(stalled.pid,0), {code:'ESRCH'});
    assert.equal(await readFile(path,'utf8'), initial);
  });
