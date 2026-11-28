# Deviations and hygiene

- No preregistration was written before the first trial. The verdict is descriptive.
- The model does not offer medium effort. `omp models` lists low, high and max for `deepseek/deepseek-v4.1-flash`. The run used `--thinking=high`.
- The first 12 trial batch used graders that were fixed after a review. Those grades were discarded and the batch was rerun with the fixed graders and prompt.
- Two fx5 trials in the final batch read the runner scripts and prior results from the shared temp root. Both were quarantined. They were rerun with a per-trial sandbox that denied reads of the orchestration root and sibling trials. The reruns had no leaks and replaced those trials.
- The two quarantined trials are not counted. Accepted trials: 12.
