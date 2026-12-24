---
name: connection-recovery
description: Handle server resets, DNS failures and reconnects without duplicate sessions.
triggers: [EAI_AGAIN, ECONNRESET, ENOTFOUND]
always: false
enabled: true
priority: 3
---

# connection recovery

A socket reset, DNS error or keepalive timeout is a server/network connection failure; it does not establish an AI quota issue. Pause world actions and retain the exact project/site. Let the connection manager back off; do not launch a second client with the same username or repeatedly reconnect into throttling. After reconnect, confirm world/mode and explicitly restart a stopped team before resuming. If connectivity remains unstable, report the disconnect reason and ask the operator to inspect the server/network. Never invent host addresses or alter protocol settings without evidence.
