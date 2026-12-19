'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { LIBRARY, loadSchematic } = require('../src/builder/schematic-library');
const { auditBlueprint } = require('../src/builder/schematic-audit');

async function main() {
  const version = process.argv[2] || '26.1', reports = [];
  for (const filename of (await fs.readdir(LIBRARY)).filter(name => /\.(schem|schematic|litematic|nbt)$/i.test(name)).sort()) {
    try { reports.push({ loaded: true, ...auditBlueprint(await loadSchematic(filename, version), version) }); }
    catch (error) { reports.push({ filename, loaded: false, errorCode: error.code || 'LOAD_ERROR', error: error.message, liveVerified: false }); }
  }
  const out = path.resolve(__dirname, '../docs/schematic-audit.json');
  await fs.writeFile(out, JSON.stringify({ version, scope: 'Local file/catalog/placement-contract audit, not a live-server build test.', reports }, null, 2) + '\n');
  const rows = reports.map(r => r.loaded
    ? `| ${r.filename} | ${r.blockTypes} | ${r.stateVariants} | ${r.catalogErrors.length ? r.catalogErrors.map(e => `${e.block}: ${e.error}`).join('; ') : 'No catalog errors'} |`
    : `| ${r.filename} | — | — | ${r.error} |`);
  await fs.writeFile(path.resolve(__dirname, '../docs/schematic-audit.md'), [
    '# Schematic audit', '', `Minecraft data version: ${version}. Regenerate with npm run audit:schematics.`, '',
    'This checks every local file, block ID, item mapping and state value. It does not run Minecraft or certify functional farms. Full per-block states, attachment offsets, repair coverage and caveats are in schematic-audit.json.', '',
    '| File | Block types | State variants | Catalog/load result |', '| --- | ---: | ---: | --- |', ...rows, '',
    'The iron farm has 13 structural block types with placement-contract tests and 3 manual block types (water, lava, bubble_column). Its 41 structural state variants cover packet-facing decisions, support-face selection, slab halves, gate opening and bed-foot/head consistency. Chest joining has a two-block executor regression. Neighbor-dependent states remain strict at final verification.', '',
    'Other files have catalog coverage; unverified placement families and state/configuration caveats are identified in the JSON report. A valid item catalog is not proof of placement support. Villagers, zombies, inventory/sign data, fluids and redstone behavior still need explicit setup or live verification.', '',
    'No oversized file, missing item or unsupported state is counted as a successful build.', '',
  ].join('\n'));
  for (const r of reports) console.log(r.loaded
    ? `${r.filename}: ${r.blockTypes} types, ${r.stateVariants} state variants; ${r.catalogErrors.length} catalog issues; live unverified`
    : `${r.filename}: ${r.errorCode}: ${r.error}`);
  console.log(`Report: ${out}`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
