// Refit residual quartiles after conservative individual variability scaling.
// Calibration through Dec 6, validation Dec 7–22, later December games held separately.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const rows=JSON.parse(fs.readFileSync(process.argv[2]));
const app=fs.readFileSync(process.argv[3],'utf8');
const baseline=JSON.parse(app.match(/const lineupIntervalCalibration=(\[[\s\S]*?\n\]);/)[1].replace(/,\s*\]/g,']'));
assert.ok(baseline.length===1024&&baseline.every(row=>row.length===2),'Pass the 4.9.6 baseline app as the second input');
const train=rows.filter(r=>r.date<'2026-12-07');
const validation=rows.filter(r=>r.date>='2026-12-07'&&r.date<='2026-12-22');
const later=rows.filter(r=>r.date>'2026-12-22');
const strength=16;
const dot=(a,b)=>{let result=0;for(let i=0;i<a.length;i++)result+=a[i]*b[i];return result;};
function quantile(values,q){const i=(values.length-1)*q,lo=Math.floor(i);return values[lo]+(values[Math.ceil(i)]-values[lo])*(i-lo);}
const round=(n,places=2)=>Number(n.toFixed(places));
function scale(row,variance,referenceForecast){
  const df=row.count-1;
  return Math.sqrt((df*row.variance/variance+strength*Math.max(.25,row.forecast/referenceForecast))/(df+strength));
}
function metrics(rows,bounds){
  let covered=0,loss=0,width=0;
  for(const row of rows){
    const [low,high]=bounds(row),actual=row.forecast+row.residual;
    if(low<=actual&&actual<=high)covered++;
    width+=high-low;
    loss+=high-low+4*(Math.max(0,low-actual)+Math.max(0,actual-high));
  }
  return {coverage:covered/rows.length,score:loss/rows.length,width:width/rows.length};
}
const table=[], results=[];
for(let index=0;index<1024;index++){
  const w=[7,4,1,1,1].map((base,i)=>base+((index>>(2*(4-i)))&3));
  const products=[];
  for(let i=0;i<5;i++)for(let j=i;j<5;j++)products.push(w[i]*w[j]);
  const weighted=r=>({forecast:dot(r.forecast,w),residual:dot(r.residual,w),variance:Math.max(0,dot(r.covariance,products)),count:r.riskCount});
  const history=train.map(weighted),test=validation.map(weighted),last=later.map(weighted);
  const variance=round(history.reduce((s,r)=>s+r.variance,0)/history.length,4);
  const referenceForecast=round(history.reduce((s,r)=>s+r.forecast,0)/history.length,4);
  assert.ok(variance>0&&referenceForecast>0);
  const errors=history.map(r=>r.residual/scale(r,variance,referenceForecast)).sort((a,b)=>a-b);
  const low=round(quantile(errors,.25)),high=round(quantile(errors,.75));
  assert.ok(low<0&&high>0);
  table.push([low,high,variance,referenceForecast]);
  const band=r=>[Math.max(0,r.forecast+low*scale(r,variance,referenceForecast)),Math.max(0,r.forecast+high*scale(r,variance,referenceForecast))];
  const oldBand=r=>baseline[index].map(offset=>Math.max(0,r.forecast+offset));
  results.push({index,weights:w,validation:{old:metrics(test,oldBand),new:metrics(test,band)},later:{old:metrics(last,oldBand),new:metrics(last,band)}});
}
const summarize=period=>({improved:results.filter(r=>r[period].new.score<r[period].old.score).length,coverageRange:[Math.min(...results.map(r=>r[period].new.coverage)),Math.max(...results.map(r=>r[period].new.coverage))],meanScoreDelta:results.reduce((s,r)=>s+r[period].new.score-r[period].old.score,0)/results.length});
console.log(JSON.stringify({train:train.length,validation:validation.length,later:later.length,strength,table,summary:{validation:summarize('validation'),later:summarize('later')},uniform:[0,341,682,1023].map(i=>results[i]),results}));
