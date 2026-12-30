const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const offset = source.indexOf(start);
  return source.slice(offset, source.indexOf(end, offset + start.length));
}
const { teamCardScore, teamChoiceComparison, renderTeamChoiceExplanation } = vm.runInNewContext([
  section('const teamCardWeights=', '\nfunction teamForm('),
  section('const teamForecastCategories=', '\nfunction renderTeamComparison('),
  section('function teamChoiceComparison(', '\nfunction renderLineupTeam('),
  '({teamCardScore,teamChoiceComparison,renderTeamChoiceExplanation})'
].join('\n'), {esc:String});
function row(code, overwrites={}) {
  const projection={win:.5,ppg:1,shg:0,against:2,shutout:.1,saves:24,...overwrites};
  return {team:{code,name:code},projection,score:teamCardScore(projection)};
}
test('recommended choice explains the exact signed score difference with six components',()=>{
  const a=row('COL',{saves:27,against:3}), b=row('SJS',{saves:20});
  const comparison=teamChoiceComparison(a,[a,b]);
  assert.equal(comparison.alternative.team.code,'SJS');
  assert.equal(comparison.components.length,6);
  assert.equal(comparison.difference,3);
  assert.equal(comparison.components.reduce((s,p)=>s+p.difference,0),3);
  assert.equal(comparison.components.find(p=>p.label==='Insläppta mål').difference,-4);
  assert.match(renderTeamChoiceExplanation(a,[b],false),/Ditt val har högre prognos/);
});
test('manual or locked lower-ranked choice, equal scores and missing alternatives are explicit',()=>{
  const a=row('COL'),b=row('SJS',{saves:27}),c=row('DET');
  assert.match(renderTeamChoiceExplanation(a,[b],true),/SJS har högre prognos\. Lagkortet är låst/);
  assert.match(renderTeamChoiceExplanation(a,[b],true),/−3 FPTS/);
  assert.match(renderTeamChoiceExplanation(a,[c],false),/Samma prognos/);
  assert.match(renderTeamChoiceExplanation(a,[a,{team:{code:'NYR'},score:NaN}],false),/Saknar jämförbart alternativ/);
  assert.equal(renderTeamChoiceExplanation(undefined,[b],false),'');
});
