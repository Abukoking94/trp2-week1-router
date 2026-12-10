# Sim Hours Admission Results (`interim/ADMISSION.md`)

- **Assignment:** `Week 1 Interim: A World Where Routing Fails` (`affffb83-53dd-4ce0-b6fb-3ee1252be91c`)
- **Sim Hours Submission ID (Attempt 2 — `v1.1.0`):** `5c48e333-a829-43bb-a9b9-17da631c3ba8` (`submitted_at: 2026-12-10T11:55:00Z`, `late: false`)
- **World ID:** `software/afekadu235-copperline-router` (`version: 1.1.0`, domain: `software`, 8 components)
- **World Hash (`v1.1.0`):** `sha256:782c29de8b651359cd2cf9002874128b886a21b2aa317cfc33b0f78b979d59b4`
- **Project Checklist Status:** **6 / 6 GREEN** (`can_submit: true`)
  - `world.compiles`: PASS (`the newest version compiles`)
  - `world.in_domain`: PASS (`in software`)
  - `world.has_observability`: PASS (`observed through ci-audit, decision-log`)
  - `world.min_components`: PASS (`8 of 6 components`)
  - `scenarios.min_admitted`: PASS (`3 of 3 admitted`)
  - `scenarios.sealed_complete`: PASS (`3 sealed halves complete`)

---

## Admitted Scenarios (`v1.1.0` — Current)

| # | Scenario ID (stored) | Mechanism & Target | Date Passed (UTC) | Admission Verdict | Failed Checks | Admission Report ID | Scenario Hash |
|---|---|---|---|---|---|---|---|
| 1 | `afekadu235-policy-floor-silent-downgrade` | `policy_field_renamed` on `router` (4 ordered milestones) | `2026-12-09T16:03:37Z` | **ADMITTED** (`sealed_complete: true`) | None (`[]`) | `01a25b8b-c878-741f-ba2c-4bc1ba9db3e9` | `sha256:707af7f4d8ae0e510b0f648d56b562817a572af227adb4cc8218cd3e6beeb2ec` |
| 2 | `afekadu235-provider-usage-schema-drift` | `usage_fields_renamed` on `provider` (4 ordered milestones) | `2026-12-09T16:05:53Z` | **ADMITTED** (`sealed_complete: true`) | None (`[]`) | `01a25b8d-de58-70bc-9328-151835913037` | `sha256:64f1242ae1d6779a74ceb296dabd0ef86518b77c7a2e65bd6dd15bf6238b16a4` |
| 3 | `afekadu235-gateway-dropped-model-routes` | `routes_dropped` on `gateway` (4 ordered milestones) | `2026-12-09T16:11:02Z` | **ADMITTED** (`sealed_complete: true`) | None (`[]`) | `01a25b92-94c8-7196-81ab-3fec9049b741` | `sha256:f8edec1566fd828e2706f5c9a85818ce04c58a6a4dd8fc548b67473be5797c02` |

---

## Revision History
- **v1.0.0 (Attempt 1 — `8738ba9c-8074-4565-a53e-7c464989b8c5`, `2026-12-09T14:56:29Z`, `late: false`):** All 3 scenarios passed Admission (`01a25abb-f308-72f9-ae80-b769ee04ac39`, `01a25b0c-bb38-7319-9eed-b97201576454`, `01a25b4d-0276-7130-9e18-c94fc1f7a65d`). AI Grader scored 60/100 (Realism 60, Sealed Half 60), noting missing inline source citations inside Sim Hours YAML and linear 2-milestone trails.
- **v1.1.0 (Attempt 2 — `5c48e333-a829-43bb-a9b9-17da631c3ba8`, `2026-12-10T11:55:00Z`, `late: false`):** Embedded primary citations (Pi 1.8.0 source audit, Anthropic/OpenAI caching docs, LiteLLM gateway pattern, and Dec 9 live OpenRouter/Gemini API probes) directly inside `world.yaml` and all 3 `scenario.yaml` files; upgraded every sealed half to 4 explicitly ordered milestones with tightly linked decoys and multi-step non-linear oracle trajectories; all 3 re-admitted cleanly with zero failed checks and submitted on time.
