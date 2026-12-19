# Architecture Map

## System Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                    MINECRAFT AI PLAYER RUNTIME                       │
├─────────────────────────────────────────────────────────────────────┤
│                                                                      │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────────────┐  │
│  │   SERVER     │    │   DASHBOARD  │    │   TERMINAL CLI       │  │
│  │  (Express)   │    │   (React)    │    │   (Interactive)      │  │
│  └──────┬───────┘    └──────┬───────┘    └──────────┬────────────┘  │
│         │                   │                        │              │
│         └───────────────────┼────────────────────────┘              │
│                             ▼                                       │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │                   APPLICATION CORE (index.js)                │   │
│  │  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌────────────────┐  │   │
│  │  │ Connection│ │  Task    │ │  Chat    │ │  Dashboard     │  │   │
│  │  │ Manager  │ │ Manager  │ │ Handler  │ │ Server         │  │   │
│  │  └────┬─────┘ └────┬─────┘ └────┬─────┘ └───────┬────────┘  │   │
│  └───────┼────────────┼────────────┼────────────────┼───────────┘   │
│          │            │            │                │               │
│  ┌───────┴────────────┴────────────┴────────────────┴───────────┐  │
│  │                     COORDINATION LAYER                        │  │
│  │  ┌──────────────┐ ┌──────────────┐ ┌──────────────────────┐  │  │
│  │  │   Planner    │ │   Tool       │ │   Experience Brain   │  │  │
│  │  │  (planner.js)│ │   Caller     │ │  (experience-brain)  │  │  │
│  │  └──────┬───────┘ └──────┬───────┘ └──────────┬───────────┘  │  │
│  └─────────┼────────────────┼─────────────────────┼──────────────┘  │
│            │                │                     │                 │
│  ┌─────────┴────────────────┴─────────────────────┴──────────────┐ │
│  │                      EXECUTION LAYER                           │ │
│  │  ┌────────────┐ ┌────────────┐ ┌────────────┐ ┌────────────┐  │ │
│  │  │  Registry  │ │  Executor  │ │  Recovery  │ │  Survival  │  │ │
│  │  │ (tools/*)  │ │ (executor) │ │ (recovery) │ │ (manager)  │  │ │
│  │  └──────┬─────┘ └──────┬─────┘ └──────┬─────┘ └──────┬─────┘  │ │
│  └─────────┼──────────────┼──────────────┼──────────────┼────────┘ │
│            │              │              │              │          │
│  ┌─────────┴──────────────┴──────────────┴──────────────┴────────┐│
│  │                    MINECRAFT CONNECTION (Mineflayer)           ││
│  │  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────────────┐  ││
│  │  │ Pathfinder│ │  PVP     │ │  Tool    │ │  Collect Block   │  ││
│  │  │           │ │          │ │          │ │                  │  ││
│  │  └──────────┘ └──────────┘ └──────────┘ └──────────────────┘  ││
│  └────────────────────────────────────────────────────────────────┘│
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────────┐
│                      PERSISTENCE LAYER                              │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────────┐ │
│  │  SQLite DB      │  │  Learnings MD   │  │  Brain Skills Dir   │ │
│  │  (memory.db)    │  │  (learnings.md) │  │  (data/brain-skills)│ │
│  └─────────────────┘  └─────────────────┘  └─────────────────────┘ │
└─────────────────────────────────────────────────────────────────────┘
```

---

## Subsystem Status Map

| Subsystem | Status | Reliability | Notes |
|-----------|--------|-------------|-------|
| **Connection Manager** | ✅ Working | High | Reconnects automatically, handles offline mode |
| **Task Manager** | ✅ Working | High | Queue, priorities, persistence, resume |
| **Planner** | ✅ Working | High | Local thought cache, heuristic + LLM decomposition |
| **Tool Caller** | ✅ Working | High | OpenRouter + Nous fallback, tool validation |
| **Experience Brain** | ✅ Working | Medium | Q-learning, rewards, local thoughts - needs tuning |
| **Auto Learner** | ✅ Working | Medium | Markdown lessons, skill generation - deduplication works |
| **Smart Brain** | ✅ Working | Medium | FSM behaviors, sensors, working memory |
| **Tool Registry** | ✅ Working | High | 13 categories, 50+ tools, game-mode aware |
| **Movement Tools** | ⚠️ Issues | Medium | FLIGHT_BLOCKED in creative (ISSUE-001) |
| **Mining Tools** | ✅ Working | High | collect_blocks, mine_block, excavate_pattern |
| **Building Tools** | ✅ Working | High | blueprint, schematic, edit_structure, place_block |
| **Creative Tools** | ⚠️ Issues | Medium | creative_get_item not discoverable (ISSUE-002) |
| **Crafting Tools** | ✅ Working | High | CraftingPlanner with dependencies |
| **Combat Tools** | ✅ Working | Medium | PVP, auto-defend, survival manager |
| **Storage Tools** | ✅ Working | High | Chest/barrel management |
| **Perception Tools** | ✅ Working | High | look_around, find_nearest_block, scan_structure |
| **Project Tools** | ✅ Working | High | continue_project, list_projects, save/load |
| **Chat Handler** | ✅ Working | High | Authorization, conversation, TPA |
| **Dashboard Server** | ✅ Working | Medium | WebSocket, auth token, memory snapshots |
| **Terminal Prompt** | ✅ Working | High | Interactive commands, task control |
| **Memory Manager** | ✅ Working | High | SQLite, locations, projects, facts |
| **Recovery Engine** | ✅ Working | Medium | Stuck detection, replanning, fallbacks |

---

## Data Flow: Objective → Completion

```
1. USER OBJECTIVE (chat / terminal / script)
         │
         ▼
2. TASK MANAGER.enqueueTask()
         │
         ▼
3. PLANNER.decomposeObjective()
    ├─→ Local thought cache match? → Reuse stored process (0 LLM calls)
    ├─→ Heuristic decomposition (fast, no LLM)
    └─→ LLM decomposition (if AI_LLM_DECOMPOSE=true)
         │
         ▼
4. TASK EXECUTOR runs cycles:
    FOR each cycle (max AI_MAX_STEPS_PER_TASK):
    ├─→ PLANNER.runReasoningCycle()
    │   ├─→ Build context prompt (state, memory, skills, lessons, world model)
    │   ├─→ Select tool categories by intent
    │   ├─→ Check prompt cache (SQLite)
    │   ├─→ Check local project continuation
    │   └─→ TOOL CALLER.runCycle() → LLM → Tool calls
    │       ├─→ Validate tool args (AJV schemas)
    │       ├─→ Execute via Registry (game-mode aware)
    │       ├─→ Experience Brain records action/reward
    │       ├─→ Handle tool result (update task progress)
    │       └─→ Check completion verification
    ├─→ RECOVERY ENGINE checks for stuck/loops
    └─→ SMART BRAIN runs reflexes (survival, defend)
         │
         ▼
5. COMPLETION VERIFICATION
    ├─→ Structure verification (scan, blueprint, schematic)
    ├─→ Addition verification (for modifications)
    ├─→ Inventory verification (for collection)
    └─→ Position verification (for movement)
         │
         ▼
6. TASK COMPLETION / FAILURE
    ├─→ AutoLearner observes outcome → writes lessons/skills
    ├─→ Experience Brain records task outcome (Q-learning)
    ├─→ Local thought cache saves successful process
    └─→ Chat announces result (if enabled)
```

---

## Key Integration Points

| Integration | Status | Notes |
|-------------|--------|-------|
| Planner → Tool Caller | ✅ Solid | Well-defined interface |
| Tool Caller → Registry | ✅ Solid | Category scoping works |
| Registry → Mineflayer | ✅ Solid | Bot passed in context |
| Experience Brain → All tools | ✅ Working | Reflex actions + explicit calls |
| Auto Learner → Experience Brain | ✅ Working | Shares memory manager |
| Smart Brain → Planner/Executor | ✅ Working | Sensors notify planner |
| Memory Manager → All | ✅ Working | Central SQLite + facts |
| Chat Handler → Task Manager | ✅ Working | Bidirectional |
| Dashboard → All | ✅ Working | Read-only snapshots |

---

## Known Architectural Risks

1. **Prompt Size Growth**: System prompt ~9KB + context + skills + memory = large context
   - Mitigation: `AI_FAST_MODE=true`, `AI_SCOPE_TOOLS_BY_INTENT=true`, prompt caching

2. **Tool Category Scoping**: May exclude needed tools (ISSUE-002)
   - Risk: Creative tools not included for "collect" intent

3. **Flight Pathfinding**: Creative flight uses different logic than survival
   - Risk: FLIGHT_BLOCKED false positives (ISSUE-001)

4. **Experience Brain Rewards**: Diamond +10, health -100/HP, death -10000
   - Risk: May incentivize risky behavior for diamonds

5. **Cross-Mode Memory**: Creative/survival experiences stored together
   - Risk: Coordinate contamination between modes

6. **LLM Dependency**: No fully local fallback for complex planning
   - Risk: API outage stops all autonomous operation

---

## Configuration Hotspops

| Config | Location | Impact |
|--------|----------|--------|
| `AI_FAST_MODE` | .env | Reduces skills/lessons per cycle |
| `AI_SCOPE_TOOLS_BY_INTENT` | .env | Limits tool categories per objective |
| `AI_MAX_TOOL_CALLS_PER_CYCLE` | .env | Bounds LLM tool usage |
| `AI_MAX_STEPS_PER_TASK` | .env | Bounds total cycles per task |
| `AI_MAX_REQUESTS_PER_TASK` | .env | Hard cap on API calls |
| `EXPERIENCE_BRAIN_ENABLED` | .env | Toggle Q-learning |
| `VOYAGER_LEARNING_ENABLED` | .env | Toggle skill generation |
| `SMART_BRAIN_ENABLED` | .env | Toggle FSM behaviors |
| `OPENROUTER_MAX_RETRIES` | .env | API resilience |
| `LLM_FALLBACK_ENABLED` | .env | Nous API failover |