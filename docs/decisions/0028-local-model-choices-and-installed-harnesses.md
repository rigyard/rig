# 0028. Local model choices and installed harnesses

- Status: Accepted
- Date: 2026-12-29

## Context

The repo held one model per tier and harness for everyone. The models a person can run depend on their providers and subscriptions, and model ids change within weeks. Two machines can reach the same harness through different providers. The overlay could not change a value the repo sets, so the only way to use another model was to edit the checkout.

rig also planned every harness in `rig.json`, also on a machine that does not have it.

## Decision

- The overlay files `models/tiers.json` and `models/roles.json` replace one tier cell or one role of the repo tables. Other repo keys stay add-only.
- The repo names a model only where the harness vendor defines the ids. It names none for omp, whose ids depend on a person's providers.
- `rig models set` writes the overlay when the overlay has `models/tiers.json`, or when the repo names no model for that tier and harness.
- `skip_harnesses` in the overlay `rig.json` leaves an installed harness alone.
- A role is `[tier, effort]` or `[tier]`. With no effort, rig writes the bare model and no effort value. The target record's `effort_syntax` decides how a model and an effort are written for a harness.
- Every harness skips when the `root` directory of its target record is absent. This is not an error.

## Why

- **The existing two files, not a new config format.** They already hold model and effort separately from the harness syntax. YAML would need a parser, and rig has no runtime dependencies.
- **The repo keeps vendor defaults only.** A fresh checkout renders Claude Code, Codex, Cursor, and Antigravity without local setup. A personal provider id in the repo would reach every person who uses it.
- **rig does not overwrite a model that differs.** `rig plan` blocks with `E_ADOPT_MISMATCH` or `E_DRIFT` and prints both values. The person decides which one is right.
- **Check the directory first, and keep the list optional.** A required list of installed harnesses goes stale when a tool is installed or removed. `skip_harnesses` is only for a tool that stays installed.
- **Model lists stay add-only elsewhere.** Ladders, passthrough values, packs and harnesses describe what rig can write, not what one person prefers.

## Consequences

- `rig models` shows `local tiers.json` for a tier cell from the overlay.
- Until a person names all four omp tiers, rig renders no omp model file. An `omp/pstack-models.md` that rig wrote before moves to the backup. `config.yml` keeps its bytes.
- While a local `tiers.json` exists, a tier without a model is an info line, not an error.
- A harness that is installed but has not created its root directory yet is skipped. Start the harness once, then run `rig plan` again.
- When Codex is listed in `rig.json` but not installed, Antigravity writes `~/.agents/skills` itself. A `rig.json` that does not list Codex keeps the `E_READSET` error.
