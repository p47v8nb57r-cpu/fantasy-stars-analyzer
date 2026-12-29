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

test('Hagel carryover blocks Flex without a Sunday preview and yields to newer comeback evidence',()=>{
  const player={id:8479542,team:'TBL',lastPlayed:'2026-11-27'};
  const data={recentInjuries:{[player.id]:{team:'TBL',date:'2026-12-10',source:sourceUrl,
    published:'2026-12-10T18:00:00Z',state:'out'}}};
  class FixedDate extends Date {
    static now(){return Date.parse('2026-12-11T20:00:00Z');}
  }
  const api=vm.runInNewContext([
    section('const validNhlReport=', '\n'),
    section('function gamePlayerAvailability(', '\nfunction availabilityReportTime('),
    section('function lineupAbsenceReason(', '\nfunction rankLineupPlayers('),
    '({playerAvailabilityForMatch,lineupAbsenceReason})',
  ].join('\n'),{lineupData:data,teamCards:[],Date:FixedDate,lineupAvailabilityLabel:()=>''});
  const evidence=api.playerAvailabilityForMatch(player,null);
  assert.equal(evidence.recentInjury,true);
  assert.equal(api.lineupAbsenceReason(player,evidence),'Senast rapporterad skadad');
  const projection={source:sourceUrl,players:{},projected:[String(player.id)],published:'2026-12-09T18:00:00Z'};
  assert.equal(api.playerAvailabilityForMatch(player,projection).recentInjury,true);
  projection.published='2026-12-11T19:00:00Z';
  const comeback=api.playerAvailabilityForMatch(player,projection);
  assert.equal(comeback.returning,true);
  assert.equal(api.lineupAbsenceReason(player,comeback),'');
  assert.equal(api.playerAvailabilityForMatch({...player,lastPlayed:'2026-12-11'},null),null);
});

test('Robertson is excluded on official between-game injury news, including with an older matchup report',()=>{
  const player={id:8480027,team:'DAL',lastPlayed:'2026-12-22'};
  const injury={kind:'news',team:'DAL',date:'2026-12-26',source:'https://www.nhl.com/news/dallas-stars-jason-robertson-mikko-rantanen-injury-status-update-december-26-2026',published:'2026-12-26T18:18:00Z',updated:'2026-12-26T21:20:43.914Z',state:'out'};
  const data={recentInjuries:{[player.id]:injury}};
  class FixedDate extends Date {static now(){return Date.parse('2026-12-27T12:00:00Z');}}
  const api=vm.runInNewContext([
    section('const validNhlReport=', '\n'),
    section('function gamePlayerAvailability(', '\nfunction availabilityReportTime('),
    section('function lineupAbsenceReason(', '\nfunction rankLineupPlayers('),
    '({playerAvailabilityForMatch,availabilityExcludesPlayer,lineupAbsenceReason})',
  ].join('\n'),{lineupData:data,teamCards:[],Date:FixedDate,lineupAvailabilityLabel:status=>status.state});
  const evidence=api.playerAvailabilityForMatch(player,null);
  assert.equal(evidence.status.state,'out');assert.equal(evidence.status.reason,'injured');
  assert.equal(api.availabilityExcludesPlayer(evidence),true);
  assert.equal(api.lineupAbsenceReason(player,evidence),'out');
  const old={source:sourceUrl,players:{[player.id]:{state:'uncertain',reason:'explicit'}},published:'2026-12-25T18:00:00Z'};
  assert.equal(api.playerAvailabilityForMatch(player,old).status.state,'out');
  const newer={source:sourceUrl,players:{},projected:[String(player.id)],published:'2026-12-27T11:00:00Z'};
  assert.equal(api.playerAvailabilityForMatch(player,newer).returning,true);
  assert.equal(api.playerAvailabilityForMatch({...player,lastPlayed:'2026-12-27'},null),null);
  assert.equal(api.playerAvailabilityForMatch({...player,lastPlayed:'2026-12-26'},null).status.state,'out');
  assert.equal(api.playerAvailabilityForMatch({...player,team:'MTL'},null),null);
});

test('confirmed comeback clears older reports but preserves a new injury after puck drop',()=>{
  const player={id:8479345,team:'WSH',lastPlayed:'2026-12-28',lastPlayedStart:'2026-12-29T00:00:00Z'};
  const injury={team:'WSH',kind:'news',date:'2026-12-26',source:sourceUrl,published:'2026-12-26T17:14:20Z',state:'out'};
  const data={recentInjuries:{[player.id]:injury}};
  class FixedDate extends Date {static now(){return Date.parse('2026-12-29T08:00:00Z');}}
  const api=vm.runInNewContext([
    section('const validNhlReport=', '\n'),
    section('function gamePlayerAvailability(', '\nfunction availabilityReportTime('),
    '({playerAvailabilityForMatch})',
  ].join('\n'),{lineupData:data,teamCards:[],Date:FixedDate});
  const oldReport={source:sourceUrl,players:{[player.id]:{state:'out',reason:'injured'}},published:'2026-12-28T18:00:00Z'};
  assert.equal(api.playerAvailabilityForMatch(player,oldReport),null);
  injury.date='2026-12-28'; injury.updated='2026-12-29T04:30:00Z';
  assert.equal(api.playerAvailabilityForMatch(player,oldReport).status.state,'out');
});
