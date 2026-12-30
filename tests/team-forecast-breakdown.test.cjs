const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const offset = source.indexOf(start);
  return source.slice(offset, source.indexOf(end, offset + start.length));
}
const { teamCardScore, teamForecastBreakdown, teamForecastContribution } = vm.runInNewContext([
  section('const teamCardWeights=', '\nfunction teamForm('),
  section('const teamForecastCategories=', '\nfunction renderTeamComparison('),
  '({teamCardScore,teamForecastBreakdown,teamForecastContribution})'
].join('\n'), {esc:String});

test('all six projected components use the existing FPTS formula and sum to the forecast',()=>{
  const projection={win:.6,ppg:1.2,shg:0,against:2.5,shutout:.1,saves:27};
  const row={projection,score:teamCardScore(projection)};
  const parts=teamForecastBreakdown(row);
  assert.equal(parts.win.points,3);
  assert.equal(parts.win.quantity,'60 %');
  assert.equal(parts.against.points,-10);
  assert.equal(parts.shutout.points,.5);
  assert.equal(parts.saves.points,27);
  assert.equal(parts.shg.points,0);
  assert.equal(Object.values(parts).reduce((sum,p)=>sum+p.points,0),row.score);
  assert.match(teamForecastContribution(parts.against),/team-fpts-negative/);
  assert.match(teamForecastContribution(parts.shg),/>0 FPTS</);
  assert.match(teamForecastContribution({quantity:'0',points:-0}),/>0 FPTS</);
});
test('missing or incomplete forecasts cannot be mistaken for zero',()=>{
  assert.equal(teamForecastBreakdown(undefined),null);
  assert.equal(teamForecastBreakdown({score:0,projection:{win:0}}),null);
  assert.equal(teamForecastBreakdown({score:NaN}),null);
  assert.match(teamForecastContribution(undefined),/>–</);
});
