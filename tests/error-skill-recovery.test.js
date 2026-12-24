'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const { SkillLoader } = require('../src/skills/skill-loader');
const { recoveryForResult, catalog, logErrorCounts } = require('../src/skills/error-recovery');
const root = path.join(__dirname, '..'), loader = new SkillLoader(path.join(root, 'skills'));
test('each catalogued error resolves to enabled complete recovery guidance', () => {
 for (const [code,name] of Object.entries(catalog)) {
  const skill = loader.getSkill(name); assert.ok(skill?.enabled && skill.body, code);
  const selected = recoveryForResult(loader, { ok:false, errorCode:code });
  assert.equal(selected[0].name, name, code); assert.equal(selected[0].instructions, skill.body, `${code}: recovery must not be cut short`);
 }
});
test('the recorded log audit has no uncovered errors and uncoded warnings have a review path', () => {
 const report = JSON.parse(fs.readFileSync(path.join(root,'docs/ERROR_SKILL_COVERAGE.json')));
 assert.ok(report.codedErrorKinds >= 86); assert.deepEqual(report.uncovered, []);
 assert.ok(loader.getSkill(report.uncodedSkill)?.enabled);
 const parsed = logErrorCounts(JSON.stringify({level:'warn',message:'Tool failed (POSITION_OCCUPIED)'})+'\n'+JSON.stringify({level:'error',message:'write ECONNRESET'}));
 assert.deepEqual([...parsed.counts.keys()], ['POSITION_OCCUPIED','ECONNRESET']);
});
test('nested blockers select specific skills before the build summary, and unknown errors stop safely', () => {
 assert.deepEqual(recoveryForResult(loader,{ok:false,errorCode:'BUILD_INCOMPLETE',failedSample:[{errorCode:'POSITION_OCCUPIED'}]}).map(s=>s.name),['terrain-state-recovery','build-verification-and-finishing']);
 assert.equal(recoveryForResult(loader,{ok:false,errorCode:'NEW_UNCLASSIFIED_FAILURE'})[0].name,'task-stop-recovery');
 assert.deepEqual(recoveryForResult(loader,{ok:true}),[]);
});
test('tool failure includes recovery instructions in the next model-visible tool result', async () => {
 const {ToolCaller}=require('../src/ai/tool-caller');let requests=0;
 const caller=new ToolCaller({config:{storage:{skillsDir:path.join(root,'skills')}},registry:{toOpenAITools:()=>[],executeTool:async()=>({ok:false,errorCode:'POSITION_OCCUPIED'})},openrouter:{chatCompletion:async({messages})=>{
  requests++;if(requests===1)return{toolCalls:[{id:'t',name:'inspect_block',arguments:{}}]};
  const result=JSON.parse(messages.findLast(m=>m.role==='tool').content);
  assert.equal(result.recoverySkills[0].name,'terrain-state-recovery');assert.match(result.recoverySkills[0].instructions,/correct grass/);
  return{content:'Paused for review.',toolCalls:[]};
 }}});
 await caller.runCycle({systemPrompt:'Test recovery',messages:[],toolContext:{},maxToolCalls:2});assert.equal(requests,2);
 const large=JSON.parse(caller._truncateToolOutput({ok:false,errorCode:'POSITION_OCCUPIED',recoverySkills:[{name:'terrain',instructions:'Preserve source'}],payload:'x'.repeat(12000)}));
 assert.equal(large.recoverySkills[0].name,'terrain');
});
