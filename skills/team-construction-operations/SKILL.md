---
name: team-construction-operations
description: Run the manager and three builders without collisions or throttling.
triggers: [team start, team status, helper bot, builder bot, checker, Connection throttled, TEAM_BATCH, TEAM_LEASE_REVOKED, CREATIVE_REQUIRED, TEAM_CLEARANCE_BLOCKED]
always: false
enabled: true
priority: 3
---

# Team
- `/team start` connects three builders; Xyaa also builds and verifies observed source cells. `/team status` shows them; `/team stop` cancels active team work and revokes assignments.
- Builders take approved structural blocks, dry stairs and single slabs. Interactive fixtures, support repair and setup stay with the manager. Workers can only run concurrently where loaded support and separated workspaces exist.
- "Connection throttled" is the server's join limit. Wait several seconds, then `/team start` once.
- `TEAM_LEASE_REVOKED` means an old assignment was cancelled; do not repeat that worker's action.
- `TEAM_RESERVATION_CONFLICT` means a workspace is already claimed. Do not override reservations, overlap assignments or guess movement into another worker's area. Let the scheduler release the previous claim and re-evaluate live dependencies. `/team status` support counts describe a snapshot, not final build completion or proof of a reachable flight route.
