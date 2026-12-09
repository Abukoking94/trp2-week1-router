# TRP2 Week 1: Copperline Pi Model Router (`week1-router`)

Model routing plugin for the Pi coding agent (`@earendil-works/pi-coding-agent@1.8.0`) built for Copperline's agent platform, evaluated via Harbor on SWE-rebench.

## Week 1 Interim Submission (`interim/` + `PREDICTIONS.md`)

- `PREDICTIONS.md` — Calibrated failure probabilities (0–1) committed prior to Wednesday 20:00 UTC for Saturday Brier-score verification against `FAILURES.md`.
- `interim/world/world.yaml` — Copperline Agent Platform Sim Hours world v2 (`software/copperline-router`, 8 components, domain `software`).
- `interim/world/scenarios/` — Three admitted routing-failure scenarios, each with public (`scenario.yaml`), sealed (`sealed.yaml`), and grading (`rubric.yaml`) halves:
  1. `policy-floor-silent-downgrade` (plugin policy-key mismatch silently routing protected paths below tier 3)
  2. `provider-usage-schema-drift` (provider API v2 usage-field rename causing phantom 0% cache hit & budget alert)
  3. `gateway-dropped-model-routes` (gateway config push dropping 3 model routes and returning HTTP 404 on routed switches)
- `interim/ADMISSION.md` — Sim Hours Admission verdicts, report IDs, and pass dates for all three scenarios (`v1.1.0`).
- `interim/SOURCES.md` — All world and scenario mechanisms cited to primary documentation, our `@earendil-works/pi-coding-agent@1.8.0` source audit, and our 9 December 2026 live API observations (`interim/observations/live_run_2026-12-09.json`).
- `interim/PLAYS.md` — Author/oracle plays vs. live baseline LLM agent plays (`recursive/flint-v1.1:free` via OpenRouter, transcripts in `interim/observations/baseline_plays_2026-12-09.json`).
