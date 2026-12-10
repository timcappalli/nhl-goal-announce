import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as nhl from '../nhl.js';
import { getLocalDate } from '../utils.js';

const TODAY = getLocalDate(process.env.TZ_NAME || 'America/New_York');
const realFetch = globalThis.fetch;

// --- fixtures (trimmed to the fields the app reads) ---

const name = s => ({ default: s });
const player = (id, first, last, sweaterNumber) => ({ id, playerId: id, firstName: name(first), lastName: name(last), sweaterNumber });

const ROSTER = {
  forwards: [player(1, 'David', 'Pastrnak', 88), player(2, 'Pavel', 'Zacha', 18)],
  defensemen: [player(3, 'Charlie', 'McAvoy', 73)],
  goalies: [player(4, 'Jeremy', 'Swayman', 1)]
};

const schedule = gameDate => ({ games: [{ id: 2026020502, season: 20262027, gameDate }] });

function goal({ team = 'BOS', strength = 'ev', assists = [], time = '12:34', goalsToDate = 3 } = {}) {
  return {
    teamAbbrev: name(team), playerId: 1, firstName: name('David'), lastName: name('Pastrnak'),
    goalsToDate, strength, timeInPeriod: time,
    assists: assists.map(([first, last, num]) => ({ firstName: name(first), lastName: name(last), sweaterNumber: num }))
  };
}

const landing = (gameState, goals = [], extra = {}) => ({ gameState, gameType: 2, summary: { scoring: [{ goals }] }, ...extra });

// --- fetch stub: routes by URL, records calls ---

let calls;
function stubFetch(routes) {
  calls = [];
  globalThis.fetch = mock.fn(async (url, opts) => {
    calls.push({ url, opts });
    const key = Object.keys(routes).find(k => url.includes(k));
    const body = key ? routes[key] : undefined;
    if (body instanceof Error) throw body;
    if (body === undefined || body?.status) return { ok: false, status: body?.status ?? 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  });
}
const callsTo = part => calls.filter(c => c.url.includes(part)).length;

beforeEach(() => nhl._resetCache());
afterEach(() => { globalThis.fetch = realFetch; mock.timers.reset(); });

// --- fetchTodaysGameId ---

test('finds today\'s game and loads the roster', async () => {
  stubFetch({ '/club-schedule/': schedule(TODAY), '/roster/': ROSTER });
  assert.deepEqual(await nhl.fetchTodaysGameId('BOS'), { status: 1, data: '2026020502' });
  assert.equal(callsTo('/roster/BOS/20262027'), 1);
});

test('every NHL API call has a timeout signal', async () => {
  stubFetch({ '/club-schedule/': schedule(TODAY), '/roster/': ROSTER, '/landing': landing('LIVE') });
  await nhl.fetchTodaysGameId('BOS');
  await nhl.getGoalAnnouncement('2026020502', 'Boston', 'BOS');
  assert.equal(calls.length, 3);
  for (const c of calls) assert.ok(c.opts?.signal instanceof AbortSignal, `${c.url} has no signal`);
});

test('a cached game ID makes no further API calls', async () => {
  stubFetch({ '/club-schedule/': schedule(TODAY), '/roster/': ROSTER });
  await nhl.fetchTodaysGameId('BOS');
  await nhl.fetchTodaysGameId('BOS');
  assert.equal(calls.length, 2);
});

test('no game today is cached for an hour', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  stubFetch({ '/club-schedule/': schedule('1999-01-01') });
  assert.deepEqual(await nhl.fetchTodaysGameId('BOS'), { status: 0 });
  await nhl.fetchTodaysGameId('BOS');
  assert.equal(callsTo('/club-schedule/'), 1);

  mock.timers.tick(60 * 60 * 1000 + 1);
  await nhl.fetchTodaysGameId('BOS');
  assert.equal(callsTo('/club-schedule/'), 2);
});

test('a failed schedule fetch is not cached', async () => {
  stubFetch({ '/club-schedule/': { status: 503 } });
  assert.deepEqual(await nhl.fetchTodaysGameId('BOS'), { status: 0 });
  await nhl.fetchTodaysGameId('BOS');
  assert.equal(callsTo('/club-schedule/'), 2);
});

test('a timed-out request counts as a failure', async () => {
  stubFetch({ '/club-schedule/': new DOMException('The operation timed out.', 'TimeoutError') });
  assert.deepEqual(await nhl.fetchTodaysGameId('BOS'), { status: 0 });
});

