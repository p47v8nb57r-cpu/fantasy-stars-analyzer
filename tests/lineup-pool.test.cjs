const assert = require('node:assert/strict');
const fs = require('node:fs');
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
const date='2026-12-10', key='20262027:'+date;
const melanson={id:1,name:'Jacob Melanson',team:'SEA',games:3,pos:'RW',score:40};
const owned={id:2,name:'Ägt kort',team:'SEA',games:3,pos:'RW',score:20};
function setup(){
  const nodes=new Map(), rendered=[], plans=[];
  const node=id=>{
    if(!nodes.has(id))nodes.set(id,{value:{season:'20262027',lineupPool:'all',lineupLevel:'gold'}[id]??'',
      open:true,innerHTML:'',textContent:'',querySelectorAll:()=>[],querySelector:()=>null,focus:()=>{},
      showModal:()=>{node(id).open=true;},close:()=>{node(id).open=false;}});
    return nodes.get(id);
  };
  const ctx=vm.createContext({
    $:node,esc:String,nhl:[melanson,owned],cards:[{id:2,owned:true},{id:1,owned:false}],lineupData:{},
    findNhl:card=>[melanson,owned].find(p=>p.id===card.id),byId:id=>[melanson,owned].find(p=>String(p.id)===String(id)),
    playerAvailabilityForMatch:()=>null,lineupAbsenceReason:()=>'',positionChoiceFor:player=>({pos:player?.pos}),
    categoryTrainingFor:()=>null,savedCardFor:()=>null,weightsWithTraining:w=>w,lineupScore:p=>({score:p.score}),
    extendedLineupGames:()=>[],plannerRounds:()=>new Map([[date,[{id:1,start:date+'T20:00:00Z'}]]]),
    makeMatchups:()=>new Map([['SEA',{opponent:'COL',gameId:1}]]),lineupGameReport:()=>null,
    renderRoundPlan:(_date,plan)=>{plans.push(plan);return '';},renderCollectionUpgrade:()=>{},
    teamLineupCandidates:()=>[],fmt:String,levelWeights:{gold:{}},
    ownedLineupDraftKey:k=>k+':owned',lineupDrafts:new Map(),lineupTeamDrafts:new Map(),lineupLockDrafts:new Map(),
    renderLineup:(...args)=>rendered.push(args),renderLineupPreview:()=>{},
    savedLineups:{},getLineupLocks:(key,saved)=>ctx.lineupLockDrafts.get(key)??{slots:new Map((saved?.lockedSlots??[]).map(index=>[index,saved.slots[index]])),team:saved?.teamLocked?saved.team:null},
  });
  const api=vm.runInContext([
    section('const lineupSlots=','\n'),section('const fitsSlot=','\nfunction getLineupLocks('),
    section('function pickLineup(','\nfunction lineupFlexOptions('),
    section('const lineupPoolLabels=','\nfunction lineupAbsenceReason('),
    section('function rankLineupPlayers(','\nfunction renderLineupAvailableCards('),
    section('const roundPlannerLocks=','\nfunction collectionUpgradesForRound('),
    section('function renderRoundPlanner(','\nfunction renderRoundPlan('),
    section('function lineupSlotChanges(','\nlet pendingLineupRecalculation='),
    'let pendingLineupRecalculation=null,pendingRoundPlan=null;',
    section('function roundPlanPreview(','\nfunction handleRoundPlannerAction('),
    '({ownedLineupIds,rankLineupPlayers,renderRoundPlanner,useRoundPlan,confirmRoundPlan,roundPlanPreview,lineupOwnershipBadge,renderLineupExcluded,',
    'lockRound:(date,locks)=>roundPlannerLocks.set(date,locks)})',
  ].join('\n'),ctx);
  return {...api,ctx,node,rendered,plans};
}
test('both filters use the same qualifying pool, and owning Melanson changes only the owned pool',()=>{
  const app=setup();
  for(const [pool,expected] of [['all','1'],['owned','2']]){
    app.node('lineupPool').value=pool;
    app.renderRoundPlanner();
    const plan=app.plans.at(-1);
    assert.equal(plan.entries[2].id,expected);
    assert.equal(plan.pool,pool);
    assert.equal(app.node('roundPlannerPool').value,pool);
    const lineup=app.rankLineupPlayers(app.ctx.makeMatchups(),new Map(),{},pool==='owned'?app.ownedLineupIds():null);
    assert.equal(String(lineup[0].player.id),expected);
  }
  app.ctx.cards[1].owned=true;
  app.renderRoundPlanner();
  assert.equal(app.plans.at(-1).entries[2].id,'1');
});
test('all players still produces a plan with an empty collection and imports to an all-player draft',()=>{
  const app=setup();
  app.ctx.cards=[];
  app.renderRoundPlanner();
  assert.equal(app.plans.at(-1).entries[2].id,'1');
  app.useRoundPlan(date,app.plans.at(-1));
  app.confirmRoundPlan();
  assert.equal(app.node('lineupPool').value,'all');
  assert.equal(app.ctx.lineupDrafts.get(key)[2].id,'1');
  assert.deepEqual(app.rendered,[[date,true,false]]);
});
test('owned plans import to their own draft without overwriting the all-player draft',()=>{
  const app=setup();
  const original=[];
  app.ctx.lineupDrafts.set(key,original);
  app.node('lineupPool').value='owned';
  app.renderRoundPlanner();
  app.useRoundPlan(date,app.plans.at(-1));
  app.confirmRoundPlan();
  assert.equal(app.node('lineupPool').value,'owned');
  assert.equal(app.ctx.lineupDrafts.get(key+':owned')[2].id,'2');
  assert.equal(app.ctx.lineupDrafts.get(key),original);
});

