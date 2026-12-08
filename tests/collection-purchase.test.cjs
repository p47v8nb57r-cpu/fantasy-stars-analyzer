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
const { collectionUpgradesForRound, collectionPurchaseOptions } = vm.runInNewContext([
  section('const lineupSlots=', '\n'),
  section('const fitsSlot=', '\nfunction getLineupLocks('),
  section('function pickLineup(', '\nfunction lineupFlexOptions('),
  section('function lineupPoolIncludes(', '\nfunction syncLineupPool('),
  section('function collectionUpgradesForRound(', '\nlet collectionPurchaseChoices='),
  '({collectionUpgradesForRound,collectionPurchaseOptions})',
].join('\n'), { playerAvailabilityForMatch:(player,report)=>report?.[player.id] });
const rows=[
  ['b1','D',20],['b2','D',19],['r','RW',15],['c','C',18],['l','LW',17],['flex','C',10],['buy','RW',30],
].map(([id,pos,score])=>({player:{id,name:id,team:'SEA'},pos,score,gameId:1})).sort((a,b)=>b.score-a.score);
const owned=new Set(rows.filter(row=>row.player.id!=='buy').map(row=>row.player.id));
function plan(projected, lock=false, includeCandidate=true){
  const ranked=includeCandidate?rows:rows.filter(row=>row.player.id!=='buy');
  return {ranked,players:new Map(ranked.map(row=>[row.player.id,row])),
    matchups:new Map(includeCandidate?[['SEA',{gameId:1}]]:[]),
    reports:new Map([[1,projected?{buy:{projected:true}}:{}]]),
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
  assert.equal(option.verified,1);
  assert.match(option.rounds[1].reason,/Ingen kommande match/);
  assert.equal(collectionUpgradesForRound(first,new Set([...owned,'buy'])).candidates.size,0);
});
