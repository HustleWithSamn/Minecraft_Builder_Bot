'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { reusableWorkflow } = require('../src/memory/strategy-evidence');
const file = path.resolve(process.argv[2] || path.join(__dirname, '../data/memory.db'));
if (!fs.existsSync(file)) {
  console.log('No memory database exists yet.');
  process.exit(0);
}
const db = new Database(file, { readonly: true });
const has = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
try {
  const trials = has('strategy_trials') ? db.prepare(`SELECT owner, strategy_key, fingerprint,
    COUNT(*) AS independentRuns, ROUND(AVG(duration_ms)) AS avgDurationMs
    FROM strategy_trials GROUP BY scope, owner, strategy_key, fingerprint`).all() : [];
  const excludedLegacySkills = has('voyager_skills') ? db.prepare('SELECT skill_name, steps_json FROM voyager_skills').all()
    .filter(row => !reusableWorkflow(row.skill_name.replace(/_/g, ' '), JSON.parse(row.steps_json)))
    .map(row => row.skill_name) : [];
  console.log(JSON.stringify({ trials, excludedLegacySkills,
    note: 'Read-only evidence summary. Candidate runs do not certify live reliability or farm function.' }, null, 2));
} finally {
  db.close();
}
