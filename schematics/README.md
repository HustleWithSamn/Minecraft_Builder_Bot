# Exact building plans

The bot reads WorldEdit **Sponge `.schem` v2/v3**, Minecraft structure `.nbt`, legacy `.schematic`, and Litematica `.litematic` files. Put files here, then ask it to list schematics and inspect one at explicit coordinates. Preview and build share one immutable `planId`; reuse it to resume. Saved plans can be restored after a process restart when the file and world still match.

`starter-cabin.schem` is an original 7×9×7 cabin shell with oak walls, a cobblestone floor, glass windows and a stepped spruce roof. Its source is `scripts/create-starter-schematic.js`. It has an open doorway and no lighting or furniture. It is not a complete mob-proof home. This sample uses only ordinary full blocks so survival placement does not need orientation control.

Example request: “Inspect starter-cabin.schem at X, Y, Z on this empty flat site. Gather the listed missing materials, then build that same plan.” Replace X/Y/Z with the intended minimum corner; Y is the floor level. The entire footprint needs supporting ground beneath it.

The importer currently limits each region to 256 blocks per axis and 100,000 cells. Build plans with up to 100,000 placement targets are stored locally in SQLite and can be resumed after a restart. It cannot reproduce entities or block entity NBT through player placement. A machine or farm whose operation depends on villagers, inventories, signs, or other entity data is not complete merely because its blocks match. If the named schematic fails preflight, the bot must report the blocker instead of building a generic substitute. The bundled iron and raid farm schematics fit the size limits but contain entity data, so this bot cannot build them as functional farms yet.

The damaged existing house cannot be reconstructed from a screenshot or bounding box. Use its original schematic or a world backup for restoration. Do not tell the bot to fill the scan bounds or mass-clear “debris.” Small confirmed patches still use individual coordinates.

Sources: [PrismarineJS schematic library](https://github.com/PrismarineJS/prismarine-schematic), [Sponge v3 specification](https://github.com/SpongePowered/Schematic-Specification/blob/master/versions/schematic-3.md), [WorldEdit clipboard documentation](https://worldedit.enginehub.org/en/latest/usage/clipboard/).