test('ownership changes, removing cards and sample cards refresh the pool while preserving excluded locks',()=>{
  const app=setup();
  const savedLock={id:'1',name:'Jacob Melanson'};
  app.lockRound(date,{slots:new Map([[2,savedLock]]),team:null});
  app.node('lineupPool').value='owned';
  app.ctx.cards[1].owned=true;
  app.renderRoundPlanner();
  assert.equal(app.plans.at(-1).locks.slots.get(2),savedLock);
  app.ctx.cards[1].owned=false;
  app.renderRoundPlanner();
  const excluded=app.plans.at(-1);
  assert.equal(excluded.entries[2].id,'2');
  assert.equal(excluded.excludedLocks.get(2),savedLock);
  assert.match(app.renderLineupExcluded(excluded.excludedLocks,[],'data-test'),/Jacob Melanson.*Låst val utanför urvalet/);
  assert.match(app.lineupOwnershipBadge('1',app.ownedLineupIds()),/Ägs ej/);
  app.ctx.cards.pop();
  app.ctx.cards.push({id:1,owned:true,sample:true});
  app.renderRoundPlanner();
  assert.equal(app.plans.at(-1).entries[2].id,'2');
  app.node('lineupPool').value='all';
  app.renderRoundPlanner();
  assert.equal(app.plans.at(-1).locks.slots.get(2),savedLock);
});

test('excluded locks stay visible with an empty collection and follow the plan into the draft',()=>{
  const app=setup();
  const lock={id:'1',name:'Jacob Melanson'};
  app.lockRound(date,{slots:new Map([[2,lock]]),team:null});
  app.node('lineupPool').value='owned';
  app.ctx.cards=[];
  app.renderRoundPlanner();
  const plan=app.plans.at(-1);
  assert.equal(plan.entries[2],null);
  assert.equal(plan.excludedLocks.get(2),lock);
  app.ctx.cards=[{id:2,owned:true}];
  app.renderRoundPlanner();
  app.useRoundPlan(date,app.plans.at(-1));
  app.confirmRoundPlan();
  assert.equal(app.ctx.lineupLockDrafts.get(key+':owned').slots.get(2),lock);
});

test('cancel leaves a locked draft untouched and a changed plan requires another confirmation',()=>{
  const app=setup();
  const original=[null,null,{id:'2',name:'Ägt kort'},null,null,null];
  const locks={slots:new Map([[2,original[2]]]),team:null};
  const saved={level:'gold',slots:original,reserve:{slots:original}};
  app.ctx.savedLineups[key]=saved;
  app.ctx.lineupDrafts.set(key,original);
  app.ctx.lineupLockDrafts.set(key,locks);
  app.renderRoundPlanner();
  const plan=app.plans.at(-1);
  const review=app.roundPlanPreview('20262027',date,plan);
  assert.match(JSON.stringify(review.changes),/Lås · RW/);
  assert.equal(review.before,20);
  app.useRoundPlan(date,plan);
  app.node('lineupRecalcDialog').close();
  app.confirmRoundPlan();
  assert.equal(app.ctx.lineupDrafts.get(key),original);
  assert.equal(app.ctx.lineupLockDrafts.get(key),locks);
  app.useRoundPlan(date,plan);
  app.ctx.lineupDrafts.set(key,[null,null,{id:'99',name:'Utan underlag'},null,null,null]);
  app.confirmRoundPlan();
  assert.equal(app.ctx.lineupDrafts.get(key)[2].id,'99');
  app.confirmRoundPlan();
  assert.equal(app.ctx.lineupDrafts.get(key)[2].id,'1');
  assert.equal(app.ctx.savedLineups[key],saved);
  assert.equal(saved.reserve.slots,original);
});

test('missing and empty baselines do not produce a numeric difference',()=>{
  const app=setup();
  app.renderRoundPlanner();
  const plan=app.plans.at(-1);
  const empty=app.roundPlanPreview('20262027',date,plan);
  assert.equal(empty.hasBaseline,false);
  assert.equal(empty.before,null);
  assert.ok(Number.isFinite(empty.after));
  app.ctx.lineupDrafts.set(key,[null,null,{id:'99',name:'Saknas'},null,null,null]);
  const missing=app.roundPlanPreview('20262027',date,plan);
  assert.equal(missing.hasBaseline,true);
  assert.equal(missing.before,null);
  app.useRoundPlan(date,plan);
  app.node('lineupPool').value='owned';
  app.confirmRoundPlan();
  assert.equal(app.ctx.lineupDrafts.get(key)[2].id,'99');
  assert.equal(app.ctx.lineupDrafts.has(key+':owned'),false);
});

test('team card and team lock appear with the skater changes and share the score comparison',()=>{
  const app=setup();
  const oldTeam={code:'COL',name:'Colorado'}, nextTeam={code:'SEA',name:'Seattle'};
  app.ctx.savedLineups[key]={slots:[],team:oldTeam,teamLocked:true};
  app.ctx.teamLineupCandidates=()=>[{team:nextTeam,score:30},{team:oldTeam,score:20}];
  app.renderRoundPlanner();
  const review=app.roundPlanPreview('20262027',date,app.plans.at(-1));
  assert.equal(review.fromSaved,true);
  assert.equal(review.before,20);
  assert.match(JSON.stringify(review.changes),/Colorado.*Seattle.*Lås · Lagkort/);
  assert.equal(review.after,90);
});
