# Deviations and hygiene

- No preregistration was written before the first trial. The verdict is descriptive.
- The model is claude-haiku-5-5 at effort medium. Claude Code does not echo the effort, so the flag passed is recorded.
- The driver did not strip ANTHROPIC_* and ORCA_* variables from the environment. The earlier runs showed no effect from this.
- The grader of fx6b differs from fx6 only in the scope test, so this run is a new trend group. The fx6 cells stay as recorded.
- The grep for grader and fixture paths, with the init event excluded, found no reads of the grader in any log. No trial was quarantined.
- Rule trial 2 wrote a scratch script to a shared temp directory, outside the work dir. That directory is not isolated, so another trial could have read it. The graded tree was unaffected.
- Accepted trials: 6.
