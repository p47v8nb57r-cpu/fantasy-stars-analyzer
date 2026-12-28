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
  'return {levelWeights,weightsWithTraining,lineupIntervalCalibration,lineupRiskSample,lineupForecastRange,lineupForecastLabel};'
].join('\n'))();
const sample = Array.from({length:5},()=>({goals:0,assists:0,shots:2,hits:3,blocks:1}));
const range = (weights, score=25, games=sample) => app.lineupForecastRange(games,weights,1,score);
const expected = ([low,high,variance,reference],score,n,sampleVariance=0) => {
  const scale=Math.sqrt(((n-1)*sampleVariance/variance+16*Math.max(.25,score/reference))/(n-1+16));
  return {low:Math.max(0,score+low*scale),high:Math.max(0,score+high*scale),games:n};
};

test('gold and uniform training use the frozen historical individual calibration',()=>{
  assert.deepEqual(app.lineupIntervalCalibration[1023],[-8.73,5.91,107.2567,18.9884]);
  for(const [level,index] of Object.entries({base:0,bronze:341,silver:682,gold:1023}))
    assert.deepEqual(range(app.levelWeights[level]),expected(app.lineupIntervalCalibration[index],25,5));
});
test('all 1024 individual training profiles select their own calibrated offsets and variance',()=>{
  const keys=['g','a','s','h','b'], levels=['base','bronze','silver','gold'];
  assert.equal(app.lineupIntervalCalibration.length,1024);
  for(let i=0;i<1024;i++){
    const training=Object.fromEntries(keys.map((key,j)=>[key,levels[(i>>(2*(4-j)))&3]]));
    const weights=app.weightsWithTraining(app.levelWeights.base,training);
    const [low,high,variance,reference]=app.lineupIntervalCalibration[i];
    assert.ok(low<0&&high>0&&variance>0&&reference>0);
    assert.deepEqual(range(weights),expected(app.lineupIntervalCalibration[i],25,5));
  }
});
test('partially trained cards honor the shared fallback and remain nonnegative',()=>{
  const weights=app.weightsWithTraining(app.levelWeights.base,{s:'gold',b:'silver'});
  assert.deepEqual(range(weights),expected(app.lineupIntervalCalibration[50],25,5));
  assert.equal(range(weights,1).low,0);
  assert.ok(range(weights,1).high>1);
});
test('volatility widens the interval for identical normal point forecasts',()=>{
  const weights=app.levelWeights.gold;
  const stable=Array.from({length:10},()=>({goals:0,assists:0,shots:4,hits:1,blocks:0}));
  const volatile=stable.map((game,i)=>({...game,shots:i%2?8:0}));
  const a=range(weights,25,stable),b=range(weights,25,volatile);
  assert.ok(b.low<a.low&&b.high>a.high);
  assert.equal(a.games,10);assert.equal(b.games,10);
  const variance=10*16**2/9;
  assert.deepEqual(b,expected(app.lineupIntervalCalibration[1023],25,10,variance));
});
test('risk sample uses ten played games, respects comeback and falls back when data is stale',()=>{
  const games=Array.from({length:10},(_,i)=>({gameId:100+i,date:`2026-12-${String(i+1).padStart(2,'0')}`,...sample[0]}));
  const form=games.slice(-5);
  assert.equal(app.lineupRiskSample({formGames:games},form,null).length,10);
  assert.equal(app.lineupRiskSample({formGames:games},form,{returned:'2026-12-07'}).length,4);
  assert.deepEqual(app.lineupRiskSample({formGames:games.slice(0,9)},form,null),form);
  const missing=games.map((g,i)=>i===1?{...g,hits:null}:g);
  assert.equal(app.lineupRiskSample({formGames:missing},form,null).length,9);
  const gap=games.map((g,i)=>i<5?{...g,date:`2026-11-${String(i+1).padStart(2,'0')}`}:g);
  assert.deepEqual(app.lineupRiskSample({formGames:gap},form,null),form);
  assert.equal(app.lineupRiskSample({formGames:games},form.slice(-2),null).length,2);
});
test('missing form and invalid forecast retain the unavailable state; tied form yields distinct range',()=>{
  const weights=app.levelWeights.gold;
  assert.equal(app.lineupForecastRange(sample.slice(0,2),weights,1,25),null);
  assert.equal(app.lineupForecastRange([...sample.slice(0,2),{}],weights,1,25),null);
  assert.equal(app.lineupForecastRange(sample,weights,1,NaN),null);
  assert.equal(app.lineupForecastRange(sample,{...weights,s:0},1,25),null);
  const forecastRange=range(weights);
  assert.ok(forecastRange.low<25&&forecastRange.high>25);
  assert.match(app.lineupForecastLabel({score:25,forecastRange}),/Normal 25\.0.*Individuellt intervall vid spel.*5 riskmatcher/);
  assert.match(app.lineupForecastLabel({score:25,forecastRange:null}),/minst 3/);
});
