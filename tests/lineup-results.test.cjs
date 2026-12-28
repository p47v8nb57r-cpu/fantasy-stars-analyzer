const assert = require('node:assert/strict');
const fs = require('node:fs');
const { File } = require('node:buffer');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const offset = source.indexOf(start);
  const limit = source.indexOf(end, offset + start.length);
  assert.ok(offset >= 0 && limit > offset, start);
  return source.slice(offset, limit);
}
const season = '20262027';
const date = '2026-11-28';
const gameId = '2026020425';
const key = season + ':' + date;
const slots = Array.from({length:6}, (_, i) => ({id:String(i + 1),name:'Spelare '+i,team:'COL',gameId,score:10}));
const team = {code:'COL',name:'Colorado',gameId,score:20};
const saved = {level:'gold',slots,team};
const trial = {...saved,gameIds:[gameId],
  proposals:['current','noPhysicalBonus','season'].map(id=>({id,slots}))};
const game = {date,teams:{COL:[1,0,0,3,0,27]},
  skaters:Object.fromEntries(slots.map(row=>[row.id,[1,0,0,0,0]]))};

function setup({lineups={},trials={},data={season,games:{[gameId]:game}}}={}) {
  const nodes = new Map(), requests = [], refresh = [], downloads = [];
  const node = id=>{
    if(!nodes.has(id))nodes.set(id,{innerHTML:'',textContent:'',hidden:false,value:id==='season'?season:''});
    return nodes.get(id);
  };
  const ctx=vm.createContext({
    $:node,esc:String,navigator:{},File,URL:{createObjectURL:file=>{downloads.push(file);return 'blob:test';},revokeObjectURL:()=>{}},
    document:{createElement:()=>({click(){}})},setTimeout:()=>{},
    localStorage:{getItem:()=>JSON.stringify(trials)},
    savedLineups:lineups,activeLineup:lineups[key]?{key}:null,
    lineupResultsRequest:null,lineupResultsData:null,lineupResultsCheckedAt:0,lineupResultsError:'',
    lineupData:{},lineupGames:()=>[],
    fetch:(url,options)=>{
      requests.push({url,options});
      return Promise.resolve({ok:true,json:async()=>data});
    },
    renderLineupComparison:()=>{},
    renderCardOutcomes:()=>refresh.push('cards'),
    nhlTime:()=>'',lineupClock:{format:()=>''},renderTeamOutcomeBreakdown:()=>'',
  });
  const api=vm.runInContext([
    section('const fmt=','\n'),section('const levelWeights=','\nconst trainingLevelControls='),
    section('const gameFpts=','\n'),section('const teamCardWeights=','\nfunction teamForm('),
    section('const lineupSlots=','\n'),section('const isLineupObject=','\nfunction readSavedLineups('),
    section('const lineupTrialKey=','\nfunction buildLineupTrial('),
    section('function scoreLineupTrial(','\nfunction renderSavedLineupChanges('),
    section('function outcomeRevisionState(','\nfunction renderTeamOutcomeBreakdown('),
    section('function savedLineupOutcomeRows(','\nfunction parseWatchlist('),
    section('async function deliverJsonFile(', '\nlet backupVerificationRequest='),
    '({loadLineupResults,lineupTrialExportPayload,exportLineupTrials})',
  ].join('\n'),ctx);
  return {...api,ctx,node,requests,refresh,downloads};
}

test('model trials alone fetch results, show actual FPTS and keep the saved lineup panel hidden',async()=>{
  const app=setup({trials:{[key]:trial}});
  await app.loadLineupResults();
  assert.equal(app.requests.length,1);
  assert.match(app.requests[0].url,/nhl-results-20262027\.json\?ts=/);
  assert.equal(app.requests[0].options.cache,'no-store');
  assert.match(app.node('lineupModelTrials').innerHTML,/Dagens modell: 80 FPTS/);
  assert.match(app.node('lineupModelTrials').innerHTML,/Utan fysiskt extrapåslag: 80 FPTS/);
  assert.match(app.node('lineupModelTrials').innerHTML,/Säsongssnitt: 80 FPTS/);
  assert.equal(app.node('savedLineupResults').hidden,true);
});

