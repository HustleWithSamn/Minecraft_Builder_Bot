# Construction system implementation

Work in the original Xyaa project. Keep source geometry, existing projects and operator controls intact. Implement one layer at a time; a test result is not proof of live Minecraft behavior.

| Stage | Deliverable | Acceptance before advancing |
| --- | --- | --- |
| 1: Block contracts | One authoritative description of click constraints, permanent dependencies, temporary-support eligibility and state categories | Old entry points delegate to the new module; furniture, gravity, plants, attachments, chest joining and source immutability regressions pass; local schematic audit reports unknowns explicitly |
| 2: Action lifecycle | Durable inspect/plan/execute/observe/verify/save records, cancellation and restart reconciliation | Inject interruption at each boundary; no duplicate placements/mobs or forgotten supports; an acknowledgement alone never means success |
| 3: Dependency scheduler | Select buildable work, reserve actor workspaces, defer blocked dependencies | Multiple workers progress concurrently where geometry permits; solo gets the complete plan; no double claims or neighbour destruction |
| 4: Recovery and learning | Root-cause diagnostics, bounded recovery, evidence-based strategy versions | Failed repetitions stop; learned strategies need measured success and regression evidence before promotion |
| 5: Benchmark harness | Small house, JP house and medieval house with interruption/resume | Controlled live runs finish without manual repairs, with placements/minute, travel time, failures, supports, requests and worker utilisation recorded |
| 6: Operator interface | Show progress, blocking dependency, verification status and required operator action | A non-coder can start, stop, resume and understand an incomplete build without interpreting raw tool errors |

## Stage 5: saved-project live benchmark

Run `npm run benchmark:project -- --project <saved-id> --seconds 180` from PowerShell after stopping all existing Xyaa/team sessions. This connects the original manager and three builders, checks mode/version/dimension, and invokes the existing saved-project continuation tool without model calls or a new site. Operator stop controls remain authoritative. A disconnected client ends the run; this harness never loops reconnects. Team logins are spaced by six seconds by default, including the first worker after the manager's login.

Each run writes a JSON report and pre-run SQLite backup under `data/benchmarks`. Reports retain initial/final live verification, source geometry signatures, batch errors, exposed navigation timings, team batch participation and elapsed/verified-gain metrics. Unknown measurements stay unknown. A participant list is not a utilisation percentage; complete temporary-support and per-worker busy-time accounting remain outstanding. Reports from this nearly completed medieval house measure resume behavior, not whole-house parallel throughput.

An optional `--interrupt-after-batch 2` finishes the current batch, disconnects and saves a checkpoint; run the same command without that option in a new process to test reconciliation. This is a controlled batch-boundary interruption, not a mid-packet/process-kill crash test. Do not restore the pre-run database over a changed world. Blocked/setup-required results remain incomplete and retain saved project progress. Small-house/JP-house runs, full worker-utilisation instrumentation, and a successful live interruption/resume sequence are still needed before declaring Stage 5 accepted.

## Stage 4 implementation

`recovery-diagnostic.js` gives construction failures a source/site identity, exact blocker coordinate, nested error code, expected/actual state, dependency observations and a bounded retry record. Blueprint batches report nearby support observations; early project conflicts report the occupied cell too. The model sees this diagnostic even when older tool output is compressed. Task history retains it for review. It is task evidence, not a second world cache or mutation queue.

Three reports of the same unchanged blocker stop the tool loop; direct unverified/reference-block placement retains its stricter two-attempt stop. A different blocker or changed local evidence receives its own budget; unrelated movement, mining or aggregate progress cannot forgive a known unchanged cell. Aggregate-only results can advance on increasing verified counts, without inventing a failed coordinate from the build origin. Recovery uses the same saved project and source; a diagnosis grants no clearing, replacement, mob-spawn or protection override. Unknown causes require inspection instead of choosing another site. Existing overall request, cancellation and task limits still apply.

