const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const offset = source.indexOf(start);
  const limit = source.indexOf(end, offset + start.length);
  assert.ok(offset >= 0 && limit > offset, start);
  return source.slice(offset, limit);
}
const { collectionUpgradesForRound, collectionPurchaseOptions, collectionTrainingResult, collectionComparisonTotals } = vm.runInNewContext([
  section('const levelWeights=', '\nfunction categoryTrainingLabel('),
  section('const lineupSlots=', '\n'),
  section('const fitsSlot=', '\nfunction getLineupLocks('),
  section('function pickLineup(', '\nfunction lineupFlexOptions('),
  section('function lineupPoolIncludes(', '\nfunction syncLineupPool('),
  section('function collectionLineupResult(', '\nlet collectionPurchaseChoices='),
  '({collectionUpgradesForRound,collectionPurchaseOptions,collectionTrainingResult,collectionComparisonTotals})',
].join('\n'), {
  playerAvailabilityForMatch:(player,report)=>report?.[player.id],
  lineupData:{},
  lineupScore:(player,opponent,weights)=>({score:rows.find(row=>row.player===player).score+(player.shots??0)*(weights.s-3)}),
});
const rows=[
  ['b1','D',20],['b2','D',19],['r','RW',15],['c','C',18],['l','LW',17],['flex','C',10],['buy','RW',30],
].map(([id,pos,score])=>({player:{id,name:id,team:id==='buy'?'MIN':'SEA',shots:4},pos,score,gameId:1,categoryTraining:{s:'silver',a:'bronze'}})).sort((a,b)=>b.score-a.score);
const owned=new Set(rows.filter(row=>row.player.id!=='buy').map(row=>row.player.id));
function plan(projected, lock=false, includeCandidate=true){
  const ranked=includeCandidate?rows:rows.filter(row=>row.player.id!=='buy');
  return {ranked,weights:{g:7,a:4,s:1,h:1,b:1},teamPick:{score:10},games:[{}],players:new Map(ranked.map(row=>[row.player.id,row])),
    matchups:new Map([['SEA',{gameId:1}],...(includeCandidate?[['MIN',{gameId:1}]]:[])]),
    reports:new Map([[1,projected?{buy:{projected:true},r:{projected:true},flex:{projected:true}}:{}]]),
    locks:{slots:lock?new Map([[2,{id:'r',name:'r'}]]):new Map()}};
}
test('same purchase sums eligible upgrades across rounds without counting unknown evidence',()=>{
  const results=new Map([
    ['one',plan(true)],['two',plan(true,true)],['three',plan(false)],
  ].map(([date,input])=>[date,{plan:input,...collectionUpgradesForRound(input,owned)}]));
  const [option]=collectionPurchaseOptions(results);
  assert.equal(option.id,'buy');
  assert.equal(option.gain,40);
  assert.equal(option.verified,2);
  assert.equal(option.rounds[0].result.gain,20);
  assert.equal(option.rounds[1].result.gain,20);
  assert.equal(option.rounds[1].result.changes[0].slot,'Flex');
  assert.equal(option.rounds[2].result.gain,null);
  assert.equal(results.get('one').best.row.player.id,'buy');
  assert.equal(results.get('three').best,null);
  assert.equal(owned.has('buy'),false);
});
test('unscheduled rounds and an already owned card are handled separately',()=>{
  const first=plan(true),second=plan(false,false,false);
  const [option]=collectionPurchaseOptions(new Map([
    ['one',{plan:first,...collectionUpgradesForRound(first,owned)}],
    ['two',{plan:second,...collectionUpgradesForRound(second,owned)}],
  ]));
  assert.equal(option.verified,2);
  assert.equal(option.rounds[1].result.gain,0);
  assert.equal(option.rounds[1].result.reason,'Ingen match');
  assert.equal(collectionUpgradesForRound(first,new Set([...owned,'buy'])).candidates.size,0);
});

function evaluated(plan){
  return {plan,...collectionUpgradesForRound(plan,owned)};
}
test('training raises the forecast while keeping the lineup, locked card and saved training',()=>{
  const input=plan(true,true);
  const player=rows.find(row=>row.player.id==='r').player;
  const before=JSON.stringify(input.ranked);
  const round=evaluated(input);
  const result=collectionTrainingResult(round,player,'s','gold');
  assert.equal(result.gain,4);
  assert.equal(result.score,round.baseline.score+4);
  assert.equal(result.entries[2].id,'r');
  assert.equal(result.changes.length,0);
  assert.equal(input.locks.slots.get(2).id,'r');
  assert.equal(input.teamPick.score,10);
  assert.equal(JSON.stringify(input.ranked),before);
});
test('both totals use only shared rounds and include measured zero',()=>{
  const round=evaluated(plan(true,true));
  const unknown=evaluated(plan(false));
  const player=rows.find(row=>row.player.id==='r').player;
  const training=collectionTrainingResult(round,player,'s','gold');
  const missingTraining=collectionTrainingResult(unknown,player,'s','gold');
  assert.equal(missingTraining.gain,null);
  assert.match(missingTraining.reason,/spelbesked saknas/);
  const totals=collectionComparisonTotals([
    {date:'one',purchase:round.candidates.get('buy'),training},
    {date:'two',purchase:unknown.candidates.get('buy'),training},
    {date:'three',purchase:{gain:0},training:{gain:0}},
    {date:'four',purchase:round.candidates.get('buy'),training:missingTraining},
  ]);
  assert.deepEqual([...totals.dates],['one','three']);
  assert.equal(totals.purchase,20);
  assert.equal(totals.training,4);
});
test('an inapplicable lock or a missing team forecast blocks both comparisons',()=>{
  const input=plan(true);
  input.collectionLocks=new Map([[2,{id:'buy',name:'buy'}]]);
  const locked=evaluated(input);
  assert.match(locked.reason,/Låset för buy/);
  assert.equal(locked.candidates.get('buy').gain,null);
  const player=rows.find(row=>row.player.id==='r').player;
  assert.equal(collectionTrainingResult(locked,player,'s','gold').gain,null);
  const noTeam=evaluated({...plan(true),teamPick:undefined});
  assert.equal(noTeam.candidates.get('buy').gain,null);
  assert.match(noTeam.reason,/Lagkortets prognos saknas/);
});
test('a purchase may fill an empty place without changing ownership',()=>{
  const input=plan(true,true);
  const limited=new Set([...owned].filter(id=>id!=='flex'));
  const round=collectionUpgradesForRound(input,limited);
  const result=round.candidates.get('buy');
  assert.equal(round.baseline.incomplete,true);
  assert.equal(result.incomplete,false);
  assert.equal(result.gain,30);
  assert.equal(result.changes[0].before,'Tom plats');
  assert.equal(limited.has('buy'),false);
});

test('a started game in the schedule is not a confirmed day off',()=>{
  const ready=evaluated(plan(true));
  const started=evaluated({...plan(false,false,false),scheduledGames:[{home:'SEA',away:'MIN'}]});
  const [option]=collectionPurchaseOptions(new Map([['one',ready],['two',started]]));
  assert.equal(option.rounds[1].result.gain,null);
  assert.match(option.rounds[1].result.reason,/prognosunderlag saknas/);
});
