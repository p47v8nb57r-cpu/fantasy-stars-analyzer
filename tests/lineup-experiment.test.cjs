const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const source=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)+start.length));
const fields=['goals','assists','shots','hits','blocks'];
const api=new Function([
  section('const levelWeights=','\nconst trainingLevelControls='),
  section('const gameFpts=','\n'),section('const teamCardWeights=','\nfunction teamForm('),section('const lineupIntervalCalibration=','\nfunction lineupForecastLabel('),
  section('const finiteStats=','\n'),section('function completeOutcomeGame(','\nfunction outcomeFreshness('),
  section('const lineupExperimentVersion=','\nfunction buildLineupTrial('),
  'return {lineupExperimentHistory,lineupExperimentFormWeight,lineupExperimentCandidate,lineupExperimentScore,levelWeights};'
].join('\n'))();
const games=Array.from({length:6},(_,i)=>({gameId:String(i+1),date:`2026-11-${String(i+1).padStart(2,'0')}`,
  goals:i%2,assists:1,shots:i+1,hits:2,blocks:1}));
function fixture(){
  const player={id:'1',games:games.length,last5:games.slice(-5),formGames:games,...Object.fromEntries(fields.map(f=>[f,games.reduce((sum,g)=>sum+g[f],0)]))};
  const w={g:10,a:7,s:3,h:4,b:4};
  const score=g=>fields.reduce((sum,f,i)=>sum+g[f]*Object.values(w)[i],0);
  const avg=rows=>rows.reduce((sum,g)=>sum+score(g),0)/rows.length;
  const row={player,categoryTraining:{s:'silver'},formGames:5,formWeight:.6,season:avg(games),form:avg(games.slice(-5)),physicalSeason:12,physicalForm:12,factor:1.04,forecastRange:{low:20,high:40,games:6},comeback:null};
  row.score=api.lineupExperimentScore(row,row.formWeight);
  const history=games.map(g=>({date:g.date,gameId:g.gameId,stats:fields.map(f=>g[f])}));
  return {row,w,history};
}
test('adaptive candidate reconstructs exact season totals and recent rows, applies individual category training and stores compact risk samples',()=>{
  const {row,w,history}=fixture();
  const c=api.lineupExperimentCandidate(row,'gold',history);
  assert.deepEqual(c.weights,w);assert.equal(c.adaptive.reason,null);assert.equal(c.adaptive.priorGames,6);
  assert.ok(c.adaptive.weight>0&&c.adaptive.weight<=.6);
  const df=4,ratio=(df*c.adaptive.formVariance/c.adaptive.seasonVariance+5)/(df+5);
  assert.equal(c.adaptive.weight,Math.min(.6,.6*5/(5+5*ratio)));
  assert.equal(c.scores.current,row.score);assert.equal(c.scores.halfOpponent,api.lineupExperimentScore(row,.6,1.02));
  assert.equal(c.scores.adaptive5,api.lineupExperimentScore(row,c.adaptive.weight));
  assert.equal(c.sampleRows.length,6);assert.equal(c.recent.length,6);assert.equal(c.form.length,5);assert.equal(c.riskSample.length,6);
  assert.equal(c.sampleRows[c.form[0]][0],'2');assert.deepEqual(c.range,row.forecastRange);
});
test('missing or revised archive data use the declared 15 percent fallback, with no manufactured variance',()=>{
  const {row,w,history}=fixture();
  const missing=api.lineupExperimentCandidate(row,'gold',null);assert.equal(missing.adaptive.reason,'missingHistory');assert.equal(missing.adaptive.seasonVariance,null);assert.equal(missing.scores.adaptive5,missing.scores.form15);
  const revised=history.map(g=>({...g,stats:g.stats.slice()}));revised[0].stats[0]++;
  const mismatch=api.lineupExperimentCandidate(row,'gold',revised);assert.equal(mismatch.adaptive.reason,'historyMismatch');assert.equal(mismatch.scores.adaptive5,mismatch.scores.form15);
  row.formGames=2;row.player.last5=row.player.last5.slice(-2);
  assert.equal(api.lineupExperimentFormWeight(row,row.player.last5,history,w).weight,.15*2/5);
});
test('historical archive excludes matchday, source-day and incomplete matches, even if they appear in newer archive',()=>{
  const archive={games:Object.fromEntries(games.map(g=>[g.gameId,{date:g.date,teams:{A:[1,0,0,0,1,20],B:[0,0,0,2,0,20]},skaters:{'1':fields.map(f=>g[f])}}]))};
  archive.games['later']={...archive.games['6'],date:'2026-11-08'};
  archive.games['2'].skaters['1'][0]=null;
  const history=api.lineupExperimentHistory(archive,'2026-11-08','2026-11-06T16:00:00Z',new Set(['1']));
  assert.deepEqual(history.get('1').map(r=>r.gameId),['1','3','4','5']);
});
