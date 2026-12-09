const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const offset = source.indexOf(start);
  const limit = source.indexOf(end, offset + start.length);
  assert.ok(offset >= 0 && limit > offset);
  return source.slice(offset, limit);
}
const { formIndicator, renderFormIndicator } = vm.runInNewContext([
  section('const fmt=', '\n'),
  section('function forecastDifference(', '\nfunction renderLineupHistory('),
  section('function formScoreText(', '\nfunction formPeriodControl('),
  section('function formIndicator(', '\nfunction lineupForecastRange('),
  '({formIndicator,renderFormIndicator})',
].join('\n'), { esc: String });

test('Nelson form uses the five observed scores relative to his season average', () => {
  const sample = [4, 51, 38, 31, 61];
  const form = sample.reduce((sum, score) => sum + score, 0) / sample.length;
  const result = formIndicator(21, form, sample.length);
  assert.equal(result.difference, '+16 FPTS/match (+76,2 %)');
  assert.equal(result.sample, '5 av 5 matcher');
  assert.equal(result.direction, 'Över säsongssnittet');
});

test('comeback reports the smaller sample separately from the weighted form', () => {
  const markup = renderFormIndicator({ season:20, form:30, sample:[1, 2], weight:0.24,
    comeback:{returned:'2026-12-01',played:2}, value:22.4 });
  assert.match(markup, /2 av 5 matcher efter comeback 2026-12-01/);
  assert.match(markup, /\+10 FPTS\/match \(\+50 %\)/);
  assert.match(markup, /Viktad form efter comeback: 22,4 FPTS\/match · 24 % formvikt/);
});

test('missing sample and zero season baseline do not manufacture a percentage', () => {
  assert.equal(formIndicator(0, 3, 1).difference, '+3 FPTS/match');
  assert.equal(formIndicator(null, 3, 1).direction, 'Jämförelse saknas');
  assert.equal(formIndicator(25, null, 0).sample, 'Inga kompletta matcher i aktuellt formunderlag');
  assert.equal(formIndicator(25, 20, 3).direction, 'Under säsongssnittet');
});
