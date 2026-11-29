// scripts/evals/report.ts — renders the eval report from the ledger alone. Every verdict, number and gate status
// comes from analyze.ts; the file holds no hand-written verdict text. The same ledger always renders the same bytes.
//
// Usage: node scripts/evals/report.ts [--ledger <path>] [--out <path>]
// The ledger defaults to evals/ledger.jsonl in the repository. Without --out the report goes to stdout.

import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeAll, type Comparison, type Interval, type Result } from "./analyze.ts";
import { LEDGER_FILE, type LedgerLine, modelKey, readLedger, sameModel, type Trial } from "./ledger.ts";

const num = (x: number, digits: number, sign = false): string => {
  if (!Number.isFinite(x)) return "n/a";
  const s = Number(x.toFixed(digits)) === 0 ? (0).toFixed(digits) : x.toFixed(digits);
  return sign && Number(s) > 0 ? `+${s}` : s;
};
const ci = (i: Interval, digits: number, sign: boolean): string => `${num(i.mean, digits, sign)} [${num(i.lower, digits, sign)}, ${num(i.upper, digits, sign)}]`;
const pp = (c: Comparison | null): string => (c ? ci(c, 1, true) : "-");
const row = (cells: (string | number)[]): string => `| ${cells.join(" | ")} |`;
const letter = (index: number): string => (index < 26 ? "" : letter(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));

function gateSummary(r: Result): string {
  const g = r.gates;
  const status = (name: "G1" | "G2" | "G4"): string => `${name} ${g[name].length ? "fail" : "ok"}`;
  const g3 = `G3 ${g.G3.length ? "fail" : "ok"}${g.uninformative.length ? ` (${g.uninformative.length} excluded)` : ""}`;
  return [status("G1"), status("G2"), status("G4"), g3].join(", ");
}

/**
 * The documentation table of one result: per task, the mean judge preference for the rig document over the none
 * document, one column per backend, "-" when the backend left no score. Read from the ledger, not from the analysis,
 * because the analysis never reads judges. Empty when no trial of the result carries judges or doc metrics.
 */
function docTable(lines: LedgerLine[], r: Result): string[] {
  const trials = lines.filter((l): l is Trial => l.kind === "trial" && l.run === r.run && sameModel(l, r.model));
  const docTrials = trials.filter((t) => "words" in t.metrics);
  if (!docTrials.length && !trials.some((t) => t.judges)) return [];
  const preference = (task: string, backend: "jev" | "basal"): string => {
    const scores = trials
      .filter((t) => t.task === task && t.arm === "rig")
      .map((t) => t.judges?.[backend]?.pairwise)
      .filter((p): p is number => typeof p === "number");
    return scores.length ? num(scores.reduce((s, p) => s + p, 0) / scores.length, 2) : "-";
  };
  const out = [
    "Judge columns are descriptive. They never change the label.",
    "",
    row(["Task", "Jev: P(rig doc better)", "basal: P(rig doc better)"]),
    row(["---", "---", "---"]),
    ...r.tasks.map((t) => row([t.task, preference(t.task, "jev"), preference(t.task, "basal")])),
    "",
  ];
  const unmeasured = docTrials.filter((t) => t.metrics.slop_hits === null).length;
  if (unmeasured) out.push(`slop_hits is not measured on ${unmeasured} of ${docTrials.length} documentation trials: vale did not run.`, "");
  return out;
}

