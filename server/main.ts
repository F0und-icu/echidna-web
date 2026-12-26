import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {access, realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {delimiter, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {WorkspaceClosing} from './cli/runtime.js';
import {Archive} from './storage/archive.js';
import {startDemo} from './demo/project.js';
import {errorMessage} from './errors.js';
import {application} from './http/routes.js';
import {Workbench} from './workbench.js';
import {systemProxyEnvironment} from './system-proxy.js';

async function executable(name: string) {
  const candidates = name.includes('/') ? [name] : (process.env.PATH ?? '').split(delimiter).map(dir => resolve(dir, name));
  for (const path of candidates) {
    try { await access(path, constants.X_OK); return await realpath(path); }
    catch (error) {
      if (!['ENOENT','EACCES','ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
  }
  throw new Error('Echidna executable not found: ' + name + '. Set --binary or ECHIDNA_BIN.');
}

async function main() {
  const {values} = parseArgs({options:{
    demo:{type:'boolean'}, project:{type:'string'}, config:{type:'string'}, binary:{type:'string'}, port:{type:'string',default:'8765'}, help:{type:'boolean',short:'h'},
  }});
  if (values.help) {
    console.log('Usage: npm start -- (--demo | --project PATH --config PATH) [--binary PATH] [--port PORT]');
    return;
  }
  if (values.demo ? values.project !== undefined || values.config !== undefined : !values.project || !values.config) {
    throw new Error('Choose --demo or supply --project and --config together.');
  }
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port!) || !Number.isInteger(port) || port > 65535) throw new Error('Port must be between 0 and 65535.');
  const binary = await executable(values.binary ?? process.env.ECHIDNA_BIN ?? 'echidna');
  Object.assign(process.env,await systemProxyEnvironment(process.env));
  let demo: Awaited<ReturnType<typeof startDemo>> | undefined;
  let archive: Archive | undefined, workbench: Workbench | undefined, app: ReturnType<typeof application> | undefined;
  let stopping = false, signalReceived!: () => void;
  const stopped = new Promise<void>(done => { signalReceived = done; });
  const stop = () => {
    stopping = true;
    workbench?.runtime.beginShutdown();
    signalReceived();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    if (values.demo) demo = await startDemo(binary);
    const project = demo?.project ?? await realpath(values.project!);
    const config = demo?.config ?? await realpath(values.config!);
    if (stopping) return;
    const cache = demo ? join(demo.root, 'display') : join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'),
      'echidna-web', createHash('sha256').update(project).digest('hex'));
    archive = new Archive(join(cache, 'display.sqlite3'));
    workbench = new Workbench(binary, project, config, archive, !!demo);
    await workbench.runtime.discover();
    if (demo) {
      await workbench.switch(null);
      await workbench.send(workbench.runtime.session, 'Summarize the field notes.');
    }
    if (stopping) return;
    app = application(workbench);
    const address = await app.listen({host:'127.0.0.1', port});
    if (!stopping) {
      // Launchers append API paths to the first line's origin.
      console.log('Echidna Web: ' + address);
      if (app.launchFragment) console.log('Capabilities: ' + address + '/capabilities' + app.launchFragment);
      if (app.launchFragment) console.log('Terminal: ' + address + '/terminal' + app.launchFragment);
    }
    await stopped;
  } catch (error) {
    if (!(error instanceof WorkspaceClosing && stopping)) throw error;
  } finally {
    try {
      try { await app?.close(); } finally { await workbench?.runtime.close(); }
    } finally {
      try { archive?.close(); } finally { await demo?.close(); }
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }
}

main().catch(error => { console.error('Workspace failed: ' + errorMessage(error)); process.exitCode = 1; });
