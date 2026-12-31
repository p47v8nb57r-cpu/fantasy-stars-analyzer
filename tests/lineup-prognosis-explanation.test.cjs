const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const offset = source.indexOf(start);
  return source.slice(offset, source.indexOf(end, offset + start.length));
}
const {lineupForecastExplanation,lineupForecastComponents} = vm.runInNewContext([
  section('const trainingLabels=', '\nconst trainingLevelControls='),
  section('function lineupForecastComponents(', '\nfunction lineupComparisonExplanation('),
  '({lineupForecastExplanation,lineupForecastComponents})'
].join('\n'), {esc:String});
function fixture(){
  return {player:{games:40},opponent:'TOR',categoryTraining:{s:'silver'},form:35,formWeight:.6,factor:.95,
    explanation:{season:25,formAdjustment:6,opponentAdjustment:-1,physicalBonus:1.5,modelId:'lineup-skater',modelVersion:'4.7.0',opponentKnown:true,formGames:5},score:31.5};
}
test('explanation shows actual additive components, form weight, opponent scope and individual training',()=>{
  const row=fixture();
  assert.equal(lineupForecastComponents(row.explanation).reduce((sum,c)=>sum+c[1],0),row.score);
  const html=lineupForecastExplanation(row,'gold');
  assert.match(html,/\+6,5 FPTS mot säsong/);
  assert.match(html,/60 % form, 40 % säsong/);
  assert.match(html,/Skott: Silver/);
  assert.match(html,/−1 FPTS/);
  assert.match(html,/TOR · −5 % på mål, assist och skott/);
  assert.match(html,/15 FPTS från tacklingar och täckta skott/);
  assert.match(html,/31,5 FPTS/);
});
test('missing form and opponent data are explicit and a comeback uses the actual smaller sample',()=>{
  const row=fixture();row.form=null;row.formWeight=0;row.explanation.formGames=0;row.explanation.formAdjustment=0;
  row.explanation.opponentKnown=false;row.explanation.opponentAdjustment=0;row.score=26.5;
  const html=lineupForecastExplanation(row,'gold');
  assert.match(html,/Saknar användbart formunderlag/);
  assert.match(html,/Motståndsdata saknas/);
  assert.match(html,/>0 FPTS</);
  row.form=35;row.formWeight=.24;row.explanation.formGames=2;row.comeback={};
  assert.match(lineupForecastExplanation(row,'gold'),/2 av 5 matcher · 24 % form, 76 % säsong · Efter comeback/);
  assert.match(lineupForecastExplanation({score:NaN},'gold'),/Prognosunderlag saknas/);
});
