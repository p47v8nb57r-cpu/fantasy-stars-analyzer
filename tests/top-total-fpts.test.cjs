const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const offset = source.indexOf(start);
  return source.slice(offset, source.indexOf(end, offset + start.length));
}
const controls = {topTeamSort: {value:'total'}, topCount:{}, topResults:{}};
const teamCards = [
  {code:'A',name:'Alpha',games:20,season:{win:1,ppg:0,shg:0,against:2,shutout:0,saves:23},last5:[]},
  {code:'B',name:'Beta',games:40,season:{win:.5,ppg:1,shg:0,against:3,shutout:0,saves:22},last5:[]},
];
const api = vm.runInNewContext([
  section('const levelWeights=', '\n'), section('const calc=', '\n'),
  section('function rankingMetric(', '\nfunction populatePlayerTeamFilters('),
  section('const teamCardWeights=', '\nfunction renderTeamComparison('),
  '({rankingMetric,comparePlayers,levelWeights,renderTopTeams})'
].join('\n'), {$:id=>controls[id],teamCards,fmt:String,esc:String,teamLogo:()=>'',scoutChoiceButton:()=>'',renderTeamComparison:()=>{}});
test('total differs from per-game ranking and respects training level',()=>{
  const a={name:'Alpha',games:10,goals:10,assists:0,shots:30,hits:0,blocks:0};
  const b={name:'Beta',games:40,goals:20,assists:0,shots:0,hits:0,blocks:0};
  const {gold,base}=api.levelWeights;
  assert.equal(api.rankingMetric(a,'total',gold),220);
  assert.equal(api.rankingMetric(a,'total',base),100);
  assert.equal(api.rankingMetric(b,'total',gold),200);
  b.shots=10;
  assert.ok(api.comparePlayers(a,b,'level',gold)<0);
  assert.ok(api.comparePlayers(a,b,'total',gold)>0);
  assert.equal(api.rankingMetric({...a,games:0},'total',gold),null);
});
test('team totals use the existing FPTS formula and rank by total',()=>{
  api.renderTopTeams();
  assert.ok(controls.topResults.innerHTML.indexOf('Beta')<controls.topResults.innerHTML.indexOf('Alpha'));
  assert.match(controls.topResults.innerHTML,/540<small>FPTS totalt/);
  controls.topTeamSort.value='season';api.renderTopTeams();
  assert.ok(controls.topResults.innerHTML.indexOf('Alpha')<controls.topResults.innerHTML.indexOf('Beta'));
});
