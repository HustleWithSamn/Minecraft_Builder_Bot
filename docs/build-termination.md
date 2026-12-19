# Terminate construction without deleting world blocks

At `Xyaa>` enter `/terminatebuilds`.

`remove all active builds`, `clear active builds`, and `terminate all active
and queued builds` are also local control requests. They bypass the model and
never create a clearing/demolition objective. Authorized Minecraft chat and
dashboard command routing use the same control parser.

Termination aborts the current task and digging/movement, cancels the queue,
marks saved unfinished work cancelled, archives saved projects from generic
resume selection, clears retry timers, and stops free roam. A late executor
result cannot turn a terminated task back into a paused/resumable task.
Construction tools also check the persistent termination latch and saved task
tombstone before executing, including after reconnect/restart.

World blocks, protected zones, schematics, build progress and learning remain
saved. No `clear_area`, block break, rollback or undo operation is performed by
this command. It stops all current/queued objectives so nested clearing work
cannot survive as a separate task.

Use `/builds enable` when ready to issue new construction requests. This does
not restart free roam or requeue cancelled work. `/resume` and `/rerun` cannot
revive terminated tasks. An archived project can be deliberately selected with
an explicit resume instruction naming its exact schematic filename or project
ID after construction is enabled. Generic `resume building` skips it.

For an already-running bot on an older code version, first use `/stop`, then
restart to load these controls and run `/terminatebuilds`. Commands are not hot
reloaded into a running Node process.
