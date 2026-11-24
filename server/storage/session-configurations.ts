import {createHash} from 'node:crypto';
import {lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {stringify} from 'smol-toml';
import {parseConfig} from '../config.js';
import {ConfigurationFile} from './configuration.js';

export interface ConfigSnapshot {bytes:Buffer; origin:string; archived:boolean}

export function withAgentSource(snapshot: ConfigSnapshot, manifest: string | null): ConfigSnapshot {
  const config = parseConfig(snapshot.bytes);
  if (manifest === null) delete config.agent_definition;
  else config.agent_definition = manifest;
  return {...snapshot, bytes:Buffer.from(stringify(config))};
}

export class SessionConfigurations {
  private readonly root: string;
  constructor(archiveDirectory: string, private readonly startup: string, private readonly binary: string,
              private readonly project: string) {
    this.root = join(archiveDirectory, 'session-configuration');
    mkdirSync(this.root, {mode:0o700, recursive:true});
    const info = lstatSync(this.root);
    if (!info.isDirectory() || info.mode & 0o077) throw new Error('Session configurations require a private directory.');
  }

  private directory(session: string) {
    return join(this.root, createHash('sha256').update(session).digest('hex'));
  }

  snapshot(session: string | null): ConfigSnapshot {
    if (session !== null) {
      const dir = this.directory(session);
      const info = lstatSync(dir, {throwIfNoEntry:false});
      if (info) {
        if (!info.isDirectory() || info.mode & 0o077) throw new Error('The session configuration directory is not private.');
        const origin = readFileSync(join(dir, 'origin'), 'utf8');
        const file = new ConfigurationFile(join(dir, 'settings.toml'), this.binary, this.project, origin);
        return {bytes:Buffer.from(file.read().text), origin, archived:true};
      }
    }
    return {bytes:readFileSync(this.startup), origin:dirname(this.startup), archived:false};
  }

  // New session IDs are assigned by the CLI. Publish the exact bytes it started with and their
  // original path base together, including when an older CLI session first opens in the workbench.
  bind(session: string, snapshot: ConfigSnapshot) {
    const dir = this.directory(session);
    if (!lstatSync(dir, {throwIfNoEntry:false})) {
      const staging = mkdtempSync(join(this.root, '.binding-'));
      try {
        writeFileSync(join(staging, 'origin'), snapshot.origin, {mode:0o600});
        writeFileSync(join(staging, 'settings.toml'), snapshot.bytes, {mode:0o600});
        renameSync(staging, dir);
      } finally { rmSync(staging, {recursive:true, force:true}); }
    }
    return new ConfigurationFile(join(dir, 'settings.toml'), this.binary, this.project, snapshot.origin);
  }
}
