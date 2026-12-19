---
name: api-reasoning-efficiency
description: Conserve provider requests while preserving verification.
triggers: [api budget,rate limit,provider cooldown,token usage,retry model]
always: false
enabled: true
priority: 1
---

# Api Reasoning Efficiency

Target category 38 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `get_task_status`, `run_checklist`.

Use deterministic tools for simple observations and bounded local work. Stop or checkpoint on provider cooldown and request caps.

Never skip world-state verification to reduce API use. Do not silently switch to a paid model.
