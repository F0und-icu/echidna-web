import {existsSync, mkdirSync, openSync, closeSync, chmodSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {GraphChange,MissionData, MissionEvent, Worker} from '../../shared/mission.js';
import {BadRequest,Conflict} from '../errors.js';
import {member} from './input.js';

const empty = (): MissionData => ({missions:[], workers:[], items:[], attempts:[], reports:[], lessons:[], evaluations:[],inbox:[]});
function workers(db:DatabaseSync):Worker[] {
  return JSON.parse((db.prepare("SELECT json_extract(data,'$.workers') AS workers FROM state WHERE id=1").get() as {workers:string}).workers);
}

/** Coordinator facts only. Native Session and Receipt records stay in their projects. */
export class MissionStore {
  // Read-only views must not acquire the workspace lease or run recovery.
  private static readOnly<T>(directory:string,initial:T,read:(db:DatabaseSync)=>T):T {
    const path=join(directory,'command','missions.sqlite3');
    if(!existsSync(path))return initial;
    const db=new DatabaseSync(path,{readOnly:true});
    try {return read(db);} finally {db.close();}
  }
  static savedWorkers(directory:string) {return this.readOnly(directory,[],workers);}
  static modelOperation(directory:string,id:string) {
    const missing={operation_id:id,status:'not_recorded'};
    return this.readOnly(directory,missing,db=>{
      const row=db.prepare("SELECT result,error FROM operations WHERE id=? AND json_extract(request,'$.action')='model.apply'")
        .get(id) as {result:string|null;error:string|null}|undefined;
      if(!row)return missing;
      if(row.error!==null)return {operation_id:id,status:'recorded_error',error:row.error};
      if(row.result!==null)return {operation_id:id,status:'completed',result:JSON.parse(row.result)};
      return {operation_id:id,status:'unconfirmed'};
    });
  }
  static snapshot(directory:string) {
    return this.readOnly(directory,{revision:0,data:empty()},db=>{
      const row=db.prepare('SELECT data, (SELECT coalesce(max(sequence),0) FROM events) AS revision FROM state WHERE id=1').get() as {data:string;revision:number};
      // Polling an unchanged revision does not need to decode the project again.
      return {revision:row.revision,get data():MissionData {return JSON.parse(row.data);}};
    });
  }
  private readonly db:DatabaseSync;
  private readonly lease:DatabaseSync;
  constructor(path:string) {
    mkdirSync(dirname(path), {recursive:true,mode:0o700});
    closeSync(openSync(path,'a',0o600));
    chmodSync(path,0o600);
    this.lease=new DatabaseSync(path+'.lease');
    try { this.lease.exec('BEGIN EXCLUSIVE'); }
    catch(error) { this.lease.close(); throw new Conflict('Another command workspace owns this project.',{cause:error}); }
    let database:DatabaseSync|undefined;
    try {
    database = new DatabaseSync(path);
    database.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, request TEXT NOT NULL, result TEXT, error TEXT);`);
    database.prepare('INSERT OR IGNORE INTO state VALUES (1,?)').run(JSON.stringify(empty()));
    this.db=database;
    } catch(error) {database?.close();this.lease.close();throw error;}
  }
  read():MissionData { return JSON.parse((this.db.prepare('SELECT data FROM state WHERE id=1').get() as {data:string}).data); }
  workers() {return workers(this.db);}
  get revision() { return Number((this.db.prepare('SELECT coalesce(max(sequence),0) AS n FROM events').get() as {n:number}).n); }
  events(after=0,mission?:string):MissionEvent[] {
    return (this.db.prepare(`SELECT sequence,json_remove(data,'$.graph') AS data FROM events WHERE sequence > ?
      AND (? IS NULL OR json_extract(data,'$.mission') IS NULL OR json_extract(data,'$.mission')=?) ORDER BY sequence LIMIT 100`)
      .all(after,mission??null,mission??null) as {sequence:number;data:string}[])
      .map(row => ({...JSON.parse(row.data),sequence:row.sequence}));
  }
  static graphChanges(directory:string,mission:string,after:number) {
    const page=this.readOnly(directory,undefined,db=>{
      const exists=db.prepare("SELECT 1 FROM state,json_each(data,'$.missions') m WHERE json_extract(m.value,'$.id')=?").get(mission);
      if(!exists)return;
      const {revision}=db.prepare('SELECT coalesce(max(sequence),0) AS revision FROM events').get() as {revision:number};
      if(after>revision)throw new Conflict('Graph cursor is ahead of this workspace.');
      const rows=db.prepare(`SELECT sequence,g.value AS changes FROM events,json_each(events.data,'$.graph') g
        WHERE sequence>? AND sequence<=? AND g.key=?
        ORDER BY sequence LIMIT 26`).all(after,revision,mission) as {sequence:number;changes:string}[];
      const more=rows.length>25;
      if(more)rows.pop();
      return {mission,cursor:more?rows.at(-1)!.sequence:revision,more,
        changes:rows.flatMap(row=>JSON.parse(row.changes) as GraphChange[])};
    });
    if(!page)throw new BadRequest('Unknown mission: '+mission);
    return page;
  }
  update(kind:string,text:string,refs:{mission?:string;worker?:string;item?:string;changes?:GraphChange[]}, mutate:(data:MissionData)=>void) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const data=this.read();
      mutate(data);
      // A single publication can release tasks in several missions atomically.
      const graph:Record<string,GraphChange[]>=Object.create(null);
      for(const change of refs.changes??[]) {
        const mission=refs.mission??member(data.items,change.item,'task').mission;
        (graph[mission]??=[]).push(change);
      }
      this.db.prepare('UPDATE state SET data=? WHERE id=1').run(JSON.stringify(data));
      this.db.prepare('INSERT INTO events(data) VALUES (?)').run(JSON.stringify({time:new Date().toISOString(),kind,text,
        graph:refs.changes?.length?graph:undefined,mission:refs.mission??null,worker:refs.worker??null,item:refs.item??null}));
      this.db.exec('COMMIT');
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
  }
  begin(id:string,request:string):{reused:false}|{reused:true;result:unknown} {
    const prior=this.db.prepare('SELECT request,result,error FROM operations WHERE id=?').get(id) as
      {request:string;result:string|null;error:string|null}|undefined;
    if(prior) {
      if(prior.request!==request) throw new Conflict('This operation ID was already used for another command.');
      if(prior.error) throw new Conflict(prior.error);
      if(prior.result===null) throw new Conflict('The earlier command has an unconfirmed outcome. Inspect its task and Session before issuing another command.');
      return {reused:true,result:JSON.parse(prior.result)};
    }
    this.db.prepare('INSERT INTO operations(id,request) VALUES (?,?)').run(id,request);
    return {reused:false};
  }
  finish(id:string,result:unknown) { this.db.prepare('UPDATE operations SET result=? WHERE id=?').run(JSON.stringify(result),id); }
  fail(id:string,error:string) { this.db.prepare('UPDATE operations SET error=? WHERE id=?').run(error,id); }
  close() { this.db.close(); this.lease.close(); }
}
