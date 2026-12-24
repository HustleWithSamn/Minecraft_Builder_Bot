# Xyaa's shared construction team

The original bot remains the manager. The team uses its existing database, skills, exact saved project geometry, original coordinates and learning. Workers have distinct Minecraft connections and inventories, without separate databases or AI clients. The separate easy-interface project is unchanged.

## Start a team

1. Start the original project with `npm run cli` and wait for Xyaa to connect.
2. Ensure the server permits additional offline players and that the workers have creative mode in the same dimension as Xyaa. The default names for Xyaa are `Xyaa_B1`, `Xyaa_B2`, `Xyaa_B3`, `Xyaa_Help` and `Xyaa_Spare`. Use your server's administration controls to configure their game modes. The bot never grants itself operator access.
3. Enter `/team start`. The three builders connect in sequence; Xyaa also builds and performs observed checks. Workers joining in survival stay connected and idle with team status `waiting_for_creative`. An operator can run `/gamemode creative Xyaa_B1`, `/gamemode creative Xyaa_B2`, and `/gamemode creative Xyaa_B3` in Minecraft chat (omit the leading slash in the server console). Then enter `/team start` again; the existing connections are reused and every worker must match the manager's creative mode, dimension and version before assignments are allowed. No server-wide default game mode change is needed. `/team stop` also disconnects waiting workers.
4. Enter `/projects`, then `/resume <projectId>` to continue the exact saved build, or request a new schematic normally. Starting the team alone does not create a build or restart an old objective.

```text
/team start
/projects
/resume YOUR_PROJECT_ID
/team status
/team stop
```

Authorized Minecraft chat accepts `@Xyaa team start`, `@Xyaa team status`, and `@Xyaa team stop`. The original dashboard also has team controls and worker status. The terminal and dashboard control the same coordinator.

`/team helper` connects a helper to assist placement inspection. `/team standby` connects the spare and swaps out one builder. Both actions require an idle batch boundary. The helper and spare remain offline until selected. There are up to four simultaneous placement assignments: the three builders and Xyaa. A connected checker/helper only observes the world and moves to inspect it.

## Assignment and verification

When the team is off or no connected builder can work, Xyaa uses the original solo placement engine with the complete supplied blueprint. No worker section is removed or reserved. The full saved project geometry remains in the manager's database for continuation and final verification. Bounded execution batches and compact AI summaries do not discard those block coordinates, types or states. Only active team construction creates worker assignments.

The coordinator partitions suitable structural cubes into bounded, separated regions of the lowest pending structural layer. Reservations include separation space, so builders do not receive adjacent work at the same time. Batches default to 64 source cells per builder and 30 seconds of construction. Workers reuse the existing native placement engine; the coordinator does not replace schematic parsing or make new generic designs.

Small single-tile houses are split into up to four separated sections when enough space exists. Xyaa and all three builders execute those sections concurrently; gaps remain required work for subsequent batches. A finite placement budget and deadline are shared by all participants. A faster bot claims additional independent work in the same structural layer locally while the others finish, without another LLM request. Active workspaces stay reserved, attempted cells are not blindly retried, and dependencies prevent advancing to the next layer early. When only one safe section remains, builder selection rotates instead of always choosing Builder 1. Narrow repairs and stateful fixtures can still require serial work.

During a parallel assignment Xyaa uses the same coordinate, material and cancellation guards as workers. Outside assignments its normal repair, setup and gameplay tools remain available. Expired asynchronous assignment continuations cannot regain those permissions. `/team status` lists Xyaa's current assignment as well as connected workers; the last batch records participant names, section count and observed gains. All shared project updates and final verification still belong to Xyaa.

Sections are matched to nearby participants to reduce crossing and travel. Distant sections get a bounded approach flight before individual placement starts. Staging clears the placement approach space as well as the destination cells; none of this permits clearing existing structures for access.

Before placement starts, the manager, inspectors and unassigned builders are moved out of the active workspaces if necessary. Workers' flight positions and walking routes cannot enter another builder's reserved workspace, and flight checks also avoid other connected team members. Idle workers are parked outside the source footprint for the manager's serial construction. Staging never clears blocks; if safe loaded access is unavailable, `TEAM_CLEARANCE_BLOCKED` identifies the bot that needs access instead of starting a conflicting placement batch. Parking and construction share the existing cancellation controls.