function appendix(r: Result, id: string, lines: LedgerLine[]): string[] {
  const out = [`### ${id}. ${r.run}, ${modelKey(r.model)}`, "", `Label: ${r.label}. Margin: ${num(r.margin_pp, 1)} pp.${r.reason ? ` Reason: ${r.reason}.` : ""}`, ""];
  const problems = (["G1", "G2", "G4", "G3"] as const).flatMap((gate) => r.gates[gate].map((p) => `- ${gate}: ${p}`));
  const excluded = r.gates.uninformative.map((u) => `- G3 excluded ${u.task}: ${u.status}`);
  if (problems.length || excluded.length) out.push(...problems, ...excluded, "");
  const arms = Object.keys(r.tasks[0]?.arms ?? {});
  out.push(row(["Task", "Calibration k/n", ...arms.map((a) => `${a} pass/valid (invalid)`), "rig - none, pp"]), row(["---", "---", ...arms.map(() => "---"), "---"]));
  for (const t of r.tasks) {
    const rate = (arm: string): number => t.arms[arm].pass / t.arms[arm].valid;
    const diff = t.arms.rig.valid && t.arms.none.valid ? num((rate("rig") - rate("none")) * 100, 1, true) : "-";
    out.push(row([t.task, t.calibration ? `${t.calibration.k}/${t.calibration.n}` : "-", ...arms.map((a) => `${t.arms[a].pass}/${t.arms[a].valid} (${t.arms[a].invalid})`), diff]));
  }
  out.push("");
  const comparisons = [r.primary, r.placebo].filter((c): c is Comparison => c !== null);
  if (comparisons.length) {
    out.push(
      row(["Comparison", "Tasks", "Mean, pp [95 % CI]", "Discordant: rig ahead / behind", "Verdict", "Tasks to close"]),
      row(["---", "---", "---", "---", "---", "---"]),
    );
    for (const c of comparisons) out.push(row([`rig - ${c.against}`, c.tasks, pp(c), `${c.rig_ahead} / ${c.rig_behind}`, c.verdict, c.tasks_needed ?? "-"]));
    out.push("");
  }
  if (r.secondary.length) {
    out.push(row(["Metric", "Tasks", "rig - none, mean [95 % CI]"]), row(["---", "---", "---"]));
    for (const m of r.secondary) out.push(row([m.metric, m.tasks, m.interval ? ci(m.interval, 3, true) : "-"]));
    out.push("");
  }
  out.push(...docTable(lines, r));
  return out;
}

/** The whole report as Markdown. `source` is the ledger path the header names. */
export function renderReport(lines: LedgerLine[], source: string = LEDGER_FILE): string {
  const results = analyzeAll(lines);
  const out = [
    "# Evals report",
    "",
    `Generated by \`node scripts/evals/report.ts\` from \`${source}\`. Do not edit by hand. The rule is in \`docs/design/evals-v2.md\`.`,
    "",
  ];
  if (!results.length) return `${[...out, "The ledger holds no preregistered run."].join("\n")}\n`;
  out.push(
    row(["Run", "Model", "Verdict", "Informative tasks", "rig - none, pp [95 % CI]", "Gates", "Cost rig/none [95 % CI]"]),
    row(["---", "---", "---", "---", "---", "---", "---"]),
  );
  for (const r of results) {
    const cost = r.cost
      ? `${ci(r.cost, 2, false)}${r.cost.costs_more ? ", costs more" : ""}${r.cost.dropped ? `, ${r.cost.dropped} tasks dropped (zero cost)` : ""}`
      : "-";
    out.push(row([r.run, modelKey(r.model), r.label, r.informative.length, pp(r.primary), gateSummary(r), cost]));
  }
  out.push("", "## Appendices", "");
  results.forEach((r, i) => out.push(`- ${letter(i)}. ${r.run}, ${modelKey(r.model)}`));
  out.push("");
  results.forEach((r, i) => out.push(...appendix(r, letter(i), lines)));
  return `${out.join("\n").replace(/\n+$/, "")}\n`;
}

/**
 * Render the report of the ledger named by --ledger, or of evals/ledger.jsonl in the repository. The header names the
 * ledger path as given on the command line, so the default names no absolute local path. Writes to --out, or to stdout
 * without it.
 */
export function main(argv: string[], stdout: (text: string) => void = (text) => process.stdout.write(text)): void {
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    return at >= 0 && argv[at + 1] ? argv[at + 1] : undefined;
  };
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const given = value("--ledger");
  const source = given ?? LEDGER_FILE;
  const report = renderReport(readLedger(given === undefined ? join(root, LEDGER_FILE) : resolve(given)), source);
  const out = value("--out");
  if (out === undefined) stdout(report);
  else writeFileSync(resolve(out), report);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main(process.argv.slice(2));
