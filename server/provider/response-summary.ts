/** Observe only public summary parts; forwarding the original bytes is the relay's job. */
export type PublishSummary = (key: object, text: string) => void;

const MAX_EVENT_BYTES = 2 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', {fatal:true});
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class ResponseSummaries {
  private pending = '';
  private data: string[] = [];
  private skipLF = false;
  private size = 0;
  private disabled = false;
  private parts = new Map<string, {text: string}>();

  constructor(private readonly publish: PublishSummary) {}

  feed(chunk: Buffer) {
    if (this.disabled || !chunk.length) return;
    // A latin1 view lets us find SSE newlines and count original bytes, even for
    // a partial multibyte codepoint. Decode UTF-8 only once a data event is whole.
    const text = chunk.toString('latin1');
    const ends = /\r\n|\r|\n/g;
    let start = this.skipLF && text[0] === '\n' ? 1 : 0;
    ends.lastIndex = start;
    this.skipLF = text.endsWith('\r');
    let end;
    while ((end = ends.exec(text)) !== null) {
      if (!this.append(text.slice(start, end.index))) return;
      const line = this.pending;
      this.pending = '';
      if (line.startsWith('data:')) this.data.push(line.slice(line[5] === ' ' ? 6 : 5));
      if (!line) {
        if (this.data.length) this.dispatch(this.data.join('\n'));
        this.data = [];
        this.size = 0;
      }
      start = ends.lastIndex;
    }
    this.append(text.slice(start));
  }

  private append(piece: string): boolean {
    this.size += piece.length;
    if (this.size > MAX_EVENT_BYTES) {
      this.disabled = true;
      this.pending = '';
      this.data = [];
      return false;
    }
    this.pending += piece;
    return true;
  }

  private dispatch(data: string) {
    if (!data.includes('summary')) return;
    let event: unknown;
    try {
      event = JSON.parse(utf8.decode(Buffer.from(data, 'latin1')));
    } catch { return; } // Unrecognized SSE data has no public summary.
    if (!record(event)) return;
    const i = event.output_index, n = event.summary_index;
    switch (event.type) {
      case 'response.reasoning_summary_text.delta': this.part(i, n, event.delta, true); break;
      case 'response.reasoning_summary_text.done': this.part(i, n, event.text); break;
      case 'response.reasoning_summary_part.done':
        if (record(event.part) && event.part.type === 'summary_text') this.part(i, n, event.part.text);
        break;
      case 'response.output_item.done': this.item(i, event.item); break;
      case 'response.completed':
        if (record(event.response) && Array.isArray(event.response.output)) {
          event.response.output.forEach((item: unknown, index: number) => this.item(index, item));
        }
    }
  }

  private item(index: unknown, item: unknown) {
    if (!record(item) || item.type !== 'reasoning' || !Array.isArray(item.summary)) return;
    item.summary.forEach((part: unknown, n: number) => {
      if (record(part) && part.type === 'summary_text') this.part(index, n, part.text);
    });
  }

  private part(index: unknown, n: unknown, text: unknown, delta = false) {
    if (!Number.isInteger(index) || !Number.isInteger(n) || typeof text !== 'string') return;
    const position = index + '/' + n;
    const row = this.parts.get(position) ?? {text:''};
    const value = delta ? row.text + text : text;
    if (value && row.text !== value) {
      row.text = value;
      this.parts.set(position, row);
      this.publish(row, value);
    }
  }
}
