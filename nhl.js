import * as utils from './utils.js';

const TZ_NAME = process.env.TZ_NAME || 'America/New_York';
const API_BASE = 'https://api-web.nhle.com/v1';
const FETCH_TIMEOUT_MS = 5000;
const NO_GAME_TTL_MS = 60 * 60 * 1000;   // re-check the schedule hourly on days without a game
const ROSTER_RETRY_MS = 5 * 60 * 1000;   // after a failed roster fetch, wait before trying again

// Only today's lookup is kept; a new date replaces it
let today = { date: null, gameId: null, season: null, checkedAt: 0 };
let roster = [];
let rosterAttemptAt = 0;

// For tests only
export function _resetCache() {
  today = { date: null, gameId: null, season: null, checkedAt: 0 };
  roster = [];
  rosterAttemptAt = 0;
}

async function fetchJson(path) {
  const response = await fetch(`${API_BASE}${path}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`HTTP error! status: ${response.status} for ${path}`);
  }
  return response.json();
}

async function fetchTeamRoster(team, season) {
  const jsonData = await fetchJson(`/roster/${team}/${season}`);
  return [...jsonData.forwards, ...jsonData.defensemen, ...jsonData.goalies];
}

async function ensureRoster(team, season) {
  if (roster.length > 0 || Date.now() - rosterAttemptAt < ROSTER_RETRY_MS) {
    return;
  }
  rosterAttemptAt = Date.now();
  try {
    roster = await fetchTeamRoster(team, season);
  } catch (error) {
    utils.debugError("fetchTeamRoster: Error fetching or processing data:", error);
    roster = [];
  }
}

export async function fetchTodaysGameId(team) {
  const cDate = utils.getLocalDate(TZ_NAME);
  utils.debugLog(`Date: ${cDate}`);

  if (today.date === cDate) {
    if (today.gameId) {
      utils.debugLog("Game ID is cached!");
      await ensureRoster(team, today.season);
      return { status: 1, data: today.gameId };
    }
    if (Date.now() - today.checkedAt < NO_GAME_TTL_MS) {
      utils.debugLog("No game today (cached).");
      return { status: 0 };
    }
  }

  utils.debugLog("Game ID is not cached. Fetching...");
  let games;
  try {
    ({ games } = await fetchJson(`/club-schedule/${team}/week/now`));
  } catch (error) {
    // Not cached, so the next request tries again
    utils.debugError("fetchTodaysGameId: Error fetching or processing data:", error);
    return { status: 0 };
  }
  utils.debugLog(`Schedule Response: ${JSON.stringify(games, null, 2)}`);

  const game = games.find(g => g.gameDate === cDate);
  utils.debugLog(game);

  if (today.date !== cDate) {
    // New day: refresh the roster too, in case of trades or call-ups
    roster = [];
    rosterAttemptAt = 0;
  }
  today = { date: cDate, gameId: game ? String(game.id) : null, season: game?.season ?? null, checkedAt: Date.now() };

  if (!game) {
    utils.debugLog("No game found for today.");
    return { status: 0 };
  }

  await ensureRoster(team, today.season);
  return { status: 1, data: today.gameId };
}

export function getSweaterNumber(playerId, roster) {
  const player = roster.find(player => player.id === playerId);
  return player ? player.sweaterNumber : null;
}

function mapAssist(assist) {
  return {
    name: `${assist.firstName.default} ${assist.lastName.default}`,
    firstName: assist.firstName.default,
    lastName: assist.lastName.default,
    number: String(assist.sweaterNumber)
  };
}

export async function getGoalAnnouncement(gameId, announceName, team) {
  try {
    const jsonData = await fetchJson(`/gamecenter/${gameId}/landing`);

    utils.debugLog(`Game State: ${jsonData.gameState}`);

    // OFF only, not FINAL: FINAL is set the instant an OT winner goes in, and that goal still needs announcing
    if (jsonData.gameState === 'OFF') {
      return { status: "GAME_OVER", data: "" };
    }

    if (!['LIVE', 'CRIT', 'FINAL'].includes(jsonData.gameState)) {
      return { status: "NOT_STARTED", data: "" };
    }

    // Only the latest period is checked on purpose: earlier-period goals would replay stale announcements in HA
    const mostRecentGoal = jsonData.summary?.scoring?.at(-1)?.goals?.at(-1) ?? null;
    if (mostRecentGoal === null) {
      return { status: "NO_GOALS", data: "" };
    }

    if (mostRecentGoal.teamAbbrev.default !== team) {
      return { status: "OPPOSING_GOAL", data: "" };
    }

    utils.debugLog(`mostRecentGoal: ${JSON.stringify(mostRecentGoal, null, 2)}`);

    const postseason = jsonData.gameType === 3;
    const playerGoalSnip = postseason ? "goal of the playoffs" : "goal of the season";

    const goalFirst = mostRecentGoal.firstName.default;
    const goalLast = mostRecentGoal.lastName.default;
    const goalSweater = getSweaterNumber(mostRecentGoal.playerId, roster);
    const goalCountRaw = mostRecentGoal.goalsToDate;
    const goalCount = `${goalCountRaw}${utils.getOrdinal(goalCountRaw)}`;
    const scoredBy = `${goalFirst} ${goalLast}`;
    const scorerPhrase = goalSweater != null ? `number ${goalSweater}, ${scoredBy}` : scoredBy;
    const ppg = mostRecentGoal.strength === "pp";
    const shg = mostRecentGoal.strength === "sh";
    const pTime = utils.timeToSpeech(mostRecentGoal.timeInPeriod);

    const announcePrefix = ppg
      ? `${announceName}, power play goal`
      : shg
        ? `${announceName} goal, short handed`
        : `${announceName} goal`;
    const shortPrefix = ppg ? 'PPG: ' : shg ? 'SHG: ' : '';

    let fullAnnounce;
    let shortText;
    const numAssists = mostRecentGoal.assists.length;

    if (numAssists === 2) {
      const [a0, a1] = mostRecentGoal.assists;
      const assist1 = `number ${a0.sweaterNumber} ${a0.firstName.default} ${a0.lastName.default}`;
      const assist2 = `number ${a1.sweaterNumber} ${a1.firstName.default} ${a1.lastName.default}`;
      fullAnnounce = `${announcePrefix}, scored by ${scorerPhrase}. Assisted by ${assist1} and ${assist2}. Time of the goal ${pTime}... That's ${goalLast}'s ${goalCount} ${playerGoalSnip} from ${a0.lastName.default} and ${a1.lastName.default}, at ${pTime}.`;
      shortText = `${shortPrefix}${goalLast} (${goalCount}), ${a0.lastName.default} & ${a1.lastName.default} (A) @ ${mostRecentGoal.timeInPeriod}`;
    } else if (numAssists === 1) {
      const [a0] = mostRecentGoal.assists;
      const assist1 = `number ${a0.sweaterNumber} ${a0.firstName.default} ${a0.lastName.default}`;
      fullAnnounce = `${announcePrefix}, scored by ${scorerPhrase}. Assisted by ${assist1}. Time of the goal ${pTime}. ${goalLast}'s ${goalCount} ${playerGoalSnip} from ${a0.lastName.default} at ${pTime}.`;
      shortText = `${shortPrefix}${goalLast} (${goalCount}), ${a0.lastName.default} (A) @ ${mostRecentGoal.timeInPeriod}`;
    } else {
      const unassistedPrefix = ppg
        ? `${announceName}, power play goal, an unassisted goal`
        : shg
          ? `${announceName} goal, an unassisted short handed goal`
          : `${announceName} goal, an unassisted goal`;
      fullAnnounce = `${unassistedPrefix}, scored by ${scorerPhrase}. Time of the goal ${pTime}. That's ${goalLast}'s ${goalCount} ${playerGoalSnip} at ${pTime}.`;
      shortText = `${shortPrefix}${goalLast} (${goalCount}) @ ${mostRecentGoal.timeInPeriod}`;
    }

    const data = {
      announcement: fullAnnounce,
      shortText,
      name: scoredBy,
      firstName: goalFirst,
      lastName: goalLast,
      number: goalSweater != null ? String(goalSweater) : "",
      timeOfGoal: mostRecentGoal.timeInPeriod,
      goalNumber: goalCount,
      assists: mostRecentGoal.assists.map(mapAssist)
    };

    utils.debugLog(data);
    return { status: "GOAL", data };
  } catch (error) {
    utils.debugError("getGoalAnnouncement: Error fetching or processing data:", error);
    return { status: "ERROR", data: {} };
  }
}
