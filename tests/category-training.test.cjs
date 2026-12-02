const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const offset = source.indexOf(start);
  const limit = source.indexOf(end, offset + start.length);
  assert.ok(offset >= 0 && limit > offset);
  return source.slice(offset, limit);
}
const app = vm.runInNewContext([
  section('const levelWeights=', '\nconst trainingLevelControls='),
  section('const gameFpts=', '\n'),
  section('const teamCardWeights=', '\nfunction teamForm('),
  section('const lineupSlots=', '\n'),
  section('const isLineupObject=', '\nfunction readSavedLineups('),
  section('const validNhlReport=', '\n'),
  section('const finiteStats=', '\nfunction renderTeamOutcomeBreakdown('),
  section('function savedLineupOutcomeRows(', '\nfunction forecastDifference('),
  section('function parseBackupLineups(', '\nfunction backupIdentity('),
  section('function sameSavedLineup(', '\nfunction updateSavedLineups('),
  '({levelWeights,weightsWithTraining,gameFpts,savedLineupOutcomeRows,parseBackup,sameSavedLineup})',
].join('\n'), { POSITIONS:['C','LW','RW','D'], lineupReminderWindow:3600000 });
const gameId=2026020425, date='2026-11-28', id='8475754', key='20262027:'+date;
const card={id,name:'Brock Nelson',pos:'C',owned:true,level:'Full guld',categoryTraining:{s:'bronze',h:'gold'}};
const team={code:'COL',name:'Colorado',gameId};
const slot={id,name:card.name,gameId,score:23,categoryTraining:card.categoryTraining};
const saved={level:'base',slots:[null,null,null,slot,null,null],team};
const games={[gameId]:{date,teams:{COL:[1,0,0,3,0,27]},skaters:{[id]:[0,0,3,4,0]}}};

test('mixed weights override only configured categories',()=>{
  const base=app.levelWeights.base;
  assert.equal(app.weightsWithTraining(base,null),base);
  assert.equal(app.gameFpts({goals:0,assists:0,shots:3,hits:4,blocks:0},
    app.weightsWithTraining(base,card.categoryTraining)),22);
});

test('historic outcome uses saved category levels and old slots retain the shared fallback',()=>{
  const rows=app.savedLineupOutcomeRows(saved,date,games);
  assert.equal(rows[0].actual,22);
  assert.equal(rows[0].expected,23);
  assert.equal(rows[1].actual,20);
  const legacy={...saved,slots:saved.slots.map(row=>row&&{...row,categoryTraining:undefined})};
  assert.equal(app.savedLineupOutcomeRows(legacy,date,games)[0].actual,7);
  assert.equal(app.sameSavedLineup(saved,legacy),false);
});

test('backup preserves mixed card and reserve training, and accepts a legacy card list',()=>{
  const current={cards:[card],savedLineups:{[key]:{...saved,reserve:{...saved}}}};
  const parsed=app.parseBackup(JSON.parse(JSON.stringify(current)));
  assert.equal(parsed.cards[0].categoryTraining.s,'bronze');
  assert.equal(parsed.lineups[key].reserve.slots[3].categoryTraining.h,'gold');
  const legacy={...card,categoryTraining:undefined};
  assert.equal(app.parseBackup([legacy]).cards[0].level,'Full guld');
  assert.throws(()=>app.parseBackup([{...card,categoryTraining:{s:'purple'}}]),/kortformat/);
});
