const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const app = readFileSync(resolve(__dirname, '../index.html'), 'utf8');

function appBlock(start, end) {
  const from = app.indexOf(start);
  assert.ok(from >= 0, start);
  const to = app.indexOf(end, from);
  assert.ok(to > from, end);
  return app.slice(from, to);
}

const { savedTeamResult } = runInNewContext([
  appBlock('const teamCardWeights=', '\nfunction teamForm('),
  appBlock('const finiteStats=', '\nfunction savedSkaterResult('),
  appBlock('function savedTeamResult(', '\nfunction savedLineupOutcomeRows('),
  '({ savedTeamResult });',
].join('\n'));

// https://www.nhl.com/scores/htmlreports/20262027/GS020425.HTM
test('Colorado–San Jose 2026-11-28 matches the 20 FPTS shown in Fantasy Stars', () => {
  const date = '2026-11-28';
  const gameId = 2026020425;
  const games = {
    [gameId]: { date, teams: { COL: [1, 0, 0, 3, 0, 27], SJS: [0, 0, 0, 5, 0, 22] } },
  };

  const result = savedTeamResult({ code: 'COL', gameId }, date, games);
  assert.equal(result.actual, 20);
  assert.equal(result.breakdown.win.points, 5);
  assert.equal(result.breakdown.saves.points, 27);
  assert.equal(result.breakdown.against.points, -12);
  assert.equal(Object.values(result.breakdown).reduce((sum, row) => sum + row.points, 0), result.actual);
  assert.equal(savedTeamResult({ code: 'COL' }, date, games).actual, 20);
  assert.equal(savedTeamResult({ code: 'SJS', gameId }, date, games).actual, 2);
});

test('a pending team outcome has no breakdown', () => {
  const result = savedTeamResult({ code: 'COL', gameId: 2026020425 }, '2026-11-28', {});
  assert.equal(result.actual, null);
  assert.equal(result.breakdown, undefined);
});

// Stats order: win, power-play goals, shorthanded goals, goalie GA, shutout, saves.
const previousGames = [
  // https://www.nhl.com/scores/htmlreports/20262027/GS020408.HTM
  { id: 2026020408, date: '2026-11-27', opponent: 'Minnesota', stats: [1, 0, 0, 3, 0, 19], score: 12 },
  // https://www.nhl.com/scores/htmlreports/20262027/GS020397.HTM
  { id: 2026020397, date: '2026-11-25', opponent: 'Montreal', stats: [1, 2, 0, 0, 1, 28], score: 40 },
  // https://www.nhl.com/scores/htmlreports/20262027/GS020301.HTM
  { id: 2026020301, date: '2026-11-12', opponent: 'Ottawa', stats: [0, 2, 1, 4, 0, 22], score: 10 },
];

for (const { id, date, opponent, stats, score } of previousGames) {
  test(`Colorado vs ${opponent} on ${date} yields ${score} FPTS`, () => {
    const games = { [id]: { date, teams: { COL: stats } } };
    const result = savedTeamResult({ code: 'COL', gameId: id }, date, games);
    assert.equal(result.actual, score);
    assert.equal(result.status, '');
  });
}
