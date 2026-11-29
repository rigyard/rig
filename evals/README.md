# Evals

This folder holds the data of the rig evals. [The evals v2 design](../docs/design/evals-v2.md) defines the arms, the validity gates and the decision rule. Its Appendix G says how to run a trial. The code is in [scripts/evals/](../scripts/evals/).

| Path | What it holds |
| --- | --- |
| [ledger.jsonl](./ledger.jsonl) | One JSON line per preregistration, trial, calibration, grader check and audit. Append-only. |
| [vale/](./vale/) | The Vale style that grades documentation tasks. |
| [v1-findings.md](./v1-findings.md) | The results of evals v1 that v2 reuses, and the v1 faults that the v2 gates catch. |

The task registry goes in `tasks/`, one `task.json` per task. `node scripts/evals/tasks.ts build-registry --source <dir>` writes it from a folder of validated SWE-rebench instances. `RIG_EVAL_SWE_DIR` can replace `--source`.

## Rules

- Append to `ledger.jsonl`. Never edit or delete a committed line. `test/evals-ledger.test.ts` checks that every git version of the file is a prefix of the next one.
- A ledger line must not name a private host, a local path or an IP address. The ledger parser rejects such a line.
- No file in this folder or in `scripts/evals/` holds an http or https URL. `test/evals-no-urls.test.ts` checks this.