test('missing match or unverified skater data stays pending in model history',async()=>{
  for(const games of [{},{[gameId]:{...game,skaters:undefined}}]){
    const app=setup({trials:{[key]:trial},data:{season,games}});
    await app.loadLineupResults();
    const html=app.node('lineupModelTrials').innerHTML;
    assert.match(html,/Väntar på komplett utfall/);
    assert.doesNotMatch(html,/Dagens modell: .*FPTS/);
  }
});

test('saved lineup only still fetches and displays actual points',async()=>{
  const app=setup({lineups:{[key]:saved}});
  await app.loadLineupResults();
  assert.equal(app.requests.length,1);
  assert.equal(app.node('savedLineupResults').hidden,false);
  assert.match(app.node('savedLineupOutcome').innerHTML,/7 av 7 utfall bekräftade/);
  assert.match(app.node('savedLineupOutcome').innerHTML,/<td>80<\/td>/);
});

test('empty season and another season’s tests do not fetch unless card outcomes are requested',async()=>{
  for(const trials of [{},{['20252026:'+date]:trial}]){
    const app=setup({trials});
    await app.loadLineupResults();
    assert.equal(app.requests.length,0);
    await app.loadLineupResults(true);
    assert.equal(app.requests.length,1);
    assert.deepEqual(app.refresh,['cards']);
  }
});

test('same-season requests are deduplicated and cached while wrong-season results are rejected',async()=>{
  const app=setup({trials:{[key]:trial}});
  await Promise.all([app.loadLineupResults(),app.loadLineupResults()]);
  await app.loadLineupResults();
  assert.equal(app.requests.length,1);
  app.node('season').value='20252026';
  const originalWarn=()=>{};
  app.ctx.console={warn:originalWarn};
  await app.loadLineupResults(true);
  assert.equal(app.requests.length,2);
  assert.match(app.requests[1].url,/nhl-results-20252026/);
  assert.match(app.ctx.lineupResultsError,/kunde inte läsas/);
  assert.doesNotMatch(app.node('lineupModelTrials').innerHTML,/80 FPTS/);
});

test('trial export captures picks and outcome differences, preserving pending rounds and season boundaries',()=>{
  const ready={...trial,capturedAt:123,startsAt:456,statsUpdated:'2026-11-28T15:00:00Z',modelVersion:'4.7.3',
    proposals:trial.proposals.map(proposal=>proposal.id==='noPhysicalBonus'?
      {...proposal,slots:[...slots.slice(0,5),{...slots[5],id:'7'}]}:proposal)};
  const app=setup({trials:{[key]:ready,[season+':2026-11-29']:trial,['20252026:'+date]:trial},lineups:{[key]:saved}});
  const outcomes={season,updated:'2026-11-30T14:00:00Z',games:{[gameId]:{
    ...game,skaters:{...game.skaters,7:[2,0,0,0,0]},
  }}};
  const json=JSON.parse(JSON.stringify(app.lineupTrialExportPayload(season,outcomes,'2026-11-30T16:00:00Z')));
  assert.equal(json.format,'fantasy-stars-lineup-model-trials');
  assert.equal(json.version,1);
  assert.equal(json.rounds.length,2);
  assert.equal(json.rounds[0].outcome,null);
  assert.equal(Object.hasOwn(json.rounds[0],'candidateSnapshot'),false);
  assert.equal(json.rounds[1].capturedAt,123);
  assert.equal(json.rounds[1].team.code,'COL');
  assert.equal(json.rounds[1].proposals[1].slots[5].id,'7');
  assert.deepEqual(json.rounds[1].outcome.models.noPhysicalBonus,{actualFpts:90,differenceFromCurrent:10});
  assert.equal(json.rounds[1].outcome.differentPlayers,true);
  assert.equal(json.outcomesUpdatedAt,outcomes.updated);
  assert.equal(Object.hasOwn(json,'savedLineups'),false);
  assert.equal(app.lineupTrialExportPayload(season,{...outcomes,season:'20252026'}).rounds[1].outcome,null);
});

