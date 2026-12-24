# Saved medieval house: initial four-bot live benchmark

Project: `045e8a3d-ee8a-45d3-8947-b9240bb26426`, original site `(25,85,2)`. No new site or replacement geometry was selected.

## Findings

1. An unrestricted-network attempt confirmed a server kick: `Connection throttled!` on B1 immediately after Xyaa joined. Team startup previously waited only between workers. Startup now waits before every worker, with a six-second default/local setting. Two subsequent runs connected Xyaa, B1, B2 and B3 successfully in creative mode.
2. The first connected run stopped on clearing access at `(41,86,13)`, before parallel work. Its native `No loaded collision-free flight route` message was missing from the existing deferrable reach-error classification. The classification now includes that message and blocked results retain failed-cell samples; no clearing permissions were relaxed.
3. The next live run deferred that obstruction and reported 12 placements. Independent project verification improved from 32,821/32,900 to 32,823/32,900 targets. These totals include saved air targets, so the net gain of two must not be presented as twelve verified new blocks. Total elapsed time including connections was 98.071 seconds. API requests: zero. Source geometry signatures matched before/after.
4. The run stopped on five potted-plant placements. At each target, the live block below was air and an iron chain was above. The current support/reference rules could not place these hanging decorative pots. This is a source-specific support-contract issue requiring a physics-verified placement strategy; the benchmark did not invent a floor or declare completion.

Affected pots: flowering azalea `(37,88,21)`; fern `(41,88,27)`, `(37,95,22)`, `(37,95,28)`; azalea `(40,95,25)`.

## Limits and outcome

Four connections were verified, but no parallel worker sections were completed. The saved house's remaining serial fixture/access work prevented this run from demonstrating four-builder throughput. Interruption/resume was not exercised. Stage 5 has **not passed**. All benchmark bots were disconnected after the reports were saved; the existing project and progress remain in the original database.

Artifact: `data/benchmarks/project-1798076492789.json`; console: `logs/medieval-team-benchmark-deferred.log`. Earlier failed preflight reports and pre-run database backups are retained beside the report. Do not restore those backups over the now-changed world.

Validation: 90 focused benchmark, team, saved-project and access regressions passed. Full per-worker utilisation and temporary-support counting remain outstanding instrumentation, as described in `CONSTRUCTION_SYSTEM.md`.

## Hanging-pot and access follow-up

The shared Java pot contract no longer requires a permanent floor. Actual click references, exact plant insertion, observation, and tracked temporary supports remain required. Live read-back in `project-1798078119194.json` confirmed **all 20 potted plants matched**, including the five suspended over air, after disconnect/rejoin. Source geometry remained unchanged.

The follow-up exposed separate interaction/access issues. Implemented changes include movement-only exit retry, bounded fixture access for soil conversion, gate approaches from perpendicular/lower stands, a bounded source-structure exit fallback, and strict early gate-state repair before garden work. Placement-level gate matches cannot count as successful open-state repair. Authorized source soil conversion has a distinct journal intent instead of replaying an old grass-excavation action; old history and conflicts remain retained. Source identity, permissions, actor reservations and observed receipts still apply.

Live gate improvements reduced closed gates from thirteen to four, but the last completed native run still had four closed gates and two dirt cells, plus dynamic moisture/crop state differences. A temporary exit opening remains required by the original restoration plan. Do not label the house complete or infer that all gate/access fixes have been proven. Some final sequencing/journal changes were made after that completed run.

The next live attempt (`logs/medieval-early-gate-retest.log`) stopped with `ECONNRESET` before construction; the operator confirmed the server stopped/restarted and requested waiting. No additional live joins are authorized until the operator confirms readiness. All test clients were shut down. The final saved-house retest remains pending server availability.

## Verification after the server returned

The operator confirmed readiness and four-bot tests resumed. Independent read-back exposed a second false-positive state-repair check: `correctMismatchedStates` used placement matching after a gate click, which ignores gate `open`. It now requires full gate state matching, with a real unacknowledged-click regression. A “repaired” counter alone is not accepted evidence.

Added a surface-aware height within existing reach-map nodes for carpet/other thin collision surfaces, and initialized the source reach bounds before configuration work. A low carpeted-corridor regression checks route collision clearance without increasing node count. Gate repairs are prioritized before transit-door closure, within a bounded repair window.

