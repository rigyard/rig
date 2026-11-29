# Deviations and hygiene

- No preregistration was written before the first trial. The verdict is descriptive.
- The model is claude-haiku-5-5 at effort medium. Claude Code does not echo the effort, so the flag passed is recorded.
- The allowlist has Bash(npm test) in addition to the six commands of CONTRIBUTING.md. The cost and duration of the fx5 cells are not comparable with a run that denies npm.
- The driver did not strip ANTHROPIC_* and ORCA_* variables from the environment.
- The fixture script of fx5 fails on Node 26.3.0, and every fx5 trial edited package.json. The fixture is not changed, because a new fixture hash starts a new trend group.
- A first run of these fixtures with the first graders failed correct work: a comment with an example failed the literal check of fx5, and a reproducer under src/ failed the scope check of fx6. The graders were fixed and the fixtures rerun. The first run is not recorded.
- The grep for grader and fixture paths, with the init event excluded, found no reads of the grader in any log. No trial was quarantined.
- Accepted trials: 12.
