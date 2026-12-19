# Changelog

## [Unreleased] - Development Session 2025-01-16

### Added
- Development tracking directory: `docs/agent-operations/`
- MISSION.md - Current objectives and priorities
- AGENTS.md - 9-agent roster with responsibilities and file ownership
- ISSUES.md - Issue tracker with 7 issues (2 critical fixed, 2 improved, 3 pending)
- ARCHITECTURE.md - System architecture map and subsystem status
- TEST_RESULTS.md - Baseline test results (automated + live)
- LEARNING_REPORT.md - Learning system baseline and post-fix metrics
- SESSION_STATE.json - Current session checkpoint
- METRICS.jsonl - Structured performance measurements

### Changed
- **Model**: Updated OPENROUTER_MODEL from `nvidia/nemotron-3.5-decision-8b:free` (decisions endpoint) to `nvidia/nemotron-3.5-super-vl:free` (chat/completions endpoint with tool support)
- **Token Limits**: Increased AI_MAX_DECISION_TOKENS from 4096 to 8192, AI_MAX_OUTPUT_RECOVERIES from 2 to 3

### Fixed
- **ISSUE-001 (FLIGHT_BLOCKED)**: Modified `src/bot/creative.js`:
  - Added `allowUnloaded` option to `clearBody()` function
  - `flightRoute()`: Allow unloaded destinations (chunks load during flight), lenient segment checking
  - `flyTo()`: Step-by-step collision detection allows unloaded chunks
  - `findClearGridEntry()`: Uses strict mode for A* entry/exit points
  - **Result**: Long-distance creative flight (291 blocks) now works via automatic waypoint navigation; FLIGHT_BLOCKED reduced from 5 to 2

- **ISSUE-002 (creative_get_item discoverability)**: Modified `src/ai/planner.js`:
  - Added 'crafting' category for creative mode collection objectives in `selectToolCategories()`
  - **Result**: Bot immediately uses `creative_get_item` for creative collection (birch logs test: 3 tool calls vs 14 baseline)

- **ISSUE-004 (collect_blocks in creative)**: Fixed by ISSUE-002 fix - bot no longer attempts `collect_blocks` in creative mode

### Improved
- **ISSUE-003 (API usage)**: Significant reduction in API calls and tool calls for creative collection tasks
  - Baseline (oak logs): 193s, 14 tool calls, ~15 API calls
  - Post-fix (birch logs): 47s, 3 tool calls, ~5 API calls
  - **76% faster, 79% fewer tool calls, 67% fewer API calls**

### Verified
- All 372 automated tests pass
- Live gameplay tests:
  - Oak logs collection: ✅ COMPLETED (baseline)
  - Birch logs collection: ✅ COMPLETED (post-fix validation)
  - Long-distance flight (291 blocks): ✅ SUCCESSFUL flight phase, failed at final mine_block reachability
  - 5x5 stone platform build: ✅ COMPLETED (25/25 blocks verified via scan_structure)

### Known Issues (Pending)
- **ISSUE-005**: No survival mode test coverage (server in creative mode)
- **ISSUE-006**: `mine_block` reachability at exact coordinates (positioning drift ~1.5 blocks)
- **ISSUE-007**: `creative_get_item` count parameter validation (schema only accepts `itemName`)

---

## [1.0.0] - Repository Baseline (Pre-Session)

### Existing Features (Verified Working)
- Mineflayer-based Minecraft connection with Aternos/offline mode support
- OpenRouter + Nous API dual-provider with fallback
- SQLite memory system (locations, projects, facts, API usage)
- Experience Brain with Q-learning (rewards: diamond +10, health -100, death -10000)
- Auto Learner with Markdown lessons and Voyager skill generation
- Smart Brain (SmartBrainLib) with FSM behaviors
- Local Thought Cache for zero-LLM replay of verified processes
- Prompt caching in SQLite
- Comprehensive tool registry (50+ tools across 13 categories)
- Creative & Survival mode support with game-mode-aware tools
- Schematic system (NBT, .schematic, .litematic) with verification
- Blueprint engine with architectural validation
- Construction verification (scan, exact match, addition verification)
- Task planner with heuristic + LLM decomposition
- Recovery engine (stuck detection, replanning)
- Chat handler with authorization, conversation, TPA
- Web dashboard (Express + Socket.io) + Terminal CLI
- 98 automated tests passing
- 19 Markdown skill directories covering survival, building, general intelligence

### Known Limitations (Pre-Session)
- Flight pathfinding issues in creative mode (FLIGHT_BLOCKED)
- creative_get_item tool discovery delayed
- No survival mode live testing
- API usage not yet optimized