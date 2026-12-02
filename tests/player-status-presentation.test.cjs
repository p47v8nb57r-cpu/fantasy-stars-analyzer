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
const { playerAvailabilityBadge } = vm.runInNewContext([
  section('function lineupAvailabilityLabel(', '\nfunction lineupGameReport('),
  section('function availabilityReportTime(', '\nfunction renderNhlFreshness('),
  '({playerAvailabilityBadge})',
].join('\n'), { esc: String, nextPlayerAvailability: () => null, longMatchAbsence: player => player?.absence });

const sourceUrl = 'https://www.nhl.com/news/match-preview';
const published = '2026-12-03T19:00:00Z';
const updated = '2026-12-03T20:00:00Z';

test('distinguishes confirmed, uncertain and preliminary statuses with report provenance', () => {
  const confirmed = playerAvailabilityBadge({}, {source:sourceUrl,published,updated,status:{state:'out',reason:'injured'}});
  assert.match(confirmed, /OUT · Skadad · bekräftad frånvaro/);
  assert.match(confirmed, /Uppdaterad <time datetime="2026-12-03T20:00:00.000Z">/);
  assert.match(confirmed, /svensk tid/);
  assert.ok(confirmed.includes(sourceUrl));
  const uncertain = playerAvailabilityBadge({}, {source:sourceUrl,published,updated:'invalid',status:{state:'uncertain'}});
  assert.match(uncertain, /Osäker spelstatus/);
  assert.match(uncertain, /Publicerad <time/);
  const projected = playerAvailabilityBadge({}, {source:sourceUrl,published,projected:true});
  assert.match(projected, /preliminär uppställning/);
  assert.doesNotMatch(projected, /bekräftad/);
});

test('historic injuries and match absence keep their own meaning', () => {
  const previous = playerAvailabilityBadge({}, {source:sourceUrl,published,recentInjury:true,state:'out'});
  assert.match(previous, /Tidigare OUT-besked/);
  assert.match(previous, /Nästa match obekräftad/);
  const inferred = playerAvailabilityBadge({absence:'2026-10-10'});
  assert.match(inferred, /Bedömning från NHL-matchhistorik/);
  assert.doesNotMatch(inferred, /NHL-rapport|<time/);
});

test('missing source, report time and unknown status are distinct', () => {
  assert.match(playerAvailabilityBadge({}), /Spelstatus okänd/);
  assert.doesNotMatch(playerAvailabilityBadge({}), /Rapporttid saknas/);
  assert.match(playerAvailabilityBadge({}, {source:sourceUrl,projected:true,published:'2026-12-03'}), /Rapporttid saknas/);
  assert.doesNotMatch(playerAvailabilityBadge({}, {source:'https://example.com',projected:true}), /href=/);
  assert.match(playerAvailabilityBadge({rosterStatus:'outside'}), /NHL:s truppdata/);
});
