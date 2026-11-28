import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';

// This subprocess deliberately waits for EOF instead of acknowledging the CLI startup or attachment.
async function setup(t, mode) {
  const root = await mkdtemp(join(tmpdir(), 'echidna-shutdown-'));
  const binary = join(root, 'fixture.cjs'), config = join(root, 'config.toml'), marker = join(root, 'waiting');
  await writeFile(config, `active_agent_profile="one"
[agent_profiles.one]
primary="p"
vision_mode="primary_direct"
[providers.p]
model="fixture-image"
capability_mapping="fixture"
chatgpt_subscription={}
[capability_mappings.fixture]
text_input=true
image_input=true
streaming=true
tool_call=true
`);
  await writeFile(binary, [
    '#!' + process.execPath, 'const fs = require("node:fs");',
    'if (process.argv.includes("init")) process.exit(0);',
    'if (process.argv.includes("list")) {console.log(JSON.stringify({sessions:[]}));process.exit(0);}',
    'const marker = ' + JSON.stringify(marker) + ';',
    'const log = line => fs.appendFileSync(marker + ".log", line + "\\n");',
    'const emit = (type, row) => console.log(JSON.stringify({v:1,type,...row}));',
    'const read = require("node:readline").createInterface({input:process.stdin});',
    'read.on("close", () => log("EOF")); log("spawned");',
    'emit("session",{session_id:"fixture",disposition:"started"});',
    mode === 'image' ? [
      'emit("input",{mode:"task"}); read.on("line", line => {',
      'if (line === "/agent") {emit("message",{text:JSON.stringify({session_id:"fixture",agent_id:"writer",memory:"project",source:{kind:"builtin",template:"technical_writing"},research_enabled:false})});emit("input",{mode:"task"});}',
      'else if (line.startsWith("/image ")) fs.writeFileSync(marker, "image");',
      'else log(line);});',
    ].join('\n') : 'fs.writeFileSync(marker, "startup");',
  ].join('\n'), {mode:0o700});
  const args = mode === 'demo' ? ['--demo'] : ['--project',root,'--config',config];
  const server = spawn(process.execPath, ['dist/server/main.js', ...args, '--binary',binary,'--port','0'],
    {stdio:['ignore','pipe','pipe'], env:{...process.env,XDG_STATE_HOME:root,TMPDIR:root}});
  const out = createInterface({input:server.stdout});
  let stderr = '';
  server.stderr.on('data', chunk => {stderr += chunk;});
  const exited = once(server,'close');
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
    await exited;
    await rm(root, {recursive:true,force:true});
  });
  let response;
  if (mode !== 'demo') {
    const [banner] = await once(out,'line',{signal:t.signal});
    const url = banner.split(' ').at(-1);
    const start = fetch(url + '/api/session', {method:'POST',headers:{'Content-Type':'application/json'},body:'{"id":null}',signal:t.signal});
    if (mode === 'startup') response = start;
    else {
      assert.ok((await start).ok);
      const form = new FormData();
      form.append('session','fixture'); form.append('text','Never submitted.');
      form.append('image', new Blob(['image'],{type:'image/png'}),'image.png');
      response = fetch(url + '/api/message', {method:'POST',headers:{Origin:url},body:form,signal:t.signal});
    }
  }
  while (!existsSync(marker)) await delay(15, undefined, {signal:t.signal});
  server.kill(mode === 'startup' ? 'SIGINT' : 'SIGTERM');
  const [[code,signal], result] = await Promise.all([exited, response]);
  assert.deepEqual([code,signal], [0,null], stderr);
  if (result) assert.equal(result.status, 409);
  assert.deepEqual((await readFile(marker + '.log','utf8')).trim().split('\n'), ['spawned','EOF']);
}

for (const stage of ['startup','image','demo']) {
  test('signal while awaiting ' + stage + ' closes CLI input and settles outstanding work', {timeout:12_000}, t => setup(t,stage));
}
