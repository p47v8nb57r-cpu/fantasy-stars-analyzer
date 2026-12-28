const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)+start.length));
const api=new Function([
  section('const lineupSlots=','\n'),section('const fitsSlot=','\nfunction getLineupLocks('),
  section('function pickLineup(','\nconst lineupStrategies='),section('const lineupStrategies=','\nfunction renderLineupStrategies('),
  section('function lineupSlotChanges(','\nfunction lateLineupReplacement('),
  'return {lineupStrategyPlans,lineupStrategyTotals,lineupStrategyProposal};'
].join('\n'))();
const row=(id,pos,score,low,high)=>({player:{id,name:id},pos,score,forecastRange:low===null?null:{low,high}});
function fixture(){
  const rows=[row('D1','D',30,20,40),row('D2','D',29,28,30),row('D3','D',27,26,34),row('D4','D',26,5,50),
    row('R1','RW',32,12,52),row('R2','RW',30,29,33),row('C1','C',32,31,34),row('C2','C',28,25,40),
    row('L1','LW',30,27,35),row('L2','LW',29,14,55)];
  const entries=['D1','D2','R1','C1','L1','L2'].map(id=>({id,name:id}));
  return {draftKey:'20262027:2026-12-28',entries,rankedById:new Map(rows.map(r=>[r.player.id,r])),
    teamEntry:{code:'COL'},rankedTeams:[{team:{code:'COL',name:'Colorado'},score:20}],locks:{slots:new Map(),team:null},excludedLocks:new Map()};
}

test('all three strategies maximize their own objective with six unique players and same team',()=>{
  const lineup=fixture(),before=JSON.stringify(lineup.entries);
  const [safe,balanced,offensive]=api.lineupStrategyPlans(lineup);
  for(const plan of [safe,balanced,offensive]){assert.equal(plan.entries.length,6);assert.equal(new Set(plan.entries.map(e=>e.id)).size,6);assert.equal(plan.teamScore,20);assert.equal(plan.teamCode,'COL');}
  assert.ok(safe.totals.low>=balanced.totals.low&&safe.totals.low>=offensive.totals.low);
  assert.ok(balanced.totals.normal>=safe.totals.normal&&balanced.totals.normal>=offensive.totals.normal);
  assert.ok(offensive.totals.high>=safe.totals.high&&offensive.totals.high>=balanced.totals.high);
  assert.notDeepEqual(safe.entries,offensive.entries);
  assert.equal(JSON.stringify(lineup.entries),before);
});
test('locked selections and Flex remain unique and unchanged across all three plans',()=>{
  const lineup=fixture();lineup.locks.slots.set(0,lineup.entries[0]);lineup.locks.slots.set(5,lineup.entries[5]);lineup.locks.team=lineup.teamEntry;
  for(const plan of api.lineupStrategyPlans(lineup)){
    assert.equal(plan.entries[0].id,'D1');assert.equal(plan.entries[5].id,'L2');assert.equal(new Set(plan.entries.map(e=>e.id)).size,6);assert.equal(plan.teamCode,'COL');
  }
  const proposal=api.lineupStrategyProposal(lineup,'safe');assert.equal(proposal.strategyId,'safe');assert.equal(proposal.next[5].id,'L2');assert.ok(Number.isFinite(proposal.after));
});
test('missing interval, unavailable lock, team or incomplete positions never become a fabricated total',()=>{
  const lineup=fixture();lineup.rankedById.get('C1').forecastRange=null;lineup.locks.slots.set(3,lineup.entries[3]);
  const [safe,balanced,offensive]=api.lineupStrategyPlans(lineup);assert.equal(safe.score,null);assert.ok(Number.isFinite(balanced.score));assert.equal(balanced.totals.low,null);assert.equal(offensive.score,null);
  assert.equal(api.lineupStrategyProposal(lineup,'safe'),null);
  lineup.rankedById.delete('C1');assert.ok(api.lineupStrategyPlans(lineup).every(p=>p.score===null));
  lineup.excludedLocks.set(3,lineup.entries[3]);assert.equal(api.lineupStrategyPlans(lineup).length,0);
  lineup.excludedLocks.clear();lineup.teamEntry=null;assert.equal(api.lineupStrategyPlans(lineup).length,0);
});
