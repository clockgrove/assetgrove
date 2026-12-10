/**
 * How a queued job is polled: the first wait and the longest. Waits grow by half from the first up
 * to the longest, so a finished job is collected within `maxMs` (3 s) of finishing.
 */
export interface PollSchedule {
  firstMs: number;
  maxMs: number;
}

export const JOB_POLL: PollSchedule = { firstMs: 1000, maxMs: 3000 };

export function nextPollDelay(delay: number, schedule: PollSchedule): number {
  return Math.min(schedule.maxMs, delay * 1.5);
}
