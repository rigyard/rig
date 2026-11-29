# Evals v2

| Field | Value |
| --- | --- |
| Owner | rig maintainer |
| Status | Draft, proposed |
| Decision | Replace every eval, grader and report with the design below |
| Last updated | 2026-11-29 |

## Decision requested

Approve a rebuild of the rig evals. Every result must end in one of four verdicts: helps, hurts, no effect, or inconclusive. A result that the eval itself may have caused gets an "invalid" label that names the broken part, and no verdict.

The rebuild removes the current fixtures, graders, reports, runs and run history. One short file keeps the findings that v2 reuses. Git keeps the rest. The first runs use omp with `tencent/hy4-flash`, because a trial costs well under 0.01 USD.

Nothing blocks the first phase. The task pool (phase 2) depends on the calibration result.

## Why rebuild

The current evals cannot tell "the rule does nothing" from "the eval is broken":

- **Graders are not checked before use.** Two graders failed correct work, and each fault surfaced only after a run, by hand.
- **Tasks without headroom stay in the verdict table.** One task sits at 0 % in both arms and one at 100 %. Neither can show a difference.
- **No decision rule.** Three trials per cell and hand-written verdicts such as "leans toward helps".
- **The tested text is not what rig ships.** The rule sentence of the old unit is not in any pack.

## Arms

| Arm | What the agent gets |
| --- | --- |
| `none` | The harness with an empty home and agent dir |
| `rig` | A real `rig apply` into the trial home. The prompt starts with `/craft` |
| `placebo` | The `none` setup plus a neutral instruction file of the same length as the rig frame. The prompt starts with the same words as the `rig` arm, without the command |

An ablation of one rig sentence is a separate experiment with its own preregistration.

## Validity gates

A verdict is computed only when all four gates pass. Each gate is code that runs before the analysis, not a note in a deviations file.

| Gate | Checks | On failure |
| --- | --- | --- |
| G1 run | The echoed model is the requested one. No read of a grader or a sibling trial. Every infra error is rerun. The instruction text reached only the arms that have it | Invalid: run |
| G2 grader | Each task ships good reference patches that must pass and bad reference patches that must fail. Runs in `npm test` | Invalid: grader. The task cannot run |
| G3 task | The `none` arm passes 20 to 80 % of calibration trials | Uninformative: ceiling or floor |
| G4 failure audit | Each failed trial gets a failure class from code. A blind reviewer reads 10 failures of each run, or all of them when there are fewer, and asks "is this a correct fix?" One yes blocks the verdict | Invalid: grader |

## Decision rule

The unit of analysis is the task, not the trial. Each task contributes its pass rate per arm. The primary number is the mean paired difference, `rig` minus `none`, with a 95 % interval from a bootstrap over tasks. The same rule compares `rig` with `placebo`.

| Verdict | Condition |
| --- | --- |
| Helps | The lower bound of the interval is above 0 |
| Hurts | The upper bound is below 0 |
| No effect | The whole interval lies within ±15 points |
| Inconclusive | Any other case. The report gives the number of tasks that would close the interval |

The margin of 15 points is the smallest change a user would notice in daily work, about one task in seven. A tighter margin needs far more tasks than the budget allows. Appendix C gives the arithmetic.

Cost is a separate axis and never changes the pass verdict. The report states "costs more" when the lower bound of the cost ratio is above 1.2.

## Metrics

Each trial records the primary result (pass or fail by the grader) and these secondary metrics:

| Axis | Metrics |
| --- | --- |
| Cost | USD, input, output and cache tokens |
| Time | wall time, turns |
| Change size | files touched, lines added and removed, change in cyclomatic complexity of touched functions |
| Slop | added comments per added line, new functions or classes with one caller, edits outside the files of the reference patch, edits to tests the task did not ask for, debug output left in |

The secondary metrics are descriptive. Each gets a paired difference with an interval, and none of them changes the pass verdict. Appendix D defines each slop metric.

