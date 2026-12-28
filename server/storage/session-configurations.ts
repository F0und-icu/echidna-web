import {createHash} from 'node:crypto';
import {constants,fsyncSync,lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import {stringify} from 'smol-toml';
import {configTable,parseConfig,rebasePaths} from '../config.js';
import {configuredVision,providerSelection,runtimeSettings} from '../settings/composer.js';
import type {ComposerSelection,VisionSelection,MediaSettings,RuntimeSettings} from '../../shared/composer.js';
import {mediaSettings} from '../settings/media.js';
import {ConfigurationFile} from './configuration.js';
import {directoryChildren,directoryFlags,hasCode,ProjectFiles,removeDirectoryChild,unlinkChild} from './project-files.js';
import {BadRequest,Conflict} from '../errors.js';

export interface ConfigSnapshot {bytes:Buffer; origin:string; archived:boolean}
export interface RunningConfiguration {config:string;startupAgent?:string;selections:ReadonlyMap<string,ComposerSelection>;vision:VisionSelection|null;media:MediaSettings;runtime:RuntimeSettings;close():void}

export function withAgentSource(snapshot: ConfigSnapshot, manifest: string | null): ConfigSnapshot {
  const config = parseConfig(snapshot.bytes);
  if (manifest === null) delete config.agent_definition;
  else config.agent_definition = manifest;
  return {...snapshot, bytes:Buffer.from(stringify(config))};
}

export class SessionConfigurations {
  private readonly root: string;
  constructor(archiveDirectory: string, private readonly startup: string, private readonly binary: string,
              private readonly project: string, private readonly commandMap=false) {
    const directory = join(archiveDirectory, 'session-configuration');
    mkdirSync(directory, {mode:0o700, recursive:true});
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.mode & 0o077) throw new Error('Session configurations require a private directory.');
    this.root = realpathSync(directory);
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

  snapshot(session: string | null, expectedRevision?:string): ConfigSnapshot {
    const {file,archived}=this.selected(session);
    const bytes=archived?Buffer.from(file.read().text):readFileSync(file.info().path);
    // Revisions include the destination path. The driver may still own a different Session.
    if(expectedRevision!==undefined&&file.revision(bytes)!==expectedRevision)
      throw new Conflict('The saved settings changed before the session could reopen.');
    return {bytes,origin:file.origin,archived};
  }

  prepareRemoval(session:string,files:ProjectFiles,pending:boolean):()=>void {
    const root=files.directory(this.root),name=basename(this.directory(session));
    let directory:number;
    try {directory=files.entry(root,name,directoryFlags);}
    catch(error){if(hasCode(error,'ENOENT'))return ()=>{};throw error;}
    const entries=directoryChildren(directory);
    if(entries.some(entry=>entry!=='origin'&&entry!=='settings.toml')||(!pending&&entries.length!==2)) {
      throw new BadRequest('The Session configuration directory has unexpected contents. Nothing was deleted.');
    }
    for(const entry of entries)files.entry(directory,entry,constants.O_RDONLY);
    return ()=>{
      for(const entry of entries)unlinkChild(directory,entry);
      fsyncSync(directory);
      removeDirectoryChild(root,name);
      fsyncSync(root);
    };
  }

  prepare(snapshot:ConfigSnapshot,reload?:{applied:ConfigSnapshot;running:RunningConfiguration}):RunningConfiguration {
    const config=parseConfig(snapshot.bytes),active=config.active_agent_profile;
    if(typeof active!=='string')throw new Error('Session configuration requires an active model profile.');
    if(reload) {
      // Resume and /agent use can bind a different Agent from the CLI's
      // startup file. Keep that binding on disk. Only stage the original
      // launch path for /model reload, which cannot change either source.
      if(snapshot.origin!==reload.applied.origin||config.agent_definition!==parseConfig(reload.applied.bytes).agent_definition)
        throw new Conflict('Changing the Agent definition requires reopening the Session.');
      if(reload.running.startupAgent===undefined)delete config.agent_definition;
      else config.agent_definition=reload.running.startupAgent;
    }
    const profile=configTable(configTable(config.agent_profiles)[active]),providers=configTable(config.providers);
    const selections=new Map<string,ComposerSelection>();
    for(const role of profile.vision===undefined?['primary']:['primary','vision']){
      const name=profile[role];if(typeof name!=='string')throw new Error('Session configuration requires a provider for '+role+'.');
      const selected=providerSelection(config,configTable(providers[name]));if(selected)selections.set(role,selected);
    }
    const vision=profile.vision_mode===undefined?null:configuredVision(config,profile).selection;
    rebasePaths(config,snapshot.origin);
    const startupAgent=config.agent_definition;
    if(startupAgent!==undefined&&typeof startupAgent!=='string')throw new BadRequest('Expected an Agent definition path.');
    const directory=mkdtempSync(join(this.root,'.running-')),path=join(directory,'settings.toml');
    try {writeFileSync(path,stringify(config),{mode:0o600});}
    catch(error){rmSync(directory,{recursive:true,force:true});throw error;}
    return {config:path,startupAgent,selections,vision,media:mediaSettings(config,profile),runtime:runtimeSettings(config,this.commandMap),close:()=>rmSync(directory,{recursive:true,force:true})};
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
