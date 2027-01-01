const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
const start=source.indexOf('function lineupMatchingStrategies(');
const {lineupMatchingStrategies}=vm.runInNewContext(source.slice(start,source.indexOf('function renderLineupCurrentStrategy(',start))+'\n({lineupMatchingStrategies})',{lineupSlots:['D','D','RW','C','LW','Flex']});
const entries=ids=>ids.map(id=>({id,name:id}));
const current=entries(['a','b','c','d','e','f']);
const lineup={entries:current,picks:current,teamEntry:{code:'COL'}};
const plan=(id,players,score=20,teamCode='COL')=>({id,label:id,entries:entries(players),score,teamCode});
test('current lineup matches actual strategy, including identical players in multiple strategies',()=>{
 const plans=[plan('safe',['a','b','c','d','e','g']),plan('balanced',['a','b','c','d','e','f']),plan('offensive',['b','a','c','d','e','f'])];
 const result=lineupMatchingStrategies(lineup,plans);
 assert.equal(result.comparable,true);assert.equal(Array.from(result.matches,p=>p.id).join(','),'balanced,offensive');
 const next={...lineup,entries:plans[0].entries,picks:plans[0].entries};
 assert.equal(Array.from(lineupMatchingStrategies(next,plans).matches,p=>p.id).join(','),'safe');
});
test('custom, unavailable and incomplete plans are distinguished',()=>{
 assert.equal(lineupMatchingStrategies(lineup,[plan('safe',['a','b','c','d','e','g'])]).matches.length,0);
 assert.equal(lineupMatchingStrategies({...lineup,picks:[]},[plan('safe',['a','b','c','d','e','f'])]).comparable,false);
 assert.equal(lineupMatchingStrategies(lineup,[plan('safe',['a','b','c','d','e','f'],null)]).comparable,false);
 assert.equal(lineupMatchingStrategies(lineup,[plan('safe',['a','b','c','d','e','f'],20,'NYR')]).matches.length,0);
});
