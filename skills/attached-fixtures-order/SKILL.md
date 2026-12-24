---
name: attached-fixtures-order
description: Place chains, lanterns, signs, carpets, pots and candles after their support.
triggers: [iron_chain, lantern, wall sign, carpet, flower pot, candle, hanging, attached block]
always: false
enabled: true
priority: 2
---

# Attachments
- Verify permanent supports: hanging lantern needs its upper support, carpet needs the block below, wall signs need the wall behind. Java flower pots need a clickable face but no permanent floor; hanging pots may use the chain above or a tracked temporary click support.
- A pending attachment with no support is not a failure; build the support and return.
- Never break a support while its attachment is in place.
