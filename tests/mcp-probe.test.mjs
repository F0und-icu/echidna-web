import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile} from 'node:fs/promises';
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
import {projectMcp} from '../dist/server/storage/project-mcp.js';
import {mcpConnections} from '../dist/server/cli/protocol.js';

const binary = process.env.ECHIDNA_BIN;
test('project MCP inventory reads applied and staged changes without exposing launch settings',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'echidna-mcp-inventory-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'.echidna'),path=join(dir,'mcp.json');
  await mkdir(dir);await writeFile(join(dir,'project.toml'),'');
  assert.deepEqual(projectMcp(root),{version:0,servers:[]});
  const secret='private-sentinel';
  const config={command:secret,args:[secret],cwd:secret,env:{TOKEN:secret},protocol_version:'2025-11-25'};
  const replacement={url:'https://example.invalid/'+secret,credential_ref:secret,protocol_version:'2026-07-28'};
  const content=JSON.stringify({version:5,applied:{
    notes:{version:1,enabled:true,config},inherited:{version:2,enabled:false,config:null},masked:null,
  },pending:{notes:{version:4,enabled:true,config:replacement},inherited:null,offline:{version:5,enabled:false,config}}});
  await writeFile(path,content);
  const stdio={transport:'stdio',protocol:'2025-11-25'},http={transport:'http',protocol:'2026-07-28'};
  const expected={version:5,servers:[
    {name:'notes',scope:'project',applied:{version:1,enabled:true,endpoint:stdio},pending:{version:4,enabled:true,endpoint:http}},
    {name:'inherited',scope:'project',applied:{version:2,enabled:false,endpoint:null},pending:null},
    {name:'masked',scope:'project',applied:null},{name:'offline',scope:'project',pending:{version:5,enabled:false,endpoint:stdio}},
  ]};
  assert.deepEqual(projectMcp(root),expected);
  const owner=join(dir,'sessions','first'),other=join(dir,'sessions','other');
  await mkdir(owner,{recursive:true});await mkdir(other);
  const local={name:'private',scope:'session',applied:{version:1,enabled:true,endpoint:stdio}};
  await writeFile(join(owner,'mcp.json'),JSON.stringify({version:1,applied:{private:{version:1,enabled:true,config}},pending:{}}));
  const scoped={...expected,servers:[...expected.servers,local]};
  assert.deepEqual(projectMcp(root,'first'),scoped);
  assert.deepEqual(projectMcp(root,'other'),expected);
  assert.deepEqual(projectMcp(root),expected);
  assert.equal(await readFile(path,'utf8'),content);
  await rename(dir,join(root,'.cyber-agent'));
  assert.deepEqual(projectMcp(root),expected);
  assert.deepEqual(projectMcp(root,'first'),scoped);
});

test('invalid or linked project data is a visible registry error and does not echo the file',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'echidna-mcp-error-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'.echidna'),path=join(dir,'mcp.json');
  await mkdir(dir);await writeFile(join(dir,'project.toml'),'');
  for(const invalid of ['private-sentinel',JSON.stringify({version:1,applied:{notes:{version:1,enabled:true,
    config:{command:'private-sentinel',protocol_version:'private-sentinel'}}},pending:{}})]){
    await writeFile(path,invalid);
    assert.throws(()=>projectMcp(root),error=>{
      assert.match(error.message,/mcp.json/);assert.doesNotMatch(error.message,/sentinel/);return error.statusCode===400;
    });
  }
  await rm(path);await symlink('project.toml',path);
  assert.throws(()=>projectMcp(root),/regular file/);
  const server={name:'toolbox',active_version:0,enabled:true,transport:'stdio',protocol_version:'2025-11-25',tool_count:1};
  assert.throws(()=>mcpConnections([{...server,connection:'invalid'}]),/MCP server observation/);
  assert.throws(()=>mcpConnections([{...server,connection:'ready',tool_count:-1}]),/tool_count/);
  assert.throws(()=>mcpConnections([{...server,connection:'ready',scope:'other'}]),/MCP server observation/);
  assert.equal(mcpConnections([{...server,connection:'ready'}])[0].scope,'session');
  assert.equal(mcpConnections([{...server,connection:'ready',active_version:2}])[0].scope,'project');
});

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