test('a failed roster fetch keeps the game and retries after 5 minutes', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  stubFetch({ '/club-schedule/': schedule(TODAY), '/roster/': { status: 500 } });
  assert.deepEqual(await nhl.fetchTodaysGameId('BOS'), { status: 1, data: '2026020502' });
  await nhl.fetchTodaysGameId('BOS');
  assert.equal(callsTo('/club-schedule/'), 1, 'schedule is not refetched');
  assert.equal(callsTo('/roster/'), 1, 'roster retry waits');

  mock.timers.tick(5 * 60 * 1000 + 1);
  await nhl.fetchTodaysGameId('BOS');
  assert.equal(callsTo('/roster/'), 2);
});

// --- getGoalAnnouncement ---

async function announce(landingBody, { withRoster = true } = {}) {
  stubFetch({ '/club-schedule/': schedule(TODAY), '/roster/': withRoster ? ROSTER : { status: 500 }, '/landing': landingBody });
  await nhl.fetchTodaysGameId('BOS');
  return nhl.getGoalAnnouncement('2026020502', 'Boston', 'BOS');
}

test('status for each game state', async () => {
  const expected = { FUT: 'NOT_STARTED', PRE: 'NOT_STARTED', LIVE: 'GOAL', CRIT: 'GOAL', FINAL: 'GOAL', OFF: 'GAME_OVER' };
  for (const [state, status] of Object.entries(expected)) {
    nhl._resetCache();
    assert.equal((await announce(landing(state, [goal()]))).status, status, state);
  }
});

test('missing scoring data is NO_GOALS, not ERROR', async () => {
  for (const body of [{ gameState: 'LIVE' }, { gameState: 'LIVE', summary: {} }, { gameState: 'LIVE', summary: { scoring: [] } }, landing('LIVE', [])]) {
    nhl._resetCache();
    assert.deepEqual(await announce(body), { status: 'NO_GOALS', data: '' });
  }
});

test('only the latest period is checked (intentional)', async () => {
  const body = { gameState: 'LIVE', gameType: 2, summary: { scoring: [{ goals: [goal()] }, { goals: [] }] } };
  assert.equal((await announce(body)).status, 'NO_GOALS');
});

test('opposing team scored last', async () => {
  assert.deepEqual(await announce(landing('LIVE', [goal(), goal({ team: 'TBL' })])), { status: 'OPPOSING_GOAL', data: '' });
});

test('unassisted even-strength goal', async () => {
  const { status, data } = await announce(landing('LIVE', [goal()]));
  assert.equal(status, 'GOAL');
  assert.equal(data.announcement, "Boston goal, an unassisted goal, scored by number 88, David Pastrnak. Time of the goal 12:34. That's Pastrnak's 3rd goal of the season at 12:34.");
  assert.equal(data.shortText, 'Pastrnak (3rd) @ 12:34');
  assert.equal(data.number, '88');
  assert.deepEqual(data.assists, []);
});

test('power play goal with two assists', async () => {
  const g = goal({ strength: 'pp', assists: [['Pavel', 'Zacha', 18], ['Charlie', 'McAvoy', 73]] });
  const { data } = await announce(landing('LIVE', [g]));
  assert.equal(data.announcement, "Boston, power play goal, scored by number 88, David Pastrnak. Assisted by number 18 Pavel Zacha and number 73 Charlie McAvoy. Time of the goal 12:34... That's Pastrnak's 3rd goal of the season from Zacha and McAvoy, at 12:34.");
  assert.equal(data.shortText, 'PPG: Pastrnak (3rd), Zacha & McAvoy (A) @ 12:34');
  assert.deepEqual(data.assists.map(a => a.number), ['18', '73']);
});

test('short-handed goal with one assist', async () => {
  const g = goal({ strength: 'sh', assists: [['Pavel', 'Zacha', 18]], time: '05:00', goalsToDate: 21 });
  const { data } = await announce(landing('LIVE', [g]));
  assert.equal(data.announcement, "Boston goal, short handed, scored by number 88, David Pastrnak. Assisted by number 18 Pavel Zacha. Time of the goal 5 minutes. Pastrnak's 21st goal of the season from Zacha at 5 minutes.");
  assert.equal(data.shortText, 'SHG: Pastrnak (21st), Zacha (A) @ 05:00');
});

test('playoff games say "goal of the playoffs"', async () => {
  const { data } = await announce(landing('LIVE', [goal()], { gameType: 3 }));
  assert.match(data.announcement, /3rd goal of the playoffs/);
});

test('unknown sweater number is left out, not "null"', async () => {
  const { data } = await announce(landing('LIVE', [goal()]), { withRoster: false });
  assert.match(data.announcement, /scored by David Pastrnak\./);
  assert.doesNotMatch(data.announcement, /null/);
  assert.equal(data.number, '');
});

test('landing fetch failure is ERROR', async () => {
  assert.deepEqual(await announce({ status: 500 }), { status: 'ERROR', data: {} });
});
