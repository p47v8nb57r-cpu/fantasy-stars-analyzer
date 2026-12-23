const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const start = source.indexOf('const allStarFanVoteIds=');
const end = source.indexOf('function playerAvailabilityBadge(', start);
function setup(at='2026-12-23T12:00:00Z'){
  let now=Date.parse(at), callback, delay, removed=0;
  const app = new Function('playerAvailabilityBadge','Date','document','setTimeout','clearTimeout',
    source.slice(start,end)+'return {allStarFanVoteIds,allStarFanVoteBadge,playerBadges,refreshAllStarFanVoteBadges}')(
    (player,evidence)=>`status:${evidence?.state??'unknown'}`,
    {now:()=>now,parse:Date.parse},
    {querySelectorAll:selector=>{assert.equal(selector,'.allstar-fan-vote-badge');return [{remove(){removed++;}}];}},
    (fn,ms)=>{callback=fn;delay=ms;return 1;},
    ()=>{callback=undefined;delay=undefined;});
  return {...app,advance(at){now=Date.parse(at);},fire(){assert.equal(typeof callback,'function');callback();},delay:()=>delay,removed:()=>removed};
}
const app=setup();

test('all 162 nominees have distinct NHL IDs; marking is independent of team and position',()=>{
  assert.equal(app.allStarFanVoteIds.size,162);
  for(const id of app.allStarFanVoteIds){
    const badge=app.allStarFanVoteBadge({id});
    assert.match(badge,/class="allstar-fan-vote-badge"/);
    assert.match(badge,/alt="All-Star Fan Vote 2027"/);
    assert.equal(badge,app.allStarFanVoteBadge({id:String(id),team:'OTHER',pos:'D'}));
  }
});
test('matching names do not override the distinct NHL player ID',()=>{
  assert.match(app.allStarFanVoteBadge({id:8480012,name:'Elias Pettersson'}),/allstar-fan-vote-badge/);
  assert.equal(app.allStarFanVoteBadge({id:8483678,name:'Elias Pettersson'}),'');
  assert.equal(app.allStarFanVoteBadge({name:'Connor McDavid'}),'');
  assert.equal(app.allStarFanVoteBadge({id:8471214,name:'Alex Ovechkin'}),'');
  assert.equal(app.allStarFanVoteBadge(undefined),'');
});
test('injured nominees retain their status while non-nominees receive only status',()=>{
  assert.match(app.playerBadges({id:8479542},{state:'out'}),/allstar-fan-vote-badge.*status:out/);
  assert.equal(app.playerBadges({id:8483678},{state:'out'}),'status:out');
});

test('new badges stop exactly when fan voting closes in Eastern Time',()=>{
  const before=setup('2027-01-11T04:59:59.999Z');
  assert.match(before.allStarFanVoteBadge({id:8478402}),/allstar-fan-vote-badge/);
  before.refreshAllStarFanVoteBadges();assert.equal(before.delay(),1);
  before.advance('2027-01-11T05:00:00Z');before.fire();
  assert.equal(before.removed(),1);
  assert.equal(before.allStarFanVoteBadge({id:8478402}),'');
  assert.equal(before.playerBadges({id:8478402},{state:'out'}),'status:out');
  assert.equal(before.delay(),undefined);
});
test('returning after voting removes previously rendered badges without reloading',()=>{
  const page=setup('2026-12-23T12:00:00Z');
  page.refreshAllStarFanVoteBadges();assert.ok(page.delay()>0);
  page.advance('2027-01-11T06:00:00+01:00');page.refreshAllStarFanVoteBadges();
  assert.equal(page.removed(),1);
  assert.equal(page.allStarFanVoteBadge({id:8478402}),'');
  assert.equal(setup('2027-12-23T12:00:00Z').allStarFanVoteBadge({id:8478402}),'');
  assert.match(source,/window.addEventListener\('pageshow',refreshAllStarFanVoteBadges\)/);
  assert.match(source,/window.addEventListener\('focus',refreshAllStarFanVoteBadges\)/);
  assert.match(source,/document.addEventListener\('visibilitychange',refreshAllStarFanVoteBadges\)/);
});
