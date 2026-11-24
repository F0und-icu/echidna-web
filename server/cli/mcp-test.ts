import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify, type TomlTable} from 'smol-toml';
import {BadRequest} from '../errors.js';

// Native agent inspect requires a valid profile, but MCP discovery never samples it.
const profile = {
  schema_version:1, active_agent_profile:'probe',
  agent_profiles:{probe:{primary:'offline',vision_mode:'disabled',generation:1}},
  providers:{offline:{binding:'http_sse', wire_api:'responses', base_url:'http://127.0.0.1:1/v1',
    api_key:'offline', model:'offline', capability_mapping:'probe', generation:1}},
  capability_mappings:{probe:{version:1, text_input:true, image_input:false, streaming:true, tool_call:true,
    structured_output:true, incremental_input:false, usage_reporting:false, context_window:272000}},
};

async function native(binary: string, cwd: string, argv: string[]) {
  const child = spawn(binary, argv, {cwd, stdio:['ignore','ignore','pipe']});
  let diagnostic = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => { diagnostic += chunk.slice(0, Math.max(0,4096 - diagnostic.length)); });
  const [code] = await once(child, 'close');
  if (code !== 0) {
    // Native diagnostics may quote executable arguments, env or untrusted remote response text.
    const stage = /startup failed during (starting|initializing|listing tools):/.exec(diagnostic)?.[1];
    if (stage) throw new BadRequest('MCP connection failed while ' + stage + '. Check the connection settings, credentials and timeout.');
    throw new BadRequest('Echidna could not validate this MCP connection and read its tool list.');
  }
}

export async function testMcp(binary: string, candidate: TomlTable) {
  const dir = await mkdtemp(join(tmpdir(),'echidna-mcp-test-'));
  try {
    const path = join(dir, 'connection.toml');
    await writeFile(path, stringify({...profile, ...candidate}), {mode:0o600});
    await native(binary, dir, ['agent','init','definition']);
    await native(binary, dir, ['--config',path,'agent','inspect','definition','--discover-mcp']);
    return {connected:true};
  } finally { await rm(dir, {recursive:true,force:true}); }
}
