import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {json} from 'node:stream/consumers';
import {promisify} from 'node:util';
import {CORE, NOTES, demoEvents, type DemoRequest} from './responses.js';
export {CORE, NOTES, CHECK_TASK, CHECK_ANSWER, CHECK_SUMMARY, IMAGE_ANSWER, demoEvents} from './responses.js';
export type {DemoRequest, DemoEvent} from './responses.js';

const agentConfig = `schema_version = 1
id = "field-notes-editor"
name = "Field notes editor"

[instructions]
persona_file = "persona.md"
work_file = "work.md"
method_files = []

[context]
personal = "none"
project = "none"
memory = "project"

[tools]
read_file = "direct"
run_commands = "direct"
`;

const demoConfig = (port: number) => `schema_version = 1
active_agent_profile = "default"
agent_definition = "./writer"

[providers.primary]
binding = "http_sse"
wire_api = "responses"
base_url = "http://127.0.0.1:${port}/v1"
model = "fixture-text"
api_key = "local-offline-demo"
capability_mapping = "fixture"
generation = 1

[capability_mappings.fixture]
version = 1
text_input = true
image_input = true
streaming = true
tool_call = true
structured_output = true
incremental_input = false
usage_reporting = true
context_window = 272000

[agent_profiles.default]
primary = "primary"
vision_mode = "primary_direct"
generation = 1
`;

export interface Demo {
  root: string;
  project: string;
  config: string;
  label: string;
  close(): Promise<void>;
}
export interface DemoOptions {
  events?: (wire: DemoRequest, number: number) => unknown[] | Promise<unknown[]>;
  models?: DemoModel[];
}
export interface DemoModel {
  id:string;
  context_window?:number;
  input_modalities?:string[];
  effort?:{supported_levels:string[];default_level?:string};
}
const demoModels:DemoModel[]=[
  ...['fixture-text','fixture-vision','fixture-alternate'].map(id=>({id,context_window:1048576,input_modalities:['text','image'],
    effort:{supported_levels:['low','high','max'],default_level:'high'}})),
  {id:'catalog-image',context_window:500000,input_modalities:['text','image'],effort:{supported_levels:['high','xhigh'],default_level:'high'}},
  {id:'catalog-config-test'},
];

export async function startDemo(binary: string, {events = demoEvents,models=demoModels}: DemoOptions = {}): Promise<Demo> {
  const directory = await mkdtemp(join(tmpdir(), 'echidna-web-demo-'));
  const project = join(directory, 'Field notes'), config = join(directory, 'provider.toml');
  let requestNumber = 0;
  const server = createServer(async (req, res) => {
    if(req.url==='/v1/models') {
      if(req.method!=='GET'){res.writeHead(405,{Allow:'GET'}).end();return;}
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({object:'list',data:models}));return;
    }
    if (req.url !== '/v1/responses') { res.writeHead(404).end('Unknown offline demo route.'); return; }
    if (req.method !== 'POST') { res.writeHead(405, {Allow:'POST'}).end(); return; }
    try {
      const wire = await json(req) as DemoRequest;
      if (!Array.isArray(wire?.input)) throw new Error('Expected a Responses input array.');
      const frames = await events(wire, ++requestNumber);
      const data = Buffer.from(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''));
      res.writeHead(200, {'Content-Type':'text/event-stream', 'Content-Length':data.length}).end(data);
    } catch {
      res.writeHead(400).end('Unsupported offline demo request.');
    }
  });
  async function close() {
    try {
      if (server.listening) {
        const stopped = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await stopped;
      }
    } finally {
      await rm(directory, {recursive:true, force:true});
    }
  }
  try {
    await mkdir(project);
    await promisify(execFile)(binary, ['init'], {cwd:project});
    const memory = join(project, '.echidna', 'memory'), writer = join(directory, 'writer');
    await mkdir(memory, {recursive:true});
    await mkdir(writer);
    await writeFile(join(project, 'field-notes.md'), NOTES + '\n');
    await writeFile(join(memory, 'core.md'), CORE);
    await writeFile(join(writer, 'agent.toml'), agentConfig);
    await writeFile(join(writer, 'persona.md'), 'You are a concise field notes editor.\n');
    await writeFile(join(writer, 'work.md'), 'Read the field notes and summarize the draft and review date.\n');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await writeFile(config, demoConfig((server.address() as AddressInfo).port));
    return {root:directory, project, config, label:'Offline demo', close};
  } catch (error) {
    await close();
    throw error;
  }
}
