import {createHash} from 'node:crypto';
import {constants,createReadStream,fstatSync} from 'node:fs';
import {mkdtemp,rename,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join,relative,resolve,sep} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {createWriteStream} from 'node:fs';
import {Transform} from 'node:stream';
import {BadRequest} from '../errors.js';
import {jsonCommand} from '../cli/process.js';
import {mediaReference} from '../cli/protocol.js';
import {ProjectFiles,directoryFlags} from './project-files.js';

export interface MediaFile {path:string; hash:string; bytes:number; type:string; name:string}

export function mediaType(bytes:Buffer):string {
  if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
  if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
  if(/^GIF8[79]a/.test(bytes.toString('ascii',0,6)))return 'image/gif';
  if(bytes.toString('ascii',0,4)==='RIFF') {
    if(bytes.toString('ascii',8,12)==='WEBP')return 'image/webp';
    if(bytes.toString('ascii',8,12)==='WAVE')return 'audio/wav';
  }
  if(bytes.toString('ascii',0,4)==='OggS')return 'audio/ogg';
  if(bytes.toString('ascii',0,4)==='fLaC')return 'audio/flac';
  if(bytes[0]===255&&(bytes[1]&0xf6)===0xf0)return 'audio/aac';
  if(bytes.toString('ascii',0,3)==='ID3'||bytes[0]===255&&(bytes[1]&0xe0)===0xe0)return 'audio/mpeg';
  if(bytes.toString('ascii',4,8)==='ftyp')return 'audio/mp4';
  if(/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/.test(bytes.toString('utf8')))return 'image/svg+xml';
  throw new BadRequest('This file is not a supported image or audio file.');
}

/** Disposable immutable bytes, shared by both web workspaces; native files stay authoritative. */
export class MediaFiles {
  private directory?:Promise<string>;
  private readonly artifacts=new Map<string,Promise<MediaFile>>();
  private readonly paths=new Map<string,{version:string;file:Promise<MediaFile>}>();
  private root(){return this.directory??=mkdtemp(join(tmpdir(),'echidna-media-'));}

  async read(binary:string,project:string,config:string,session:string,source:string):Promise<MediaFile> {
    if(source.startsWith('artifact:')) {
      const artifact=source.slice(9),key=JSON.stringify([project,session,artifact]);
      let entry=this.artifacts.get(key);
      if(!entry) {
        entry=this.artifact(binary,project,config,session,artifact).catch(error=>{this.artifacts.delete(key);throw error;});
        this.artifacts.set(key,entry);
      }
      return entry;
    }
    if(!source||source.includes('\0')||/^[a-z][a-z\d+.-]*:/i.test(source))throw new BadRequest('Expected a local project media path.');
    const path=resolve(project,source),within=relative(project,path);
    if(within==='..'||within.startsWith('..'+sep)||within.split(sep).some(part=>part==='.echidna'||part==='.cyber-agent'))throw new BadRequest('Media paths must stay inside this project.');
    const files=new ProjectFiles();
    try {
      const parts=within.split(sep),name=parts.pop()!;
      let directory=files.directory(project);for(const part of parts)directory=files.entry(directory,part,directoryFlags);
      const fd=files.entry(directory,name,constants.O_RDONLY),info=fstatSync(fd);
      const version=[info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs].join(':');
      const existing=this.paths.get(path);if(existing?.version===version)return existing.file;
      const work=this.snapshot(createReadStream('',{fd,autoClose:false}),basename(path)).catch(error=>{this.paths.delete(path);throw error;});
      this.paths.set(path,{version,file:work});
      return await work;
    } finally {files.close();}
  }

  private async snapshot(input:NodeJS.ReadableStream,name:string,expected?:{hash:string;bytes:number;type:string}):Promise<MediaFile> {
    const root=await this.root(),temp=await mkdtemp(join(root,'read-')),path=join(temp,'bytes'),hash=createHash('sha256');
    let bytes=0,head=Buffer.alloc(0);
    try {
      await pipeline(input,new Transform({transform(chunk:Buffer,_encoding,done){
        bytes+=chunk.length;hash.update(chunk);if(head.length<512)head=Buffer.concat([head,chunk.subarray(0,512-head.length)]);done(null,chunk);
      }}),createWriteStream(path,{flags:'wx',mode:0o600}));
      const digest=hash.digest('hex'),type=expected?.type??mediaType(head);
      if(expected&&(digest!==expected.hash||bytes!==expected.bytes))throw new Error('Native media bytes do not match the Artifact.');
      const stored=join(root,digest);await rename(path,stored);
      return {path:stored,hash:digest,bytes,type,name};
    } finally {await rm(temp,{recursive:true,force:true});}
  }

  private async artifact(binary:string,project:string,config:string,session:string,id:string) {
    const root=await this.root(),temporary=await mkdtemp(join(root,'native-')),path=join(temporary,'media');
    try {
      // --output also returns the reference. A separate metadata read would replay the Session twice.
      const ref=mediaReference(await jsonCommand(binary,project,config,['session','media',session,id,'--output',path]));
      return await this.snapshot(createReadStream(path),ref.name??id,{hash:ref.blob_id,bytes:ref.size_bytes,type:ref.media_type});
    } finally {await rm(temporary,{recursive:true,force:true});}
  }

  async close(){if(this.directory)await rm(await this.directory,{recursive:true,force:true});}
}
