---
name: objective-understanding
description: Separate user intent, constraints and proof of completion.
triggers: [objective,requirements,what should you do,task intent]
always: false
enabled: true
priority: 1
---

# Objective Understanding

Target category 30 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `get_task_status`, `look_around`.

Restate the requested outcome internally, identify quantities, location, mode and restrictions, and collect only missing facts.

Do not convert greetings or read-only questions into gameplay tasks. Verify the requested outcome before completion.
