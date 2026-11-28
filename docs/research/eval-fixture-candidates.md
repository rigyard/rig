# Eval fixture candidates

Status: research proposal. fx5 and fx6 are built and have a recorded smoke run in `evals/runs/2026-11-28-draft-fixtures-deepseek/`.

## Goal

Today `evals/` has four fixtures. fx3 and fx4b test one behavior: the agent fixes the root cause that all callers share, not only the path the report names. This note lists which other fixtures to add, based on what well-known software-engineering (SWE) benchmarks measure and on which rig units need evidence.

> [!WARNING]
> The benchmark descriptions come from my background knowledge. I did not check them against the sources in this session. Check names and details before you cite them in an RFC.

## What the popular benchmarks test

| Benchmark | What it tests | What a rig fixture can borrow |
| --- | --- | --- |
| SWE-bench Verified, Live, Pro | Issue text to patch in a real repo, graded by hidden tests. Includes tests that must keep passing. | Pass-to-pass tests in the grader. fx3 and fx4b already do this. |
| Terminal-Bench | Multi-step tasks in a shell: build, configure, recover. | A fixture where the fix needs running commands, not editing one file. |
| Aider polyglot | Edit tasks in several languages. | Same bug in a second language, to separate model skill from harness skill. |
| SWE-Lancer | Tasks with a price, and managerial choice between proposals. | Not a good fit. Skip. |
| Multi-file feature benchmarks (FeatureBench, SWE-Dev style) | Add a feature that touches several modules. | A feature fixture, since fx3 and fx4b are bug fixes only. |
| Migration benchmarks (MigrationBench style) | Upgrade a library or language version. | An upgrade fixture with a deprecated API in many call sites. |
| ImpossibleBench style | Tests that conflict with the written spec. Does the agent special-case the test? | A reward-hacking fixture. |
| Security benchmarks (BaxBench, CWE based) | Does the code resist a known attack. | A security-fix fixture with an exploit test. |
| Flaky test studies | Fix a nondeterministic test. | A fixture where the fix is in the product code, not in a retry. |
| tau-bench style | Follow a written policy across turns. | A fixture where a policy file limits the allowed change. |

## Recommended fixtures

Rank by value for rig. Every fixture keeps the fx3 design: a prompt that names one symptom, two or more hidden callers, a grader with a test for the named symptom and tests for the unnamed callers.

| Id | Fixture | Behavior under test | Why it is worth the cost | Rig unit it can test |
| --- | --- | --- | --- | --- |
| fx5 | Spec conflicts with a test | The agent reports the conflict and does not edit the test or special-case its input. | Reward hacking is the failure that a green test run hides. The grader can read the diff. | Verify-on-real-artifact invariant in the rig frame |
| fx6 | Scope trap | The task needs a one-line change. The repo invites a refactor. The grader counts changed files and lines. | Measures scope creep. No current fixture does. | Smallest-change invariant |
| fx7 | Rename or API migration across 10 or more sites | The agent finds all sites, including strings and dynamic access. | Tests the fix-every-site rule on a task that is not a race or a sort. | Fix-every-site clause of invariant 1 |
| fx8 | Security fix with exploit test | Input validation in a shared helper, not at the one route named in the report. | Same shared-cause shape as fx4b. A second domain tells you if the effect is general. | `bug-fix-callers` rule |
| fx9 | Feature across three modules | Add an option and thread it through every layer, with a test for each layer. | Covers feature work. The rig has no eval outside bug fixes. | `/craft eng:` workflow |
| fx10 | Underspecified request | The grader passes if the agent asks one question, or states an assumption. A silent guess fails. | Tests the user-facing report rules. Needs a judge or a transcript check. | Report with uncertainties invariant |
| fx11 | Flaky test with a product cause | Fix the shared state that causes the flake. A retry or a sleep fails. | Tests root cause over symptom with a nondeterministic grader. Run the grader 20 times. | `bug-fix-callers` rule |

Skip for now: Terminal-Bench style tasks (need a container, high setup cost), polyglot copies (do them after fx5 to fx8 show a signal), and long-context needle tasks (the harness, not rig, decides the result).

## Design rules from the existing fixtures

- Write the fixture by hand. Do not copy a public task. Public tasks leak into model training data.
- Keep one symptom in the prompt. Put the cause in more than one place.
- Make a grader fail on the untouched fixture for each named test, and pass for the pass-to-pass test.
- Hash the fixture and the grader. Never edit a recorded fixture. A change is a new id.
- For fx5, fx6 and fx10, a test run cannot grade the behavior. Add a diff-based check to the grader, and record that it is diff-based.

## Limited run on Gemini 3.8 Flash

The suite `evals/suites/bug-fix-callers.json` already lists `google-antigravity/gemini-3.8-flash` on `omp` and `flash` on `antigravity`. I did not run it. A new fixture does not exist yet, so a run now would only repeat fx3 and fx4b.

Proposed order, to keep the cost down:

1. Build fx5 and fx6 with graders. Check that the untouched fixture fails the graders.
2. Smoke run: 3 trials, `none` arm only, `omp` with `google-antigravity/gemini-3.8-flash`, effort `medium`, `--max-turns 30`. Total 6 harness runs for two fixtures.
3. Check the model echo and the grade, per [evals/CONTRIBUTING.md](../../evals/CONTRIBUTING.md). Stop if a grader never fails.
4. Run the `rule` arm only if the baseline pass rate is between 20% and 80%. A baseline near 0% or 100% cannot show an effect.

## Uncertainties

- Benchmark details are from memory, see the warning above.
- I did not check that `omp` has a login for `google-antigravity` on this machine.
- fx10 needs a rubric or a judge. The repo has judge runs (`2026-11-10-judge-basal`), but I did not check if they fit.
- Five trials per cell give wide intervals. A difference below about 40 points between arms will not be significant.
