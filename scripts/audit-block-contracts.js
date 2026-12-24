'use strict';
const fs = require('fs/promises'), path = require('path');
const {LIBRARY, loadSchematic} = require('../src/builder/schematic-library');
const {resolveBlockContract} = require('../src/builder/block-contract');
async function main() {
 const version=process.argv[2]||'26.1', registry=require('minecraft-data')(version), reports=[];
 for(const filename of (await fs.readdir(LIBRARY)).filter(f=>/\.(schem|schematic|litematic|nbt)$/i.test(f)).sort()) {
  try {
   const source=await loadSchematic(filename,version), variants=new Map();
   for(const cell of source.blocks) {const c=resolveBlockContract(cell,{registry,version});variants.set(`${c.block}:${JSON.stringify(c.properties)}`,c);}
   const contracts=[...variants.values()],supportKinds={};for(const c of contracts)supportKinds[c.support.kind]=(supportKinds[c.support.kind]||0)+1;
   reports.push({filename,loaded:true,sourceCells:source.blocks.length,variants:contracts.length,supportKinds,
    unknownBlocks:[...new Set(contracts.filter(c=>!c.known).map(c=>c.block))],
    dependencyVariants:contracts.filter(c=>c.support.offset).map(c=>({block:c.block,properties:c.properties,support:c.support})),liveVerified:false});
  } catch(error) {reports.push({filename,loaded:false,errorCode:error.code||'LOAD_ERROR',error:error.message,liveVerified:false});}
 }
 const report={schemaVersion:1,version,scope:'Read-only contract classification. Does not certify placement, complete substrate physics, state validity or farm function.',reports};
 await fs.writeFile(path.join(__dirname,'../docs/block-contract-audit.json'),JSON.stringify(report,null,2)+'\n');
 for(const r of reports)console.log(r.loaded?`${r.filename}: ${r.variants} variants; ${r.unknownBlocks.length} unknown blocks`:`${r.filename}: ${r.errorCode}`);
 if(reports.some(r=>!r.loaded||r.unknownBlocks.length))process.exitCode=1;
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
