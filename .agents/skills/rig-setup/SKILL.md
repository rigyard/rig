---
name: rig-setup
description: "Use when the user asks to install, set up, update, or use rig, or asks what rig would change on their machine. Clones rig, runs the read-only rig doctor and rig plan, explains the diff, and runs rig apply only after the user approves."
---

# Set up and use rig

## Set up

Do these steps in order. Stop at any failure and show the user the error.

1. If the current directory is not a rig checkout (no `rig.json` and `bin/rig.ts`), run `git clone https://github.com/rigyard/rig.git ~/src/rig` and work from `~/src/rig`. Ask first if that path exists.
2. Run `node --version`. rig needs Node 22.18.0 or later. Do not run `npm install`. rig has zero runtime dependencies and no build step.
3. If `rig` is not on `PATH`, run `npm link` in the checkout. If Homebrew `rig` is already on `PATH`, use `rigctl` instead of `rig`.
4. rig skips a harness whose root directory is absent, so `rig.json` needs no edit for that. Ask the user whether rig should leave an installed harness alone. If so, add it to `skip_harnesses` in `~/.config/rig/rig.json`. Do not edit the checkout's `rig.json`.
5. Run `rig doctor`. It writes nothing. Report the errors and warnings.
6. Run `rig plan`. It writes nothing and exits 1 if a gate check blocks. Summarize the diff: which files rig adds, changes, or leaves alone, per harness. Name the skipped harnesses from the `info absent` lines. Follow [Models](#models) before you ask for approval.
7. Ask the user for approval. Run `rig apply` only after they say yes.
8. Report the run id that `rig apply` prints. To roll back, run `rig apply --undo <run-id>`.

If the gate blocks, read the finding code and follow `docs/guide/03-the-gate.md`. No flag skips the gate. Do not edit the gate to make a block pass.

## Models

Model choices differ per machine and go stale fast. The repo holds defaults. This machine's differences live in `~/.config/rig/models/tiers.json` (model per tier and harness) and `~/.config/rig/models/roles.json` (tier and optional effort per role). The format is in `docs/guide/07-models.md`, section "Use other models on one machine".

1. Run `rig models` and show the user the table. The repo names no omp model. If the user uses omp, ask which model each of the four tiers gets. Ask whether these models are the ones they use on this machine, or whether to change them.
2. If `rig plan` blocks a model file with `E_ADOPT_MISMATCH` or `E_DRIFT`, show the current and the rendered value. Ask which one is right. Never pick for the user.
3. To keep the current value, write it into the two local files. Put only the values that differ from the repo. Show the user the files before you write them.
4. Run `rig plan` again. The model files must show no block.

Do not write a personal model or provider id into the checkout's `models/` files.

## Update

Run `git pull` in the checkout, then `rig plan`, then `rig apply` after the user approves.

## Use

| Goal | Command or file |
|---|---|
| Start multi-step work | `/craft` (Claude Code, Cursor, Antigravity), `$craft` (Codex), `/skill:craft` (omp). Name a domain: `/craft eng: <task>` |
| Preview changes | `rig plan` |
| Write changes | `rig apply` |
| Undo a run | `rig apply --undo <run-id>` |
| Fix drift in managed files | `rig plan --repair`, then `rig apply --repair` |
| Check model tiers | `rig models` |
| Change a model on this machine | `~/.config/rig/models/tiers.json` and `roles.json`, then `rig plan` |
| Set one tier | `rig models set <tier> <model> --harness <h>` |
| Read token and cost usage | `rig stats` |
| Add or pin a pack | `rig pack add`, `rig pin check`, `rig pin set` |
| Keep private packs and hooks | Overlay in `~/.config/rig`, see `docs/guide/09-make-it-yours.md` |

Every command takes `--help`. Exit codes: 0 done, 1 blocked or failed, 2 usage or config error. The full guide is in `docs/guide/README.md`.
