---
name: inventory-recovery
description: Recover inventory and transfer failures using observed quantities.
triggers: [CREATIVE_INVENTORY_FULL, CREATIVE_NO_DROPS, DROP_NOT_PERMITTED, INSUFFICIENT_ITEMS, ITEM_NOT_IN_CHEST, NOTHING_TO_STORE, NO_DROPS_NEARBY, TRANSFER_NOT_OBSERVED, UNKNOWN_ITEM]
always: false
enabled: true
priority: 3
---

# inventory recovery

Inspect inventory once after a failed craft or transfer; acknowledgements alone are not evidence. Transfers must show a real before/after delta. NOTHING_TO_STORE or ITEM_NOT_IN_CHEST needs a changed item/source, not an identical retry. Creative construction reuses and discards its temporary material slot without tossing drops or deleting operator gear. Survival needs real materials and storage capacity. Do not override drop protection. If the server refuses an inventory update, pause and report the item and observed counts.
