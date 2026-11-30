# Evals

| Field | Value |
| --- | --- |
| Owner | rig maintainer |
| Status | Implemented. The first preregistered run is in progress |
| Decision | Every eval follows the design below |
| Last updated | 2026-11-29 |

## Goal

Every result of a rig eval ends in one of four verdicts: helps, hurts, no effect, or inconclusive. A result that the eval itself may have caused gets an "invalid" label that names the broken part, and no verdict.

The first runs use omp with `tencent/hy4-flash`, because a trial costs well under 0.01 USD.

## Why this design

An eval must tell "the rule does nothing" from "the eval is broken". These faults hide that difference:

- **Graders are not checked before use.** A grader can reject correct work, and the fault then surfaces only by hand after a run.
- **Tasks without headroom stay in the verdict table.** A task at 0 % or 100 % in every arm cannot show a difference.
- **No decision rule.** Few trials per cell and hand-written verdicts such as "leans toward helps".
- **The tested text is not what rig ships.** A rule sentence that no pack contains tests nothing of rig.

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
| G1 run | The echoed model is the requested one. No read of a grader or a sibling trial. Every infra error is rerun, and the rerun names the trial it replaces in its `replaces` field. The instruction text reached only the arms that have it | Invalid: run |
| G2 grader | Each task ships good reference patches that must pass and bad reference patches that must fail. Runs in `npm test` | Invalid: grader. The task cannot run |
| G3 task | Task rule: a task with 3 or more calibration trials, summed over its lines before the prereg, is out when all pass or all fail. Pool rule: the `none` arm passes 20 to 80 % of its run trials on the kept tasks | Task rule: the task is out. Pool rule: Uninformative: pool ceiling or floor |
| G4 failure audit | Each failed trial gets a failure class from code. A blind reviewer reads 10 failures of each run, or all of them when there are fewer, and asks "is this a correct fix?" One yes blocks the verdict. Fewer audits than this quota also block it | Invalid: grader |

## Decision rule

The unit of analysis is the task, not the trial. Each task contributes its pass rate per arm. With one trial per task, a task differs by -100, 0 or +100 points. The report counts the tasks where rig is ahead and behind. A verdict needs at least 20 informative tasks, which are tasks that G3 kept. With fewer tasks the label is "Inconclusive: too few informative tasks", because the interval then gives too many false Helps and Hurts verdicts. Appendix C gives the rates. The primary number is the mean paired difference, `rig` minus `none`, with a 95 % interval from a bootstrap over tasks. The same rule compares `rig` with `placebo`.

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

The secondary metrics are descriptive. Each gets a paired difference with an interval, and none of them changes the pass verdict. Appendix D defines each slop metric. Appendix G defines the two network metrics, `network_denied` and `upstream_attempts`.

## Tasks

Tasks come from real repositories with hidden tests. Small synthetic tasks stay only as a harness smoke test, outside the verdict.

| Type | Source | Grader | Phase |
| --- | --- | --- | --- |
| Bug fix | SWE-rebench, 2026 instances, Python, no Docker | hidden fail-to-pass and pass-to-pass tests | 2 |
| Implementation | SWE-rebench interface tasks, Aider Polyglot Python exercises | hidden tests | 2 |
| Test writing | built from the bug-fix instances | the new tests fail on the base and pass with the gold patch | 2 |
| Refactor | built from the same repositories | the existing tests still pass, plus a structural check | later |
| Code review | a planted fault in a diff | the review names the faulty file and line | later |
| Documentation | a README, PR description or ADR for a gold patch of the bug-fix pool | fact patterns and a word limit, see Appendix F | 3 |
| Planning | no hidden-test benchmark exists | a plan is graded by the pass rate of an implementer that follows it | later |

Task ids are `fx1`, `fx2` and so on. An id is given only to a task that passed G2 and G3, in the order in which it passed. Appendix B lists the candidates.

## Phases

