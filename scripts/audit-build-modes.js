'use strict';
const fs = require('fs/promises');
const path = require('path');
const { LIBRARY, loadSchematic } = require('../src/builder/schematic-library');
const { auditBlueprint } = require('../src/builder/schematic-audit');

async function main() {
  const args = process.argv.slice(2), version = '26.1';
  const filenames = args.includes('--all') ? (await fs.readdir(LIBRARY)).filter(f => /\.(schem|schematic|litematic|nbt)$/i.test(f)) : [args[0] || 'starter-cabin.schem'];
  const reports = [];
  for (const filename of filenames) {
    try {
      const blueprint = await loadSchematic(filename, version), audit = auditBlueprint(blueprint, version);
      reports.push({ filename, loaded: true, dimensions: audit.dimensions, blockCount: audit.blockCount,
        creative: { catalogErrors: audit.catalogErrors, blocks: audit.entries.map(e => ({ block: e.block, count: e.count, states: e.stateVariants, placement: e.placement, notes: e.notes })) },
        survival: { requiresInventoryAndGroundAccess: true, strictStatefulBlocks: audit.entries.filter(e => e.stateVariants.some(p => Object.keys(p).length)).map(e => e.block),
          note: 'Strict survival currently refuses missing stateful placements; best-effort skips exact states and does not verify functional farms.' },
        liveVerified: false });
    } catch (e) { reports.push({ filename, loaded: false, errorCode: e.code || 'LOAD_ERROR', error: e.message, liveVerified: false }); }
  }
  const out = path.resolve(__dirname, '../logs/build-mode-audit.json'); await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, JSON.stringify({ version, scope: 'Offline catalog and placement-contract audit. No live blocks changed.', reports }, null, 2));
  for (const r of reports) console.log(r.loaded ? `${r.filename}: ${r.blockCount} blocks; ${r.creative.catalogErrors.length} creative catalog errors; ${r.survival.strictStatefulBlocks.length} stateful block types needing survival best-effort/review.` : `${r.filename}: ${r.errorCode}: ${r.error}`);
  console.log(`Report: ${out}`);
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
