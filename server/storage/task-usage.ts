import type {TaskUsage} from '../../shared/usage.js';
import {displayTitle} from './archive.js';
import {ProjectFiles} from './project-files.js';
import {SessionEventCursor, sessionEventFile} from './session-events.js';
import {withoutModelContext} from '../settings/model-context.js';

const selected = 'session.task_context_selected', selectorUsage = 'session.task_selection_usage_recorded';
const inputTime = 'task-input-time:1';
const names = [selected, selectorUsage, inputTime].map(name => Buffer.from(JSON.stringify(name)));

interface DeliveryMap {
  content_items: {provenance:{freshness:{producer_version?:string}; references:{source_event_refs?:string[]}}}[];
}
type LedgerEvent =
  | {event_type: typeof selected; payload: {capture_event_id:string; input_boundary_event_id:string; input_ref:string;
      task_revisions:{task_id:string; goal:string}[]}}
  | {event_type: typeof selectorUsage; payload: {capture_event_id:string; request_audit_event_id:string}}
  | {event_type:'session.request_audit_recorded'; event_id:string; payload:{
      full_context_delivery_map?: DeliveryMap; context_delivery_map?: DeliveryMap}};

export class TaskLedger {
  private readonly titles = new Map<string,string>();
  private readonly taskBySource = new Map<string,string>();
  private readonly sourceByAudit = new Map<string,string>();
  private readonly cursor = new SessionEventCursor();
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly project: string, readonly session: string) {}

  private record(event: LedgerEvent) {
    switch (event.event_type) {
      case selected: {
        // The native selection puts its adopted focus first, followed by any new objectives.
        const {task_revisions:[focus], capture_event_id, input_boundary_event_id, input_ref} = event.payload;
        this.titles.delete(focus.task_id);
        this.titles.set(focus.task_id, displayTitle(withoutModelContext(focus.goal)));
        this.taskBySource.set(capture_event_id, focus.task_id);
        this.taskBySource.set(JSON.stringify([input_boundary_event_id,input_ref]), focus.task_id);
        break;
      }
      case selectorUsage:
        this.sourceByAudit.set(event.payload.request_audit_event_id, event.payload.capture_event_id);
        break;
      case 'session.request_audit_recorded': {
        // The native task-input-time:1 provenance cites [accepted boundary, input History event].
        // A referenced prior task in ordinary history is not evidence for charging this request.
        const map = event.payload.full_context_delivery_map ?? event.payload.context_delivery_map;
        const anchor = map?.content_items.find(item => item.provenance.freshness.producer_version === inputTime);
        const refs = anchor?.provenance.references.source_event_refs;
        if (refs?.length === 2) this.sourceByAudit.set(event.event_id, JSON.stringify(refs));
        break;
      }
    }
  }

  async read(auditIds: string[]): Promise<TaskUsage> {
    // Only billing readers share this cursor; a long initial read never queues a chat submission.
    const scan = this.pending.then(async () => {
      const files = new ProjectFiles();
      try {
        const fd = sessionEventFile(files, files.control(this.project), this.session);
        await this.cursor.scan(fd, names, line => this.record(JSON.parse(line.toString('utf8')) as LedgerEvent));
      } finally { files.close(); }
    });
    this.pending = scan.catch(() => {});
    await scan;
    const tasks = new Map([...this.titles].map(([id,title]) => [id,{id,title,audit_ids:[] as string[]}]));
    for (const audit of auditIds) {
      const source = this.sourceByAudit.get(audit);
      const task = source && this.taskBySource.get(source);
      if (task) tasks.get(task)!.audit_ids.push(audit);
    }
    return {session:this.session, tasks:[...tasks.values()]};
  }
}
