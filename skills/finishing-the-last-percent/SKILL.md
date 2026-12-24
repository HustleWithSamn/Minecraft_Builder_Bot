---
name: finishing-the-last-percent
description: Order the hardest remaining blocks of a large build.
triggers: [last blocks, almost finished, remaining blocks, finish build, percent complete]
always: false
enabled: true
priority: 3
---

# Endgame order
1. Run `continue_project` batches while the verified count rises.
2. Structural blocks first (beams, floors, roof), then attachments on them (chains, lanterns, carpets, pots, candles).
3. Then states (doors, gates, waterlogging) and growth or entity setup.
4. Judge progress by verified count over a whole batch; temporary supports make single placements slow.
5. Stop after two batches with no verified increase and list the remaining block types with one coordinate each.
