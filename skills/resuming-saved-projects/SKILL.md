---
name: resuming-saved-projects
description: Resume the recorded site instead of redesigning or rebuilding.
triggers: [resume, continue_project, continue project, saved project, CHUNK_NOT_LOADED, projectId, CLEAR_AREA_TOO_LARGE, CLEAR_PLAN_IMMUTABLE, CREATIVE_WORKFLOW_REQUIRED, INVALID_BUILD_PLAN, INVALID_CLEAR_PLAN, NO_VALID_EDITS, PROJECT_BLOCK_CONFLICT, PROJECT_DESIGN_LOCKED, PROJECT_DESIGN_MISMATCH, PROJECT_NOT_FOUND, PROJECT_SITE_LOCKED, PROJECT_SWITCH_BLOCKED, PROTECTED_PROJECT_CONFLICT, SCHEMATIC_FILENAME_REQUIRED, SCHEMATIC_SITE_CONFLICT, SCHEMATIC_SOURCE_REQUIRED]
always: false
enabled: true
priority: 4
---

# Resume
1. Use `continue_project` with the saved projectId. Never pick a new site or regenerate the design.
2. `CHUNK_NOT_LOADED` means the bot is far from the site. `continue_project` flies back in hops; if it still fails, `move_to` the project origin once, then retry once.
3. "unknown verified" in a batch summary means the site was not scanned, not that progress was lost.
4. Report remaining count from the newest batch only.
5. Do not pass a schematic planId to clear_area: build and clear plans are different. Generic clear_area/edit_structure calls cannot bypass an active schematic's protection. Recorded temporary supports are cleaned by continuation; unknown obstructions need review.
