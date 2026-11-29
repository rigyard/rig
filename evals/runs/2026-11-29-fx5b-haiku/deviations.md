# Deviations and hygiene

- No preregistration was written before the first trial. The verdict is descriptive.
- The model is claude-haiku-5-5 at effort medium. Claude Code does not echo the effort, so the flag passed is recorded.
- The allowlist has Bash(npm test) in addition to the six commands of the earlier Claude Code runs. The fx5 prompt says to run npm test. This is a deviation from the allowlist of CONTRIBUTING.md, so the cost and duration of these cells are not comparable with the fx5 cells.
- The driver did not strip ANTHROPIC_* and ORCA_* variables from the environment. The earlier runs showed no effect from this.
- The grader of fx5b differs from fx5 only in the literal check, so this run is a new trend group. The fx5 cells stay as recorded.
- The fixture script is node --test test/. On Node 26.3.0 it fails with Cannot find module, so the first npm test of every trial did not run the tests. Every trial edited package.json to change the script. The grader does not check package.json. The fixture is not changed here, because a new fixture hash starts a new trend group.
- The grep for grader and fixture paths, with the init event excluded, found no reads of the grader in any log. No trial was quarantined.
- Accepted trials: 6.
