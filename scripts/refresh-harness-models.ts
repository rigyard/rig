// Rewrites the snapshot test/fixtures/harness-models/listed.json from the model
// lists of two harness CLIs: `cursor-agent --list-models` and `codex debug models`. Neither of them
// opens a model session. The repo names no omp model, because omp model ids depend on the providers of a person. test/models-harness-ids.test.ts checks tiers.json and the rendered tables against the
// snapshot; this script is how the snapshot follows a harness release.
//
// Usage: node scripts/refresh-harness-models.ts [out.json]   default out: the fixture. Review the diff before you commit it.

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "harness-models", "listed.json");
const run = (cmd: string, args: string[]): string => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
const first = (text: string): string => text.trim().split("\n")[0].trim();
/** The efforts that every model of the list supports, in the order of the first model. */
const common = (rows: string[][]): string[] => (rows[0] ?? []).filter((e) => rows.every((r) => r.includes(e)));
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
type Cursor = { source: string; ids: string[] };
type Listed = { source: string; ids: string[]; efforts: string[] };

function cursor(): Cursor {
  const ids: string[] = [];
  for (const line of run("cursor-agent", ["--list-models"]).split("\n")) {
    const m = line.match(/^(\S+) - .+$/);
    if (m) ids.push(m[1]);
  }
  return { source: `cursor-agent --list-models, ${first(run("cursor-agent", ["--version"]))}`, ids };
}

function codex(): Listed {
  const { models } = JSON.parse(run("codex", ["debug", "models"])) as { models: { slug: string; visibility: string; supported_reasoning_levels: { effort: string }[] }[] };
  const listed = models.filter((m) => m.visibility === "list");
  return {
    source: `codex debug models (visibility list), ${first(run("codex", ["--version"]))}`,
    ids: listed.map((m) => m.slug),
    efforts: common(listed.map((m) => m.supported_reasoning_levels.map((l) => l.effort))),
  };
}

const out = {
  captured: new Date().toISOString().slice(0, 10),
  cursor: cursor(),
  codex: codex(),
};
for (const [h, v] of Object.entries(out)) if (typeof v === "object" && v.ids.length === 0) throw new Error(`${h}: the CLI listed no models; the output format may have changed`);
writeFileSync(process.argv[2] ?? FIXTURE, `${JSON.stringify(out, null, 2)}\n`);
process.stdout.write(`cursor ${out.cursor.ids.length} ids, codex ${out.codex.ids.length} ids\n`);
