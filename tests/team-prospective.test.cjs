const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const source=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)+start.length));
const api=new Function([
 section('const teamCardWeights=','\nfunction teamForm('),section('function teamMatchupScore(','\nfunction teamLineupCandidates('),
 section('const finiteStats=','\n'),section('const teamTrialModels=','\nfunction buildLineupTrial('),
 'return {buildTeamTrial,scoreTeamTrial,teamTrialFields,teamMatchupScore,teamCardScore};'
].join('\n'))();
const date='2026-12-29',start='2026-12-30T00:00:00Z';
function fixture(){
 const archive={updated:'2026-12-29T18:00:00Z',games:{}};
 const cards=['COL','SJS'].map(code=>({code,name:code,games:0,last5:[],season:{}}));
 for(let i=1;i<=5;i++){
  const gameId=String(i),day=`2026-12-${20+i}`,home=i%2?'COL':'SJS';
  const teams={COL:[1,1,0,2,0,28+i],SJS:[0,0,0,3,0,25+i]},shotsFor={COL:28+i,SJS:30+i};
  archive.games[gameId]={date:day,homeTeam:home,teams,shotsFor};
  for(const card of cards){
   const other=card.code==='COL'?'SJS':'COL',against=teams[other];
   const values=[...teams[card.code],shotsFor[card.code],against[3],against[1],against[2],against[4]];
   card.last5.push({game:Number(gameId),date:day,...Object.fromEntries(api.teamTrialFields.map((f,j)=>[f,values[j]]))});card.games++;
  }
 }
 for(const c of cards)c.season=Object.fromEntries(api.teamTrialFields.map(k=>[k,c.last5.reduce((s,r)=>s+r[k],0)/c.games]));
 return {archive,cards,games:[{id:'100',home:'COL',away:'SJS',start}],source:{capturedAt:Date.parse(start)-1800000,startsAt:Date.parse(start),statsUpdated:archive.updated,archiveUpdated:archive.updated,scheduleCheckedAt:archive.updated,appVersion:'5.0.1'}};
}
test('all team candidates use the unchanged base, archived venue splits and Poisson zero probability',()=>{
 const {archive,cards,games,source}=fixture();const r=api.buildTeamTrial(games,cards,archive,date,null,source);
 assert.equal(r.candidates.length,2);assert.equal(r.profiles[0].venue.home.games,3);
 for(const row of r.candidates){
  const a=cards.find(c=>c.code===row.code),b=cards.find(c=>c.code===row.opponent);
  assert.deepEqual(row.projections.current,api.teamMatchupScore(a,b).projection);
  assert.equal(row.projections.poissonSO.shutout,Math.exp(-row.projections.current.against));
  assert.ok(Number.isFinite(row.scores.homeAway));
 }
 const locked=api.buildTeamTrial(games,cards,archive,date,'SJS',source);assert.deepEqual(locked.selections,{current:'SJS',homeAway:'SJS',poissonSO:'SJS'});
 const pending=api.scoreTeamTrial(locked,{});assert.equal(pending.comparable,false);assert.equal(pending.models.current.actualFpts,null);
 const result=api.scoreTeamTrial(locked,{'100':{date,teams:{COL:[1,0,0,1,0,20],SJS:[0,0,0,1,0,4]}}});
 assert.equal(result.comparable,true);assert.equal(result.models.current.actualFpts,0);
});
test('incomplete venue evidence is null, same-day history cannot enter, and missing schedule candidates prevent capture',()=>{
 const {archive,cards,games,source}=fixture();delete archive.games['1'].homeTeam;
 const trial=api.buildTeamTrial(games,cards,archive,date,null,source);
 assert.equal(trial.selections.homeAway,null);assert.ok(trial.selections.current);assert.ok(trial.selections.poissonSO);
 assert.equal(api.buildTeamTrial(games,cards.slice(0,1),archive,date,null,source),null);
 cards[0].last5.at(-1).date=date;assert.equal(api.buildTeamTrial(games,cards,archive,date,null,source),null);
});
