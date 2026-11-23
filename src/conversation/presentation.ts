import {node} from '../dom.js';

const clock = new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit', second: '2-digit'});
export const attention = new Set(['error', 'failed', 'cancelled', 'unknown', 'rejected', 'interrupted']);
export const label = (value: string | null | undefined) => value ? value[0].toUpperCase() + value.slice(1).replaceAll('_', ' ') : '';

export function stamp(iso: string) {
  const time = node('time', '', clock.format(new Date(iso)));
  time.dateTime = iso;
  return time;
}
