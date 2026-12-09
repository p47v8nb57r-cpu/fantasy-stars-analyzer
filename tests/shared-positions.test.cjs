const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { File } = require('node:buffer');
const source = fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
function section(start,end){
  const first=source.indexOf(start),last=source.indexOf(end,first+start.length);
  assert.ok(first>=0&&last>first,start);
  return source.slice(first,last);
}
const boldy={id:8481557,name:'Matt Boldy',pos:'LW'}, other={id:123,name:'Testspelare',pos:'C'};
function setup({overrides={},cards=[]}={}){
  const nodes=new Map();
  const players=[boldy,other];
  const ctx=vm.createContext({
    overrides,cards,File,navigator:{},alert:assert.fail,refreshAll:()=>{},
    $:id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);},
    keyOf:player=>'nhl:'+player.id,
    byId:id=>players.find(player=>String(player.id)===String(id)),
    findNhl:value=>players.find(player=>player.id===value?.id||player.name===value),
    save:()=>{},savePositions:()=>{},
  });
  const api=vm.runInContext([
    section('const POSITIONS=','\n'),
    section('function savedCardFor(','\nfunction positionBadge('),
    section('function positionCorrectionRows(','\nfunction renderOverrides('),
    section('async function exportPositionCorrections(','\nasync function exportLineupTrials('),
    '({positionChoiceFor,setPosition,resetPosition,positionCorrectionRows,exportPositionCorrections})',
  ].join('\n'),ctx);
  return {...api,ctx};
}

test('shared default falls between local choices and the NHL position',()=>{
  const app=setup();
  assert.equal(app.positionChoiceFor(boldy).pos,'RW');
  assert.equal(app.positionChoiceFor(boldy).source,'Fantasy Stars');
  assert.equal(app.positionChoiceFor(other).pos,'C');
  assert.equal(setup({cards:[{...boldy,owned:true}]}).positionChoiceFor(boldy).source,'Sparat kort');
  assert.equal(setup({overrides:{'nhl:8481557':'C'}}).positionChoiceFor(boldy).pos,'C');
});

test('a deliberate NHL choice overrides the shared default and reset restores the default',()=>{
  const app=setup({cards:[{...boldy,owned:true}]});
  app.setPosition(String(boldy.id),'LW');
  assert.equal(app.ctx.overrides['nhl:8481557'],'LW');
  assert.equal(app.positionChoiceFor(boldy).pos,'LW');
  assert.equal(app.positionCorrectionRows()[0].position,'LW');
  app.resetPosition('nhl:8481557');
  assert.equal(app.ctx.overrides['nhl:8481557'],undefined);
  assert.equal(app.positionChoiceFor(boldy).pos,'RW');
  assert.equal(app.ctx.cards[0].pos,'RW');
});

test('export contains just eligible player IDs, names and positions without duplicate legacy entries',async()=>{
  const overrides={'nhl:8481557':'RW','Matt Boldy':'C','nhl:123':'C','nhl:999':'RW'};
  const app=setup({overrides});
  let file;
  app.ctx.deliverJsonFile=async value=>{file=value;return 'shared';};
  await app.exportPositionCorrections();
  assert.match(file.name,/^fantasy-stars-positioner-.*\.json$/);
  assert.deepEqual(JSON.parse(await file.text()),{format:'fantasy-stars-position-corrections',version:1,
    corrections:[{nhlId:'8481557',name:'Matt Boldy',position:'RW'}]});
  assert.equal(overrides['Matt Boldy'],'C');
});
