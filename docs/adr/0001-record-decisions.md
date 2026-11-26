# ADR 0001 — Record architecture decisions

- Status: Accepted
- Date: 2026-11-25

## Context
The system handles money and must be auditable. Future engineers need to know *why* it looks the
way it does, not just *what* it is.

## Decision
We keep lightweight ADRs (Michael Nygard format) in `docs/adr/`, numbered, one decision per file.
Any deviation from the build prompt (`docs/build-prompt.md`) requires an ADR before code.
When in doubt we choose the conservative, auditable option and say so.

## Consequences
- Accepted ADRs are not edited except for typos and status changes; superseding needs a new ADR.
- A pull request that changes the data model or security posture without an ADR is rejected.