The existing LocalThoughtCache and Voyager learner share `strategy-evidence.js` and SQLite `strategy_trials`. First verified baselines keep their existing storage/replay behavior. A proposed replacement must also have two distinct, clean completed task IDs, matching workflow/preconditions and quantities, measured duration, no health regression, and average duration within 10% of the measured baseline. Duplicate events do not add trials. The existing shorter/faster/failure-replacement criteria still select candidates; the evidence gate is an additional requirement. Unmeasured baselines cannot justify an automatic upgrade. The 10% tolerance accounts for timing variation and is not a proof of statistically significant improvement.

Trials survive restarts and contain snapshot evidence. They do not run code, mutate game state or modify bot source. Existing local-pattern versioning and rollback remain authoritative; rolled-back recipes are withheld from immediate automatic re-promotion. This stage does not add automatic rollback to Voyager's advisory library. Creative/survival preconditions stay separate. Local construction tasks remain excluded from generic replay and continue through their saved source geometry.

Shell commands, chat-only/read-only workflows, acknowledgement-only runs and combined failed/recovered replay histories cannot become new reusable gameplay recipes. Old shell/chat-only Voyager entries are filtered from retrieval, including empty-query listing, without deleting history. Markdown recovery claims need a successful measured retry of the original operation; aggregate building results alone cannot prove a particular repair. AI reflections are retained as explicitly unverified hypotheses and excluded from reusable guidance; operator notes remain available.

Restart Xyaa to load these changes; no new mode needs enabling. Run `npm run audit:learning` in **PowerShell**, not at `Xyaa>`, for a read-only trial and excluded-legacy-skill report. Pass a custom database path with `npm run audit:learning -- "D:\path\memory.db"` if needed. Synthetic restart, retry, regression, legacy-memory and version rollback tests cover these rules. Controlled live construction benchmarks and broader empirical regression evidence remain Stage 5.

## Stage 1 implementation

`src/builder/block-contract.js` owns the support rule tables. `resolveBlockContract` returns an immutable schema-versioned contract with separate `placement`, `support`, `temporarySupport`, `states` and `repair` fields. It performs no world mutations, I/O, movement or inventory actions. Optional registry/version context identifies unknown blocks; `known: null` means no registry check was supplied.

`autobuild-policy.getSupportConstraint` and `checkFixtureSupport` remain compatibility adapters. Placement, verification and repair keep their existing entry points. Temporary-support selection and access-hatch protection now consume the same contract. A hopper outlet or chest joining face is click metadata; it does not make that neighbour permanent physical support.

State categories describe exact, neighbour-computed, interaction and growth requirements. They do not independently relax final matching or declare a block complete. Existing state comparison and configuration executors remain in place. Permissions, survival inventory, creative grants, protected zones and emergency controls stay outside the semantic contract.

Run `npm run audit:block-contracts` for local file classification and explicit unknown/load failures. The audit does not prove a reachable placement route, native survival physics, successful server acknowledgement, entity configuration or farm function. Registry values and live sparse-world tests remain necessary.

## Stage 2 implementation

`construction_actions` and `construction_action_events` in the existing SQLite memory database store planned, executing, verified, retryable, uncertain, conflict and cancelled checkpoints. Each action has a scoped source-geometry identity, coordinate, expected postcondition, pre-action snapshot, actor and observed receipt. Database claims and in-process coordinate reservations prevent concurrent mutation of a claimed cell. Historical events are retained.

`construction-action-context.js` supplies the lifecycle to saved blueprint continuation and blueprint execution, including team workers. Stateful placement and temporary click supports pass through the same action boundary; scoped dig calls are recorded too. Initial mob spawning and authorized replacement spawning use `entity-action-receipt.js` alongside the existing manifest UUID checkpoint. The ledger never authorizes replacement of a missing mob itself.