test('export offers download after failed share, handles cancellation and downloads readable JSON',async()=>{
  const app=setup({trials:{[key]:trial}});
  await app.loadLineupResults();
  assert.equal(app.node('exportLineupTrials').disabled,false);
  assert.equal(app.node('dashboardExportTrials').disabled,false);
  let shared;
  app.ctx.navigator={canShare:()=>true,share:async input=>{shared=input.files[0];throw Error('share failed');}};
  await app.exportLineupTrials();
  assert.equal(app.node('downloadLineupTrials').hidden,false);
  assert.equal(app.node('dashboardDownloadTrials').hidden,false);
  assert.equal(app.node('dashboardExportStatus').textContent,app.node('lineupTrialExportStatus').textContent);
  assert.match(shared.name,/fantasy-stars-testforslag-20262027-.*\.json/);
  await app.exportLineupTrials(true);
  assert.equal(app.downloads.length,1);
  const json=JSON.parse(await app.downloads[0].text());
  assert.equal(json.rounds[0].outcome.models.current.actualFpts,80);
  app.ctx.navigator.share=async()=>{throw Object.assign(Error('cancelled'),{name:'AbortError'});};
  await app.exportLineupTrials();
  assert.equal(app.node('downloadLineupTrials').hidden,true);
  assert.equal(app.node('dashboardDownloadTrials').hidden,true);
  assert.equal(app.node('lineupTrialExportStatus').textContent,'Delningen avbröts.');
  assert.equal(app.node('dashboardExportStatus').textContent,'Delningen avbröts.');
  app.ctx.navigator.share=async()=>{};
  await app.exportLineupTrials();
  assert.equal(app.node('lineupTrialExportStatus').textContent,'Testförslagen har delats.');
  assert.equal(app.node('dashboardExportStatus').textContent,'Testförslagen har delats.');
  const empty=setup();
  await empty.exportLineupTrials();
  assert.equal(empty.downloads.length,0);
});

