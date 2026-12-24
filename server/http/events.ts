import type {ServerResponse} from 'node:http';

/** The browser fetches state on revision changes. Slow tabs only need the latest revision. */
export class WorkspaceEvents {
  revision = 0;
  private clients = new Map<ServerResponse, number>();
  private flushTimer?: NodeJS.Timeout;
  private heartbeat?: NodeJS.Timeout;
  constructor(private readonly onChange?:()=>void) {}

  changed = () => {
    this.revision++;
    this.onChange?.();
    if (this.clients.size && !this.flushTimer) this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      for (const client of this.clients.keys()) this.flush(client);
    }, 80);
  };

  private flush(client: ServerResponse) {
    if (this.clients.get(client) !== this.revision && !client.writableNeedDrain) {
      this.clients.set(client, this.revision);
      client.write('event: change\ndata: ' + this.revision + '\n\n');
    }
  }

  subscribe(client: ServerResponse) {
    this.clients.set(client, -1);
    this.flush(client);
    client.on('drain', () => this.flush(client));
    client.once('close', () => {
      this.clients.delete(client);
      if (!this.clients.size) {
        clearInterval(this.heartbeat);
        this.heartbeat = undefined;
      }
    });
    this.heartbeat ??= setInterval(() => {
      for (const tab of this.clients.keys()) if (!tab.writableNeedDrain) tab.write(': keep-alive\n\n');
    }, 15_000);
  }

  close() {
    clearTimeout(this.flushTimer);
    clearInterval(this.heartbeat);
    for (const client of this.clients.keys()) client.end();
    this.clients.clear();
  }

  projectReset() {
    for (const client of this.clients.keys()) client.write('event: reset\ndata: project\n\n');
    this.close();
  }
}
