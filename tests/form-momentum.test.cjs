const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
const start=source.indexOf('function formMomentum(');
const {formMomentum,renderFormMomentumDetail}=vm.runInNewContext(source.slice(start,source.indexOf('function renderFormIndicator(',start))+'\n({formMomentum,renderFormMomentumDetail})',{gameFpts:(game,w)=>game.value*w.s,fmt:String,esc:String,lineupForecastSigned:String});
function fixture(values,season=21,games=25,weight=1){return [{games},{season,weights:{s:weight},sample:values.map(value=>({value}))}];}
test('Nelson form identifies sustained improvement, excludes the recent sample from baseline',()=>{
 const trend=formMomentum(...fixture([4,51,38,31,61]));
 assert.equal(trend.average,37);assert.equal(trend.reference,17);assert.equal(trend.up,4);assert.equal(trend.label,'Formraket');
 assert.equal(trend.priorGames,20);assert.equal(trend.strong,true);
});
test('one extreme performance does not qualify, negative trend and minimum sample are explicit',()=>{
 assert.equal(formMomentum(...fixture([10,10,10,10,100],20)).strong,false);
 assert.equal(formMomentum(...fixture([5,6,6,7,5],20)).label,'Svag form');
 assert.equal(formMomentum(...fixture([31,32,33,34],25)),null);
 assert.equal(formMomentum(...fixture([31,32,33,34,35],25,12)),null);
 assert.match(renderFormMomentumDetail(...fixture([31,32],25)),/minst fem aktuella matcher/);
});
test('ten-game window can change trend, individual training preserves comparison and excludes missing sample',()=>{
 const five=formMomentum(...fixture([30,31,30,31,30],20,35));
 const ten=formMomentum(...fixture([8,8,8,8,8,30,31,30,31,30],20,35));
 assert.equal(five.label,'Formraket');assert.equal(ten.strong,false);
 const trained=formMomentum(...fixture([30,31,30,31,30],40,35,2));
 assert.equal(trained.delta,five.delta*2);
 assert.equal(formMomentum(...fixture([1,2,3,4,NaN],20)),null);
});
