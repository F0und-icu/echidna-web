import assert from 'node:assert/strict';
import {readFile, realpath, rename, stat, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {createInterface} from 'node:readline';
import {Readable} from 'node:stream';
import test from 'node:test';
import {parse} from 'smol-toml';
import {startDemo} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';

const binary = process.env.ECHIDNA_BIN;
const options = {skip:!binary && 'Set ECHIDNA_BIN for native configuration validation',timeout:45000};

test('link sign-in creates or converts a provider only after OAuth succeeds', options, async t => {
  const demo = await startDemo(binary);
  let archive, bench, app;
  t.after(async () => { try { await app?.close(); await bench?.runtime.close(); } finally { archive?.close(); await demo.close(); } });
  const cli = join(demo.root,'fixture-cli'), notice = join(demo.project,'sign-in.json');
  // Only OAuth is substituted. The real CLI validates selected connection changes without a model request.
  await writeFile(cli,`#!/bin/sh
if [ "$3" = auth ] && { [ "$4" = logout ] || { [ "$4" = login ] && [ "$6" != native-callback ] && [ "$6" != native-codex ]; }; }; then exec "$0.mjs" "$@"; fi
exec "$ECHIDNA_BIN" "$@"
`,{mode:0o700});
  await writeFile(cli + '.mjs',`#!/usr/bin/env node
import {execFileSync} from 'node:child_process';
import {existsSync,writeFileSync,readFileSync} from 'node:fs';
const [flag,config,auth,login,providerFlag,id,presentation]=process.argv.slice(2);
if (login==='logout') { writeFileSync('logout.json',JSON.stringify({config,id})); console.log('"remote_unconfirmed_cleared"'); process.exit(0); }
if (flag!=='--config'||auth!=='auth'||login!=='login'||providerFlag!=='--provider'||presentation!=='--no-browser') process.exit(4);
const status=JSON.parse(execFileSync(process.env.ECHIDNA_BIN,['--config',config,'auth','status','--provider',id]));
const gate='consent-'+process.pid;
writeFileSync('sign-in.json',JSON.stringify({config,gate}));
console.error('Open this URL to authorize Echidna:');
console.error(id==='bad-link'?'https://unrelated.test/token':id==='token-link'?'https://auth.openai.com/oauth/authorize?access_token=fixture-private-token':'https://auth.openai.com/oauth/authorize?state=synthetic-state');
while(!existsSync(gate)) await new Promise(resolve=>setTimeout(resolve,10));
if (readFileSync(gate,'utf8')!=='allow') { console.error('sensitive grant diagnostic'); process.exit(1); }
console.log(JSON.stringify({account:status.account,state:'connected',access_token:'fixture-private-token'}));
`,{mode:0o700});
  const startup = (await readFile(demo.config,'utf8')).replace('context_window = 272000','context_window = 272000\nmax_output_tokens = 4096');
  await writeFile(demo.config,startup);
  archive = new Archive(join(demo.root,'display','test.sqlite3'));
  bench = new Workbench(cli,demo.project,demo.config,archive,true);
  const nativeLogin=bench.login.bind(bench);let canceledLogin;
  bench.login=(...args)=>{
    const result=nativeLogin(...args);
    if(args[1].provider==='canceled')canceledLogin=result;
    return result;
  };
  app = application(bench);
  const base = await app.listen({host:'127.0.0.1',port:0});
  await bench.runtime.discover();
  await bench.switch(null);
  const {session} = bench.state();
  await bench.switch(null);
  const otherSession=bench.state().session;
  await bench.switch(session);
  const sessionBefore=bench.runtime.configuration.read();
  const settings = (id=session) => fetch(base+'/api/settings?scope=resources&session='+id).then(r=>r.json());
  const send = (path,data,method='POST',signal) => fetch(base+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(data),signal});
  const request = async (body,signal) => send('/api/subscription/login',{session,provider:'primary',revision:(await settings(body.session)).revision,
    kind:'codex_subscription',presentation:'link',...body},'POST',signal);
  const input = await settings(), disk = async () => parse(await readFile(input.path,'utf8'));
  const original = await disk();
  async function login(body={}) {
    const response = await request(body);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/application\/x-ndjson/);
    const lines = createInterface({input:Readable.fromWeb(response.body)})[Symbol.asyncIterator]();
    const first = JSON.parse((await lines.next()).value);
    assert.deepEqual(first,{authorizeUrl:'https://auth.openai.com/oauth/authorize?state=synthetic-state'});
    const {config,gate} = JSON.parse(await readFile(notice,'utf8'));
    assert.equal((await stat(config)).mode & 0o777,0o600);
    return {candidate:parse(await readFile(config,'utf8')), async finish(answer) {
      const decision = join(demo.project,gate);
      await writeFile(decision + '.tmp',answer);
      await rename(decision + '.tmp',decision);
      const terminal = JSON.parse((await lines.next()).value);
      assert.ok((await lines.next()).done);
      await assert.rejects(stat(dirname(config)), {code:'ENOENT'});
      return terminal;
    }};
  }
  const denied = await login(), first = denied.candidate.providers.primary;
  assert.equal(first.base_url,'https://chatgpt.com/backend-api/codex');
  assert.equal(first.codex_subscription.account,'primary');
  assert.equal(first.api_key,undefined);
  const root = await realpath(archive.directory);
  assert.equal(dirname(dirname(first.codex_subscription.auth_store)),root);
  assert.equal((await stat(dirname(first.codex_subscription.auth_store))).mode & 0o777,0o700);
  assert.deepEqual(await disk(),original);
  assert.deepEqual(await denied.finish('deny'),{error:'Echidna could not complete subscription sign-in.'});
  assert.deepEqual(await disk(),original);
  const stale = await login();
  const edit = await send('/api/settings',{session,scope:'resources',revision:input.revision,changes:[{path:['providers','primary','read_timeout_ms'],value:20000}]},'PUT');
  assert.equal(edit.status,200);
  assert.equal((await request({})).status,409);
  assert.match((await stale.finish('allow')).error,/settings changed/);
  assert.equal((await disk()).providers.primary.api_key,original.providers.primary.api_key);
  const beforeGrant=bench.runtime.configuration.read();
  assert.equal(parse(beforeGrant.text).providers.primary.read_timeout_ms,20000,'the accepted shared connection edit refreshes this Session');
  const grant = await login();
  assert.deepEqual(grant.candidate.providers.primary.codex_subscription, first.codex_subscription);
  assert.deepEqual(await grant.finish('allow'),{status:{account:'primary',state:'connected'}});
  const converted = await disk(), primary = converted.providers.primary;
  assert.equal(primary.model,original.providers.primary.model);
  assert.deepEqual(primary.codex_subscription, first.codex_subscription);
  assert.equal(primary.api_key,undefined);
  assert.equal(primary.read_timeout_ms,20000);
  assert.deepEqual(converted.capability_mappings.fixture,original.capability_mappings.fixture);
  assert.equal(converted.capability_mappings[primary.capability_mapping].max_output_tokens,undefined);
  assert.equal((await settings()).pendingReopen,false);
  assert.deepEqual(bench.runtime.configuration.read(),beforeGrant,'an incompatible Session max-output mapping rejects conversion before publishing the Session file');
  assert.equal((await settings()).update.status,'failed');
  assert.match((await settings()).update.message,/Shared resources were saved.*not refreshed/);

  const id = 'account'.repeat(11);
  const adding = await login({provider:id,kind:'chatgpt_subscription',create:true});
  const account = adding.candidate.providers[id].chatgpt_subscription.account;
  assert.match(account,/^account-[0-9a-f]{32}$/);
  assert.equal((await disk()).providers[id],undefined);
  assert.deepEqual(await adding.finish('allow'),{status:{account,state:'connected'}});
  const added = await disk();
  assert.equal(added.providers[id].base_url,'https://api.openai.com/v1');
  assert.equal(added.providers[id].model,primary.model);
  assert.deepEqual(added.providers.primary,primary);
  assert.deepEqual(added.agent_profiles,converted.agent_profiles);
  assert.deepEqual(added.capability_mappings,converted.capability_mappings);
  assert.equal((await request({provider:id,create:true})).status,409);
  const custom = join(root,'custom-auth');
  const save = await send('/api/settings',{session,scope:'resources',revision:(await settings()).revision,changes:[
    {path:['providers','primary','codex_subscription','account'],value:'custom'},
    {path:['providers','primary','codex_subscription','auth_store'],value:custom},
  ]},'PUT');
  assert.equal(save.status,200);
  const same = await settings(), again = await login();
  assert.deepEqual({...again.candidate.providers.primary.codex_subscription}, {account:'custom',auth_store:custom});
  assert.deepEqual(await again.finish('allow'),{status:{account:'custom',state:'connected'}});
  assert.equal((await settings()).revision,same.revision);
  assert.equal((await settings()).pendingReopen,false);

  const logoutBody={session,provider:'primary',revision:(await settings()).revision};
  assert.equal((await send('/api/subscription/logout',{...logoutBody,session:'stale-session'})).status,409);
  assert.equal((await send('/api/subscription/logout',{...logoutBody,revision:'stale-revision'})).status,409);
  assert.equal((await send('/api/subscription/logout',{...logoutBody,provider:'missing'})).status,400);
  assert.equal(existsSync(join(demo.project,'logout.json')),false);
  const signedOut=await send('/api/subscription/logout',logoutBody);
  assert.equal(signedOut.status,200);
  assert.deepEqual(await signedOut.json(),{outcome:'remote_unconfirmed_cleared'});
  assert.deepEqual(JSON.parse(await readFile(join(demo.project,'logout.json'),'utf8')),{config:input.path,id:'primary'});

  for (const provider of ['bad-link','token-link']) {
    const refused = await request({provider,create:true});
    assert.equal(refused.status,400);
    assert.deepEqual(await refused.json(),{error:'Echidna returned an unexpected sign-in address.'});
  }
  const cancel = new AbortController();
  const pending = await request({provider:'canceled',create:true},cancel.signal);
  assert.equal(pending.status,200);
  const {config:stage} = JSON.parse(await readFile(notice,'utf8'));
  assert.ok(canceledLogin,'the canceled HTTP request started the real Workbench login');
  cancel.abort();
  // The outer login finally releases its guard after the inner staging-directory cleanup.
  await assert.rejects(canceledLogin,/Subscription request interrupted/);
  assert.equal(existsSync(stage),false,'disconnect removes the private candidate and releases the login process');
  assert.equal((await disk()).providers.canceled,undefined);
  // Both native flows bind their callback before the link is returned. Decline locally, without exchanging a token.
  for (const [provider,kind,host] of [['native-callback','chatgpt_subscription','127.0.0.1'],['native-codex','codex_subscription','localhost']]) {
    const native = await request({provider,kind,create:true});
    if(native.status!==200)assert.equal(native.status,200,await native.text());
    const frames = createInterface({input:Readable.fromWeb(native.body)})[Symbol.asyncIterator]();
    const firstFrame=JSON.parse((await frames.next()).value);
    assert.equal(typeof firstFrame.authorizeUrl,'string',JSON.stringify(firstFrame));
    const url = new URL(firstFrame.authorizeUrl);
    assert.equal(url.origin,'https://auth.openai.com');
    const callback = new URL(url.searchParams.get('redirect_uri'));
    assert.equal(callback.hostname,host);
    assert.equal(callback.pathname,'/auth/callback');
    callback.searchParams.set('state',url.searchParams.get('state'));
    callback.searchParams.set('error','access_denied');
    const received = await fetch(callback);
    assert.equal(received.status,200);
    assert.match(await received.text(),/authorization callback received/);
    assert.deepEqual(JSON.parse((await frames.next()).value),{error:'Echidna could not complete subscription sign-in.'});
    assert.ok((await frames.next()).done);
    assert.equal((await disk()).providers[provider],undefined);
  }
  await bench.switch(otherSession);
  const next = await login({session:bench.state().session});
  assert.equal(next.candidate.providers.primary.codex_subscription.auth_store,custom,'another Session reuses the configured subscription store');
  assert.deepEqual(await next.finish('deny'),{error:'Echidna could not complete subscription sign-in.'});
  assert.notEqual(await readFile(demo.config,'utf8'),startup,'shared changes are saved once in the startup configuration');
  assert.equal(await readFile(sessionBefore.path,'utf8'),beforeGrant.text);
});
