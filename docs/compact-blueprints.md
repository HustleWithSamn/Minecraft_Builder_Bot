# Compact custom blueprints

This independently implemented data adapter adds no executor or tool. It compiles
palette/layer data into the existing blueprint pipeline, sharing generator
rotation, lint, survival item mapping, project storage, protection and verification.
It does not import the Bedrock AiBuilder add-on or replace named schematics.

Use these arguments with `inspect_build_area`, then `build_blueprint`:

```json
{
  "template": "custom",
  "originX": 10,
  "originY": 65,
  "originZ": 10,
  "compact": {
    "p": { "S": "stone", "W": "oak_planks" },
    "l": [
      { "y": 0, "rows": ["S*4~3"] },
      { "y": 1, "rows": ["W . . W", ". W*2 ."] }
    ]
  }
}
```

- `p`: symbols mapped to Java block-state strings, such as
  `oak_stairs[facing=south,half=bottom]`.
- `l`: layers with unique nonnegative integer `y` and `rows`.
- Tokens are separated by spaces. `S*4` repeats a symbol four times.
  `S . S~3` repeats that entire row three times.
- Rows run along X and advance along Z. Dot means untouched, not air.
  Palette entries explicitly mapped to air become clearing targets subject to
  the existing protection checks.
- Coordinates are normalized to the minimum drawn corner, matching existing
  generators. Outer `facing` uses their convention: south is unchanged. Rotation
  transforms both coordinates and directional block states.
- `compact` and `blocks` are mutually exclusive. Existing explicit block lists
  and generator templates keep their current behavior.
- Maximum 256 cells per axis and 100000 expanded cells or bounding volume,
  including the skipped cells in row expansion. NBT, commands, unknown blocks
  and invalid states are rejected before world work. Existing lint can complete
  multi-block objects, which remain subject to these limits.

This is a compact design description, not a claim of a functional farm. Named
schematic tasks must still inspect and build the exact requested file. Live
placement remains dependent on reach, loaded terrain and server acceptance.

Future furniture assets can supply this input without introducing new building
tools; no furniture catalog has been imported in this change.
