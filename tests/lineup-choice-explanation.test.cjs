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

const {lineupChoiceExplanation, lineupFlexOptions} = vm.runInNewContext([
  section('const lineupSlots=', '\n'),
  section('const fitsSlot=', '\nfunction getLineupLocks('),
  section('function lineupFlexOptions(', '\nfunction renderLineupFlexAdvice('),
  section('function forecastDifference(', '\nfunction renderLineupHistory('),
  '({lineupChoiceExplanation,lineupFlexOptions})',
].join('\n'), {esc: String, fmt: value => value.toFixed(2)});

test('the saved RW comparison explains the forecast difference including a negative component', () => {
  const caulfield = {player:{name:'Judd Caulfield'},score:27.9763,
    explanation:{season:25.1212,formAdjustment:0.3118,opponentAdjustment:0.921,physicalBonus:1.6223}};
  const konecny = {player:{name:'Travis Konecny'},score:27.1594,
    explanation:{season:27.36,formAdjustment:-1.044,opponentAdjustment:-0.3526,physicalBonus:1.196}};
  const result = lineupChoiceExplanation(caulfield, konecny);
  assert.match(result, /Travis Konecny.*\+0.82 FPTS/);
  assert.match(result, /Säsongssnitt · -2.24 FPTS/);
  assert.match(result, /Form · \+1.36 FPTS/);
  assert.equal(lineupChoiceExplanation(caulfield, {player:konecny.player}), '');
});

test('Flex comparison accounts for the displaced winger and respects locked positions', () => {
  const rows = [
    ['d1','D',12], ['d2','D',11], ['rw','RW',20], ['c','C',15],
    ['Will Cuylle','LW',38], ['Kiefer Sherwood','LW',34.79], ['Cutter Gauthier','LW',34.36],
  ];
  const ranked = new Map(rows.map(([id,pos,score])=>[id,{player:{id,name:id},pos,score}]));
  const entries = rows.slice(0,6).map(([id])=>({id,name:id}));
  const comparison = lineupFlexOptions(entries,ranked,new Map([[4,entries[4]]]));
  const result = lineupChoiceExplanation(ranked.get('Kiefer Sherwood'), comparison.comparison.row,
    {entries,option:comparison.comparison,baseline:comparison.baseline});
  assert.match(result, /Cutter Gauthier.*\+0.43 FPTS/);
  assert.match(result, /Flex · Kiefer Sherwood → Cutter Gauthier/);
  assert.doesNotMatch(result, /LW ·/);
  assert.equal(lineupFlexOptions(entries,ranked,new Map([[5,entries[5]]])),null);
  const moved = lineupFlexOptions(entries,ranked,new Map());
  assert.equal(moved.comparison.slots[5].id,'Will Cuylle');
  assert.equal(moved.comparison.slots[4].id,'Kiefer Sherwood');
  const movedText = lineupChoiceExplanation(ranked.get('Kiefer Sherwood'), moved.comparison.row,
    {entries,option:moved.comparison,baseline:moved.baseline});
  assert.match(movedText, /LW · Will Cuylle → Kiefer Sherwood/);
});
