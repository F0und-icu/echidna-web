import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {basename} from 'node:path';
import type {Archive} from '../storage/archive.js';
import type {ConfigurationFile} from '../storage/configuration.js';
import {SessionConfigurations, withAgentSource, type ConfigSnapshot} from '../storage/session-configurations.js';
import {Capture} from '../provider/capture.js';
import type {Wire} from '../provider/observation.js';
import {childExit, deferred, jsonCommand, lines, startChat} from './process.js';
import {numberField, object, parseRecord, stringField, tokenCounts} from './protocol.js';
import {BadRequest, Conflict, errorMessage} from '../errors.js';
import {historyFromExport} from './session-history.js';
import {TurnDisplay} from './turn-display.js';

const refusals = new Set([
  'Task input not accepted or saved: use /resume first, or /context /exit. No old input or Tool will be retried.',
  'Task input not accepted or saved: use /context, /compact or /exit. No old input or Tool will be retried.',
]);
const now = () => new Date().toISOString();

export class WorkspaceClosing extends Conflict {
  constructor() { super('The workspace is closing.'); }
}

export class Runtime {
  readonly binary: string;
  readonly project: string;
  readonly config: string;
  private readonly configurations: SessionConfigurations;
  private file?: ConfigurationFile;
  private inheritAgent?: ConfigSnapshot;
  private appliedSnapshot?: ConfigSnapshot;
  appliedRevision: string | null = null;
  session: string | null = null;
  agentId: string | null = null;
  effectiveScope: 'project' | 'agent' | 'none' | null = null;
  lastTurn: 'completed' | 'cancelled' | 'stopped' | null = null;
  private known = new Set<string>();
  private display = new TurnDisplay();
  private samples = new Map<string, string>();
  private binding: 'needed' | 'waiting' | 'known' | 'unavailable' = 'needed';
  private child?: ChildProcessWithoutNullStreams;
  private reader?: Promise<void>;
  private relay?: Capture;
  private started = deferred<void>();
  private paste?: ReturnType<typeof deferred<boolean>>;
  private image?: ReturnType<typeof deferred<string | null>>;
  private imageReply: string | null = null;
  private inputReady = false;
  private broken = false;
  private closing = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(binary: string, project: string, config: string, private archive: Archive, private changed: () => void) {
    this.binary = realpathSync(binary);
    this.project = realpathSync(project);
    this.config = realpathSync(config);
    this.configurations = new SessionConfigurations(archive.directory, this.config, this.binary, this.project);
  }

  get configuration() {
    if (!this.file) throw new Conflict('Open a session to view its configuration.');
    return this.file;
  }

  get appliedConfiguration() {
    if (!this.appliedSnapshot || !this.appliedRevision) throw new Conflict('No configuration is applied to this Session.');
    return this.appliedSnapshot;
  }

  get active() { return !!this.child && this.child.exitCode === null && this.child.signalCode === null && this.child.pid !== undefined; }
  get ready() { return this.inputReady && this.active && !this.broken && !this.child!.stdin.writableEnded; }

  async discover() {
    const list = await jsonCommand(this.binary, this.project, this.config, ['session', 'list']);
    if (!Array.isArray(list.sessions)) throw new Error('The CLI did not list sessions.');
    this.known = new Set(list.sessions.map(row => stringField(object(row), 'session_id')));
    this.changed();
  }

