'use strict';

class SurvivalToolPolicy {
  tools(defs) { return defs.filter(tool => tool.function.name !== 'creative_get_item'); }
  prepare(_name, args) { return { args }; }
  observe() {}
}
module.exports = { SurvivalToolPolicy };