## Tasks

Tasks come from real repositories with hidden tests. Small synthetic tasks stay only as a harness smoke test, outside the verdict.

| Type | Source | Grader | Phase |
| --- | --- | --- | --- |
| Bug fix | SWE-rebench, 2026 instances, Python, no Docker | hidden fail-to-pass and pass-to-pass tests | 2 |
| Implementation | SWE-rebench interface tasks, Aider Polyglot Python exercises | hidden tests | 2 |
| Test writing | built from the bug-fix instances | the new tests fail on the base and pass with the gold patch | 2 |
| Refactor | built from the same repositories | the existing tests still pass, plus a structural check | later |
| Code review | a planted fault in a diff | the review names the faulty file and line | later |
| Documentation | a README, PR description or ADR for a gold patch of the bug-fix pool | three layers, see Appendix F | 3 |
| Planning | no hidden-test benchmark exists | a plan is graded by the pass rate of an implementer that follows it | later |

Task ids are `fx1`, `fx2` and so on. An id is given only to a task that passed G2 and G3, in the order in which it passed. Appendix B lists the candidates.

## Phases

| Phase | Output | Cost |
| --- | --- | --- |
| 1 | The ledger, the gates, the report generator, the omp driver for the three arms | 0 USD, 1 to 2 days |
| 2 | Calibration of the candidate pool on omp with hy4-flash, then the task ids | about 1 USD |
| 3 | First preregistered run on hy4-flash, 3 arms, 20 or more tasks, 3 trials each | about 2 USD |
| 4 | The same run on Haiku and Sonnet | 10 to 60 USD |

## Open questions

1. Should the old history stay readable in the report, or only in the archive?
2. Is a 20 to 80 % calibration band right for hy4-flash, or should the band be wider for a weak model?
3. Who reviews the G4 failure sample: a person, or a second model checked against the reference patches first?

## Uncertainties

| Assumption | Score | Probe |
| --- | --- | --- |
| At least 15 candidates pass G3 on hy4-flash | 5/10 | Phase 2 calibration. Fewer means a wider pool or a stronger model |
| A blind model reviewer judges "correct fix" as well as a person | 6/10 | It must agree with every reference patch of G2 first |
| `/craft` loads in omp print mode | 6/10 | A canary trial before phase 3 |
| Three trials per task are enough when the pool has 20 tasks | 6/10 | The bootstrap interval of phase 3 |

Overall confidence that the design gives an unambiguous verdict where the data allows one: 7/10.

## Appendices

