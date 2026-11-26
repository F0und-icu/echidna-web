import {createHash} from 'node:crypto';
import {lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {stringify} from 'smol-toml';
import {configTable,parseConfig,rebasePaths} from '../config.js';
import {configuredVision,providerSelection} from '../settings/composer.js';
import type {ComposerSelection,VisionSelection} from '../../shared/composer.js';
import {ConfigurationFile} from './configuration.js';

export interface ConfigSnapshot {bytes:Buffer; origin:string; archived:boolean}
export interface RunningConfiguration {config:string;selections:ReadonlyMap<string,ComposerSelection>;vision:VisionSelection|null;close():void}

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

  selected(session: string | null): {file:ConfigurationFile;archived:boolean} {
    if (session !== null) {
      const dir = this.directory(session);
      const info = lstatSync(dir, {throwIfNoEntry:false});
      if (info) {
        if (!info.isDirectory() || info.mode & 0o077) throw new Error('The session configuration directory is not private.');
        const origin = readFileSync(join(dir, 'origin'), 'utf8');
        const file = new ConfigurationFile(join(dir, 'settings.toml'), this.binary, this.project, origin);
        return {file,archived:true};
      }
    }
    return {file:new ConfigurationFile(this.startup,this.binary,this.project),archived:false};
  }

  snapshot(session: string | null): ConfigSnapshot {
    const {file,archived}=this.selected(session);
    return {bytes:archived?Buffer.from(file.read().text):readFileSync(file.info().path),origin:file.origin,archived};
  }

  prepare(snapshot:ConfigSnapshot):RunningConfiguration {
    const config=parseConfig(snapshot.bytes),active=config.active_agent_profile;
    if(typeof active!=='string')throw new Error('Session configuration requires an active model profile.');
    const profile=configTable(configTable(config.agent_profiles)[active]),providers=configTable(config.providers);
    const selections=new Map<string,ComposerSelection>();
    for(const role of profile.vision===undefined?['primary']:['primary','vision']){
      const name=profile[role];if(typeof name!=='string')throw new Error('Session configuration requires a provider for '+role+'.');
      const selected=providerSelection(config,configTable(providers[name]));if(selected)selections.set(role,selected);
    }
    const vision=profile.vision_mode===undefined?null:configuredVision(config,profile).selection;
    rebasePaths(config,snapshot.origin);
    const directory=mkdtempSync(join(this.root,'.running-')),path=join(directory,'settings.toml');
    try {writeFileSync(path,stringify(config),{mode:0o600});}
    catch(error){rmSync(directory,{recursive:true,force:true});throw error;}
    return {config:path,selections,vision,close:()=>rmSync(directory,{recursive:true,force:true})};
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
