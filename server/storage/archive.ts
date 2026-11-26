import {randomUUID} from 'node:crypto';
import {closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {RequestDetail, RequestSummary, SessionSummary, TokenCounts, Usage} from '../../shared/workbench.js';
import type {DailyUsage, DailyUsageDay} from '../../shared/usage.js';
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
    method TEXT, path TEXT, headers TEXT NOT NULL DEFAULT '{}', body TEXT, model TEXT,
    PRIMARY KEY (session, id)
  );
  CREATE TABLE IF NOT EXISTS usages (
    session TEXT NOT NULL REFERENCES sessions(id), audit_id TEXT NOT NULL, request_id TEXT,
    time TEXT NOT NULL, role TEXT NOT NULL, counts TEXT NOT NULL, model TEXT,
    PRIMARY KEY (session, audit_id),
    FOREIGN KEY (session, request_id) REFERENCES requests(session, id)
  );`;

// Captures include malformed or incomplete bodies. Only a string on the original wire names its model.
const wireModel = `CASE WHEN json_valid(body) THEN CASE WHEN json_type(body, '$.model') = 'text'
  AND trim(json_extract(body, '$.model')) != '' THEN json_extract(body, '$.model') END END`;

function emptyDay(): DailyUsageDay {
  return {requests:0, reports:0, input_tokens:0, output_tokens:0, cached_input_tokens:null, reasoning_output_tokens:null};
}

export function displayTitle(text: string) {
  const preview = [...text.trim().replace(/\s+/gu, ' ')];
  return preview.length > 52 ? preview.slice(0, 51).join('') + '…' : preview.join('');
}

export class Archive {
  readonly directory: string;
  private readonly db: DatabaseSync;
  private lastMicros = 0;

  constructor(path: string, readOnly = false) {
    const directory = this.directory = dirname(path);
    if(!readOnly)mkdirSync(directory, {mode:0o700, recursive:true});
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.mode & 0o077) throw new Error('The display cache requires a private directory (mode 0700).');
    const fd = openSync(path, (readOnly?constants.O_RDONLY:constants.O_RDWR | constants.O_CREAT) | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      if (!fstatSync(fd).isFile()) throw new Error('The display database must be a regular file.');
      if(!readOnly)fchmodSync(fd, 0o600);
    } finally { closeSync(fd); }
    this.db = new DatabaseSync(path,{readOnly});
    if(readOnly)return;
    try {
      this.db.exec(schema + 'BEGIN IMMEDIATE;');
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('requests') WHERE name = 'model'").get()) {
        this.db.exec(`ALTER TABLE requests ADD COLUMN model TEXT;
          UPDATE requests SET model = ${wireModel} WHERE method = 'POST';`);
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('usages') WHERE name = 'model'").get()) {
        this.db.exec('ALTER TABLE usages ADD COLUMN model TEXT;');
      }
      this.db.exec(`CREATE INDEX IF NOT EXISTS post_time ON requests(unixepoch(time)) WHERE method = 'POST';
        CREATE INDEX IF NOT EXISTS usage_time ON usages(unixepoch(time)); COMMIT;`);
    } catch (error) { this.db.close(); throw error; }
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
    const title = displayTitle(text);
    if (!title) return;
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
    const row = this.db.prepare(`WITH captured(body) AS (VALUES (?))
      UPDATE requests SET (body,model) = (SELECT body,${wireModel} FROM captured), method = ?, path = ?, headers = ?,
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

  hasCapturedPrompt(session:string):boolean {
    return this.db.prepare('SELECT 1 FROM requests WHERE session = ? AND body IS NOT NULL LIMIT 1').get(session)!==undefined;
  }

  request(session: string | null, id: string): RequestDetail | null {
    const row = this.db.prepare(`SELECT id, role, state, time, detail_revision, body, method, path, headers
      FROM requests WHERE session = ? AND id = ?`).get(session, id) as unknown as (Omit<RequestDetail,'headers'> & {headers:string}) | undefined;
    return row ? {...row, headers:JSON.parse(row.headers)} : null;
  }

  usage(session: string, auditId: string, requestId: string | null, time: string, role: string, counts: TokenCounts, model: string | null = null) {
    const {input_tokens, output_tokens, cached_input_tokens, reasoning_output_tokens} = counts;
    this.db.prepare(`INSERT INTO usages (session, audit_id, request_id, time, role, counts, model) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session, audit_id) DO UPDATE SET request_id = coalesce(excluded.request_id, usages.request_id),
      time = excluded.time, role = excluded.role, model = coalesce(usages.model, excluded.model),
      counts = excluded.counts`).run(session, auditId, requestId, time, role,
        JSON.stringify({input_tokens, output_tokens, cached_input_tokens, reasoning_output_tokens}), model);
  }

  usages(session: string | null): Usage[] {
    const rows = this.db.prepare('SELECT audit_id, request_id, time, role, counts FROM usages WHERE session = ? ORDER BY rowid')
      .all(session) as unknown as (Omit<Usage,keyof TokenCounts> & {counts:string})[];
    return rows.map(({counts,...row}) => ({...row,...JSON.parse(counts) as TokenCounts}));
  }

  usageAuditIds(session: string): string[] {
    return this.db.prepare('SELECT audit_id FROM usages WHERE session = ? ORDER BY rowid').all(session).map(row => row.audit_id as string);
  }

  dailyUsage(days: number, timeZone: string, now = new Date()): DailyUsage {
    const calendar = new Intl.DateTimeFormat('sv-SE', {timeZone, year:'numeric', month:'2-digit', day:'2-digit'});
    // Increment civil dates on a UTC calendar. A local day can contain 23 or 25 hours.
    const dayMs = 86_400_000, last = Date.parse(calendar.format(now) + 'T00:00:00Z');
    const first = last - (days - 1) * dayMs;
    const dates = Array.from({length:days}, (_, i) => new Date(first + i * dayMs).toISOString().slice(0,10));
    const indexes = new Map(dates.map((date, i) => [date,i]));
    const models = new Map<string | null, DailyUsageDay[]>();
    // The indexed UTC interval covers every local offset. Then assign each observation its exact civil date.
    const observations = this.db.prepare(`SELECT time, model, NULL AS counts FROM requests
        WHERE method = 'POST' AND unixepoch(time) BETWEEN :start AND :end
      UNION ALL SELECT u.time, coalesce(r.model, u.model), u.counts FROM usages u LEFT JOIN requests r
        ON r.session = u.session AND r.id = u.request_id AND r.method = 'POST'
        WHERE unixepoch(u.time) BETWEEN :start AND :end`);
    const rows = observations.iterate({start:first / 1000 - 86_400, end:Math.ceil(now.getTime() / 1000)});
    for (const row of rows) {
      const time = new Date(row.time as string);
      if (time > now) continue;
      const index = indexes.get(calendar.format(time));
      if (index === undefined) continue;
      const model = row.model as string | null;
      let totals = models.get(model);
      if (!totals) { totals = dates.map(emptyDay); models.set(model, totals); }
      const day = totals[index];
      if (row.counts === null) { day.requests++; continue; }
      const counts = JSON.parse(row.counts as string) as TokenCounts;
      day.input_tokens += counts.input_tokens;
      day.output_tokens += counts.output_tokens;
      for (const key of ['cached_input_tokens','reasoning_output_tokens'] as const) {
        day[key] = counts[key] == null || (day.reports > 0 && day[key] === null) ? null : (day[key] ?? 0) + counts[key];
      }
      day.reports++;
    }
    return {time_zone:timeZone, dates, models:[...models].map(([model, days]) => ({model, days}))};
  }

  close() { this.db.close(); }
}
