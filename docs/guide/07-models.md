# Pick and swap models

Manage roles, four model tiers, Claude aliases or pins, and atomic one-command model swaps across harnesses.

## Roles and tiers

- `models/roles.json` maps named roles (`fleet` and `agents`) to a tier and effort level (`reviewer: ["strong", "high"]`).
- `models/tiers.json` maps the four tiers (`reason`, `strong`, `fast`, `cheap`) to concrete harness slugs and clamps requested effort to each harness's ladder ([decision 0018](../decisions/0018-four-tiers-and-second-opinion-slot.md)).

Inspect the active resolution table (including Claude `ANTHROPIC_DEFAULT_*_MODEL` env overrides) with `rig models`.

## Shipped core agents and safety guard

| Harness | `rig-agent` (`strong`, `medium`) | `rig-janitor` (`cheap`, `low`) |
|---|---|---|
| Claude Code | `model: "opus"`, `effort: "medium"` | `model: "haiku"`, `effort: "low"` |
| Codex | `model = "gpt-6.1-sol"`, `model_reasoning_effort = "medium"` | `model = "gpt-6-luna"`, `model_reasoning_effort = "low"` |
| Cursor | `model: "claude-opus-5-5[effort=medium]"` | `model: "claude-haiku-5-5[effort=low]"` |
| Antigravity | `model: "pro"` (`inherit`/`flash`/`flash_lite`/`pro`) | `model: "flash_lite"` |

rig blocks any agent definition using `xhigh`, `max`, or `-fast` model tokens (`E_AGENT_MODEL`). Existing `~/.claude/agents/<role>.md` files matching a `fleet` role must align on initial `rig apply` (`E_ADOPT_MISMATCH` otherwise).

## Swap or pin a tier

Update `models/tiers.json` and patch only model/effort cells in one journaled transaction:

```text
rig models set strong acme-strong-2 --harness claude
```

To pin a Claude tier to an exact model id instead of an alias ([decision 0019](../decisions/0019-claude-aliases-with-optional-pins.md)), replace the alias in `models/tiers.json` with `{"id": "acme-haiku-pinned", "display": "Haiku"}`. pstack role tables render to each harness's own rule file (`pstack-models.md`/`.mdc`, and `modelRoles` in `~/.omp/agent/config.yml`).

## Use other models on one machine

The repo tables are defaults. The repo names no omp model, because omp model ids depend on your providers. rig writes no omp model until you name one for all four tiers. To use other models on this machine, put the differences in two files outside git. Each entry replaces one repo value whole. Everything you leave out keeps the repo value ([decision 0028](../decisions/0028-local-model-choices-and-installed-harnesses.md) says why).

`~/.config/rig/models/tiers.json` picks the model of a tier on a harness:

```json
{
  "schema": 1,
  "tiers": {
    "reason": {"omp": "my-provider/large-model"},
    "strong": {"omp": "my-provider/large-model"},
    "fast": {"omp": "my-provider/small-model"},
    "cheap": {"omp": "my-provider/small-model"}
  }
}
```

`~/.config/rig/models/roles.json` picks the tier and effort of a role. Leave the effort out to write the bare model:

```json
{
  "schema": 1,
  "consumers": {
    "omp": {"default": ["cheap"]}
  }
}
```

Write the model and the effort separately. The harness record decides the written form:

| Harness | `["strong", "medium"]` renders as | `["strong"]` renders as |
|---|---|---|
| omp | `model:medium` | `model` |
| Cursor | `model[effort=medium]`, or `model-medium` in the pstack rule | `model` |
| Claude Code, Codex | the model and the effort in separate keys | the model. rig writes no effort value |

Where the harness keeps effort in its own key and the file already has that key, rig leaves its value as it is.

The `pstack` consumer renders to several harnesses. To drop the effort on one of them only, write `{"all": ["fast", "medium"], "omp": ["fast"]}`.

Run `rig models` to see the effective models. A tier cell from your file shows `local tiers.json`. Then run `rig plan`.

### When a harness file holds another model

rig does not overwrite it. `rig plan` blocks with `E_ADOPT_MISMATCH` on the first apply, or `E_DRIFT` later, and prints the current and the rendered value. Choose one:

- Keep the value in the harness file: copy it into the two local files.
- Take the value from rig: change the harness file to the rendered value.

`rig models set <tier> <model> --harness <h>` writes the local `tiers.json` when that file exists, or when the repo names no model for that tier and harness. Otherwise it writes the checkout's `models/tiers.json`.

Next: [Read your usage](./08-stats.md).
