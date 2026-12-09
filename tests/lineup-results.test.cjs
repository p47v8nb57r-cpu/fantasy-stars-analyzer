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
    nhlTime:()=>'',renderTeamOutcomeBreakdown:()=>'',
  });
  const api=vm.runInContext([
    section('const fmt=','\n'),section('const levelWeights=','\nconst trainingLevelControls='),
    section('const gameFpts=','\n'),section('const teamCardWeights=','\nfunction teamForm('),
    section('const lineupSlots=','\n'),section('const isLineupObject=','\nfunction readSavedLineups('),
    section('const lineupTrialKey=','\nfunction buildLineupTrial('),
    section('function scoreLineupTrial(','\nfunction renderSavedLineupChanges('),
    section('async function loadLineupResults(','\nfunction renderTeamOutcomeBreakdown('),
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
  let shared;
  app.ctx.navigator={canShare:()=>true,share:async input=>{shared=input.files[0];throw Error('share failed');}};
  await app.exportLineupTrials();
  assert.equal(app.node('downloadLineupTrials').hidden,false);
  assert.match(shared.name,/fantasy-stars-testforslag-20262027-.*\.json/);
  await app.exportLineupTrials(true);
  assert.equal(app.downloads.length,1);
  const json=JSON.parse(await app.downloads[0].text());
  assert.equal(json.rounds[0].outcome.models.current.actualFpts,80);
  app.ctx.navigator.share=async()=>{throw Object.assign(Error('cancelled'),{name:'AbortError'});};
  await app.exportLineupTrials();
  assert.equal(app.node('downloadLineupTrials').hidden,true);
  assert.equal(app.node('lineupTrialExportStatus').textContent,'Delningen avbröts.');
  app.ctx.navigator.share=async()=>{};
  await app.exportLineupTrials();
  assert.equal(app.node('lineupTrialExportStatus').textContent,'Testförslagen har delats.');
  const empty=setup();
  await empty.exportLineupTrials();
  assert.equal(empty.downloads.length,0);
});
