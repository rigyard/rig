# 0028. Local model choices and installed harnesses

- Status: Accepted
- Date: 2026-12-29

## Context

The repo held one model per tier and harness for everyone. The models a person can run depend on their providers and subscriptions, and model ids change within weeks. Two machines can reach the same harness through different providers. The overlay could not change a value the repo sets, so the only way to use another model was to edit the checkout.

rig also planned every harness in `rig.json`, also on a machine that does not have it.

## Decision

- The overlay files `models/tiers.json` and `models/roles.json` replace one tier cell or one role of the repo tables. Other repo keys stay add-only.
- A role is `[tier, effort]` or `[tier]`. With no effort, rig writes the bare model and no effort value. The target record's `effort_syntax` decides how a model and an effort are written for a harness.
- Every harness skips when the `root` directory of its target record is absent. This is not an error.

## Why

- **The existing two files, not a new config format.** They already hold model and effort separately from the harness syntax. YAML would need a parser, and rig has no runtime dependencies.
- **The repo keeps default models.** A fresh checkout renders without local setup. A local value wins where the default does not fit.
- **rig does not overwrite a model that differs.** `rig plan` blocks with `E_ADOPT_MISMATCH` or `E_DRIFT` and prints both values. The person decides which one is right.
- **Check the directory, not a second list.** A list of installed harnesses per machine goes stale when a tool is installed or removed.
- **Model lists stay add-only elsewhere.** Ladders, passthrough values, packs and harnesses describe what rig can write, not what one person prefers.

## Consequences

- `rig models` shows `local tiers.json` for a tier cell from the overlay.
- `rig models set` writes the checkout, so it refuses to run while the overlay has `models/tiers.json`. Edit the local file by hand.
- A harness that is installed but has not created its root directory yet is skipped. Start the harness once, then run `rig plan` again.
- When Codex is listed in `rig.json` but not installed, Antigravity writes `~/.agents/skills` itself. A `rig.json` that does not list Codex keeps the `E_READSET` error.