test('a captured round exports all eligible alternatives and can replay its lineup with locks',()=>{
  const now=Date.parse('2026-11-28T15:15:00Z'),start='2026-11-28T16:00:00Z';
  const ranked=['D','D','RW','C','LW','LW','LW'].map((pos,index)=>{
    const score=index===6?8:10,season=index===6?11:10,form=index===6?6:10;
    return {player:{id:index+1,name:'Spelare '+index,team:'COL'},gameId,opponent:'SJS',pos,
      season,form,formGames:5,formWeight:0.6,physicalSeason:0,physicalForm:0,physicalBonus:0,
      score,factor:1,explanation:{opponentKnown:true},comeback:null};
  });
  let stored={};
  const app=setup();
  app.node('lineupLevel').value='gold';
  app.node('lineupPool').value='owned';
  Object.assign(app.ctx,{
    nhlDataSeason:season,nhlUpdated:'2026-11-28T15:00:00Z',
    Date:class extends Date {static now(){return now;}},
    lineupResultsData:{season,updated:'2026-11-28T15:00:00Z',games:{}},lineupResultsCheckedAt:now,
    extendedLineupGames:()=>[{id:gameId,date,start}], gameProgress:()=>false,makeMatchups:()=>new Map(),
    ownedLineupDraftKey:key=>key+':owned',ownedLineupIds:()=>new Set(ranked.map(row=>String(row.player.id))),
    lineupGameReport:()=>({source:'NHL',published:'2026-11-28T15:05:00Z'}),
    playerAvailabilityForMatch:(player,report)=>player.id===7?{...report,projected:true}:null,
    rankLineupPlayers:()=>ranked,lineupReminderWindow:3600000,skaterForecastModel:{modelVersion:'4.7.0'},
    getLineupLocks:()=>({slots:new Map([[0,{id:'1',name:'Spelare 0'}]]),team}),
    teamLineupCandidates:()=>[{team,gameId,score:20}],
    localStorage:{getItem:()=>JSON.stringify(stored),setItem:(_,json)=>{stored=JSON.parse(json);}},
  });
  const api=vm.runInContext([
    section('const fitsSlot=','\nfunction getLineupLocks('),
    section('function pickLineup(','\nfunction lineupFlexOptions('),
    section('function buildLineupTrial(','\nfunction scoreLineupTrial('),
    '({captureLineupTrial,pickLineup})',
  ].join('\n'),app.ctx);
  assert.equal(api.captureLineupTrial(now),true);
  assert.equal(api.captureLineupTrial(now+1000),false);
  const [round]=app.lineupTrialExportPayload(season,null).rounds;
  const snapshot=round.candidateSnapshot;
  assert.equal(snapshot.pool,'owned');
  assert.equal(snapshot.lockedTeam,'COL');
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.lockedSlots)),[{index:0,id:'1'}]);
  assert.equal(snapshot.candidates.length,7);
  assert.equal(snapshot.candidates[6].availability.source,'NHL');
  assert.equal(snapshot.candidates[0].availability,null);
  assert.equal(round.experiment.modelVersion,'fsa5-04-v1');
  assert.equal(round.experiment.candidates.length,7);
  assert.equal(round.experiment.dataQuality.adaptiveFallbacks,7);
  assert.equal(round.experiment.dataQuality.missingRisk,7);
  assert.equal(round.experiment.models.length,5);
  assert.equal(round.experiment.strategies.length,3);
  assert.deepEqual(Array.from(round.experiment.models,model=>model.slots[0].id),['1','1','1','1','1']);
  assert.equal(round.experiment.strategies.find(p=>p.id==='safe').slots,null);
  assert.equal(round.experiment.strategies.find(p=>p.id==='offensive').slots,null);
  assert.equal(round.experiment.strategies.find(p=>p.id==='balanced').slots[0].id,'1');
  assert.equal(round.experimentOutcome.models.comparable,false);
  assert.equal(round.experimentOutcome.models.results.current.actualFpts,null);
  const completed={season,updated:'2026-11-29T12:00:00Z',games:{[gameId]:{...game,teams:{...game.teams,SJS:[0,0,0,4,0,20]}}}};
  const after=app.lineupTrialExportPayload(season,completed).rounds[0];
  // The chosen seventh card did not play in the complete match, so its score is a verified zero.
  assert.equal(after.experimentOutcome.models.comparable,true);
  assert.equal(after.experimentOutcome.models.results.current.actualFpts,80);
  assert.equal(after.experimentOutcome.models.results.season.actualFpts,70);
  assert.equal(after.experimentOutcome.strategies.comparable,false);
  assert.equal(after.experimentOutcome.strategies.results.safe.actualFpts,null);
  assert.equal(after.experimentOutcome.strategies.results.balanced.actualFpts,80);
  assert.equal(after.experimentOutcome.strategies.results.offensive.actualFpts,null);
  assert.deepEqual(JSON.parse(JSON.stringify(after.experiment)),JSON.parse(JSON.stringify(round.experiment)));


  const locks=new Map(snapshot.lockedSlots.map(({index,id})=>[index,{id}]));
  const replay=weight=>{
    const candidates=snapshot.candidates.map(c=>{
      const w=weight*Math.min(c.formGames,5)/5;
      const base=c.seasonFpts*(1-w)+(c.formFpts??0)*w;
      const physical=c.physicalSeasonFpts*(1-w)+(c.physicalFormFpts??0)*w;
      return {player:{id:c.id,name:c.name},pos:c.position,
        score:(base-physical)*c.opponentFactor+physical+physical*0.10};
    }).sort((a,b)=>b.score-a.score||a.player.name.localeCompare(b.player.name,'sv'));
    return Array.from(api.pickLineup(candidates,locks),entry=>entry.id);
  };
  assert.deepEqual(replay(0.60),Array.from(round.proposals[0].slots,slot=>slot.id));
  assert.deepEqual(replay(0.15),['1','2','3','4','7','5']);
  assert.deepEqual(replay(0),replay(0.15));
  const original=JSON.stringify(stored);
  stored={};
  app.ctx.document.hidden=true;
  assert.equal(api.captureLineupTrial(now),false);assert.deepEqual(stored,{});
  app.ctx.document.hidden=false;
  assert.equal(api.captureLineupTrial(Date.parse(start)),false);assert.deepEqual(stored,{});
  app.ctx.nhlUpdated='2026-11-28T15:30:00Z';
  assert.equal(api.captureLineupTrial(now),false);assert.deepEqual(stored,{});
  app.ctx.nhlUpdated='2026-11-28T15:00:00Z';
  app.ctx.localStorage.setItem=()=>{throw Error('quota');};
  stored={'20262027:2026-11-27':JSON.parse(original)[key]};
  const old=JSON.stringify(stored);
  assert.equal(api.captureLineupTrial(now),false);assert.equal(JSON.stringify(stored),old);
  assert.match(app.node('lineupTrialCaptureStatus').textContent,/kunde inte sparas/);
  assert.equal(app.node('dashboardCaptureStatus').textContent,app.node('lineupTrialCaptureStatus').textContent);
});

