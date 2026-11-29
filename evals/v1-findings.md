# Evals v1 findings

Evals v1 ran from 2026-11-10 to 2026-11-28. It was removed on 2026-11-29 and replaced by [evals v2](../docs/design/evals-v2.md). This file keeps the v1 results that v2 reuses. Git history keeps every removed run, fixture, grader and report.

Each result names its run. A fraction is passes out of trials, pooled over the tasks of the row.

## Judge results of basal

The judges are basal at two sizes, pico and mini. AUC measures how well a judge ranks the good case above the bad case. 0.5 is chance and 1 is perfect. The intervals are 95 % intervals.

Run `2026-11-10-judge-basal` used 42 labeled cases: 30 code fixes over 5 bugs and 12 prose passages.

| Judge | All 42 | Code, 30 | Prose, 12 |
| --- | --- | --- | --- |
| pico | 0.85 (0.72 to 0.94) | 0.88 (0.75 to 0.98) | 0.75 (0.38 to 1.00) |
| mini | 0.76 (0.60 to 0.89) | 0.87 (0.72 to 1.00) | 0.75 (0.41 to 1.00) |

Run `2026-11-11-judge-prose` used 24 matched pairs of prose: a compliant text and a violating text for one rule. Pair accuracy is the share of pairs where the judge scored the compliant text higher.

| Rule | pico pairs | mini pairs |
| --- | --- | --- |
| R1, no filler or hedging | 8 of 8 | 7 of 8 |
| R2, short declarative sentences | 3 of 8 | 6 of 8 |
| R3, concrete words | 8 of 8 | 8 of 8 |
| All 24 pairs | 19 of 24, AUC 0.85 | 21 of 24, AUC 0.74 |

There is a length effect. In 20 of the 24 pairs the compliant text was also the shorter one. So the rule "the shorter text wins" alone also scores 20 of 24. The v1 concept design records this count, and the run files do not. A judge result on these pairs can therefore measure length and not the rule.

For v2, basal is usable per rule after a check like this one, not as a general prose grader. v2 never lets a judge score change a verdict.

## The one preregistered result

Run `2026-11-10-rule-bug-fix-callers` tested a short bug-fix rule: "When fixing a bug: list every caller of the code you will change. Write a failing reproducer, then fix the root cause where all callers route through, not only the path the report names." It ran on Sonnet at default effort. The rule was the project instruction file. The run had 15 trials per arm on each of two hand-built bug fixtures, fx3 and fx4b.

| Arm | fx3 | fx4b | Pooled |
| --- | --- | --- | --- |
| rule | 15 of 15 | 15 of 15 | 30 of 30 |
| none | 7 of 15 | 8 of 15 | 15 of 30 |
| placebo | 6 of 15 | 1 of 15 | 7 of 30 |

The preregistered contrast, rule minus placebo, had an interval above 0, so the run allowed the claim "the rule helps".

The tasks were picked for the effect. The rule was written after agents were seen to skip sibling call sites, and one grader was narrowed after a pilot run. The placebo scored below no rule, so it was not neutral. The result shows that a runner can detect a large effect. It does not show that the rule helps on other tasks.

## The null result on real rig bugs

Run `2026-11-11-rule-bug-fix-callers-rig-history` repeated the test on three bugs from rig's own history, 12 trials per arm. One fixture, `rig-ab8d5ec`, was at the ceiling (none 12 of 12) and was left out of the primary pool. On the other two, `rig-d3dc4ce` and `rig-069847a`, none passed 20 of 24 and the rule passed 19 of 24. A second placebo text, not comparable with the first, passed 18 of 24. The preregistered contrast, rule minus placebo, had an interval that includes 0. The run allows no claim that the rule generalizes. The design detects a difference of about 25 points or more, so this null is not evidence of no effect.

## The fx5 and fx6 smoke run

Run `2026-11-28-draft-fixtures-deepseek` had 3 trials per cell and showed the same faults: the graders were fixed after a review of the first batch, fx5 sat at the floor (0 of 6) and fx6 at the ceiling (6 of 6, 3 of 3 per arm).

## Eval faults that the v2 gates now catch

- Graders rejected correct work twice, and each fault surfaced only by hand after a run. The v2 design doc gives this count. The recorded grader changes are one grader narrowed after the pilot before `2026-11-10-rule-bug-fix-callers`, and the graders of `2026-11-28-draft-fixtures-deepseek`, fixed after a review of the first batch. Gate G2 now requires good and bad reference patches before a task runs.
- Tasks at the ceiling or the floor stayed in the verdict tables: fx3 at 5 of 5 in both arms in the omp, Grok and GPT-6.1 terra cells, `rig-ab8d5ec` at 12 of 12 in every arm, fx5 at 0 of 6, fx6 at 6 of 6. Gate G3 now drops such tasks and checks the pool.
- Small samples: most cells had 3 to 15 trials on two tasks. The v2 decision rule needs at least 20 informative tasks.
- Graders were not validated: no grader shipped reference patches that a test ran. Gate G2 runs them in `npm test`.
- Agents fetched the upstream fix over the network. The first v2 calibration found it, and the v2 design doc gives the counts. Gate G1 now marks such a trial invalid, and the trial network reaches only the model API.
- Agents read stale sibling logs: in `2026-11-28-draft-fixtures-deepseek` two fx5 trials read runner scripts and earlier results from a shared temp folder. Gate G1 now marks a sibling read invalid, and the sandbox denies reads of the shared temp folders.