Parallel workers place only their reserved source cells, using the source material. Connected supported sections span nearby layers instead of creating a separate job for each row. Eligible cells include structural cubes, ordinary stairs and single slabs; wet blocks, double slabs and interactive fixtures remain on the manager path. Workers cannot mine, create scaffolds, remove existing blocks, operate containers, or send chat. Their movement has digging, scaffolding and door operation disabled. Unsupported or occupied destinations, orientation repairs and temporary access/support work return to Xyaa. Fluids, mobs and block configuration retain the existing staged setup workflow. Survival uses the original single-bot path.

Failed cells stay deferred while their nearby geometry and support remain unchanged; progress elsewhere and elapsed time alone do not reschedule them. A local change or explicit `/team start` refreshes eligibility. Checker jobs are serialized per checker while different checkers may run concurrently. Water is allowed only at coordinates specified by the schematic's fluid/setup or waterlogged cells; unexpected water and lava remain hazards in both inspection and resume.

Xyaa verifies the source cells through its loaded world observations and the final project verifier. An explicitly configured optional checker or connected helper can visit unloaded sections. Only loaded observations contribute to reported progress. A worker's claimed placement count cannot complete a project. The original project tools still verify the entire source geometry, repairs, temporary-access restoration and setup before reporting completion. The team always returns a partial batch to that verifier, even when all its assigned cubes match.

When workers make no observed progress, those cells are deferred from parallel assignment and the normal builder handles them. A different source/site or an explicit team restart refreshes the parallel queue. This avoids repeating the same worker failure indefinitely.

## Shared memory and stopping

Xyaa alone owns project updates, shared knowledge and the SQLite connection. Worker reads use that fixed owner scope; worker logins cannot switch Xyaa's memory scope, overwrite its base, or fabricate another username's project context. Existing bot/context validation remains active for ordinary tools. Verified batch counts, worker outcomes and recent assignment status are saved in the existing database. They do not overwrite original source geometry. Worker observations are not separate Q-learning trajectories or new model weights.

- `/stop`, `/team stop`, `/pause`, `/terminatebuilds`, dashboard Stop and authorized chat Stop cancel worker assignments and disconnect workers. Normal pause/stop leaves saved geometry and world blocks intact.
- `/kill` and every existing emergency control also stop the team and halt the manager's API requests.
- A cancelled assignment loses permission to place blocks. Its asynchronous continuation cannot acquire the next assignment's permission.
- A manager/worker disconnect or world/mode change stops the team. Workers do not reconnect and resume construction by themselves.
- A new process starts with team mode off. Saved status is evidence, not authorization to replay old assignments. Use `/team start` and explicitly resume the desired project.
- Replacing an objective aborts its active batch and drains it before another assignment. An ordinary new task does not disconnect an idle team.

Already-dispatched server packets can finish during cancellation; subsequent worker actions are blocked. Saved projects are verified again when resumed.

## Settings and performance

Optional `.env` values:

```dotenv
TEAM_BUILDERS=Xyaa_B1,Xyaa_B2,Xyaa_B3
TEAM_CHECKER=
TEAM_HELPER=Xyaa_Help
TEAM_STANDBY=Xyaa_Spare
TEAM_JOIN_DELAY_MS=6000
TEAM_BATCH_SIZE=64
TEAM_BATCH_DURATION_MS=30000
```

Leave the name overrides unset to derive them from the manager username. Every name must be unique and fit Minecraft's 16-character limit. An empty checker/helper/standby override disables that optional connection. One to three builder names are supported. The checker is disabled by default; an explicit legacy TEAM_CHECKER value remains supported.

Workers make zero AI requests. The manager's existing task planner still uses its configured API budget. More clients increase server/network load, so speedup depends on the structure, available placement faces, server performance and connection latency. Small fixtures and state repairs may remain serial. No throughput multiplier is assumed before a live benchmark.

Run `node --test tests/team-construction.test.js` for coordination, scope isolation, reservation, verification and cancellation checks. These use simulated connections; they do not establish performance or interoperability with a particular live Minecraft server.