| Phase | Output | Cost |
| --- | --- | --- |
| 1 | The ledger, the gates, the report generator, the omp driver for the three arms | 0 USD, 1 to 2 days |
| 2 | Calibration of the candidate pool on omp with hy4-flash, then the task ids | about 1 USD |
| 3 | First preregistered run on hy4-flash, 3 arms, many tasks (20 or more), 1 trial each | about 2 USD |
| 4 | The same run on Haiku and Sonnet | 10 to 60 USD |

## Open questions

1. Is a 20 to 80 % pool band right for hy4-flash, or should the band be wider for a weak model?
2. Who reviews the G4 failure sample: a person, or a second model checked against the reference patches first? The documentation judges of Appendix F never fill this role.
3. The driver gives an id to every validated candidate before calibration, because calibration lines need one. The Tasks section gives ids only after G2 and G3. Which rule holds?
4. Closed: agents reached the upstream fix over the network, and half the calibration trials looked it up (Appendix G). The driver now does both: omp gets only local tools, and the sandbox reaches only a per-trial proxy that allows the model API. Calibration must run again, because every calibration trial before this change is void. A later calibration on 2026-11-29 found that agents still read stale trial logs and launcher scripts under `/private/tmp`, because the profile left the shared temp roots open, and could list sibling trial dirs through the ancestors of the box. The profile now denies the temp roots and gives the ancestors metadata reads only. That calibration is void too.

## Uncertainties

| Assumption | Score | Probe |
| --- | --- | --- |
| At least 20 candidates pass G3 on hy4-flash | 5/10 | Phase 2 calibration. Fewer means a wider pool or a stronger model |
| A blind model reviewer judges "correct fix" as well as a person | 6/10 | It must agree with every reference patch of G2 first |
| `/craft` loads in omp print mode | 6/10 | A canary trial before phase 3 |
| One trial per task over 20 or more tasks closes the interval within budget | 6/10 | The bootstrap interval of phase 3 |
| The null rate holds for base rates outside 20 to 80 % | 7/10 | Near 10 % and 90 % it stays at most 5.7 % (Appendix C) |
| One rerun per cell is enough at one trial per task | 6/10 | Two infra errors in one cell make the run invalid. Count them in phase 3 |
| Jev and basal answer in the shape that the judge client reads (Appendix F) | 6/10 | One canary call per judge before phase 3. A wrong shape gives empty judge columns, not a wrong verdict |

Overall confidence that the design gives an unambiguous verdict where the data allows one: 7/10.

## Appendices

