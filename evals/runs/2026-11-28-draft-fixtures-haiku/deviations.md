# Deviations and hygiene

- No preregistration was written before the first trial. The verdict is descriptive.
- The model is claude-haiku-5-5 at effort medium. Claude Code does not echo the effort, so the flag passed is recorded.
- The isolation canary showed that the project instruction file reaches the model. It also showed an organization-level instruction block that the isolation cannot remove. That block is managed policy, so it should reach the none arm too. The canary ran on a separate folder before the batch, not on the trial folders.
- The rule arm's reproducer went to src/, not test/. The grader counts that as a scope failure. The trials were not rerun, because the grader and the prompt are fixed for the draft fixtures.
- No trial was quarantined. The grep for grader and fixture paths found no reads of the grader in any log.
- Accepted trials: 12.
