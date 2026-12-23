// Build the frozen 50% interval calibration for each of the 4^5 supported training profiles.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const rows = JSON.parse(fs.readFileSync(process.argv[2]));
const train = rows.filter(row => row.date < '2026-12-07');
const test = rows.filter(row => row.date >= '2026-12-07');
const dot = (v, w) => v.reduce((sum, n, i) => sum + n*w[i], 0);
const quantile = (v,q) => {
  const i = (v.length-1)*q, lo = Math.floor(i);
  return v[lo] + (v[Math.ceil(i)]-v[lo])*(i-lo);
};
const table = [], metrics = [];
for (let index=0; index<1024; index++) {
  const w = [7,4,1,1,1].map((base, i) => base + ((index >> (2*(4-i))) & 3));
  const errors = train.map(row => dot(row.residual,w)).sort((a,b) => a-b);
  const low = Math.round(100*quantile(errors,.25))/100;
  const high = Math.round(100*quantile(errors,.75))/100;
  assert.ok(low<0 && high>0);
  table.push([low,high]);
  let covered=0, below=0, above=0;
  for (const row of test) {
    const prediction = dot(row.forecast,w), error = dot(row.residual,w);
    if (error < Math.max(-prediction,low)) below++;
    else if (error > high) above++;
    else covered++;
  }
  metrics.push({index,weights:w,coverage:covered/test.length,below:below/test.length,above:above/test.length,low,high});
}
const best = metrics.reduce((a,b)=>a.coverage>b.coverage?a:b);
const worst = metrics.reduce((a,b)=>a.coverage<b.coverage?a:b);
console.log(JSON.stringify({train:train.length,test:test.length,table,metrics:{best,worst,uniform:[0,341,682,1023].map(i=>metrics[i])}}));
