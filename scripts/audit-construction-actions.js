'use strict';
const fs=require('fs'),path=require('path'),Database=require('better-sqlite3');
const file=path.resolve(process.argv[2]||path.join(__dirname,'../data/memory.db'));
if(!fs.existsSync(file)){console.log('No memory database exists yet.');process.exit(0);}
const db=new Database(file,{readonly:true});
try{
 if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='construction_actions'").get()){
  console.log('No action ledger exists yet; it is initialized at bot startup.');
 }else{
  console.log(JSON.stringify({states:db.prepare('SELECT state,COUNT(*) AS count FROM construction_actions GROUP BY state').all(),
   unresolved:db.prepare("SELECT id,kind,actor,state,attempts,position_json,receipt_json,updated_at FROM construction_actions WHERE state!='verified' ORDER BY updated_at DESC LIMIT 20").all()
    .map(r=>({...r,position:JSON.parse(r.position_json),receipt:JSON.parse(r.receipt_json||'null'),position_json:undefined,receipt_json:undefined}))},null,2));
 }
}finally{db.close();}
