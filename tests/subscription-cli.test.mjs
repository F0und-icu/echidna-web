import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {subscriptionCommand,subscriptionLogout} from '../dist/server/cli/subscription.js';

test('subscription CLI projects only display claims and preserves logout outcomes',async t=>{
  const root=await mkdtemp(join(tmpdir(),'echidna-subscription-cli-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const cli=join(root,'cli');
  async function fixture(stdout,stderr='',code=0){
    await writeFile(cli,'#!'+process.execPath+'\n'+
      'process.stdout.write('+JSON.stringify(stdout)+');process.stderr.write('+JSON.stringify(stderr)+');process.exit('+code+');',{mode:0o700});
  }
  const signal=new AbortController().signal;
  const status=()=>subscriptionCommand(cli,root,'config','codex',signal);
  const logout=()=>subscriptionLogout(cli,root,'config','codex',signal);
  const display={account:'personal',state:'connected',email:'fixture@example.test',name:'Fixture User',plan:'plus'};
  await fixture(JSON.stringify({...display,access_token:'must-not-escape',refresh_token:'must-not-escape'}));
  assert.deepEqual(await status(),display);
  await fixture(JSON.stringify({account:'personal',state:'login_required',email:null,name:null,plan:null}));
  assert.deepEqual(await status(),{account:'personal',state:'login_required',email:null,name:null,plan:null});
  await fixture(JSON.stringify({account:'legacy',state:'connected'}));
  assert.deepEqual(await status(),{account:'legacy',state:'connected'});
  await fixture(JSON.stringify({...display,email:42}));
  await assert.rejects(status,/invalid subscription account information/);
  for(const outcome of ['not_connected','revoked_and_cleared','remote_unconfirmed_cleared']){
    await fixture(JSON.stringify(outcome));assert.equal(await logout(),outcome);
  }
  await fixture('must-not-escape');
  await assert.rejects(logout,error=>/invalid subscription sign-out result/.test(error.message)&&!error.message.includes('must-not-escape'));
  await fixture('','sensitive token=must-not-escape unsupported_country_region_territory',1);
  await assert.rejects(status,error=>error.message.includes('unsupported_country_region_territory')&&!error.message.includes('must-not-escape'));
  await assert.rejects(logout,error=>/could not complete subscription sign-out/.test(error.message)&&!error.message.includes('must-not-escape'));
});
