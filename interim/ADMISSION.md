# Sim Hours Admission Results (`interim/ADMISSION.md`)

- **Assignment:** `Week 1 Interim: A World Where Routing Fails` (`affffb83-53dd-4ce0-b6fb-3ee1252be91c`)
- **Sim Hours Submission ID:** `8738ba9c-8074-4565-a53e-7c464989b8c5` (`attempt: 1`, `submitted_at: 2026-12-09T14:56:29Z`, `late: false`)
- **World ID:** `software/afekadu235-copperline-router` (`version: 1.0.0`, domain: `software`, 8 components)
- **World Hash:** `sha256:d22fc3f54ab7178d634c9c5be0ee4104d6d32ab8d6f1547c2e099806e6688914`
- **Project Checklist Status:** **6 / 6 GREEN** (`can_submit: true`)
  - `world.compiles`: PASS (`the newest version compiles`)
  - `world.in_domain`: PASS (`in software`)
  - `world.has_observability`: PASS (`observed through ci-audit, decision-log`)
  - `world.min_components`: PASS (`8 of 6 components`)
  - `scenarios.min_admitted`: PASS (`3 of 3 admitted`)
  - `scenarios.sealed_complete`: PASS (`3 sealed halves complete`)

---

## Admitted Scenarios

| # | Scenario ID (stored) | Mechanism & Target | Date Passed (UTC) | Admission Verdict | Failed Checks | Admission Report ID | Scenario Hash |
|---|---|---|---|---|---|---|---|
| 1 | `afekadu235-policy-floor-silent-downgrade` | `policy_field_renamed` on `router` | `2026-12-09T12:16:36Z` | **ADMITTED** (`sealed_complete: true`) | None (`[]`) | `01a25abb-f308-72f9-ae80-b769ee04ac39` | `sha256:d01f9fd1c5f8bf4e32c08b208d55f81b06588cee8a6cc46b5b43fe3d42b0ecb5` |
| 2 | `afekadu235-provider-usage-schema-drift` | `usage_fields_renamed` on `provider` | `2026-12-09T13:44:50Z` | **ADMITTED** (`sealed_complete: true`) | None (`[]`) | `01a25b0c-bb38-7319-9eed-b97201576454` | `sha256:e8ee771945f601e27134c092b220d0f6267e4fcd4c93ae504d8dc9268e197f4e` |
| 3 | `afekadu235-gateway-dropped-model-routes` | `routes_dropped` on `gateway` | `2026-12-09T14:55:03Z` | **ADMITTED** (`sealed_complete: true`) | None (`[]`) | `01a25b4d-0276-7130-9e18-c94fc1f7a65d` | `sha256:f8f2b938372f7ecacdb364f1d1f2276fe138499788548ae650f44200d00a5cff` |

---

## Notes
- Every admitted scenario passed all six Sim Hours Admission checks (Schema + lints, Oracle 5× including diagnostic evidence diffing vs. fault-free world, No-op no drift, Baselines fail, Browser = headless, and No sealed leakage).
- An earlier experimental draft (`prefix-cache-bust-spike` using `software/task-runner@1.0.0`'s `prompt_prefix_changed` with a `state.paused` check) was rejected by `noop_no_drift` because `task-runner` has no rollback action to restore `cached_share_bp`; it was excluded from the committed `interim/world/scenarios/` set and replaced by `gateway-dropped-model-routes`, which passed all checks cleanly.
