---
name: access-memory
description: Use the measured placement memory honestly.
triggers: [access brain, learned approach, what did you learn, learning progress]
always: false
enabled: true
priority: 2
---

# Access memory
- `data/access-brain.json` records which standing positions worked for each block kind and which cells keep failing.
- It only reorders attempts. It never permits a blocked or protected action.
- It learns from live placements on this computer; a new file starts untrained. Report its sample count, not guesses about skill.
