import {constants as fs, fstatSync,statSync} from 'node:fs';
import type {Message} from '../../shared/conversation.js';
import {BadRequest} from '../errors.js';
import {ProjectFiles} from '../storage/project-files.js';
import {sessionEventFile} from '../storage/session-events.js';
import {jsonCommand} from './process.js';
import {historyFromExport} from './session-history.js';
import type {Archive} from '../storage/archive.js';

function identity(fd:number) {
  const stat=fstatSync(fd,{bigint:true});
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
}

/** Historical display projections only. Native resume still validates its full source. */
export class HistoryCache {
  // All chat drivers of this project share the native Session index.
  sessions = new Set<string>();
  private readonly entries=new Map<string,{version:string;messages:Promise<Message[]>}>();
  constructor(private readonly binary:string,private readonly project:string,
    private readonly withArchive?:<T>(read:(archive:Archive)=>T,write?:boolean)=>T) {}

  forget(session:string) {this.entries.delete(session);this.withArchive?.(archive=>archive.forgetTranscript(session),true);}

  binaryVersion() {
    const binary=statSync(this.binary,{bigint:true});
    return [binary.dev,binary.ino,binary.size,binary.mtimeNs,binary.ctimeNs].join(':');
  }

  sourceVersion(session:string) {
    const files=new ProjectFiles();
    try {
      const control=files.control(this.project);
      const directory=fstatSync(control,{bigint:true});
      // Unrelated files under the control directory do not change a transcript.
      return ['1',directory.dev,directory.ino,this.binaryVersion(),
        identity(sessionEventFile(files,control,session)),
        identity(files.entry(control,'research.jsonl',fs.O_RDONLY))].join('|');
    } finally {files.close();}
  }

  remember(session:string,version:string|undefined,transcript:unknown[]) {
    const messages=historyFromExport({transcript});
    this.withArchive?.(archive=>archive.restoreMedia(session,transcript),true);
    if(version===undefined||this.sourceVersion(session)!==version)return messages;
    this.withArchive?.(archive=>archive.cacheTranscript(session,version,transcript),true);
    this.keep(session,{version,messages:Promise.resolve(messages)});
    return messages;
  }

  private keep(session:string,entry:{version:string;messages:Promise<Message[]>}) {
    this.entries.delete(session);this.entries.set(session,entry);
    if(this.entries.size>4)this.entries.delete(this.entries.keys().next().value!);
  }

  async read(session:string,config:string):Promise<Message[]> {
    return structuredClone((await this.view(session,config)).messages) as Message[];
  }

  // A cold switch is already starting native Resume. A cache miss here
  // must never launch a second replay via session export.
  preview(session:string):Message[]|null {
    const version=this.sourceVersion(session);
    const stored=this.withArchive?.(archive=>archive.transcript(session,version));
    return stored===undefined?null:historyFromExport({transcript:stored});
  }

  /** Immutable display projection for HTTP readers; mutable TurnDisplay uses read(). */
  async view(session:string,config:string):Promise<{version:string;messages:readonly Message[]}> {
    let version:string;
    try {version=this.sourceVersion(session);}
    catch(error){this.entries.delete(session);throw error;}
    let entry=this.entries.get(session);
    if(!entry||entry.version!==version) {
      const stored=this.withArchive?.(archive=>archive.transcript(session,version));
      if(stored!==undefined) {
        this.withArchive?.(archive=>archive.restoreMedia(session,stored),true);
        const messages=historyFromExport({transcript:stored});
        this.keep(session,{version,messages:Promise.resolve(messages)});
        return {version,messages};
      }
      const messages=jsonCommand(this.binary,this.project,config,['session','export','--format','json',session]).then(data=>{
        if(data.session_id!==session)throw new BadRequest('Session export returned a different session.');
        const messages=historyFromExport(data);
        this.withArchive?.(archive=>archive.restoreMedia(session,data.transcript as unknown[]),true);
        // A concurrently appended source is usable as this observed snapshot, but not reusable.
        if(this.sourceVersion(session)!==version) {
          if(this.entries.get(session)===entry)this.entries.delete(session);
        } else this.withArchive?.(archive=>archive.cacheTranscript(session,version,data.transcript as unknown[]),true);
        return messages;
      }).catch(error=>{if(this.entries.get(session)===entry)this.entries.delete(session);throw error;});
      entry={version,messages};
    }
    this.keep(session,entry);
    return {version,messages:await entry.messages};
  }
}
