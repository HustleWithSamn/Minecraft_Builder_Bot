'use strict';

const { getTaskStructureObjective } = require('./objective');
const { isSchematicSourceRequest } = require('../memory/project-state');
const { schematicFarmMismatch } = require('../memory/project-state');

// Construction routing uses live mode. Survival keeps dependency tools;
// creative schematics expose only the tool for the current verified phase.
class CreativeToolPolicy {
  constructor(context, registry) {
    this.context = context;
    const task = context?.task;
    this.creative = ['creative', 1].includes(context?.bot?.game?.gameMode);
    this.build = Boolean(getTaskStructureObjective(task));
    this.resuming = this.creative && this.build && Boolean(task?.progress?.resumeExistingProject && task.progress.projectId) && isSchematicSourceRequest(task?.instruction);
    this.enabled = this.creative && this.build && isSchematicSourceRequest(task?.instruction) &&
      !task?.progress?.resumeExistingProject && Boolean(registry.get?.('inspect_schematic')?.parameters);
    if (this.enabled) {
      this.state = task.progress.creativeSchematic ||= { phase: 'list' };
    }
  }
  next() { return { list: 'list_schematics', site: 'find_flat_build_site', prepare: 'prepare_creative_build_site', inspect: 'inspect_schematic', build: 'build_schematic', setup: 'get_schematic_setup' }[this.state?.phase]; }
  directive() {
    if (this.resuming) return `RESUME SAVED SCHEMATIC: use continue_project with projectId=${this.context.task.progress.projectId}. For an explicit setup request after structure verification, use setup_schematic for sources and entity placement. Movement and inspection may resolve reachability, but never fly far away (>48 blocks) from the saved build origin or chunks will unload. Never use place_block, edit_structure, build_blueprint, generic clearing or site preparation for this saved design.`;
    if (!this.enabled) return null;
    return `CREATIVE BUILD PHASE: ${this.state.phase}. Next tool: ${this.next()}. Confirmed state: ${JSON.stringify({ filename: this.state.filename, site: this.state.site, planId: this.state.planId })}. Use the supplied tool schema. Preserve existing builds; do not call generic clearing tools.`;
  }
  tools(defs) {
    if (this.resuming) {
      const allowSetup = Boolean(this.context?.task?.progress?.structureComplete) || /\b(?:setup|entities|villager|zombie|golem|spawn|configure)\b/i.test(this.context?.task?.instruction || '');
      const allowed = ['continue_project', ...(allowSetup ? ['setup_schematic'] : []), 'move_to', 'inspect_block', 'scan_structure', 'get_inventory', 'get_status', 'get_schematic_setup', 'stop_current_task'];
      return defs.filter(t => allowed.includes(t.function.name));
    }
    if (this.enabled) return defs.filter(t => [this.next(), ...(this.state.phase==='setup'?['setup_schematic']:[]), 'stop_current_task'].includes(t.function.name));
    if (!this.creative) return defs.filter(t => t.function.name !== 'creative_get_item');
    if (this.build) return defs.filter(t => !['collect_blocks', 'craft_item', 'smelt_item', 'hunt_food', 'eat_food', 'retrieve_items', 'plan_crafting_dependencies'].includes(t.function.name));
    return defs;
  }
  prepare(name, args = {}) {
    if(this.enabled&&this.state.phase==='setup'&&name==='setup_schematic')return{args};
    if (!this.enabled || name === 'stop_current_task') return { args };
    if (name !== this.next()) return { error: { ok: false, errorCode: 'CREATIVE_WORKFLOW_REQUIRED',
      error: `Creative schematic phase is ${this.state.phase}. Call ${this.next()} next. Preserve existing structures; generic clearing is not part of this workflow.` } };
    if (name === 'prepare_creative_build_site') return { args: { filename: this.state.filename } };
    if (name === 'find_flat_build_site') {
      if (this.state.siteSearchExhausted) {
        this.state.phase = 'prepare';
        return { error: { ok: false, errorCode: 'CREATIVE_WORKFLOW_REQUIRED', error: 'Use prepare_creative_build_site to scout and flatten natural terrain for this schematic.' } };
      }
      const filename = args.filename || this.state.filename;
      const source = this.state.files?.find(f => f.filename === filename);
      if (!source) return { error: { ok: false, errorCode: 'SCHEMATIC_FILENAME_REQUIRED', error: 'Choose filename from the returned schematic list; survey its full dimensions.' } };
      const allowTerraforming = /\b(?:allow|authorize|permit)\s+terraforming\b|\b(?:flatten|level)\s+(?:the\s+)?(?:terrain|ground|site|area)\b/i.test(this.context.task.instruction);
      return { args: { ...args, filename, staged: source.recommendedMode === 'staged_creative', allowTerraforming,
        radius: Math.min(96, Math.max(this.state.minimumRadius || 6, Number(args.radius) || 48)) } };
    }
    if (name === 'inspect_schematic') return { args: { filename: this.state.filename, staged: this.state.staged,
      originX: this.state.site.originX, originY: this.state.site.originY, originZ: this.state.site.originZ, mode: 'creative' } };
    if (name === 'build_schematic') return { args: { planId: this.state.planId, clearArea: false } };
    return { args };
  }
  observe(name, args, result) {
    if (!this.enabled) return;
    if (name === 'find_flat_build_site' && result.errorCode === 'NO_FLAT_SITE_FOUND') {
      this.state.filename = args.filename; this.state.staged = args.staged;
      if (args.radius >= 96) { this.state.siteSearchExhausted = true; this.state.phase = 'prepare'; }
      else this.state.minimumRadius = 96;
    }
    if (name === 'prepare_creative_build_site' && result.ok && result.complete && result.bestSite) {
      Object.assign(this.state, { site: result.bestSite, dimensions: result.dimensions, phase: 'inspect' });
    }
    if (name === 'list_schematics' && result.ok) {
      this.state.files = (result.schematics || []).map(({ filename, recommendedMode }) => ({ filename, recommendedMode }));
      this.state.filename = this.state.files.find(f => this.context.task.instruction.toLowerCase().includes(f.filename.toLowerCase()))?.filename;
      if (!this.state.filename && /\b(?:iron|raid)\s+farm\b/i.test(this.context.task.instruction)) {
        const matching = this.state.files.filter(f => !schematicFarmMismatch(this.context.task.instruction, f.filename));
        if (matching.length === 1) this.state.filename = matching[0].filename;
      }
      this.state.phase = 'site';
    }
    if (name === 'find_flat_build_site' && result.ok && result.bestSite) {
      Object.assign(this.state, { filename: args.filename, staged: args.staged, site: result.bestSite, dimensions: result.dimensions, phase: 'inspect' });
    }
    if (name === 'inspect_schematic' && result.ok && result.buildable) Object.assign(this.state, { phase: 'build', planId: result.planId });
    if (name === 'inspect_schematic' && (result.buildable === false || result.errorCode === 'SCHEMATIC_SITE_CONFLICT')) {
      this.state.rejectedSites ||= [];
      this.state.rejectedSites.push({ ...this.state.site, width: result.dimensions?.width || this.state.dimensions?.width || 1,
        length: result.dimensions?.length || this.state.dimensions?.length || 1 });
      this.state.phase = 'site';
    }
    if (name === 'build_schematic' && result.errorCode === 'SCHEMATIC_SETUP_REQUIRED') this.state.phase = 'setup';
  }
}
module.exports = { CreativeToolPolicy };
