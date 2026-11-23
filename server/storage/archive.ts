import {randomUUID} from 'node:crypto';
import {closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {RequestDetail, RequestSummary, SessionSummary, TokenCounts, Usage} from '../../shared/workbench.js';
import {displayHeaders, type Wire} from '../provider/observation.js';

// Existing workspaces use this schema. Transcripts remain in the CLI's session store.
const schema = `
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, title TEXT, updated TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS requests (
    session TEXT NOT NULL REFERENCES sessions(id), id TEXT NOT NULL,
    role TEXT NOT NULL, state TEXT NOT NULL, time TEXT NOT NULL,
    detail_revision INTEGER NOT NULL DEFAULT 0,
    method TEXT, path TEXT, headers TEXT NOT NULL DEFAULT '{}', body TEXT,
    PRIMARY KEY (session, id)
  );
  CREATE TABLE IF NOT EXISTS usages (
    session TEXT NOT NULL REFERENCES sessions(id), audit_id TEXT NOT NULL, request_id TEXT,
    time TEXT NOT NULL, role TEXT NOT NULL, counts TEXT NOT NULL,
    PRIMARY KEY (session, audit_id),
    FOREIGN KEY (session, request_id) REFERENCES requests(session, id)
  );`;

export class Archive {
  private readonly db: DatabaseSync;
  private lastMicros = 0;

  constructor(path: string) {
    const directory = dirname(path);
    mkdirSync(directory, {mode:0o700, recursive:true});
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.mode & 0o077) throw new Error('The display cache requires a private directory (mode 0700).');
    const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      if (!fstatSync(fd).isFile()) throw new Error('The display database must be a regular file.');
      fchmodSync(fd, 0o600);
    } finally { closeSync(fd); }
    this.db = new DatabaseSync(path);
    try { this.db.exec(schema); } catch (error) { this.db.close(); throw error; }
  }

  private timestamp(): string {
    this.lastMicros = Math.max(Date.now() * 1000, this.lastMicros + 1);
    const iso = new Date(Math.floor(this.lastMicros / 1000)).toISOString();
    return iso.slice(0, -1) + String(this.lastMicros % 1000).padStart(3, '0') + '+00:00';
  }

  session(id: string) {
    this.db.prepare(`INSERT INTO sessions (id, updated) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET updated = excluded.updated`).run(id, this.timestamp());
  }

  title(session: string, text: string) {
    const preview = [...text.trim().replace(/\s+/gu, ' ')];
    if (!preview.length) return;
    const title = preview.length > 52 ? preview.slice(0, 51).join('') + '…' : preview.join('');
    const row = this.db.prepare('UPDATE sessions SET title = coalesce(title, ?), updated = ? WHERE id = ?')
      .run(title, this.timestamp(), session);
    if (row.changes !== 1) throw new Error('Unknown session.');
  }

  recents(): SessionSummary[] {
    return this.db.prepare('SELECT id, coalesce(title, id) AS title, updated FROM sessions ORDER BY updated DESC, rowid DESC')
      .all() as unknown as SessionSummary[];
  }

  addRequest(session: string, role: string, state: string, time: string): string {
    const id = randomUUID().replaceAll('-', '');
    this.db.prepare('INSERT INTO requests (session, id, role, state, time) VALUES (?, ?, ?, ?, ?)').run(session, id, role, state, time);
    return id;
  }

  capture(session: string, id: string, wire: Pick<Wire, 'body'|'method'|'path'|'headers'>) {
    const row = this.db.prepare(`UPDATE requests SET body = ?, method = ?, path = ?, headers = ?,
      detail_revision = detail_revision + 1 WHERE session = ? AND id = ?`)
      .run(wire.body, wire.method, wire.path, JSON.stringify(displayHeaders(wire.headers)), session, id);
    if (row.changes !== 1) throw new Error('Unknown request in this session.');
  }

  sample(session: string, id: string, state: string) {
    const row = this.db.prepare('UPDATE requests SET state = ? WHERE session = ? AND id = ?').run(state, session, id);
    if (row.changes !== 1) throw new Error('Unknown request in this session.');
  }

  requests(session: string | null): RequestSummary[] {
    return this.db.prepare('SELECT id, role, state, time, detail_revision FROM requests WHERE session = ? ORDER BY rowid')
      .all(session) as unknown as RequestSummary[];
  }

  request(session: string | null, id: string): RequestDetail | null {
    const row = this.db.prepare(`SELECT id, role, state, time, detail_revision, body, method, path, headers
      FROM requests WHERE session = ? AND id = ?`).get(session, id) as unknown as (Omit<RequestDetail,'headers'> & {headers:string}) | undefined;
    return row ? {...row, headers:JSON.parse(row.headers)} : null;
  }

  usage(session: string, auditId: string, requestId: string | null, time: string, role: string, counts: TokenCounts) {
    const {input_tokens, output_tokens, cached_input_tokens, reasoning_output_tokens} = counts;
    this.db.prepare(`INSERT INTO usages (session, audit_id, request_id, time, role, counts) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(session, audit_id) DO UPDATE SET request_id = excluded.request_id, time = excluded.time,
      role = excluded.role, counts = excluded.counts`).run(session, auditId, requestId, time, role,
        JSON.stringify({input_tokens, output_tokens, cached_input_tokens, reasoning_output_tokens}));
  }

  usages(session: string | null): Usage[] {
    const rows = this.db.prepare('SELECT audit_id, request_id, time, role, counts FROM usages WHERE session = ? ORDER BY rowid')
      .all(session) as unknown as (Omit<Usage,keyof TokenCounts> & {counts:string})[];
    return rows.map(({counts,...row}) => ({...row,...JSON.parse(counts) as TokenCounts}));
  }

  close() { this.db.close(); }
}
