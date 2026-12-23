const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)+start.length));
const app = new Function([
  section('const levelWeights=', '\nconst trainingLevelControls='),
  section('const gameFpts=', '\n'),
  section('const lineupIntervalCalibration=', '\nconst skaterForecastModel='),
  'const fmt = value => value.toFixed(1);',
  'return {levelWeights,weightsWithTraining,lineupIntervalCalibration,lineupForecastRange,lineupForecastLabel};'
].join('\n'))();
const sample = Array.from({length:5},()=>({goals:0,assists:0,shots:2,hits:3,blocks:1}));
const range = (weights, score=25) => app.lineupForecastRange(sample,weights,1,score);

test('gold and uniform training use the frozen historical residual offsets',()=>{
  const bounds = {base:[-3.28,2.06],bronze:[-5.02,3.2],silver:[-6.77,4.37],gold:[-8.57,5.61]};
  for(const [level,[low,high]] of Object.entries(bounds)){
    const result = range(app.levelWeights[level]);
    assert.equal(result.low,25+low);
    assert.equal(result.high,25+high);
  }
});
test('all 1024 individual training profiles select their own calibrated offsets',()=>{
  const keys=['g','a','s','h','b'], levels=['base','bronze','silver','gold'];
  assert.equal(app.lineupIntervalCalibration.length,1024);
  for(let i=0;i<1024;i++){
    const training=Object.fromEntries(keys.map((key,j)=>[key,levels[(i>>(2*(4-j)))&3]]));
    const weights=app.weightsWithTraining(app.levelWeights.base,training);
    const [low,high]=app.lineupIntervalCalibration[i];
    assert.ok(low<0&&high>0);
    assert.deepEqual(range(weights),{low:25+low,high:25+high});
  }
});
test('partially trained cards honor the shared fallback and remain nonnegative',()=>{
  const weights=app.weightsWithTraining(app.levelWeights.base,{s:'gold',b:'silver'});
  const [low,high]=app.lineupIntervalCalibration[50];
  assert.deepEqual(range(weights),{low:25+low,high:25+high});
  assert.equal(range(weights,1).low,0);
  assert.ok(range(weights,1).high>1);
});
test('missing form and invalid forecast retain the unavailable state; tied form yields distinct range',()=>{
  const weights=app.levelWeights.gold;
  assert.equal(app.lineupForecastRange(sample.slice(0,2),weights,1,25),null);
  assert.equal(app.lineupForecastRange([...sample.slice(0,2),{}],weights,1,25),null);
  assert.equal(app.lineupForecastRange(sample,weights,1,NaN),null);
  assert.equal(app.lineupForecastRange(sample,{...weights,s:0},1,25),null);
  const forecastRange=range(weights);
  assert.ok(forecastRange.low<25&&forecastRange.high>25);
  assert.match(app.lineupForecastLabel({score:25,forecastRange}),/Normal 25\.0.*Historiskt intervall vid spel/);
  assert.match(app.lineupForecastLabel({score:25,forecastRange:null}),/minst 3/);
});