Reconciliation reads loaded world state before native execution. It accepts a postcondition already observed, allows the current authorized caller to retry an unchanged starting state, and retains unloaded or conflicting cells for review. It does not replay a queue from the database. SQLite write failure before execution prevents mutation; failed receipt persistence after a successful placement leaves a checkpoint recoverable from the next observation. Cancellation after a placement can preserve its verified receipt while still cancelling the caller.

A verified block-action receipt means **placement-level state matching**, including existing neighbour/configuration deferrals. It does not certify final schematic states, inventory contents, fluid configuration, entity configuration or farm function. Those retain their stricter project/setup verification. Legacy actions without a ledger remain governed by their saved source and existing support/UUID records; no ownership is inferred from an unrecorded block.

Scope of this stage: blueprint placement/breaking, temporary supports, and entity-spawn attempts. Inventory transactions, standalone generic edits, every fluid/configuration interaction, movement and provider requests are not universally migrated to this ledger. Existing controls and verification still govern them. Storage uses the application's existing SQLite WAL/NORMAL settings: process-restart recovery is tested, but hardware/power-loss durability is not certified. A live owner PID or conflicting checkpoint fails closed; stale process/PID ambiguity may require operator review.

Source-soil conversion uses a distinct operation identity when the saved source explicitly requires farmland/path, the live base is an allowed soil type, and current breaking permissions allow the conversion. This avoids replaying a historical grass excavation against a later dirt state. It does not erase, approve or rebase the old conflicting action; normal same-cell reservations, before/after observation and CAS still govern the new intent. A mismatched source cannot activate this identity.

Use `npm run audit:actions` for a read-only summary. The ledger initializes at bot startup; no live session or server block changes are required to inspect an existing ledger. Crash tests exercise separate processes exiting before/after a simulated server-side placement, cancellation, receipt-save failure, unknown chunks, changed cells, concurrency and unresolved entity use. Controlled live interruption testing is still outstanding.

## Stage 3 implementation

`src/planning/build-dependencies.js` indexes source cells and separates satisfied placement, support-ready, waiting, unloaded and occupied states. Click dependencies are alternatives, while permanent support/substrate requirements still have to hold. A batch starts from live reference faces and expands through virtual source blocks with registry collision shapes; virtual blocks are planning aids and never count as world verification. Unanchored groups remain waiting instead of being dispatched as if touching source cells were already placed.

The existing allocator now consumes dependency-ready connected batches. Its structural eligibility policy is unchanged: fixtures and complex/setup operations remain in the original manager path. Workers receive full source access geometry but restricted placement leases. Without workers, Xyaa still receives the complete original blueprint; it does not receive an empty team partition. Existing survival execution is retained; this does not enable a survival worker team.

`src/team/work-reservations.js` owns immutable actor/workspace claims. Rolling claims exclude other reserved spaces and the current physical bodies of idle actors, rather than indefinitely excluding their entire finished sections. Completed or failed assignments stop stale movement, release claims and revoke leases. Reach maps are invalidated when workspace reservations change. A manager block-update event can wake an idle participant before other builders finish; wakeups are coalesced and handlers removed at batch exit. Cancellation aborts and drains active jobs before exit; old reservation tokens cannot release a replacement claim.

`/team status` includes a source-support snapshot and idle-worker explanations. Batch receipts retain dependency counts alongside actual observed verification. Support-ready does not mean a flight path is reachable, and parallelism is limited by separation, source dependencies and current batch budgets. Final source/state/function verification remains authoritative. Reservations do not persist as permission to resume after restart.

Tests cover connected chains, unanchored groups, wood-axis faces, substrates, unloaded/occupied cells, stale reservation releases, live updates waking idle workers, failed lease persistence, cancellation, guard contexts, solo full-plan execution and verified progress. These are automated tests; controlled live multi-bot benchmarks remain Stage 5 work.

Next: Stage 4 recovery diagnostics and evidence-based strategy learning. Expand ledger coverage to additional effect types as their explicit observation adapters become available; do not apply block-state assumptions to inventory or entities.
