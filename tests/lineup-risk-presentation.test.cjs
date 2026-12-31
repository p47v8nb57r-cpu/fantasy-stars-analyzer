const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
const start=source.indexOf('function lineupForecastLabel(');
const {lineupRiskProfile,lineupRiskBenchmark,renderLineupRisk,lineupRiskSummary}=vm.runInNewContext(source.slice(start,source.indexOf('const skaterForecastModel=',start))+'\n({lineupRiskProfile,lineupRiskBenchmark,renderLineupRisk,lineupRiskSummary})',{esc:String,fmt:n=>n.toFixed(1)});
const row=(id,low,normal,high,pos='D')=>({player:{id},pos,score:normal,forecastRange:{low,high,games:10}});
test('risk profile uses existing asymmetric scenarios and position-specific median',()=>{
 const a=row(1,20,30,36),b=row(2,10,30,40),c=row(3,25,30,41),d=row(4,0,30,90,'LW');
 const p=lineupRiskProfile(a);assert.equal(p.downside,10);assert.equal(p.upside,6);assert.equal(p.width,16);
 const bench=lineupRiskBenchmark(a,[a,b,c,d]);assert.equal(bench.median,23);assert.equal(bench.count,2);assert.equal(bench.relative,'Smalare');
 const html=renderLineupRisk(a,[a,b,c,d]);assert.match(html,/Försiktig/);assert.match(html,/−10.0/);assert.match(html,/\+6.0/);assert.match(html,/Smalare intervall/);
});
test('missing, zero and equal scenarios are distinct; too few peers give no benchmark',()=>{
 const a=row(1,0,0,0);assert.equal(lineupRiskProfile(a).width,0);assert.match(lineupRiskSummary(a),/Nedsida 0.0/);
 assert.equal(lineupRiskBenchmark(a,[a]),null);assert.match(renderLineupRisk(a,[a]),/För få jämförbara/);
 assert.equal(lineupRiskProfile({score:20,forecastRange:null}),null);assert.match(renderLineupRisk({score:20,forecastRange:null},[]),/minst 3 kompletta matcher/);
 assert.equal(lineupRiskProfile(row(1,25,20,30)),null);
});
