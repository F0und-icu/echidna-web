import {constants as fs, fstatSync} from 'node:fs';
import type {Message} from '../../shared/conversation.js';
import {BadRequest} from '../errors.js';
import {ProjectFiles} from '../storage/project-files.js';
import {sessionEventFile} from '../storage/session-events.js';
import {jsonCommand} from './process.js';
import {historyFromExport} from './session-history.js';

function identity(fd:number) {
  const stat=fstatSync(fd,{bigint:true});
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
}

/** Historical display projections only. Native resume still validates its full source. */
export class HistoryCache {
  private readonly entries=new Map<string,{version:string;messages:Promise<Message[]>}>();
  constructor(private readonly binary:string,private readonly project:string) {}

  forget(session:string) {this.entries.delete(session);}

  private version(session:string) {
    const files=new ProjectFiles();
    try {
      const control=files.control(this.project);
      return [identity(control),identity(sessionEventFile(files,control,session)),
        identity(files.entry(control,'research.jsonl',fs.O_RDONLY))].join('|');
    } finally {files.close();}
  }

  async read(session:string,config:string):Promise<Message[]> {
    let version:string;
    try {version=this.version(session);}
    catch(error){this.entries.delete(session);throw error;}
    let entry=this.entries.get(session);
    if(!entry||entry.version!==version) {
      const messages=jsonCommand(this.binary,this.project,config,['session','export','--format','json',session]).then(data=>{
        if(data.session_id!==session)throw new BadRequest('Session export returned a different session.');
        const messages=historyFromExport(data);
        // A concurrently appended source is usable as this observed snapshot, but not reusable.
        if(this.version(session)!==version&&this.entries.get(session)===entry)this.entries.delete(session);
        return messages;
      }).catch(error=>{if(this.entries.get(session)===entry)this.entries.delete(session);throw error;});
      entry={version,messages};
    }
    this.entries.delete(session);
    this.entries.set(session,entry);
    if(this.entries.size>4)this.entries.delete(this.entries.keys().next().value!);
    // TurnDisplay mutates its messages as new native frames arrive.
    return structuredClone(await entry.messages);
  }
}