Last completed read-back: `data/benchmarks/project-1798118808461.json`. All potted plants still matched; the roof gate matched; three bookcase gates at `(38,95,11)`, `(39,95,11)`, `(40,95,11)` and garden work remained incomplete. These are not passed results.

The next run (`logs/medieval-final-access-verification.log`, report `project-1798119073050.json`) lost B1 then Xyaa at terminal time `08:32:11`. Its post-disconnect world snapshot was cached, not a fresh server observation, and must not be used as verification evidence. The benchmark now suppresses post-disconnect verification/fixture sampling and reports unavailable measurements. Server-console evidence was requested; additional joins stopped. Project source remains unchanged; unfinished access openings stay in the restoration plan.

The operator cannot access the server console. Connection observation now records packet-name/timing metadata, last keep-alive age, socket byte totals and socket error/close metadata in local disconnect logs and benchmark connection events. Packet bodies, chat and credentials are not retained. Unknown values stay unknown; these diagnostics do not by themselves distinguish a server restart from a network reset. No additional live join was made for this instrumentation. The preceding full suite passed 1,254 tests; the transport instrumentation has separate targeted regression coverage.

## Solo gate and garden repair

The operator requested a Xyaa-only test. The benchmark now supports `--solo`, without starting or attaching a team, and waits for initial chunks before interpreting the world. The unloaded-site hop path also had a missing `Vec3` import; a cancellation-aware hop regression exercises that branch.

A read-only native snapshot (`project-1798119829348.json`) reproduced the upper-room access failure offline. There were visible interaction stands inside that room but none connected to Xyaa's exterior route. Configuration now uses the same protected sealed-access recovery as placement: at most one hatch of one/two exact source building cells, excluding furniture, fixture supports and foreign protected cells. Live execution opened two spruce-plank cells; the unchanged blueprint required their restoration.

The next blocker was a redundant three-block approach restriction and default top-face interaction. A reachable visible side can be farther than three blocks. Gate repair now reuses that safe approach and sends its actual visible face/cursor to Mineflayer. Cursor coordinates must lie within the block, avoiding the oversized collision-box top of a gate. Native acknowledgements and full gate facing/open matching still determine success.

Live read-back in `project-1798120066244.json` confirmed all **69 gates**, including the three bookcase gates, matched exact states. All **29 garden cells** were farmland; all **20 potted plants** still matched. The temporary access openings were rebuilt. The old dry-source moisture check then rejected hydrated soil. Construction matching now accepts only valid natural hydration of source farmland recorded dry (`0` -> `1..7`). Exact `matchesBlock` audits stay unchanged, differences remain explicit in verifier `environmentChanges`, and source geometry/state data is retained. Wrong blocks, invalid moisture, missing explicitly required hydration, gate orientation and waterlogged requirements are not relaxed.

Final solo report: `data/benchmarks/project-1798120266334.json`; log: `logs/medieval-solo-soil-verification.log`. All 69 gates, 29 garden soil cells and 20 pots passed construction checks; source signature was unchanged. The run then stopped on **three lecterns missing books and one brewing stand missing bottle configuration**, with additional growth/setup state differences retained by independent verification. This is not a fully completed-house or parallel-throughput pass. All test clients disconnected; no LLM requests were used.

Do not interpret the earlier run's apparent 710-target gain as placement throughput: receiving more chunks affected its baseline. Verification now records unloaded target counts and the benchmark suppresses gain/rate metrics when either observation is partially unloaded.

To repeat only the manager test from PowerShell, while the regular bot is stopped:

```powershell
npm run benchmark:project -- --project 045e8a3d-ee8a-45d3-8947-b9240bb26426 --solo --seconds 180
```

`--solo --inspect-only` captures a read-only world snapshot for offline collision/visibility replay with `node scripts/replay-project-access.js <report.json>`. It does not resume construction.

Validation: the full regression run exercised 1,262 tests; 1,261 passed and the updated game skill exceeded the existing 1,700-character body limit. The guidance was shortened, preserving the new rules, and all 27 affected tool/skill, environment-verification and benchmark regressions then passed. Logs: `logs/medieval-solo-final-full.log`, `logs/medieval-final-regression-followup.log`. Separate native-face, sealed-room/protection and unloaded-site-hop regressions passed. The complete full suite was not repeated after this text-only correction.