  state() {
    const cached = new Map(this.archive.recents().map(row => [row.id, row]));
    const sessions = [...this.known].map(id => cached.get(id) ?? {id, title:id, updated:null});
    sessions.sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''));
    const applied = this.active && !this.broken && this.appliedRevision ? this.relay : undefined;
    return {project:basename(this.project), session:this.session, connected:this.active && !this.broken, ready:this.ready,
      composer:applied?.selections.get('primary') ?? null, vision:applied?.vision ?? null,
      sessions, messages:this.display.messages, requests:this.archive.requests(this.session), usage:this.archive.usages(this.session)};
  }

  commandName(call: string) {
    for (const row of this.display.messages) {
      if (row.role === 'tool' && row.call_id === call && (row.name === 'run_commands' || row.name === 'run_command')) return row.name;
    }
    return null;
  }

  private exclusive(operation: () => Promise<void>) {
    const result = this.pending.then(() => {
      if (this.closing) throw new WorkspaceClosing();
      return operation();
    });
    this.pending = result.catch(() => {}); // The caller receives the rejection. The next operation can still run.
    return result;
  }

  switch(id: string | null, reopen = false, expectedRevision?: string) {
    return this.exclusive(async () => {
      if (this.active && !this.ready) throw new Conflict('Echidna is processing this session.');
      if (this.active && id === this.session && !reopen) return;
      if (id !== null && !this.known.has(id)) throw new BadRequest('Unknown session in this project.');
      const snapshot = this.configurations.snapshot(id);
      if (expectedRevision !== undefined && this.configuration.revision(snapshot.bytes) !== expectedRevision) {
        throw new Conflict('The saved settings changed before the session could reopen.');
      }
      // Keep callbacks scoped to the relay instance that observed the request.
      const relay: Capture = await Capture.open(snapshot, wire => {
        if (this.relay === relay && this.session !== null) this.captured(this.session, wire);
      }, (key, text) => {
        if (this.relay !== relay || this.session === null) return;
        this.display.summary(key, text);
        this.changed();
      });
      let display = new TurnDisplay();
      try {
        if (id !== null) {
          const data = await jsonCommand(this.binary, this.project, relay.config, ['session', 'export', '--format', 'json', id]);
          if (data.session_id !== id) throw new BadRequest('Session export returned a different session.');
          display = new TurnDisplay(historyFromExport(data));
        }
        await this.close();
      } catch (error) {
        await relay.close();
        throw error;
      }
      this.display = display;
      this.inputReady = this.broken = false;
      this.lastTurn = null;
      this.session = this.agentId = this.effectiveScope = this.appliedRevision = null;
      this.appliedSnapshot = undefined;
      this.file = undefined;
      this.binding = 'needed';
      this.samples.clear();
      this.started = deferred<void>();
      this.relay = relay;
      try {
        // Shutdown can begin during export, previous-session cleanup or relay setup.
        if (this.closing) throw new WorkspaceClosing();
        this.child = startChat(this.binary, this.project, relay.config, id);
        this.reader = this.observe(this.child, id, relay, snapshot);
        await this.started.promise;
      } catch (error) {
        await this.close();
        if (id !== null && !this.closing) {
          // Resume can fail before the first display frame, after the old CLI already exited.
          // Keep this known session editable so the operator can repair its saved settings.
          this.session = id;
          this.file ??= this.configurations.bind(id, snapshot);
          this.appliedRevision = null;
          this.changed();
        }
        throw error;
      }
    });
  }

  private captured(session: string, wire: Wire) {
    try {
      // A physical HTTP POST has no CLI audit ID; retries remain separate observations.
      const id = this.archive.addRequest(session, wire.roles.join(' / '), 'captured', now());
      this.archive.capture(session, id, wire);
    } catch (error) {
      this.display.system('Cannot save the observed provider request: ' + errorMessage(error), 'error');
    }
    this.changed();
  }

  private write(data: string) {
    return new Promise<void>((resolve, reject) => {
      this.child!.stdin.write(data, error => error ? reject(error) : resolve());
    });
  }

  private async input(mode: string) {
    if (this.closing) return;
    if (mode === 'paste' || mode === 'task') this.paste?.resolve(mode === 'paste');
    this.inputReady = false;
    if (mode !== 'task') return;
    if (this.image) this.image.resolve(this.imageReply);
    else if (this.binding === 'needed') {
      this.binding = 'waiting';
      await this.write('/agent\n');
    } else if (this.binding === 'waiting') throw new Error('Echidna did not report the active Agent binding.');
    else {
      this.inputReady = true;
      this.started.resolve();
    }
  }

  private message(text: string) {
    if (this.image) this.imageReply = text.replace(/\n+$/, '');
    else if ((this.binding === 'waiting' || this.binding === 'needed') && refusals.has(text.replace(/\n$/, ''))) {
      this.agentId = this.effectiveScope = null;
      this.binding = 'unavailable';
      // Native recovery can refuse /agent. An older session then inherits the operator's
      // selected defaults, as it does for model settings with no prior Web snapshot.
      if (this.inheritAgent) this.bindConfiguration(this.session!, this.inheritAgent);
      this.display.system(text);
    } else if (this.binding === 'waiting') {
      const record = parseRecord(text);
      if (this.session === null || record.session_id !== this.session || !['agent', 'project', 'none'].includes(String(record.memory))) {
        throw new Error('Invalid active Agent binding from Echidna.');
      }
      this.agentId = record.agent_id === null ? null : stringField(record, 'agent_id');
      this.effectiveScope = record.memory as 'agent' | 'project' | 'none';
      if (this.inheritAgent) {
        const source = object(record.source);
        if (source.kind !== 'local' && source.kind !== 'builtin') throw new Error('Unknown Agent definition source.');
        const manifest = source.kind === 'local' ? stringField(source, 'manifest_path') : null;
        this.bindConfiguration(this.session, withAgentSource(this.inheritAgent, manifest));
      }
      this.binding = 'known';
    } else this.display.system(text);
  }

  private bindConfiguration(id: string, snapshot: ConfigSnapshot) {
    this.file = this.configurations.bind(id, snapshot);
    this.appliedSnapshot = snapshot;
    this.appliedRevision = this.file.revision(snapshot.bytes);
    this.inheritAgent = undefined;
  }

  private async record(row: Record<string, unknown>, expected: string | null, relay: Capture, snapshot: ConfigSnapshot) {
    if (row.v !== 1) throw new Error('Unsupported Echidna display version ' + row.v + '.');
    switch (row.type) {
      case 'session': {
        const id = stringField(row, 'session_id');
        if (this.session === null && expected !== null && id !== expected) throw new Error('Echidna resumed a different session.');
        const cliSwitched = this.session !== null && this.session !== id;
        if (cliSwitched) this.display = new TurnDisplay();
        this.display.disconnect();
        // /agent use opens another native session inside the same process. Its definition,
        // and the definition of a pre-Web session, come from the native /agent binding.
        if (cliSwitched || (expected !== null && !snapshot.archived)) {
          this.inheritAgent = snapshot;
          this.file = undefined;
          this.appliedRevision = null;
        } else this.bindConfiguration(id, snapshot);
        this.session = id;
        this.agentId = this.effectiveScope = null;
        this.binding = 'needed';
        this.samples.clear();
        this.known.add(id);
        this.archive.session(id);
        break;
      }
      case 'input': await this.input(stringField(row, 'mode')); break;
      case 'message': this.message(stringField(row, 'text')); break;
      case 'sample': {
        const role = stringField(row, 'role'), state = stringField(row, 'state');
        const key = this.display.sample(role, numberField(row, 'request_id'), state);
        if (relay.unavailable.has(role === 'vision' ? 'vision' : 'primary')) {
          if (state === 'started') this.samples.set(key, this.archive.addRequest(this.session!, role, state, now()));
          else if (this.samples.has(key)) {
            this.archive.sample(this.session!, this.samples.get(key)!, state);
            this.samples.delete(key);
          }
        }
        break;
      }
      case 'usage': {
        const role = stringField(row, 'role');
        this.archive.usage(this.session!, stringField(row, 'audit_id'), null, now(), role, tokenCounts(row.usage), relay.selections.get(role)?.model);
        break;
      }
      case 'assistant_delta': this.display.delta(stringField(row, 'text')); break;
      case 'turn': {
        const state=stringField(row,'state');
        this.display.turn(state);
        if(state==='completed'||state==='cancelled'||state==='stopped') this.lastTurn=state;
        break;
      }
      case 'tool': this.display.tool(stringField(row, 'name'), stringField(row, 'call_id'), stringField(row, 'stage'),
        row.status == null ? null : stringField(row, 'status'), stringField(row, 'text')); break;
      case 'previews_skipped': this.display.skipped(numberField(row, 'count')); break;
      case 'error': case 'diagnostic': case 'mcp':
        this.display.system(stringField(row, 'text'), row.type);
        if (row.type === 'error') this.inputReady = false;
        break;
      default: return; // timing and untyped model_log are not conversation messages.
    }
    this.changed();
  }

  private async observe(child: ChildProcessWithoutNullStreams, expected: string | null, relay: Capture, snapshot: ConfigSnapshot) {
    // Node emits 'error' as well as invoking individual stdin write callbacks for a broken pipe.
    child.stdin.on('error', () => {});
    const exited = childExit(child).then(({code, signal}) => signal ?? code, error => errorMessage(error));
    const diagnostics = (async () => {
      for await (const line of lines(child.stderr, false)) {
        this.display.system(line, 'diagnostic');
        this.changed();
      }
    })();
    let detail: string | undefined;
    try {
      for await (const line of lines(child.stdout, true)) await this.record(parseRecord(line), expected, relay, snapshot);
    } catch (error) {
      detail = 'Cannot read Echidna display: ' + errorMessage(error);
      this.broken = true;
      this.inputReady = false;
      this.display.system(detail, 'error');
      child.stdin.end();
      child.stdout.resume(); // An executing turn must be able to drain its pipe and observe EOF.
      this.changed();
    }
    const status = await exited;
    await diagnostics;
    const diagnosis = this.display.messages.findLast(m => m.state === 'diagnostic' || m.state === 'error')?.text;
    if (status !== 0) this.display.system('Echidna exited with status ' + status + '.', 'error');
    this.display.disconnect();
    this.inputReady = false;
    this.effectiveScope = null;
    this.paste?.resolve(false);
    this.image?.resolve(null);
    try {
      await relay.close();
    } finally {
      this.relay = undefined;
      this.started.reject(this.closing && status === 0 && !detail ? new WorkspaceClosing() :
        new Error(detail ?? diagnosis ?? 'Echidna exited before startup (status ' + status + ').'));
      this.changed();
    }
  }

  send(input: string, image?: {path: string; name: string}) {
    return this.exclusive(async () => {
      if (typeof input !== 'string' || !input.trim()) throw new BadRequest('Enter a message.');
      const text = input.replaceAll('\r\n', '\n');
      if (text.includes('\r') || text === '/paste' || (text.includes('\n') && text.split('\n').includes('/end'))) {
        throw new BadRequest('This message cannot be framed as one Echidna input.');
      }
      if (image && text.trimStart().startsWith('/')) throw new BadRequest('Attach images to task messages. Send CLI commands separately.');
      if (!this.ready) throw new Conflict('Echidna is not ready for input.');
      if(!text.trimStart().startsWith('/')||text.trim()==='/resume')this.lastTurn = null;
      this.inputReady = false;
      this.changed();
      let mayHaveImage = !!image;
      try {
        if (image) {
          this.imageReply = null;
          this.image = deferred<string | null>();
          let reply: string | null;
          try {
            await this.write('/image ' + image.path + '\n');
            reply = await this.image.promise;
          } finally { this.image = undefined; }
          if (reply && (reply.startsWith('Image rejected:') || refusals.has(reply))) {
            mayHaveImage = false;
            this.inputReady = true;
            this.changed();
            throw new Conflict(reply);
          }
          if (!(reply?.startsWith('Queued image `') && reply.endsWith(' and the next Turn.'))) {
            throw new Conflict('Echidna did not confirm the image. Reopen the session before retrying.');
          }
        }
        await this.writeInput(text, image?.name);
      } catch (error) {
        // EOF clears a possibly queued image before another user's message can consume it.
        if (mayHaveImage) await this.close();
        throw error;
      }
    });
  }

  private async writeInput(text: string, imageName?: string) {
    let data = text + '\n';
    if (text.includes('\n')) {
      this.paste = deferred<boolean>();
      try {
        await this.write('/paste\n');
        if (!await this.paste.promise) throw new Conflict('Echidna did not accept paste mode.');
      } finally { this.paste = undefined; }
      data += '/end\n';
    }
    if (text === '/agent reload' || text.startsWith('/agent reload ') || text.startsWith('/agent use ')
        || (this.binding === 'unavailable' && (text === '/resume' || text === '/compact'))) {
      this.binding = 'needed';
      this.agentId = this.effectiveScope = null;
    }
    this.display.user(text, imageName);
    if (!text.startsWith('/')) this.archive.title(this.session!, text);
    await this.write(data);
    this.changed();
  }

  beginShutdown() {
    this.closing = true;
    // An HTTP request may be waiting for this child's next prompt. EOF releases
    // it and lets an already executing turn finish with the relay and archive open.
    this.child?.stdin.end();
  }

  interrupt() {
    if(!this.active) throw new Conflict('This Session has no running CLI process.');
    if(this.ready) return;
    if(!this.child!.kill('SIGINT')) throw new Error('The CLI interruption signal was not delivered.');
  }

  async close() {
    this.child?.stdin.end();
    await this.reader;
    this.child = this.reader = undefined;
    if (this.relay) {
      await this.relay.close();
      this.relay = undefined;
    }
  }
}
