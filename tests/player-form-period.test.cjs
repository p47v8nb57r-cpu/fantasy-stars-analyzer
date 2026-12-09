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
const teamCards = [];
const { selectedPlayerForm, playerForm, readPlayerFormPeriod, formContext, formScoreText, levelWeights } = vm.runInNewContext([
  section('const fmt=', '\n'),
  section('const levelWeights=', '\nfunction categoryTrainingLabel('),
  section('const PLAYER_FORM_PERIOD_KEY=', '\nconst normalizeFormGames='),
  section('const calc=', '\nfunction cardScore('),
  section('function lineupComeback(', '\nfunction formPeriodControl('),
  section('function formContext(', '\nfunction formIndicator('),
  '({selectedPlayerForm,playerForm,readPlayerFormPeriod,formContext,formScoreText,levelWeights})',
].join('\n'), {
  localStorage: {getItem:()=>null}, teamCards,
  longMatchAbsence: player=>player?.inactive, savedCardFor: player=>player.card,
});
const game=(day,shots)=>({
  gameId:day,date:`2026-11-${String(day).padStart(2,'0')}`,goals:0,assists:0,shots,hits:0,blocks:0,
});
function player(period, card) {
  const formGames=period.map(([day,shots])=>game(day,shots));
  return {team:'SEA',games:20,goals:0,assists:0,shots:30,hits:0,blocks:0,
    formGames,last5:formGames.slice(-5),card};
}
test('5 and 10 reverse rank with identical per-category weights and leave the forecast form alone',()=>{
  const a=player(Array.from({length:10},(_,i)=>[i+1,i<5?0:4]),{categoryTraining:{s:'silver'}});
  const b=player(Array.from({length:10},(_,i)=>[i+1,3]),{categoryTraining:{s:'silver'}});
  const before=JSON.stringify(playerForm(a,levelWeights.gold));
  assert.equal(selectedPlayerForm(a,levelWeights.gold,5).form,12);
  assert.equal(selectedPlayerForm(b,levelWeights.gold,5).form,9);
  assert.equal(selectedPlayerForm(a,levelWeights.gold,10).form,6);
  assert.equal(selectedPlayerForm(b,levelWeights.gold,10).form,9);
  assert.equal(JSON.stringify(playerForm(a,levelWeights.gold)),before);
});
test('window counts incomplete appearances and preserves actual zero scores',()=>{
  const p=player(Array.from({length:11},(_,i)=>[i+1,i===0?100:i<4?null:0]));
  const form=selectedPlayerForm(p,levelWeights.gold,10);
  assert.equal(form.form,0);
  assert.equal(formContext(form),'7 av 10 matcher');
  p.formGames=[game(11,null)];
  const missing=selectedPlayerForm(p,levelWeights.gold,10);
  assert.equal(missing.value,null);
  assert.equal(formScoreText(missing),'Saknar underlag');
  delete p.formGames;
  assert.equal(formContext(selectedPlayerForm(p,levelWeights.gold,10)),'5 av 10 matcher');
});
test('comeback never uses pre-return matches for counts or ranking',()=>{
  teamCards.push({code:'SEA',last5:[{date:'2026-11-12'}]});
  try {
    const p=player([[1,10],[2,10],[3,10],[20,1],[21,1]]);
    const form=selectedPlayerForm(p,levelWeights.gold,10);
    assert.deepEqual(Array.from(form.sample, row=>row.date),['2026-11-20','2026-11-21']);
    assert.equal(form.form,4);
    assert.match(formContext(form),/^2 av 10 matcher efter comeback/);
    p.inactive=true;
    assert.equal(selectedPlayerForm(p,levelWeights.gold,10).value,null);
  } finally {teamCards.pop();}
});
test('only the persisted value 10 changes the default window',()=>{
  for(const value of [null,'4','5','invalid'])assert.equal(readPlayerFormPeriod({getItem:()=>value}),5);
  assert.equal(readPlayerFormPeriod({getItem:()=> '10'}),10);
});

test('ten-match form uses confirmed team dates when a comeback is older than the team card window',()=>{
  const p=player([[1,10],[2,10],[20,1],[21,1],[22,1],[23,1],[24,1],[25,1]]);
  p.recentGameDates=p.last5.map(game=>game.date);
  p.formTeamDates=new Set(['2026-11-12']);
  const form=selectedPlayerForm(p,levelWeights.gold,10);
  assert.equal(form.sample.length,6);
  assert.equal(form.form,4);
  assert.equal(playerForm(p,levelWeights.gold).comeback,null);
});
