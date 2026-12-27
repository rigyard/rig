# Third-party notices

The product pack is a port of material from gstack. gstack is MIT licensed. The license text is in `licenses/MIT-gstack.txt`.

## gstack, MIT License

- Source: https://github.com/garrytan/gstack
- Commit: b244e6d11a6466650c5147cd7dc023859968c4b5
- License: `licenses/MIT-gstack.txt`, an unmodified copy of the gstack `LICENSE` file at that commit.
- Pinned at: e5d29ccd21d36e8a71e18755bb15015ebf4d8794. The port adds the upstream startup reality check, evidence ranking, discovery and pivot decision memos, customer privacy, and dated assignments and outcome tests. It keeps the rig document paths and same-model second opinion. gstack runtime, binaries, profiles, telemetry, brain storage, founder resources and visual design remain outside this port. Since `100e109`, upstream gave its shipping skill a prefixed name in the office-hours proactive skill list and in the shared preamble, so that the Claude Code `/ship` command no longer hides it, and moved the preamble id. The port carries neither the gstack preamble nor the proactive skill list, so neither change reaches the port text. Since `306ff23`, upstream moved most of `SKILL.md.tmpl` into on-demand sections (`premises`, `alternatives`, `preflight`, `third-party-actions`; Phase 4.5 moved to `design-and-handoff`), slimmed the shared preamble to a stub (id `e9d45b034bd7`) that points to `references/preamble-full.md`, dropped the "brainstorm this" trigger, and scoped the description away from narrow code or schema questions. The port takes the new description scope, premise challenge, alternatives mandate, cold-reader checks and fact-only signal reflection. Like upstream, the premise challenge no longer asks how users get the deliverable, although both design-doc templates still have a Distribution Plan section. The brain and learnings preflight, the third-party web action contract, the installed-skill filter, raw-branch and dual-copy plumbing, and the second-opinion offline switch depend on gstack runtime and stay out. Since `c4ac0b6`, upstream removed forced-dissent rhetoric in startup diagnostic and second opinion, added the recoverability rule to the shared preamble (id `06283b2a5fac`), removed the spec-review round limit, dropped brain calibration write-back and local skill-usage analytics, and updated Bun flags and install lookup order. The port takes the evidence-seeking diagnostic posture, the conditional premise challenge in second opinion, and the recoverability rule. The spec-review loop, brain write-back, analytics, telemetry, visual design and Bun runner plumbing depend on gstack runtime and stay out.

Derived and modified:

- `skills/office-hours/SKILL.md`: from `office-hours/SKILL.md.tmpl` and the sections `premises.md.tmpl`, `alternatives.md.tmpl`, and Phase 4.5 of `design-and-handoff.md.tmpl`. Rewritten for rig: gstack binaries, state-root paths, telemetry, profile and brain steps removed; template placeholders resolved into text or `references/` files.
- `skills/office-hours/references/product-core.md`: from the preamble pieces in `scripts/resolvers/preamble.ts` (ask-user format, completeness, confusion protocol, claims need evidence, search before building, voice, writing style, completion status), condensed.
- `skills/office-hours/references/startup-diagnostic.md`: from `office-hours/sections/phase-2a-startup-diagnostic.md.tmpl`.
- `skills/office-hours/references/builder-brainstorm.md`: from `office-hours/sections/phase-2b-builder-brainstorm.md.tmpl`.
- `skills/office-hours/references/design-doc.md`: from `office-hours/sections/design-and-handoff.md.tmpl`. The design doc goes to `docs/designs/<slug>.md` in the user's repository. The closing ends with the design doc path.

- `skills/office-hours/references/pivot-discovery.md`: from `office-hours/sections/phase-2c-pivot-discovery.md`. Adapted to repository decision memos and founder-approved commitments.
