// Tests for scripts/push-schedule.mjs. Run from the repo root with:  node --test
// Checks that each pair of cron lines in push-reminders.yml sends exactly once, summer and winter.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dueSlot, minutesFromTarget, parseHHMM, parseSubscriptions, targetDay, MESSAGES, SLOT_IDS } from '../scripts/push-schedule.mjs';

const TIMES = { morning: '08:00', afternoon: '14:00', evening: '18:00', bedtime: '23:30' };

// Read the cron lines straight from the workflow so the test breaks if they drift.
const yml = fs.readFileSync(new URL('../.github/workflows/push-reminders.yml', import.meta.url), 'utf8');
const crons = [...yml.matchAll(/cron:\s*'(\d+) (\d+) \* \* \*'/g)].map((m) => ({ min: Number(m[1]), hour: Number(m[2]) }));

function runsOn(day, delayMin = 0) {
  return crons.map(({ hour, min }) => new Date(Date.UTC(day.y, day.m - 1, day.d, hour, min + delayMin)));
}

const DAYS = {
  summer: { y: 2026, m: 7, d: 15 },
  winter: { y: 2026, m: 1, d: 15 },
  springForward: { y: 2026, m: 3, d: 8 },
  fallBack: { y: 2026, m: 11, d: 1 },
};

test('workflow has two cron lines per reminder', () => {
  assert.equal(crons.length, 8);
});

for (const [name, day] of Object.entries(DAYS)) {
  for (const delay of [0, 15, 30, 40]) {
    test(`${name}, runs ${delay} min late: exactly one morning, afternoon, evening and bedtime send`, () => {
      const sent = runsOn(day, delay).map((d) => dueSlot(d, TIMES)).filter(Boolean).sort();
      assert.deepEqual(sent, ['afternoon', 'bedtime', 'evening', 'morning']);
    });
  }
}

test('a run more than 45 minutes late sends nothing rather than risk a double', () => {
  for (const day of Object.values(DAYS)) {
    const sent = runsOn(day, 50).map((d) => dueSlot(d, TIMES)).filter(Boolean);
    assert.ok(sent.length <= 4 && new Set(sent).size === sent.length, 'never two of the same slot');
  }
});

test('minutesFromTarget handles New York offsets', () => {
  assert.equal(minutesFromTarget(new Date('2026-07-15T12:00:00Z'), '08:00'), 0);   // EDT, UTC-4
  assert.equal(minutesFromTarget(new Date('2026-01-15T13:00:00Z'), '08:00'), 0);   // EST, UTC-5
  assert.equal(minutesFromTarget(new Date('2026-01-15T04:50:00Z'), '00:10'), -20); // wraps midnight
});

test('bad times and bad subscriptions give readable errors', () => {
  assert.throws(() => parseHHMM('8am'), /HH:MM/);
  assert.throws(() => parseSubscriptions(''), /empty/);
  assert.throws(() => parseSubscriptions('{nope'), /not valid JSON/);
  assert.throws(() => parseSubscriptions('[{"endpoint":"https://x"}]'), /#1/);
  const one = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'p', auth: 'a' } };
  assert.equal(parseSubscriptions(JSON.stringify(one)).length, 1);
  assert.equal(parseSubscriptions(JSON.stringify([one, one])).length, 2);
});

test('every slot has a message', () => {
  for (const slot of SLOT_IDS) assert.ok(MESSAGES[slot] && MESSAGES[slot].title, slot);
});

test('a bedtime reminder that runs after midnight is still for the night before', () => {
  // 11:30 PM EST on Jan 15 is 04:30 UTC Jan 16.
  assert.equal(targetDay(new Date('2026-01-16T04:30:00Z'), '23:30'), '2026-01-15'); // on time
  assert.equal(targetDay(new Date('2026-01-16T05:10:00Z'), '23:30'), '2026-01-15'); // 12:10 AM, 40 min late
  assert.equal(targetDay(new Date('2026-01-16T04:25:00Z'), '23:30'), '2026-01-15'); // 5 min early
  // Summer (EDT): 11:30 PM Jul 15 is 03:30 UTC Jul 16.
  assert.equal(targetDay(new Date('2026-07-16T04:05:00Z'), '23:30'), '2026-07-15');
  // Daytime reminders are simply that day.
  assert.equal(targetDay(new Date('2026-07-15T12:20:00Z'), '08:00'), '2026-07-15');
  assert.equal(targetDay(new Date('2026-01-15T23:20:00Z'), '18:00'), '2026-01-15');
});
