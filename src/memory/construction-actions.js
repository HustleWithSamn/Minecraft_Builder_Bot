'use strict';
const {randomUUID} = require('crypto');
const STATES = new Set(['planned','executing','verified','retryable','uncertain','conflict','cancelled']);

class ConstructionActions {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS construction_actions (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, design TEXT NOT NULL, action_key TEXT NOT NULL,
      kind TEXT NOT NULL, actor TEXT, owner_pid INTEGER, state TEXT NOT NULL,
      position_json TEXT NOT NULL, expected_json TEXT NOT NULL, before_json TEXT,
      receipt_json TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
      UNIQUE(scope,design,action_key));
      CREATE TABLE IF NOT EXISTS construction_action_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, action_id TEXT NOT NULL, state TEXT NOT NULL,
      receipt_json TEXT, created_at TEXT NOT NULL,
      FOREIGN KEY(action_id) REFERENCES construction_actions(id));
      CREATE INDEX IF NOT EXISTS construction_actions_pending ON construction_actions(scope,design,state);
      CREATE UNIQUE INDEX IF NOT EXISTS construction_actions_active_cell ON construction_actions(scope,position_json) WHERE state='executing';`);
  }
  get(scope,design,key) { return this.decode(this.db.prepare('SELECT * FROM construction_actions WHERE scope=? AND design=? AND action_key=?').get(scope,design,key)); }
  decode(row) {
    if (!row) return null;
    return {...row, position:JSON.parse(row.position_json), expected:JSON.parse(row.expected_json),
      before:row.before_json ? JSON.parse(row.before_json) : null, receipt:row.receipt_json ? JSON.parse(row.receipt_json) : null};
  }
  plan({scope,design,key,kind,actor,position,expected,before}) {
    const old=this.get(scope,design,key);if(old)return old;
    const id=randomUUID(),at=new Date().toISOString();
    this.db.transaction(()=>{
      this.db.prepare(`INSERT INTO construction_actions(id,scope,design,action_key,kind,actor,state,position_json,expected_json,before_json,updated_at)
        VALUES(?,?,?,?,?,?,'planned',?,?,?,?)`).run(id,scope,design,key,kind,actor||'',JSON.stringify(position),JSON.stringify(expected),JSON.stringify(before),at);
      this.db.prepare('INSERT INTO construction_action_events(action_id,state,created_at) VALUES(?,?,?)').run(id,'planned',at);
    })();
    return this.get(scope,design,key);
  }
  transition(id,state,receipt=null,{before,executing=false,expectedState,expectedUpdatedAt}={}) {
    if(!STATES.has(state))throw new Error(`Invalid construction action state: ${state}`);
    this.db.transaction(()=>{
      const at=new Date().toISOString();
      const current=this.db.prepare('SELECT * FROM construction_actions WHERE id=?').get(id);if(!current)throw new Error('Construction action missing');
      const busy=()=>{throw Object.assign(new Error('Construction action changed or its coordinate is already reserved.'),{code:'ACTION_BUSY'});};
      if(expectedState!==undefined&&(current.state!==expectedState||current.updated_at!==expectedUpdatedAt))busy();
      if(executing&&(current.state==='executing'||this.db.prepare("SELECT id FROM construction_actions WHERE scope=? AND position_json=? AND state='executing' AND id!=?").get(current.scope,current.position_json,id)))busy();
      if(state==='verified'&&!receipt?.observed)throw new Error('Verification requires observed world evidence');
      this.db.prepare(`UPDATE construction_actions SET state=?,receipt_json=?,before_json=?,owner_pid=?,attempts=attempts+?,updated_at=? WHERE id=?`)
        .run(state,JSON.stringify(receipt),before===undefined?current.before_json:JSON.stringify(before),executing?process.pid:null,executing?1:0,at,id);
      this.db.prepare('INSERT INTO construction_action_events(action_id,state,receipt_json,created_at) VALUES(?,?,?,?)').run(id,state,JSON.stringify(receipt),at);
    }).immediate();
  }
  pending(scope,design) { return this.db.prepare("SELECT * FROM construction_actions WHERE scope=? AND design=? AND state!='verified'").all(scope,design).map(r=>this.decode(r)); }
}
module.exports={ConstructionActions};
