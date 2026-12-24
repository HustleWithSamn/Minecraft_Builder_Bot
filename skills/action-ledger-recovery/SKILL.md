---
name: action-ledger-recovery
description: Reconcile interrupted construction without replaying uncertain world changes.
triggers: [ACTION_BUSY, ACTION_NOT_VERIFIED, ACTION_CONTEXT_CHANGED, ACTION_RECONCILIATION_REQUIRED]
always: false
enabled: true
priority: 3
---

# Construction action receipts

- ACTION_BUSY: another actor/process has reserved this cell. Wait for that assignment to settle; do not send an overlapping edit or spawn another client.
- ACTION_NOT_VERIFIED: the observed postcondition did not match. An acknowledgement is not success. Keep the source project and inspect the recorded expected/actual block once.
- ACTION_CONTEXT_CHANGED: stop until the bot is back in the saved server, dimension and version context. Do not carry an old plan into a different world.
- ACTION_RECONCILIATION_REQUIRED: the current block differs from both the recorded starting state and the intended result. Pause and report the coordinate and evidence. Do not clear the ledger, nuke the cell or overwrite the foreign block to make recovery pass.
- Resume reconciliation reads the world; it does not automatically replay old actions. Already observed placements are skipped. Unloaded cells and uncertain mob identities remain unverified. Existing spawn UUIDs and explicit replacement authorization still govern setup.
