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
const { lineupRecalculation } = vm.runInNewContext([
  section('const lineupSlots=', '\n'),
  section('const fitsSlot=', '\nfunction getLineupLocks('),
  section('function pickLineup(', '\nfunction lineupFlexOptions('),
  section('function alternativeLineup(', '\nlet pendingLineupRecalculation='),
  '({lineupRecalculation})',
].join('\n'));

const entry = id => ({ id, name:id });
function fixture(ids) {
  const rows = [
    ['d1','D',25],['d2','D',21],['d3','D',11],['r1','RW',27],['r2','RW',8],
    ['c1','C',30],['c2','C',15],['l1','LW',24],['l2','LW',19],
  ].map(([id,pos,score])=>({player:entry(id),pos,score})).sort((a,b)=>b.score-a.score);
  return { draftKey:'20262027:2026-12-01', entries:ids.map(entry),
    rankedById:new Map(rows.map(row=>[row.player.id,row])),
    teamEntry:{code:'COL'},rankedTeams:[{team:{code:'COL'},score:20}],
    locks:{slots:new Map([[3,entry('c1')]]),team:null} };
}

test('recalculates all open slots jointly, including Flex, without changing the source draft', () => {
  const ids=['d1','d3','r2','c1','l1','c2'];
  const lineup=fixture(ids);
  const result=lineupRecalculation(lineup);
  assert.deepEqual(Array.from(result.next,row=>row.id),['d1','d2','r1','c1','l1','l2']);
  assert.equal(result.before,133);
  assert.equal(result.after,166);
  assert.equal(result.alternative,false);
  assert.deepEqual(lineup.entries.map(row=>row.id),ids);
});

test('labels a move from Flex and leaves unknown totals empty', () => {
  const lineup=fixture(['d1','d3','r2','c1','l1','d2']);
  lineup.rankedById.delete('r2');
  const result=lineupRecalculation(lineup);
  const move=result.changes.find(row=>row.after==='d2');
  assert.equal(move.from,'Flex');
  assert.equal(result.before,null);
  assert.equal(result.after,166);
});

test('labels an alternate result when the current lineup already matches the best proposal', () => {
  const result=lineupRecalculation(fixture(['d1','d2','r1','c1','l1','l2']));
  assert.equal(result.alternative,true);
  assert.equal(result.next[3].id,'c1');
  assert.ok(result.after<=result.before);
});
