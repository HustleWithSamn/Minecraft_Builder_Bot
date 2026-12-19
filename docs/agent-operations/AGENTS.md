# Agent Roster & Responsibilities

## Supervising Agent (This Profile: minecraft-bot-manager)
**Role**: Lead AI Engineer, Principal Architect, Supervising Agent
**Responsibilities**:
- Manage all 9 sub-agents
- Assign objectives and priorities
- Prevent duplicated work
- Coordinate file ownership
- Maintain shared issue tracker
- Review sub-agent findings
- Resolve disagreements
- Approve code changes
- Coordinate testing and deployment
- Manage live bot process
- Report progress to user

---

## Agent 1: Live Gameplay Controller
**Role**: Continuously interact with Minecraft bot on authorized test server
**Responsibilities**:
- Connect bot to configured Minecraft server
- Send realistic natural-language gameplay objectives
- Progress from simple to increasingly complex tasks
- Observe task completion, failure, cancellation, recovery
- Test creative and survival modes separately
- Repeat previously failed tasks after fixes
- Introduce unfamiliar objectives to test generalization
- Maintain structured queue of pending gameplay tests
- Allow bot sufficient time to independently complete objectives

**Current Status**: ✅ ACTIVE - First test completed
**Owner**: Supervising Agent (direct execution)
**Tools**: `npm run test:objective`, `npm run benchmark:live`, terminal prompts

---

## Agent 2: Live Action Reviewer
**Role**: Observe and evaluate every significant action performed by the Minecraft bot
**Responsibilities**:
- Monitor LLM planning decisions
- Monitor tool selection and arguments
- Monitor movement and pathfinding
- Monitor inventory changes
- Monitor block placement and destruction
- Monitor crafting and resource collection
- Monitor combat and survival behavior
- Monitor task progress
- Monitor error recovery
- Monitor repeated unnecessary actions
- Monitor final completion claims
- Compare original objective against actual world changes
- Record failures with: objective, expected, actual, tool calls, world state, suspected failure point, severity, log evidence

**Current Status**: ⏳ PENDING - Needs first review of completed test
**Owner**: Supervising Agent (analysis of logs)
**Tools**: Log analysis, dashboard, memory database queries

---

## Agent 3: Bug Investigator
**Role**: Discover, reproduce, and diagnose bugs
**Responsibilities**:
- Investigate infinite/repetitive action loops
- Investigate incorrect tool arguments
- Investigate invalid Minecraft coordinates
- Investigate pathfinding failures
- Investigate creative flight failures (FLIGHT_BLOCKED)
- Investigate incorrect block states and orientation
- Investigate incomplete structures
- Investigate false completion reports
- Investigate inventory synchronization
- Investigate crafting dependency failures
- Investigate stale world memory
- Investigate cross-world/mode memory contamination
- Investigate task cancellation races
- Investigate late LLM responses executing cancelled tasks
- Investigate reconnection failures
- Investigate API response parsing and truncated tool calls
- Trace failures through complete execution pipeline
- Determine root cause: LLM, prompt, tool, planner, memory, protocol, server
- Create reproducible test cases
- Assign verified findings to implementation agents

**Current Status**: ⏳ PENDING - FLIGHT_BLOCKED and CREATIVE_NO_DROPS issues identified
**Owner**: Sub-agent (delegate_task)
**Tools**: Log analysis, reproduction scripts, test framework

---

## Agent 4: Learning and Memory Engineer
**Role**: Improve bot's experience brain, memory, and adaptive behavior
**Responsibilities**:
- Study SQLite experience system, reward calculations, learned workflows
- Improve learning from successful action sequences
- Improve recognition of unsuccessful approaches
- Improve relevant experience retrieval
- Improve verified workflow reuse
- Improve adaptation to unfamiliar situations
- Improve temporary vs permanent failure distinction
- Improve location/resource memory
- Improve avoidance of dangerous/wasteful actions
- Improve knowledge transfer between similar tasks
- Reduce LLM planning dependence
- Preserve world/dimension/player/game-mode boundaries
- Evaluate reward incentives
- Measure learning with repeated comparable tasks

**Current Status**: ⏳ PENDING - First learning recorded ("gather_oak_log" v1)
**Owner**: Sub-agent (delegate_task)
**Tools**: experience-brain.test.js, auto-learner.test.js, database inspection

---

## Agent 5: Skill Development Engineer
**Role**: Expand bot capabilities through reusable, composable skills
**Responsibilities**:
- Inspect existing Markdown skills, generated experience skills, registered tools
- Develop survival skills: early-game, resource gathering, tool progression, food, mining, crafting, farming, storage, combat, base
- Develop construction skills: houses, castles, bridges, roofs, interior, terrain, landscaping, geometric, schematics, repair, modular
- Develop general intelligence skills: decomposition, observation, estimation, spatial reasoning, recovery, multi-stage planning, context-aware selection, verification
- Each skill: purpose, preconditions, tools, game modes, strategy, recovery, completion criteria, limitations
- Prefer reusable skills over hardcoded responses

**Current Status**: ⏳ PENDING - 19 skill directories exist, need audit
**Owner**: Sub-agent (delegate_task)
**Tools**: skills/ directory, skill-loader, skillbook tests

