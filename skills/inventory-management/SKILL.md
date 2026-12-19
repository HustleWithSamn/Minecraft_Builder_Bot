---
name: inventory-management
description: Account for inventory, equipment and storage before spending materials.
triggers: [inventory,sort items,hotbar,offhand,store items,retrieve items,drop items]
always: false
enabled: true
priority: 1
---

# Inventory Management

Target category 3 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `get_inventory`, `equip_item`, `unequip_item`, `open_chest`, `store_items`, `retrieve_items`, `drop_items`.

Count available items with get_inventory. Reserve required materials for the current objective, equip only what is needed, and use named storage actions for transfers.

Check `equip_item` or `unequip_item` for success and inspect `get_inventory` when the equipment slot matters to the objective. A failed change means the item is still in its original slot.

Check `deposited` or `withdrawnCount` after every transfer, then call `get_inventory` for the resulting count. A failed transfer or partial count means the requested supply is still missing. Never drop protected or reserved items. Specialized shulker and ender-chest automation remains unverified.
