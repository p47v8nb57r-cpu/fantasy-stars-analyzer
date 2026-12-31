const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const offset = source.indexOf(start);
  return source.slice(offset, source.indexOf(end, offset + start.length));
}
const {lineupCategoryForecast,lineupCategoryAnalysis,renderLineupCategoryAnalysis,levelWeights} = vm.runInNewContext([
  section('const levelWeights=', '\nconst trainingLevelControls='),
  section('const lineupForecastNumber=', '\nfunction lineupForecastExplanation('),
  section('const lineupAnalysisCategories=', '\nfunction renderLineupAvailableCards('),
  '({lineupCategoryForecast,lineupCategoryAnalysis,renderLineupCategoryAnalysis,levelWeights})'
].join('\n'), {esc:String,fmt:String});
function fixture(){
  return {player:{games:10,goals:10,assists:10,shots:20,hits:30,blocks:10},categoryTraining:{s:'silver'},formWeight:.6,
    formSample:[{goals:2,assists:1,shots:4,hits:3,blocks:1}],factor:.9,physicalBonus:1.6,
    score:(16+7+9.6)*.9+16+1.6};
}
test('category sum matches ordinary forecast and respects individual training',()=>{
  const row=fixture();const parts=lineupCategoryForecast(row,levelWeights.gold);
  assert.ok(parts);assert.equal(parts[2].season,6);
  assert.ok(Math.abs(parts[2].forecast-8.64)<1e-8);
  assert.ok(Math.abs(parts[3].forecast-13.2)<1e-8);
  assert.ok(Math.abs(parts.reduce((s,p)=>s+p.forecast,0)-row.score)<1e-8);
  const analysis=lineupCategoryAnalysis(Array(6).fill(row),levelWeights.gold);
  assert.equal(analysis.count,6);assert.ok(Math.abs(analysis.total-6*row.score)<1e-8);
});
test('partial and missing projections are explicit, not zero-filled',()=>{
  const row=fixture();assert.equal(lineupCategoryForecast({...row,score:99},levelWeights.gold),null);
  assert.match(renderLineupCategoryAnalysis([row,null],levelWeights.gold),/1 av 6 utespelare/);
  assert.match(renderLineupCategoryAnalysis([row,null],levelWeights.gold),/Delprognos/);
  assert.match(renderLineupCategoryAnalysis([null],levelWeights.gold),/saknar prognosunderlag/);
});
