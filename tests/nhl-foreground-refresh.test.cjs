const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const block = source.slice(source.indexOf('const nhlRefreshDelay='), source.indexOf('function tabs('));
assert.ok(block.includes('async function refreshNhlOnReturn'));
const season='20262027';
const original='2026-12-07T18:00:00Z';
const newer='2026-12-07T19:00:00Z';
const matchup={ id:1,start:'2026-12-07T23:00:00Z' };

function setup() {
  let now=Date.parse('2026-12-07T20:00:00Z');
  class Clock extends Date { static now(){return now;} }
  const elements=new Map(), requests=[], refreshes=[];
  const node=id=>{
    if(!elements.has(id))elements.set(id,{innerHTML:'',value:id==='season'?season:''});
    return elements.get(id);
  };
  const entry={id:'10',name:'Spelare'};
  const ctx=vm.createContext({
    Date:Clock, document:{hidden:false}, $:node, esc:String, nhlTime:value=>value,
    nhl:[entry], nhlDataSeason:season, nhlUpdated:original, lineupData:{games:[matchup]},
    normalize:raw=>raw.players, populatePlayerTeamFilters:()=>{},status:()=>{},
    console:{warn:()=>{}},
    activeLineup:{key:season+':2026-12-07',draftKey:'draft',entries:[entry],picks:[entry],rankedTeams:[]},
    lineupSlots:['C'], extendedLineupGames:()=>[matchup],
    lineupObservation:()=>({matchStart:matchup.start,matchStatus:ctx.lineupData.status??null}),
    refreshAll:readOnly=>refreshes.push(readOnly),
    fetch:url=>new Promise((resolve,reject)=>requests.push({url,resolve,reject})),
  });
  const api=vm.runInContext(block+'\n({refreshNhlOnReturn})',ctx);
  const respond=(i, updated, rawSeason=season, rest={})=>requests[i].resolve({ok:true,json:async()=>({
    season:rawSeason,updated,players:[entry],lineup:{games:[matchup],status:'OUT'},...rest,
  })});
  return {...api,ctx,node,requests,refreshes,respond,advance:()=>{now+=61000;}};
}

test('foreground events deduplicate and newer data redraws read-only with preview affordance',async()=>{
  const app=setup();
  const first=app.refreshNhlOnReturn();
  assert.equal(await app.refreshNhlOnReturn(),false);
  assert.equal(app.requests.length,1);
  app.respond(0,newer);
  assert.equal(await first,true);
  assert.equal(app.ctx.nhlUpdated,newer);
  assert.deepEqual(app.refreshes,[true]);
  const html=app.node('lineupRefreshChanges').innerHTML;
  assert.match(html,/Spelare · OUT/);
  assert.match(html,/Förhandsgranska omräkning/);
  assert.equal(await app.refreshNhlOnReturn(),false);
  assert.equal(app.requests.length,1);
});

test('same and older files preserve the current object and timestamp',async()=>{
  const app=setup();
  const previous=app.ctx.lineupData;
  for(const [i,timestamp] of [original,'2026-12-07T17:00:00Z'].entries()){
    const check=app.refreshNhlOnReturn();
    app.respond(i,timestamp);
    assert.equal(await check,false);
    assert.equal(app.ctx.lineupData,previous);
    assert.equal(app.ctx.nhlUpdated,original);
    app.advance();
  }
  assert.deepEqual(app.refreshes,[]);
});

test('network failure shows stale source with its timestamp until a successful check',async()=>{
  const app=setup();
  const previous=app.ctx.lineupData;
  const failed=app.refreshNhlOnReturn();
  app.requests[0].reject(Error('offline'));
  assert.equal(await failed,false);
  assert.equal(app.ctx.lineupData,previous);
  assert.match(app.node('lineupNhlSource').innerHTML,new RegExp(original));
  assert.match(app.node('lineupNhlSource').innerHTML,/Visar senast inlästa uppgifter/);
  app.advance();
  const retry=app.refreshNhlOnReturn();
  app.respond(1,original);
  assert.equal(await retry,false);
  assert.doesNotMatch(app.node('lineupNhlSource').innerHTML,/Kunde inte/);
});

test('late response after season change and invalid season or schedule cannot replace data',async()=>{
  const app=setup();
  const previous=app.ctx.lineupData;
  const late=app.refreshNhlOnReturn();
  app.node('season').value='20252026';
  app.respond(0,newer);
  assert.equal(await late,false);
  assert.equal(app.ctx.lineupData,previous);
  assert.equal(app.node('lineupNhlSource').innerHTML,'');
  const mismatch=app.refreshNhlOnReturn();
  app.respond(1,newer);
  assert.equal(await mismatch,false);
  assert.equal(app.ctx.lineupData,previous);
  app.node('season').value=season;
  app.advance();
  const incomplete=app.refreshNhlOnReturn();
  app.respond(2,newer,season,{lineup:null});
  assert.equal(await incomplete,false);
  assert.equal(app.ctx.lineupData,previous);
});