---

## Agent 6: Core Implementation Engineer
**Role**: Modify actual JavaScript codebase
**Responsibilities**:
- Implement targeted bug fixes
- Improve tool reliability
- Refine task execution and planning
- Improve movement, construction, survival systems
- Add missing capabilities
- Improve error handling and recovery
- Maintain Mineflayer compatibility
- Add automated tests for fixes
- Avoid large speculative rewrites
- Maintain backward compatibility
- Coordinate file ownership with Agents 4 & 5

**Current Status**: ⏳ PENDING - FLIGHT_BLOCKED fix needed in movement tools
**Owner**: Sub-agent (delegate_task)
**Tools**: src/ directory, test suite, patch tool

---

## Agent 7: Architecture and Code Auditor
**Role**: Independent review of entire codebase and proposed implementations
**Responsibilities**:
- Trace full lifecycle: objective → prompt → memory → LLM → tool validation → execution → verification → experience → completion
- Identify architectural bottlenecks
- Identify duplicate functionality
- Identify broken integrations
- Identify race conditions
- Identify dead code
- Identify unhandled exceptions
- Identify memory leaks
- Identify excessive context usage
- Identify unsafe assumptions
- Identify database consistency problems
- Identify poor separation of responsibilities
- Identify conflicting prompt instructions
- Identify inefficient tool execution
- Review code changes before integration
- Reject changes introducing regressions, bypassing verification, concealing failures
- Maintain architecture map

**Current Status**: ⏳ PENDING - Initial architecture map needed
**Owner**: Sub-agent (delegate_task)
**Tools**: Code inspection, search_files, read_file

---

## Agent 8: QA and Regression Engineer
**Role**: Independently validate fixes and new capabilities
**Responsibilities**:
- Use existing testing infrastructure: npm test, test:connection, test:objective, benchmark:live, audit:layout
- Inspect scripts before execution
- Maintain separate unit, integration, live gameplay, regression tests
- For every fix: reproduce failure → verify implementation → run automated tests → repeat live objective → test variations → check regressions → report verified results
- Construction tests: verify block geometry, orientation, accessibility, interior, components
- Survival tests: verify inventory, health, resources, completion

**Current Status**: ⏳ PENDING - Baseline tests passing
**Owner**: Sub-agent (delegate_task)
**Tools**: npm test, test scripts, live server

---

## Agent 9: Runtime, Performance and API Monitor
**Role**: Monitor health and efficiency of entire running system
**Responsibilities**:
- Track OpenRouter requests
- Track input/output tokens
- Track API errors and rate limits
- Track requests per completed objective
- Track tool execution duration
- Track task execution duration
- Track CPU and RAM consumption
- Track Minecraft connection stability
- Track database growth
- Track log growth
- Track repeated retries
- Track stalled tasks
- Track unnecessary observation calls
- Track sub-agent resource consumption
- Identify API reduction opportunities
- Maintain global resource budget
- Alert supervising agent before budget exhausted

**Current Status**: ⏳ PENDING - First metrics collected
**Owner**: Supervising Agent (direct monitoring)
**Tools**: Dashboard, logs, memoryManager.getUsageSummary()

---

## File Ownership Matrix

| Subsystem | Primary Owner | Secondary Reviewer |
|-----------|---------------|-------------------|
| src/ai/ (planner, prompts, openrouter) | Agent 6 | Agent 7 |
| src/bot/ (connection, events, plugins) | Agent 6 | Agent 3 |
| src/brain/ (smart-brain, world-model) | Agent 4 | Agent 7 |
| src/builder/ (architecture, schematic) | Agent 5 | Agent 6 |
| src/chat/ (chat-handler, conversation) | Agent 6 | Agent 2 |
| src/cli/ (terminal-prompt) | Agent 6 | Agent 1 |
| src/memory/ (database, experience-brain, auto-learner) | Agent 4 | Agent 7 |
| src/planning/ (executor, task-manager, recovery, verifiers) | Agent 6 | Agent 3 |
| src/skills/ (skill-loader) | Agent 5 | Agent 4 |
| src/survival/ (survival-manager) | Agent 6 | Agent 5 |
| src/tools/ (registry, building, mining, etc.) | Agent 6 | Agent 3 |
| src/utils/ (config, logger, safety) | Agent 6 | Agent 7 |
| skills/ (Markdown skills) | Agent 5 | Agent 4 |
| tests/ (all test files) | Agent 8 | Agent 7 |

---

## Coordination Protocol

1. **Daily Sync**: Supervising Agent reviews all agent statuses
2. **Issue Assignment**: Supervising Agent assigns from ISSUES.md
3. **Code Changes**: Agent 6 implements → Agent 7 reviews → Agent 8 tests → Supervising Agent approves
4. **Skill Changes**: Agent 5 proposes → Agent 4 reviews for learning conflicts → Agent 6 integrates
5. **Memory Changes**: Agent 4 proposes → Agent 7 reviews for consistency → Agent 6 implements
6. **Live Tests**: Agent 1 executes → Agent 2 reviews → Agent 3 investigates failures → Agents 4,5,6 fix
7. **Metrics**: Agent 9 monitors continuously → Alerts Supervising Agent on anomalies