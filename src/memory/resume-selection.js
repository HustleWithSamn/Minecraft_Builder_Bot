'use strict';

const GENERIC = new Set('resume continue restart finish complete carry on go keep building build again please start the a an that this project working work existing saved paused unfinished my old setup repair for and all schematic schematics'.split(' '));
const words = text => String(text || '').toLowerCase().replace(/([a-z])([0-9])/g, '$1 $2').match(/[a-z]+|[0-9]+/g) || [];

function resumeSelector(instruction) {
  const text = String(instruction || '').trim();
  const id = text.match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i)?.[0];
  if (id) return { id: id.toLowerCase() };
  const filename = text.match(/[^\s"'<>\\/]+\.(?:litematic|schematic|schem)\b/i)?.[0];
  if (filename) return { filename: filename.toLowerCase() };
  // Short commands name a design. Longer instructions retain the existing
  // intent matcher unless they contain an explicit filename or project UUID.
  const match = text.match(/^\/?(?:resume|continue|restart|finish|complete)\s+([^.!?;,()]+)$/i);
  if (!match || words(match[1]).length > 8) return null;
  const target = words(match[1]).filter(w => !GENERIC.has(w));
  return target.length ? { words: target } : null;
}

function resumeIdentityScore(project, selector) {
  if (!selector) return 0;
  if (selector.id) return project.id?.toLowerCase() === selector.id ? 10000 : -Infinity;
  const components = (project.components || []).filter(c => !c.supersededBy);
  if (selector.filename) return components.some(c => c.data?.filename?.toLowerCase() === selector.filename) ? 10000 : -Infinity;
  const matches = text => {
    const identity = new Set(words(text));
    return selector.words.every(word => identity.has(word));
  };
  if (components.some(c => c.data?.filename && matches(c.data.filename))) return 2000;
  if (components.some(c => matches(c.data?.blueprint?.name) || matches(c.data?.blueprint?.template))) return 1000;
  return matches(project.instruction) ? 100 : -Infinity;
}

module.exports = { resumeSelector, resumeIdentityScore };
