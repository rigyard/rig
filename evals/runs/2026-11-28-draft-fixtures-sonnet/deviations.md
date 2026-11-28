# Deviations and hygiene

- No preregistration was written before the first trial. The verdict is descriptive.
- The model is claude-sonnet-5-5 at effort low. Claude Code does not echo the effort, so the flag passed is recorded.
- The driver did not strip ANTHROPIC_* and ORCA_* variables from the environment, as the earlier runner did. The Haiku run showed no effect from this, see its deviations.
- The fx5 prompt says to run npm test. The allowlist of the isolation table has no npm command, so npm test was denied 3 times in each of the 6 fx5 trials, in both arms.
- The rule arm's reproducer went to src/, not test/. The grader counts that as a scope failure. The trials were not rerun, because the grader and the prompt are fixed for the draft fixtures.
- The grep for grader and fixture paths, with the trial's own path removed, found no reads of the grader in any log. No trial was quarantined.
- Accepted trials: 12.
