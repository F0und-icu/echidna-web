import {readFileSync} from 'node:fs';
import type {MemoryDoc, MemoryScope, WorkspaceState} from '../shared/workbench.js';
import type {Archive} from './storage/archive.js';
import {configTable, parseConfig} from './config.js';
import {CommandOutput} from './storage/command-output.js';
import {Conflict} from './errors.js';
import {WorkspaceEvents} from './http/events.js';
import {Memory} from './storage/memory.js';
import {Runtime} from './cli/runtime.js';

export class Workbench {
  readonly events = new WorkspaceEvents();
  readonly runtime: Runtime;
  private readonly outputs: CommandOutput;
  private readonly memory: Memory;
  private control: Promise<unknown> = Promise.resolve();

  constructor(binary: string, project: string, config: string, readonly archive: Archive, readonly demo = false) {
    this.runtime = new Runtime(binary, project, config, archive, this.events.changed);
    this.outputs = new CommandOutput(project);
    const settings = parseConfig(readFileSync(config));
    const runtime = configTable(settings.runtime ?? {}, 'Expected a runtime configuration table.');
    const budget = configTable(runtime.context_budget ?? {}, 'Expected a context budget table.');
    // Memory validates the integer and its permitted range before using it.
    this.memory = new Memory(project, (budget.max_core_file_bytes ?? 524288) as number);
  }

  state(): WorkspaceState {
    return {...this.runtime.state(), revision:this.events.revision, demo:this.demo,
      memory_identity:[this.runtime.agentId, this.runtime.effectiveScope]};
  }

  // Check the originating tab's session inside the same queue as switching sessions.
  private exclusive<T>(run: () => T | Promise<T>): Promise<T> {
    const action = this.control.then(run);
    this.control = action.catch(() => undefined);
    return action;
  }

  private active(id: unknown): string {
    const current = this.runtime.session;
    if (!current || id !== current) throw new Conflict('The active session changed. Refresh the workspace.');
    return current;
  }

  switch(id: string | null) { return this.exclusive(() => this.runtime.switch(id)); }

  send(id: unknown, text: string, image?: {path:string; name:string}) {
    return this.exclusive(() => {
      this.active(id);
      return this.runtime.send(text, image);
    });
  }

  async output(id: unknown, call: string, child: number | null) {
    const session = this.active(id);
    const name = this.runtime.commandName(call);
    if (name !== 'run_commands' && !(name === 'run_command' && child === null)) return null;
    const result = await this.outputs.read(session, call, child, name === 'run_commands' && child === null);
    this.active(id);
    return result;
  }

  document(scope: MemoryScope, edit?: {session: unknown; text:string; revision:string}): Promise<MemoryDoc> {
    return this.exclusive(() => {
      const {session, agentId, effectiveScope} = this.runtime;
      const identity = scope === 'project' ? scope : agentId && 'agent:' + agentId;
      if (edit) {
        this.active(edit.session);
        if (!this.runtime.ready) throw new Conflict('Wait for the current operation before saving memory.');
        const document = this.memory.write(scope, agentId, effectiveScope, edit.text, edit.revision);
        this.events.changed();
        return {...document, identity};
      }
      if (!session || !agentId) return {scope, identity, available:false, writable:false, text:'', revision:'',
        reason:'Open a session to inspect its memory.'};
      return {...this.memory.read(scope, agentId, effectiveScope), identity};
    });
  }
}
