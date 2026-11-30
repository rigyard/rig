# Evals

This is the `evals` branch. It keeps the evals that were removed from main on 2026-11-30. Do not merge it into main.

This folder holds the data of the rig evals. [The evals design](../docs/design/evals.md) defines the arms, the validity gates and the decision rule. Its Appendix G says how to run a trial. The code is in [scripts/evals/](../scripts/evals/).

| Path | What it holds |
| --- | --- |
| [ledger.jsonl](./ledger.jsonl) | One JSON line per preregistration, trial, calibration, grader check and audit. Append-only. |
| [vale/](./vale/) | The Vale style that grades documentation tasks. |

The task registry goes in `tasks/`, one `task.json` per task. `node scripts/evals/tasks.ts build-registry --source <dir>` writes it from a folder of validated SWE-rebench instances. `RIG_EVAL_SWE_DIR` can replace `--source`.

## Rules

- Append to `ledger.jsonl`. Never edit or delete a committed line. `test/evals-ledger.test.ts` checks that every git version of the file is a prefix of the next one.
- A ledger line must not name a private host, a local path or an IP address. The ledger parser rejects such a line.
- No file in this folder or in `scripts/evals/` holds an http or https URL. `test/evals-no-urls.test.ts` checks this.
