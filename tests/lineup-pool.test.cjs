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
      open:true,innerHTML:'',textContent:'',querySelectorAll:()=>[],querySelector:()=>null,focus:()=>{}});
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
    renderLineup:(...args)=>rendered.push(args),
  });
  const api=vm.runInContext([
    section('const lineupSlots=','\n'),section('const fitsSlot=','\nfunction getLineupLocks('),
    section('function pickLineup(','\nfunction lineupFlexOptions('),
    section('const lineupPoolLabels=','\nfunction lineupAbsenceReason('),
    section('function rankLineupPlayers(','\nfunction renderLineupAvailableCards('),
    section('const roundPlannerLocks=','\nfunction collectionUpgradesForRound('),
    section('function renderRoundPlanner(','\nfunction renderRoundPlan('),
    section('function useRoundPlan(','\nfunction handleRoundPlannerAction('),
    '({ownedLineupIds,rankLineupPlayers,renderRoundPlanner,useRoundPlan,lineupOwnershipBadge,renderLineupExcluded,',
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
  app.useRoundPlan(date,plan);
  assert.equal(app.ctx.lineupLockDrafts.get(key+':owned').slots.get(2),lock);
});
