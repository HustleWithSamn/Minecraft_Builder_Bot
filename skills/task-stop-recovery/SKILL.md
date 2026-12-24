---
name: task-stop-recovery
description: Handle cancellation, batching and unclassified execution failures without runaway retries.
triggers: [BATCH_LIMIT, CANCELLED, CHUNK_NOT_LOADED, MISSING_BUILD_MATERIALS, NO_PROGRESS, SURVIVAL_EMERGENCY, TOOL_EXECUTION_ERROR, TOOL_TIMEOUT]
always: false
enabled: true
priority: 3
---

# task stop recovery

CANCELLED is an operator/task boundary: stop movement, queued actions and requests; do not restart old work. BATCH_LIMIT with verified progress is a resumable boundary, not completion. On TOOL_TIMEOUT or TOOL_EXECUTION_ERROR inspect the nested error and the actual world/inventory once. For low-health survival, address the emergency before continuing. If a blocker repeats without verified progress, stop and report tool, code, coordinates and expected/actual evidence; never guess destructive recovery. Unknown errors remain unverified and require review.
