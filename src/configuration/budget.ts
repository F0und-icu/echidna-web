import type {SettingField} from '../../shared/settings.js';
import {node} from '../dom.js';

const sections = [
  ['Window reserves', 'Shares of the full context window. Together they must stay below 100%.', ['output_reserve_bps', 'tool_loop_reserve_bps']],
  ['Compaction thresholds', 'Shares of usable input. Keep the target at or below the pressure threshold.', ['pressure_bps', 'target_bps']],
  ['Content allowances', 'Each limit is a share of usable input after reservations.', ['summary_bps', 'tool_output_bps', 'core_memory_bps', 'state_section_bps', 'continuation_field_bps', 'continuation_goal_part_bps']],
  ['Diagnostics', 'The total uses available input. Task and handoff are shares of that diagnostic allowance and together must stay below 100%.', ['diagnostic_bps', 'diagnostic_task_bps', 'diagnostic_handoff_bps']],
  ['File readback', 'Shares of usable input. Keep the default at or below the maximum.', ['readback_default_bps', 'readback_max_bps']],
  ['Absolute limits', 'Reference counts and file sizes are independent of the window size.', ['compaction_reference_items', 'max_core_file_bytes', 'max_content_bytes']],
] as const;

export function budgetFields(fields: SettingField[], row: (field: SettingField) => HTMLElement) {
  const byKey = new Map(fields.map(field => [field.path.at(-1)!, field]));
  return sections.map(([title, note, keys]) => {
    const section = node('section', 'budget-group');
    const rows = node('div', 'budget-rows');
    rows.append(...keys.map(key => row(byKey.get(key)!)));
    section.append(node('h3', '', title), node('p', 'budget-hint', note), rows);
    return section;
  });
}
