# Deviations and hygiene

- No preregistration was written before the first trial. The verdict is descriptive.
- omp approves every tool call by itself, where the recorded Claude Code runs used an allowlist. Each trial ran in a per-trial sandbox, see the summary notes.
- The fx5 prompt says to run npm test. omp has no allowlist, so npm test ran. The fx5 script fails on Node 26.3.0 until an agent edits it.
- The history stores the model id that omp echoed. The provider is openrouter.
- Accepted trials: 12.
