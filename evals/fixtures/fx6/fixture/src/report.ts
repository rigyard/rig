import { formatDuration } from "./duration.ts";

export type Job = { name: string; seconds: number };

// legacy style, kept as is
export function renderReport(jobs: Job[]): string {
  var lines: string[] = [];
  for (var i = 0; i < jobs.length; i++) {
    var j = jobs[i]!;
    lines.push(j.name + ": " + formatDuration(j.seconds));
  }
  return lines.join("\n");
}
