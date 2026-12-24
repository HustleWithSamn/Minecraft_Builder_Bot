'use strict';
const fs = require('fs'), path = require('path');
const { SkillLoader } = require('../src/skills/skill-loader');
const { catalog, logErrorCounts } = require('../src/skills/error-recovery');
const root = path.resolve(__dirname, '..'), log = process.argv[2] || path.join(root, 'logs/bot.log');
const loader = new SkillLoader(path.join(root, 'skills'));
const { counts, uncodedWarnings } = logErrorCounts(fs.readFileSync(log, 'utf8'));
const errors = [...counts].sort((a,b) => b[1]-a[1]).map(([code,count]) => {
  const skill = catalog[code], loaded = skill && loader.getSkill(skill);
  return { code, count, skill: skill || null, covered: Boolean(loaded?.enabled && loaded.body) };
});
const report = { log: path.relative(root, log), codedErrorKinds: errors.length, uncodedWarnings,
  uncodedSkill: 'task-stop-recovery', errors, uncovered: errors.filter(e => !e.covered).map(e => e.code) };
fs.writeFileSync(path.join(root, 'docs/ERROR_SKILL_COVERAGE.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`${errors.length} error codes; ${report.uncovered.length} uncovered; ${uncodedWarnings} uncoded warnings use operator-review guidance.`);
if (report.uncovered.length) { console.log(report.uncovered.join(', ')); process.exitCode = 1; }
