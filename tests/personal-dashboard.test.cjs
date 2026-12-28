const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const source=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)+start.length));
const api=new Function([
 section('const levelWeights=','\nconst trainingLevelControls='),section('const gameFpts=','\n'),section('const teamCardWeights=','\nfunction teamForm('),
 section('const lineupSlots=','\n'),section('const fitsSlot=','\nfunction getLineupLocks('),section('function pickLineup(','\nconst lineupStrategies='),
 section('function availabilityExcludesPlayer(','\nfunction availabilityReportTime('),section('const lineupTrialModels=','\n// New trial records'),
 section('const lineupExperimentModels=','\nconst lineupExperimentFields='),section('function scoreLineupTrial(','\nfunction renderLineupExperiments('),
 section('function completeOutcomeGame(','\nfunction outcomeFreshness('),section('const finiteStats=','\nfunction renderTeamOutcomeBreakdown('),
 section('function savedLineupOutcomeRows(','\nfunction forecastDifference('),section('function dashboardTotals(','\nfunction dashboardMetric('),
 'return {dashboardAnalysis,dashboardOracle,dashboardMainRound,dashboardTotals};'
].join('\n'))();
const season='20262027', positions=['D','D','RW','C','LW','LW','RW'];
function fixture(date='2026-12-01',gameId='1'){
 const candidates=positions.map((position,i)=>({id:String(i+1),name:'Player '+(i+1),position,team:'COL',gameId,categoryTraining:null}));
 const slots=candidates.slice(0,6).map(c=>({...c,score:10,level:'gold'}));
 const team={code:'COL',name:'Colorado',gameId,score:20};
 const lineup={level:'gold',slots,team,lockedSlots:[0],teamLocked:false,pregame:{capturedAt:100,startsAt:200,scores:[11,11,11,11,11,11,20]}};
 const trial={level:'gold',team,capturedAt:Date.parse(date+'T12:00Z'),startsAt:Date.parse(date+'T23:00Z'),statsUpdated:date+'T10:00Z',modelVersion:'4.7.0',gameIds:[gameId],
   candidateSnapshot:{version:1,pool:'owned',matches:[{id:gameId,startsAt:date+'T23:00Z'}],lockedSlots:[{index:0,id:'1'}],lockedTeam:null,candidates},
   proposals:['current','noPhysicalBonus','season'].map(id=>({id,slots}))};
 const game={date,teams:{COL:[1,0,0,3,0,27],SJS:[0,0,0,4,0,20]},skaters:Object.fromEntries(candidates.map(c=>[c.id,[c.id==='7'?2:1,0,0,0,0]]))};
 return {key:season+':'+date,lineup,trial,game,gameId};
}
function analysis(fixtures,period='all',basis='saved'){
 return api.dashboardAnalysis(season,Object.fromEntries(fixtures.filter(f=>f.lineup).map(f=>[f.key,f.lineup])),fixtures.filter(f=>f.trial).map(f=>[f.key,f.trial]),Object.fromEntries(fixtures.filter(f=>f.game).map(f=>[f.gameId,f.game])),period,basis);
}
test('no data has missing metrics instead of zero, including another season',()=>{
 const x=fixture();x.key='20252026:2026-12-01';const data=analysis([x]);assert.equal(data.totals.actual,null);assert.equal(data.totals.mae,null);assert.equal(data.main.length,0);assert.equal(data.trials,0);
});
test('complete main totals, precision per card and seat, pregame basis, and hindsight use only saved eligible pool and matching locks',()=>{
 const x=fixture();let data=analysis([x]);assert.equal(data.totals.actual,80);assert.equal(data.totals.expected,80);assert.equal(data.totals.mae,0);assert.equal(data.positions.find(r=>r.label==='D').count,2);assert.equal(data.cards.length,7);
 assert.equal(data.mainMissed[0].missed,10);assert.equal(data.testMissed[0].missed,10);assert.deepEqual(data.mainMissed[0].changes,['Player 7']);
 data=analysis([x],'all','pregame');assert.equal(data.totals.expected,86);assert.equal(data.totals.mae,6);assert.equal(data.totals.bias,6);
 x.lineup.lockedSlots=[];assert.equal(analysis([x]).mainMissed.length,0);
});
test('a missing forecast, incomplete game and real zero stay distinct, and new revisions recompute actual totals',()=>{
 const a=fixture('2026-12-01','1'),b=fixture('2026-12-02','2'),c=fixture('2026-12-03','3');
 b.lineup.slots[0]={...b.lineup.slots[0],score:null};c.game=null;
 a.game.skaters['1']=[0,0,0,0,0];
 let data=analysis([a,b,c]);assert.equal(data.main.length,3);assert.equal(data.actualComplete,2);assert.equal(data.totals.count,1);assert.equal(data.totals.actual,70);assert.equal(data.totals.bias,10);
 a.game.skaters['1']=[1,0,0,0,0];data=analysis([a,b,c]);assert.equal(data.totals.actual,80);assert.equal(data.totals.mae,0);
 a.lineup.pregame.capturedAt=200;assert.equal(analysis([a],'all','pregame').totals.actual,null);
});
test('groups compare common complete dates only and never combine legacy and experimental models',()=>{
 const older=fixture('2026-12-01','1'), newer=fixture('2026-12-02','2'), pending=fixture('2026-12-03','3');
 for(const row of [newer,pending])row.trial.experiment={version:1,modelVersion:'fsa5-04-v1',strategyModelVersion:'4.9.8',intervalModelVersion:'4.9.7',
   models:['current','season','halfOpponent','form15','adaptive5'].map(id=>({id,slots:row.lineup.slots})),
   strategies:['safe','balanced','offensive'].map(id=>({id,slots:id==='safe'?null:row.lineup.slots}))};
 pending.game=null;
 const d=analysis([older,newer,pending]);assert.equal(d.groups.length,3);assert.equal(d.groups.find(g=>g.id==='legacy').complete,1);
 assert.equal(d.groups.find(g=>g.id==='models').complete,1);assert.equal(d.groups.find(g=>g.id==='models').metrics[0].actual,80);
 assert.equal(d.groups.find(g=>g.id==='strategies').complete,0);assert.equal(d.groups.find(g=>g.id==='strategies').metrics[0].actual,null);
});
test('period uses shared dates across main and tests, includes only selected season, and supports model tests without a saved main',()=>{
 const fixtures=Array.from({length:7},(_,i)=>fixture(`2026-12-${String(i+1).padStart(2,'0')}`,String(i+1)));
 fixtures[6].lineup=null;fixtures[5].trial=null;
 const d=analysis(fixtures,'5');assert.deepEqual(d.dates,['2026-12-07','2026-12-06','2026-12-05','2026-12-04','2026-12-03']);assert.equal(d.main.length,4);assert.equal(d.trials,4);assert.equal(d.groups[0].complete,4);
 const t=fixture();t.lineup=null;const only=analysis([t]);assert.equal(only.main.length,0);assert.equal(only.groups[0].metrics[0].actual,80);assert.equal(only.testMissed[0].missed,10);
});
test('hindsight rejects mismatched training, candidate availability, after-lock capture, and missing game data',()=>{
 const x=fixture();x.lineup.slots[0].categoryTraining={s:'silver'};assert.equal(analysis([x]).mainMissed.length,0);
 x.lineup.slots[0].categoryTraining=null;x.trial.candidateSnapshot.candidates[6].availability={status:{state:'out'}};assert.equal(analysis([x]).mainMissed.length,0);
 delete x.trial.candidateSnapshot.candidates[6].availability;x.trial.capturedAt=x.trial.startsAt;assert.equal(analysis([x]).mainMissed.length,0);
 x.trial.capturedAt--;x.game.teams.SJS=null;assert.equal(analysis([x]).mainMissed.length,0);
});