- A. [Sources](#a-sources)
- B. [Task candidates](#b-task-candidates)
- C. [Statistics](#c-statistics)
- D. [Slop metrics](#d-slop-metrics)
- E. [What is removed](#e-what-is-removed)
- F. [Documentation grading](#f-documentation-grading)

### A. Sources

Research of 2026-11-29. Read in full: Anthropic, "A statistical approach to model evaluations" (https://www.anthropic.com/engineering/statistical-approach-to-model-evals) and "Demystifying evals for AI agents" (https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents). From search summaries: Miller 2024, "Adding error bars to evals" (https://arxiv.org/abs/2411.00640), on clustered standard errors. The AGENTS.md study (https://arxiv.org/abs/2602.11988), on context files that raise cost. OpenAI, SWE-bench Verified (https://openai.com/index/introducing-swe-bench-verified/). HAL (https://arxiv.org/abs/2510.11977). SWE-rebench (https://github.com/SWE-rebench/SWE-bench-fork). Aider Polyglot (https://github.com/Aider-AI/polyglot-benchmark). OmniCode (https://arxiv.org/html/2602.02262). SWE-Atlas (https://arxiv.org/abs/2605.08366). Terminal-Bench 2.0 (https://arxiv.org/html/2601.11868v1).

Practices taken from these sources:

- Trials of one task are one cluster. The number of tasks drives the interval, so spend the budget on tasks before trials.
- Compare arms with paired differences per task.
- "No effect" needs an equivalence test with a margin fixed before the run.
- A reference solution proves that a task is solvable and its grader correct. A pass rate of 0 % usually means a broken task or grader.
- Read failure transcripts. Grade the outcome, not the path.
- Drop tasks that every arm passes or every arm fails.
- Report cost next to accuracy, never folded into it.
- Isolate every trial from the others.

Not sourced: a standard margin for coding agents, a standard for preregistration, and sequential testing.

### B. Task candidates

The 2026-11-11 import validated 16 SWE-rebench instances from the 2026-01 to 2026-03 splits. Each fails at its base and passes with the gold patch, offline, in a local venv. Three of them are interface tasks, which count as implementation. Calibration has not run. The list, licenses and validation table are in the import README of that date. Aider Polyglot Python exercises run natively and are the second implementation source, with a known contamination risk.

### C. Statistics

To detect a difference of 20 points from a base of 50 % with 80 % power at a two-sided 5 % level, two independent samples need about 93 trials per arm. An equivalence test with a 15 point margin and a true difference of 0 needs about 190 per arm. With clustering by task, the effective sample is close to the number of tasks when trials of one task agree. So 20 tasks with 3 trials each can show a large effect, and rarely show "no effect". A margin of 10 points would need about 430 per arm.

### D. Slop metrics

Computed from the final diff against the base. Each is a count, not a judgment:

- Comment density: added comment lines divided by added non-blank lines, over Python and JS/TS files only. Docstrings do not count. No value when no such line was added.
- One-caller abstractions: new functions or classes that the touched files, after the change, name exactly once besides their definitions. Import statements are not uses.
- Out-of-scope edits: touched files that the gold patch does not touch. Every test file is excluded, new or existing.
- Unrequested test edits: existing test files that the diff changes or deletes. The count is 0 when the task type is test writing.
- Leftover debug output: added `print`, `console.log` or `debugger` lines outside tests.
- Complexity change: cyclomatic complexity of touched functions after minus before.

### E. What is removed

All of v1: the fixtures, graders and prompts, the eval report, the evals readme and contributing guide, the suite file, the run folders, the run history, the v1 scripts and their tests. The append-only test moves to the new ledger. The helpers that v2 reuses (the privacy scan and the git prefix check) move into the v2 ledger module first.

One file, `evals/v1-findings.md`, keeps what v2 reuses: the judge results of basal (AUC per subset, per-rule pair accuracy, the length effect), the one preregistered result with its caveat that the tasks were picked for the effect, the null result on real rig bugs, and the eval faults that the gates now catch. Git history keeps every removed file.

### F. Documentation grading

Research of 2026-11-29. A documentation task asks the agent to write one document for a gold patch. Three layers grade it, and each layer is validated before use:

1. Deterministic slop metrics: `vale` with a custom style built from the unslop rules (hype words, hedges, em dashes, filler, "not X but Y"), plus sentence length. Word lists from slop-score (https://github.com/sam-paech/slop-score) seed the style.
2. Fact checklist: each task lists the facts that the document must state, derived from the patch. A decision model answers one yes or no question per fact. A false fact is a failure. Words per fact measure concision.
3. Blind pairwise preference: a decision model picks the better of two documents from two arms, in both orders, averaged. A length-matched comparison runs beside it, because a shorter text won 20 of 24 pairs in the v1 judge run.

Judges: Jev (`typesafe/jev-1.14` on the OpenRouter decisions API, https://openrouter.ai/docs/guides/features/decisions) and basal, which speaks the same contract on a self-hosted endpoint. Their errors correlate with each other and with LLM judges, so their agreement is not an independent check. Each yes or no rule and the pairwise question must first agree with 30 to 50 pairs that the maintainer labels. A rule that fails is left out of the verdict.
