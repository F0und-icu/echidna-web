export interface TaskUsage {
  session: string;
  tasks: {id: string; title: string; audit_ids: string[]}[];
}

export interface DailyUsageDay {
  requests: number;
  reports: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number | null;
  reasoning_output_tokens: number | null;
}

export interface DailyModelUsage {
  model: string | null;
  days: DailyUsageDay[];
}

export interface DailyUsage {
  time_zone: string;
  /** Local calendar dates in ascending order, aligned with each model's days. */
  dates: string[];
  models: DailyModelUsage[];
}
