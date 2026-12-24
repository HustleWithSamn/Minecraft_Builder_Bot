'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {TerminalPrompt}=require('../src/cli/terminal-prompt');
test('shell commands are explained locally without creating or learning a gameplay task',async()=>{
 const cli=Object.create(TerminalPrompt.prototype),output=[];
 cli.printLine=line=>output.push(line);
 cli.chatHandler={executeCommand:()=>assert.fail('Shell command reached gameplay')};
 for(const command of ['npm run audit:actions','npm run cli','node src/index.js','git status']){
  assert.equal((await cli.handleLine(command)).error,'SHELL_COMMAND_NOT_GAMEPLAY');
 }
 assert.ok(output.every(line=>line.includes('PowerShell')));
});