test('outcome corrections survive reload, preserve missing data and use each saved card’s training', async()=>{
  const stored=new Map();
  const first={season,updated:'2026-11-28T15:00:00Z',games:{[gameId]:game}};
  const app=setup({trials:{[key]:trial},lineups:{[key]:saved},data:first});
  const storage={
    getItem:name=>name.startsWith('fantasy-stars-outcome-revisions-v1:')?stored.get(name)??null:JSON.stringify({[key]:trial}),
    setItem:(name,value)=>stored.set(name,value),
  };
  app.ctx.localStorage=storage;
  await app.loadLineupResults();
  assert.doesNotMatch(app.node('lineupOutcomeFreshness').innerHTML,/Observerade FPTS-rättelser/);
  const updated={...first,updated:'2026-11-29T15:00:00Z',games:{[gameId]:{
    ...game,teams:{COL:[1,0,0,3,0,28]},skaters:{...game.skaters,1:[1,0,1,0,0]},
  }}};
  const reload=setup({lineups:{[key]:saved},data:updated});
  reload.ctx.localStorage=storage;
  await reload.loadLineupResults();
  const html=reload.node('lineupOutcomeFreshness').innerHTML;
  assert.match(html,/Observerade FPTS-rättelser \(2\)/);
  assert.match(html,/Spelare 0 · <strong>10 → 14 FPTS/);
  assert.match(html,/Colorado · <strong>20 → 21 FPTS/);
  const incomplete=setup({lineups:{[key]:saved},data:{...updated,updated:'2026-11-30T15:00:00Z',games:{[gameId]:{date,teams:game.teams}}}});
  incomplete.ctx.localStorage=storage;
  await incomplete.loadLineupResults();
  assert.match(incomplete.node('lineupOutcomeFreshness').innerHTML,/1 matcher väntar/);
  const state=JSON.parse(stored.get('fantasy-stars-outcome-revisions-v1:'+season));
  assert.deepEqual(state.games[gameId].skaters['1'],[1,0,1,0,0]);
  assert.equal(state.changes.filter(change=>change.kind==='skaters').length,1);
});
