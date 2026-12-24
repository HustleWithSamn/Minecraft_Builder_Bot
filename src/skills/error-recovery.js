'use strict';

const catalog = require('./error-recovery-catalog.json');
function codesInText(text) {
  const codes = new Set([...String(text || '').matchAll(/\(([A-Z][A-Z0-9_]{2,})\)/g)].map(m => m[1]));
  for (const m of String(text || '').matchAll(/\b(?:ECONNRESET|ENOTFOUND|EAI_AGAIN|RATE_LIMITED|INVALID_API_KEY)\b/g)) codes.add(m[0]);
  return [...codes];
}
function logErrorCounts(text) {
  const counts = new Map(); let uncodedWarnings = 0;
  for (const line of String(text).split('\n')) {
    let entry; try { entry = JSON.parse(line); } catch { continue; }
    if (!['warn', 'error'].includes(entry.level)) continue;
    const codes = codesInText(entry.message);
    if (!codes.length) uncodedWarnings++;
    for (const code of codes) counts.set(code, (counts.get(code) || 0) + 1);
  }
  return { counts, uncodedWarnings };
}
function recoveryForResult(loader, result) {
  if (!loader || result?.ok !== false) return [];
  const codes = [...(result.failedSample || []).map(s => s.errorCode).filter(Boolean),
    ...codesInText(result.error), result.pauseReason, result.errorCode].filter(Boolean);
  const names = [...new Set(codes.map(c => catalog[c] || 'task-stop-recovery'))];
  return names.map(name => loader.getSkill(name)).filter(s => s?.enabled).slice(0, 2)
    .map(s => ({ name: s.name, instructions: s.body.slice(0, 1600) }));
}
module.exports = { catalog, codesInText, logErrorCounts, recoveryForResult };