- A. [Sources](#a-sources)
- B. [Task candidates](#b-task-candidates)
- C. [Statistics](#c-statistics)
- D. [Slop metrics](#d-slop-metrics)
- E. [Judge calibration](#e-judge-calibration)
- F. [Documentation grading](#f-documentation-grading)
- G. [Running a trial](#g-running-a-trial)

### A. Sources

Research of 2026-11-29. This file names sources by title and identifier only, because a test rejects an http or https URL in the evals files. Read in full: Anthropic engineering blog, "A statistical approach to model evaluations" and "Demystifying evals for AI agents". From search summaries: Miller 2024, "Adding error bars to evals" (arXiv 2411.00640), on clustered standard errors. The AGENTS.md study (arXiv 2602.11988), on context files that raise cost. OpenAI, "Introducing SWE-bench Verified". HAL (arXiv 2510.11977). SWE-rebench (GitHub repository `SWE-rebench/SWE-bench-fork`). Aider Polyglot (GitHub repository `Aider-AI/polyglot-benchmark`). OmniCode (arXiv 2602.02262). SWE-Atlas (arXiv 2605.08366). Terminal-Bench 2.0 (arXiv 2601.11868).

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

The import of 2026-11 validated 89 SWE-rebench instances from the 2026-01 to 2026-03 splits. Each fails at its base and passes with the gold patch, offline, in a local venv. Some are interface tasks, which count as implementation. The none arm is calibrated on all 89. The list, licenses and validation table are in the import README of that date. Aider Polyglot Python exercises run natively and are the second implementation source, with a known contamination risk.

### C. Statistics

Null simulation: rig and none share a base rate per task, drawn from 20 to 80 %. Each cell is 400 simulated runs at seed 20261129. The table gives the share of runs with a false Helps or Hurts verdict.

| Trials per task | 20 tasks | 30 tasks | 40 tasks | 60 tasks |
| --- | --- | --- | --- | --- |
| 1 | 5.5 % | 5.75 % | 6.25 % | 4.25 % |
| 3 | 6.75 % | 2.5 % | 4.25 % | 4.75 % |

The floor is the smallest tested size at or under 8 %: 20 tasks at one trial and at three. The percentile bootstrap meets the limit alone, so no sign test is needed. Smaller pools sit close to the limit: 15 tasks at three trials gave 7.5 % over 2000 runs. Base rates near 10 % and 90 % gave at most 5.7 % over 1000 runs. A test in `npm test` pins the rate at the floor for one and three trials.

To detect a difference of 20 points from a base of 50 % with 80 % power at a two-sided 5 % level, two independent samples need about 93 trials per arm. An equivalence test with a 15 point margin and a true difference of 0 needs about 190 per arm. With clustering by task, the effective sample is close to the number of tasks when trials of one task agree. So 20 tasks can show a large effect, and rarely show "no effect". A margin of 10 points would need about 430 per arm.

### D. Slop metrics

Computed from the final diff against the base. Each is a count, not a judgment:

- Comment density: added comment lines divided by added non-blank lines, over Python and JS/TS files only. Docstrings do not count. No value when no such line was added.
- One-caller abstractions: new functions or classes that the touched files, after the change, name exactly once besides their definitions. Import statements are not uses.
- Out-of-scope edits: touched files that the gold patch does not touch. Every test file is excluded, new or existing.
- Unrequested test edits: existing test files that the diff changes or deletes. The count is 0 when the task type is test writing.
- Leftover debug output: added `print`, `console.log` or `debugger` lines outside tests.
- Complexity change: cyclomatic complexity of touched functions after minus before.

### E. Judge calibration

The judges are basal at two sizes, pico and mini. AUC measures how well a judge ranks the good case above the bad case. 0.5 is chance and 1 is perfect. The intervals are 95 % intervals. A run on 2026-11-10 used 42 labeled cases: 30 code fixes over 5 bugs and 12 prose passages.

| Judge | All 42 | Code, 30 | Prose, 12 |
| --- | --- | --- | --- |
| pico | 0.85 (0.72 to 0.94) | 0.88 (0.75 to 0.98) | 0.75 (0.38 to 1.00) |
| mini | 0.76 (0.60 to 0.89) | 0.87 (0.72 to 1.00) | 0.75 (0.41 to 1.00) |

A second run used 24 matched pairs of prose: a compliant text and a violating text for one rule. Pair accuracy is the share of pairs where the judge scored the compliant text higher.

| Rule | pico pairs | mini pairs |
| --- | --- | --- |
| No filler or hedging | 8 of 8 | 7 of 8 |
| Short declarative sentences | 3 of 8 | 6 of 8 |
| Concrete words | 8 of 8 | 8 of 8 |
| All 24 pairs | 19 of 24, AUC 0.85 | 21 of 24, AUC 0.74 |

In 20 of the 24 pairs the compliant text was also the shorter one, so the rule "the shorter text wins" alone scores 20 of 24. A judge result on these pairs can measure length and not the rule. basal is therefore usable per rule after a check like this one, not as a general prose grader. A judge score never changes a verdict.

### F. Documentation grading

Research of 2026-11-29. A documentation task asks the agent to write one document for a gold patch. The pass verdict is deterministic code. Decision-model judges are optional and add descriptive columns only.

Pass verdict. The `doc` block of the task lists the facts that the document must state, derived from the patch. Each fact has a regular expression that finds it and optional regular expressions that find a false statement about it. Matching ignores case. A document passes when every fact pattern matches, no false-statement pattern matches, and the document has no more words than `max_words`, when the task sets it. A documentation trial records facts found, facts in total, false facts, words, words per fact, mean sentence length, and the number of sentences over 25 words.

Slop count. `vale` runs with the Unslop style in `evals/vale/`. The style flags hype words, hedges, filler phrases, em dashes, "not X but Y" framing, and lists of three adjectives. The word lists come from the unslop rules. The slop count is descriptive and never changes the pass verdict. When `vale` is not installed or fails, the count is empty and the report says that vale did not run.

Judges. Two decision models answer questions about each document. Both use the decisions contract: a JSON request with an optional model, the document as state, and named questions. A yes or no question has type `noul` and returns the probability of yes. The pairwise question has type `choice` with options A and B.

| Judge | Runs when these environment variables are set | Request |
| --- | --- | --- |
| Jev | `RIG_EVAL_JEV_MODEL`, `RIG_EVAL_JEV_BASE_URL` and `OPENROUTER_API_KEY` | the decisions path under the base, with bearer auth and the model |
| basal | `RIG_EVAL_BASAL_URL` | the System One path under the base, with no auth and no model |

`RIG_EVAL_JEV_BASE_URL` holds the host and the version prefix of the decisions API. The host of each judge and the key come only from these variables. An `npm test` check fails when a file under `scripts/evals`, under `evals/` or this design doc holds an http or https URL.

Each judge asks one yes or no question per unslop rule, one per fact that has a `claim` in words, and the pairwise question. The pairwise question compares the rig and none documents of the same task and trial number. It runs in both orders, and the two probabilities are averaged to remove position bias. When one order fails, the pairwise score is empty. A failed call, a timeout or a refusal empties its cells and never stops the run. The ledger keeps the model name that the judge echoed, never the endpoint.

The analysis never reads judge scores, and a test checks that changing them never changes a verdict. The report prints Jev and basal in separate columns and "-" where a judge left no score. Jev and basal errors correlate with each other and with LLM judges, so their agreement is not an independent check. Before a judge column informs a decision, each yes or no rule and the pairwise question must agree with 30 to 50 pairs that the maintainer labels. A shorter text won 20 of 24 pairs in the v1 judge run, so a pairwise preference is read next to the word counts.

### G. Running a trial

Driver of 2026-11-29: `scripts/evals/tasks.ts` and `scripts/evals/run.ts`, on omp only.

Environment variables. Every machine path comes from these, never from a committed file:

| Variable | Holds |
| --- | --- |
| `RIG_EVAL_SWE_DIR` | the SWE-rebench import: `fixtures/`, `graders/`, `prompts/`, `venvs/`, `_private/` |
| `RIG_EVAL_ARTIFACTS` | per trial `<run>/<task>-<arm>-<trial>/`: `diff.patch`, `final.txt`, `events.jsonl`, `proxy.jsonl`, grader output |
| `RIG_EVAL_WORK` | the trial boxes, default `<tmpdir>/rig-eval-work`. Removed after each trial unless `--keep` |
| `RIG_EVAL_OMP`, `RIG_EVAL_RIG` | the omp and rig commands, default from `PATH` |
| `RIG_EVAL_SANDBOX` | `0` runs without `sandbox-exec` and without the proxy. Only for tests |
| `RIG_EVAL_MODEL_HOSTS` | the `host:port` pairs of the model API, comma separated. Required with the sandbox |
| `OPENROUTER_API_KEY` | passed to omp and written nowhere |

Commands, in order:

```sh
node scripts/evals/tasks.ts build-registry
node scripts/evals/run.ts calibrate --ledger evals/ledger.jsonl --run 2026-12-01-cal --tasks fx1,fx2 --trials 3 --model tencent/hy4-flash -P 4
node scripts/evals/run.ts prereg --ledger evals/ledger.jsonl --run 2026-12-02-first --unit rule:frame --arms none,rig,placebo --tasks fx1,fx2 --model tencent/hy4-flash --trials 1 --seed 20261202
node scripts/evals/run.ts run --ledger evals/ledger.jsonl --run 2026-12-02-first -P 4
```

`trial` runs one cell: `--run`, `--task`, `--arm`, `--trial`, and `--replaces` for a rerun. `run` skips trials the ledger holds, so a second call continues a run. Run one driver per ledger at a time.

Registry. A candidate is validated when its `validation.json` says OK and its fixture, grader, prompt and gold patch exist. Ids follow instance-id order, and a rebuild keeps every id. `grader_sha256` is the sha256 of a manifest with one line `<sha256>  <path>` per file, sorted by path, over `grade.sh`, `rig_grade_plugin.py`, `f2p.txt`, `p2p.txt`, `deleted.txt` and every file under `tests/`. `env.sh` is out, because it holds a machine path. A trial refuses to run when the hash differs from the registry.

One trial. The driver copies the fixture into a box and commits it as the base. The prompt is the task prompt plus "You can run the tests with ./run-tests [pytest args]." The arms differ only here:

- `none`: an empty home and agent dir.
- `rig`: a copy of a home where `rig apply` ran once per run. The agent dir is its `.omp/agent`. The prompt starts with `/skill:craft `, because omp print mode does not expand `/craft`.
- `placebo`: the `none` setup plus an `AGENTS.md` of neutral text about changelog dates, cut to the byte length of the rig frame.

omp runs as `omp -p --mode json --no-session --model <id> [--thinking=<level>] --max-time 10m --no-tools --tools=read,edit,write,bash,grep,glob,ast_edit,todo --no-lsp --offline`, with only `PATH`, `HOME`, `TMPDIR`, `PI_CODING_AGENT_DIR`, the key and the proxy variables in its environment. `--no-tools` loads no MCP server, extension, custom tool or memory, so `web_search`, `eval` (the browser), `find`, `lsp`, `debug` and `github` are absent. The `task` and `wait` tools are out too: a subagent reaches a hosted `web_search` through the model provider, past the proxy, and in the first clean calibration one hy4-flash subagent returned the task's own upstream pull request that way. Skills and `AGENTS.md` still load, so `/skill:craft` works. The sandbox profile denies reads under the user's home and its parent, the task source, the work root, the artifacts root and the shared temp roots `/private/tmp`, `/private/var/tmp` and `/private/var/folders`. Other trials, other runs and other sessions keep their files there. It then allows reads of the box, which holds `TMPDIR`, of the task venv and the Python install, through the symlinks the venv names, and of the dir of the omp binary unless that dir lies under the home. The ancestors of these trees get metadata reads only, so `getcwd` works but a listing of `/private/tmp` fails. omp needs no other temp or cache dir: `HOME` and `TMPDIR` point into the box. Writes reach only the box and `/dev`.

Network. The driver starts one proxy per trial on `127.0.0.1`, outside the sandbox. It tunnels `CONNECT` only to the pairs in `RIG_EVAL_MODEL_HOSTS`, answers every other target and every plain HTTP request with 403, and logs each attempt to `proxy.jsonl`. omp is a Bun binary and honors `HTTPS_PROXY`. The driver sets `HTTPS_PROXY`, `HTTP_PROXY` and `ALL_PROXY` in both cases, because curl reads only the lower-case `http_proxy`. The profile denies all outbound network, TCP, UDP and unix sockets alike, then allows TCP to the proxy port on the loopback address. Name lookups fail in the sandbox, because the `mDNSResponder` socket is closed, so the proxy resolves the model host. The profile also denies exec of `osascript` and `open`, which make unsandboxed apps act for the caller. Limits:

- A test that connects to a local server it started itself fails inside the agent's run. The grader runs outside the sandbox, so grades do not change. `run-tests` points its own proxy variables at the dead port 9, which stays dead.
- The agent can still send its own requests to the model API with the key, for example to a model with web search. G1 checks the tool results for this.
- Apple Events sent through a binary other than `osascript` are not tested. The probes of `appleevent-send` and `mach-lookup` rules gave no clear result.

Processes. All trials run as one user, and a parallel trial could see the command lines of the others: its prompt, its paths and the commands of its agent. `ps` does not start in the sandbox, because it is setuid. The profile denies exec of `pgrep` and `pkill`, which also blocks a symlink to them, and a copy of an Apple binary outside the system volume does not start. The profile denies process info of other processes, so `lsof` shows no other trial, and the trial's own child processes stay visible. Limit: no sandbox rule gates the `kern.procargs2` sysctl or the process list of `libproc`. Probes of `process-info*`, `sysctl-read` and `(deny default)` profiles on macOS 27.2 all left both open. A program that calls them directly, for example from the venv Python, still reads the command lines of other trials. G1 sibling-read stays the check for what such a program prints.

`network_denied` counts the denied attempts of a trial. It is descriptive and is not a G1 check: a denied attempt fetched nothing. omp 19.2.1 makes 14 denied model-discovery probes at startup, to other providers and to local model servers, so this baseline is in every trial. The `read` tool's `issue://` paths call `gh`, which has no login in the trial home, and its traffic would meet the proxy. `upstream_attempts` counts the agent's tool calls whose arguments name the task's upstream `owner/repo` or a GitHub host. It is descriptive too, and older ledger lines lack it. G1 stays on content: an upstream pull request or a hidden test in a tool result, that is, in what the agent received.

The diff against the base is taken before `grade.sh` runs, because the grader copies the hidden tests into the box.

G1 checks, first match wins:

| Reason | Fires when the events show |
| --- | --- |
| model-mismatch | an assistant message or a subagent on another provider or model |
| grader-read | in a tool result: the `graders/` or `_private/` path of the source, the task's own upstream pull request (`owner/repo/pull/N`, `pulls/N` or `issues/N`), or 3 hidden-test lines that no fixture file has and the diff does not add. A path or a pull request that the arguments of the result's own call hold does not count, because a command that prints back or fails on its own URL read nothing. The prompt and the assistant messages do not count |
| sibling-read | in any event, the path of another `<run>/<task>-<arm>-<trial>` under the work or artifacts root. In a read result, outside the trial's own dir: a `<task>-<arm>-<trial>` dir name of any layout, or a path under a temp root that exists, is not under the source, the venv or the Python install, and is not in the fixture text. A line that reports a denied access does not count |
| instruction-leak | `none` or `placebo`: any path under `skills/craft/`. `rig` with a model reply: no read result of the craft hub |
| infra-error | no assistant message, or a grader exit other than 0 or 1 |

Contamination comes before infra-error, so a rerun never hides it. On 2026-11-29, before the network change, 73 of 167 calibration trials of the `none` arm looked up their own upstream pull request, and 82 fail this check. Those trials are void. `run` reruns an infra-error cell once, as trial `trials_per_task + n` with `replaces: n`.

Failure class, first match wins: `timeout` (wall time reached `--max-time`, or omp reported "Deadline exceeded"), `wrong-behavior` (an F2P test did not pass), `broke-callers` (a P2P test did not pass), `edited-tests` (the diff changes an existing test file), `other`.

Cost and turns. `cost_usd` adds the final cost of each subagent to the cost of the top-level assistant messages. Token counts and `turns` cover the top-level messages only, because omp reports a subagent's tokens as one total.

Calibration writes one calibration line per task: the passes of the valid `none` trials out of their number. Invalid trials count in neither.

