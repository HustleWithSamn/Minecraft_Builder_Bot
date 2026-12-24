---
name: provider-recovery
description: Recover AI authentication, cooldown and truncated tool responses.
triggers: [INVALID_API_KEY, RATE_LIMITED]
always: false
enabled: true
priority: 3
---

# provider recovery

An invalid API key requires operator correction; never print or invent credentials. Rate limits require the provider cooldown or an explicitly configured available provider. Preserve task progress and do not repeatedly spend requests on the same rejected call. A truncated response needs a shorter response/tool plan with valid JSON; it is not permission to execute a partial tool call. Network disconnects of Minecraft are a separate failure. Pause if no configured provider can proceed.
