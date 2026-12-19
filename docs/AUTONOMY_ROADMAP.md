# Autonomous Minecraft agent roadmap

The 15 requested capabilities are a long-term program. Build and review one stage at a time. Autonomous play remains off until its goal selection, budget limits, and live safety checks are implemented and reviewed.

## Stage 0: Emergency control (implemented, live check pending)

- Terminal `/kill`, dashboard **Emergency Stop**, and authorized in-game `@Bot kill` latch a global stop.
- Active task aborts, queued tasks clear, movement and combat stop, the bot disconnects, and in-flight plus future model requests are cancelled.
- The latch is stored in SQLite and remains active after restart. Terminal `/resetkill` or dashboard **Clear Emergency Stop** clears it; reconnect is a separate operator action. Saved memory and task progress remain in SQLite.
- Automated tests cover authorization, restart persistence, an in-flight provider request, dashboard blocking, and terminal blocking. A live server check is still required.

## Stage 1: Persistent free roam (implemented offline); timed missions (planned)

- `/autonomy start|pause|stop|status` and matching dashboard controls are implemented. Free roam starts only after an operator enables it; restart restores the mode but does not bypass the emergency stop.
- It now observes nearby blocks (including stone), entities, ground, inventory, health, hunger, and recent goal outcomes before each choice. The active model proposes one concrete Survival goal; local world-state rules take over if the model is unavailable or its choice is invalid. The curriculum is a suggestion. Human tasks take priority. Repeated failures or provider outages pause the mode for review.
- `AUTONOMY_MAX_REQUESTS=0` and `AUTONOMY_MAX_GOALS=0` leave free roam uncapped; positive values optionally bound a session. Counters remain stored in SQLite. Twenty consecutive failures of the same goal pause free roam for review by default.
- Store the mission, start time, deadline, preparation window, current subgoal, completed subgoals, and attempt history in SQLite. Use wall-clock time so a restart cannot reset the seven-hour limit.
- Generate bounded, concrete goals from observed inventory, health, location, world knowledge, and mission needs. Use deterministic survival and resource checks before any model request.
- Limit concurrent work to one active objective. Never let generated goals preempt an active human objective.
- Enforce request, time, death, and inventory budgets. Pause with a visible reason when a limit is reached.

## Stage 2: Curiosity, experimentation, and verified learning

- Portable verified tool workflows now have SQLite version history. Repeat requests reuse an active workflow when world preconditions match; weaker candidates remain recorded, and repeated failures of a promoted version roll back to a previously successful version. This is offline tested, with live gameplay review pending.
- Score discoveries by new biome, resource, interaction, or verified strategy outcome; penalize repeated visits and actions without progress.
- Run experiments only in designated world areas with a recorded baseline and rollback plan. Measure objective completion, time, damage, deaths, materials, and model requests.
- Store candidate workflows as versioned data, compare against the previous version under similar conditions, and promote only outcomes supported by observed world state. Failed versions remain available for rollback and analysis.
- Source-code changes are proposals only. They require an isolated checkout, regression checks, and explicit supervising-agent approval. Gameplay-learned content cannot modify emergency controls.

## Stage 3: Dashboard and Wither benchmark

- Show mission clock, current goal, decision reason, world discoveries, learned strategy versions, inventory/equipment, request budget, and measured outcomes.
- Benchmark each run in a fresh survival world with empty inventory and the same rules. Record world seed, server/software versions, initial skill snapshot, start/end times, API usage, deaths, preparation milestones, and whether the Wither was actually defeated.
- Compare runs using preparation time, resource use, equipment quality, deaths, API consumption, and verified combat outcome. Later runs may inherit only verified knowledge from earlier runs.
- Run the seven-hour benchmark only after live stop, recovery, and budget checks pass. The benchmark requires a fresh server/world supplied by the operator.

## Current verification boundary

Stage 0, basic free-roam controls, and portable pattern reuse/version rollback have offline tests. A passing test does not prove that a real server stopped all actions, that a learned pattern succeeds in live play, or that the network will remain stable. Timed missions, advanced goal selection, curiosity, controlled experiments, general strategy evolution, and the Wither benchmark are not implemented yet.
