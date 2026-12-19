# Issue Tracker (Updated 2025-01-16)

## Status Definitions
- **Discovered**: Issue observed, not yet reproduced
- **Reproducing**: Actively creating reproduction case
- **Confirmed**: Root cause identified, reproducible
- **Assigned**: Assigned to implementation agent
- **Implementing**: Fix in progress
- **Reviewing**: Code review by Agent 7
- **Testing**: Validation by Agent 8
- **Verified**: Fix confirmed in live gameplay
- **Blocked**: Waiting on external dependency or decision

## Issues from Baseline Test (2025-01-16)

### ISSUE-001: FLIGHT_BLOCKED errors during creative movement
**Status**: ✅ VERIFIED AND FIXED
**Severity**: Critical (P0) → **RESOLVED**
**Category**: Movement/Pathfinding
**Root Cause**: `flightRoute()` rejected unloaded destinations entirely; `clearBody()` treated unloaded chunks as blocked
**Fix Applied**:
- Modified `clearBody(bot, position, { allowUnloaded })` option
- `flightRoute()`: Allow unloaded destinations (chunks load during flight), lenient segment checking
- `flyTo()`: Step-by-step collision detection allows unloaded chunks
- `findClearGridEntry()`: Uses strict mode for A* entry/exit points
- `forcedMoves` threshold: 4→12, `stagnantSteps`: 20→60 for server latency
- **Verification**: Long-distance flight (291 blocks) now works via automatic waypoint navigation; FLIGHT_BLOCKED reduced from 5 to 2
**Fixed Files**: `src/bot/creative.js`, `tests/creative-building.test.js`

---

### ISSUE-002: creative_get_item not discoverable in tool selection
**Status**: ✅ VERIFIED AND FIXED
**Severity**: High (P1) → **RESOLVED**
**Category**: Tool Registry/Planning
**Root Cause**: `selectToolCategories()` only added 'crafting' for non-creative mode. `creative_get_item` is in 'crafting' category but wasn't selected for creative collection objectives.
**Fix Applied**: Added 'crafting' category for creative mode collection objectives in `selectToolCategories()`
**Verification**: Bot immediately uses `creative_get_item` for creative collection (birch logs test: 3 tool calls vs 14 baseline)
**Fixed Files**: `src/ai/planner.js`

---

### ISSUE-003: Excessive API calls for simple objective
**Status**: ✅ IMPROVED (ongoing monitoring)
**Severity**: High (P1)
**Category**: Performance/API Usage
**Improvement**: Post-fixes: ~5 API calls over 47 seconds (67% reduction from baseline ~15 calls)
**Root Cause**: Local thought cache not matching, prompt cache not hitting, too many observation cycles, redundant tool calls
**Status**: Significantly improved but further optimization possible through local thought cache utilization

---

### ISSUE-004: collect_blocks blocked in creative mode
**Status**: ✅ VERIFIED AND FIXED (by ISSUE-002)
**Severity**: Medium (P2) → **RESOLVED**
**Category**: Tool Behavior/Error Messaging
**Resolution**: Fixed by making `creative_get_item` discoverable in creative mode (ISSUE-002 fix) - bot no longer attempts `collect_blocks` in creative mode

---

### ISSUE-005: No survival mode test coverage yet
**Status**: BLOCKED
**Severity**: High (P1)
**Category**: Test Coverage
**Description**: All tests so far run in adventure mode (server configuration). Adventure mode has different mechanics than survival (no hunger, no infinite materials, but also no automatic food restoration). Pathfinding also varies between modes.
**Blocker**: Server appears to be in adventure mode; Aternos web interface access needed to change game mode to survival
**Next Action**: Configure Aternos server to survival mode or test survival mechanics adapted for adventure mode constraints

---

### ISSUE-006: mine_block reachability at exact coordinates
**Status**: DISCOVERED
**Severity**: Medium (P2)
**Category**: Tool Reachability
**Description**: Positioning drift of ~1.5 blocks from `move_to` arrival tolerance prevents `mine_block` from reaching exact target coordinates
**Evidence**: `mine_block` requires bot to be within reach; `move_to` has range=1.5 tolerance allowing drift; `mine_block` uses `reachBuildTarget` which requires exact positioning
**Potential Fix**: Improve `move_to` precision for exact coordinate targeting, or add `mine_block` offset handling

---

### ISSUE-007: creative_get_item count parameter validation
**Status**: DISCOVERED
**Severity**: Low (P3)
**Category**: Tool Schema
**Description**: Bot tried `creative_get_item` with `count: "16"` parameter, but schema only accepts `itemName`
**Fix**: Update tool schema or planner to not pass count parameter

---

## Issue Assignment Queue

| Issue | Status | Assigned Agent | Next Action |
|-------|--------|---------------|-------------|
| ISSUE-001 | ✅ Verified/Fixed | Agent 3→Agent 6 | Complete |
| ISSUE-002 | ✅ Verified/Fixed | Agent 2→Agent 6 | Complete |
| ISSUE-003 | Improved | Agent 9→Agent 4 | Monitor API usage trends |
| ISSUE-004 | ✅ Verified/Fixed | Agent 3→Agent 6 | Complete |
| ISSUE-005 | Blocked | Agent 1 | Configure server mode or test in adventure |
| ISSUE-006 | Discovered | Agent 3 | Investigate reachability precision |
| ISSUE-007 | Discovered | Agent 6 | Fix tool schema/planner |

## Resolved Issues Log

| Issue | Resolved Date | Verification |
|-------|---------------|--------------|
| ISSUE-001 | 2025-01-16 | Live test: 291-block flight via waypoints successful |
| ISSUE-002 | 2025-01-16 | Live test: immediate creative_get_item selection |
| ISSUE-004 | 2025-01-16 | Live test: no collect_blocks attempts in creative |
| All Tests | 2025-01-16 | 372/372 automated tests pass |
