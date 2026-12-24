---
name: protection-recovery
description: Respect protected projects and preserve existing structures during recovery.
triggers: [BREAK_NOT_PERMITTED, PROTECTED_AREA_CONFLICT]
always: false
enabled: true
priority: 3
---

# protection recovery

Do not disable protection, switch to nuke, enlarge clear bounds or use generic edits to bypass a protected schematic. Temporary supports are removable only when exact coordinates are recorded for this project; continue_project cleans those before conflict checks. Unrecorded cobblestone is not proof of ownership. Report the protected coordinate and zone. Ask the operator only when changing authorization or the source design is actually required; otherwise keep the saved build paused.
