---
name: planning-decision-making
description: Decompose complex objectives into bounded, verifiable steps.
triggers: [plan task,checklist,steps,dependencies,prioritize]
always: false
enabled: true
priority: 1
---

# Planning Decision Making

Target category 31 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `run_checklist`, `get_task_status`, `look_around`.

Order prerequisites before irreversible actions. Give each step a world-state check and respect request and tool budgets.

Replan after a real blocker; do not repeat identical failed tool calls or claim a plan equals execution.
