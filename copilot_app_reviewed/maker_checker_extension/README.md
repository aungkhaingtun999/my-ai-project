# Maker–Checker extension (not integrated)

This folder preserves an optional platform-owner two-person approval workflow for tenant subscription/status changes.

- A Maker proposes a constrained change.
- A different Checker approves or rejects it.
- The decision and actor are written to an audit table.
- Direct legacy tenant mutation is intended to be disabled when the extension is integrated.

**Do not apply these migrations to the provisioned Neon database yet.** The current Cloud API does not mount the extension, the migration grants must be reconciled with the actual `copilot_app_api` role, and end-to-end two-person tests are still required. This is source preservation, not a completed production feature.