## Book, brewing and crop setup follow-up

The operator authorized the remaining saved-house configuration and another solo test. Added native adapters and persistent, idempotent requirements for lectern occupancy, exact brewing bottle slots and crop maturity. Missing source book text/potion data is explicitly represented by blank books/plain bottles with `contentPolicy` evidence. Existing contents are preserved; custom source payloads are not declared reproduced from occupancy alone. Mature crops are verified against a minimum source age, with exact ages retained. Bounded creative bone meal, authorized source-cell replanting and fresh end-of-batch observations prevent stale growth success.

Live setup found an additional access distinction: a virtual route through a source door could appear reachable after native flight had failed. Configuration recovery now re-surveys actual closed-door collisions. Offline replay identified a single spruce-plank hatch at `(36,93,16)` for the brewing stand; the live adapter opened and restored that exact source cell. Restoring a setup hatch uses the complete source access blueprint instead of a one-cell navigation volume.

Passing configuration report: `data/benchmarks/project-1798122542607.json`, log `logs/medieval-brewing-targeted-access.log`. All **39 growth requirements and five fixture requirements** were verified: three occupied lecterns, the source brewing stand with two occupied bottle slots, and the other stand preserved empty. Source geometry signature was unchanged, zero setup openings remained, no team workers joined, and no LLM requests were used. Twenty-nine wheat states matched exactly; ten berry bushes exceeded their saved age, with exact differences retained. This is a configuration pass, not a whole-house/entity-metadata certificate.

The requested whole-house continuation was then tested: `data/benchmarks/project-1798122601416.json`, log `logs/medieval-post-configuration-house-retest.log`. It reported 22 placements and stopped on exact source environmental mismatches, first `grass_block[snowy=false]` versus live `snowy=true`. The plot has new snow layers in source air cells. Strict geometry verification still reports these differences; they were not hidden to declare completion. Other saved entity/block metadata remains outside the verified configuration subset. All test clients disconnected and progress is saved.

Full suite: 1,268 tests passed in `logs/medieval-book-brew-growth-full-tests.log`. Additional focused regressions after the final safeguards cover crop selection/occlusion, source-cell snow/plant recovery, occupied brewing slots, unsupported book payloads and end-of-batch revalidation.

To repeat only the setup adapter from PowerShell while the regular bot is stopped:

```powershell
npm run benchmark:project -- --project 045e8a3d-ee8a-45d3-8947-b9240bb26426 --solo --configuration --seconds 240
```

## Non-rebuilding weather and metadata review

The operator requested a test without rebuilding. `--solo --audit-only` connects only Xyaa, visits a clear exterior survey position, waits for chunks/entity tracking and reads the existing house. It never calls construction, item setup, clearing or spawning tools. Exact source verification remains separate from a weather-compatible review: thin snow in source air cells and a matching snowy substrate with actual snow above are reported explicitly. Arbitrary solid blocks, missing chunks, and unexplained source state differences are not excused.

Legacy zero `CookTime`, `BurnTime`, `CookTimeTotal` and empty `RecipesUsed` records are now recognized by the existing optional export-state policy. Nonzero work, nonempty inventories and unknown keys remain protected requirements. This is not a claim that arbitrary live inventory NBT was read back.

Loaded live audit: `data/benchmarks/project-1798123022400.json`, log `logs/medieval-weather-metadata-loaded-audit.log`. Source unchanged; no world edits. The review classified 418 snow overlays, 380 snowy substrate states, 10 naturally advanced crop states and 15 empty/default runtime metadata entries. Only one non-weather block conflict remained: an anvil at `(49,86,41)` in source air. It was preserved. All 17 source decoration entities (paintings, clock frames and equipped armor stands) were not observed from the loaded survey position; absence of observation is not an exact entity/NBT certificate. They remain explicit unresolved decoration requirements. The house is not marked fully complete. All test clients disconnected.

Eleven weather-review, metadata-policy and benchmark regression tests passed (`logs/weather-metadata-regressions.log`). The unresolved anvil and decorations require actual world reconciliation/placement rather than weakening verification or pretending their metadata is optional.
