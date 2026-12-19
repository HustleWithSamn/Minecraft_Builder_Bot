'use strict';

const { CreativeToolPolicy } = require('./creative-tool-policy');
const { SurvivalToolPolicy } = require('./survival-tool-policy');

class ModeToolPolicy {
  constructor(context, registry) {
    return ['creative', 1].includes(context?.bot?.game?.gameMode)
      ? new CreativeToolPolicy(context, registry) : new SurvivalToolPolicy();
  }
}
module.exports = { ModeToolPolicy };
