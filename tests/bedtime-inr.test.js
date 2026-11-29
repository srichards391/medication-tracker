// Tests for v4.0: the bedtime slot, INR-dosed meds (warfarin / Coumadin), and syncing with a
// device still running v3.2. Run from the repo root with:  node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../sync-core.js');
const v32 = require('./fixtures/sync-core-v3.2.js'); // the exact sync core shipped in v3.2
const { medListState } = require('./fixtures/med-list.js');

const { newMed, editSchedule, scheduleOn, slotMeds, doseOn, reminderBody, scheduleSummary, merge, reconcile, migrate,
  canonical, logKey, slotDayKey, inrWeekFields, inrHistory, inrCheckNote, inrMeds, weeklyMg, parseMg, mgText, SLOT_IDS } = core;

const same = (a, b) => assert.equal(canonical(a), canonical(b));
const clone = (x) => JSON.parse(JSON.stringify(x));
const NOW = new Date('2026-11-29T17:00:00.000Z');
const TODAY = '2026-11-29'; // a Sunday
const ENTERED = new Date('2026-10-01T14:00:00Z');
const taken = (iso, dose) => ({ takenAt: iso, updatedAt: iso, ...(dose ? { dose } : {}) });
const state = (meds, logs = {}, settings = {}) => migrate({ meds, logs, settings });

// Neutral names: this repo is public.
const sleepy = () => newMed('sleep', { name: 'Bedtime-only', doses: { morning: null, afternoon: null, evening: null, bedtime: '10 mg' } }, 0, TODAY, ENTERED);
const dinnerAndBed = () => newMed('db', { name: 'Dinner-and-bed', doses: { morning: null, afternoon: null, evening: '5 mg', bedtime: '2 mg' } }, 1, TODAY, ENTERED);
const daily = () => newMed('daily', { name: 'Dinner-daily', doses: { morning: null, afternoon: null, evening: '10 mg' } }, 2, TODAY, ENTERED);
const warfarin = () => ({ ...newMed('wf', { name: 'Thinner', doses: { morning: null, afternoon: null, evening: ['8 mg', '6 mg', '6 mg', '6 mg', '8 mg', '6 mg', '6 mg'] } }, 3, TODAY, ENTERED), inr: true });

// ---------- bedtime slot ----------

test('a bedtime med is due at bedtime and nowhere else', () => {
  const s = state([sleepy(), daily()]);
  assert.deepEqual(slotMeds(s, 'bedtime', TODAY).map((x) => [x.med.id, x.dose]), [['sleep', '10 mg']]);
  for (const slot of ['morning', 'afternoon', 'evening']) assert.ok(!slotMeds(s, slot, TODAY).some((x) => x.med.id === 'sleep'), slot);
  assert.equal(scheduleSummary(scheduleOn(sleepy(), TODAY)), '10 mg · Bedtime');
  assert.equal(scheduleSummary(scheduleOn(dinnerAndBed(), TODAY)), '5 mg dinner · 2 mg bedtime');
});

test('the bedtime reminder reads naturally', () => {
  const s = state([sleepy(), daily()]);
  assert.equal(reminderBody(s, 'bedtime', TODAY), 'At bedtime: Bedtime-only 10 mg. Tap to log.');
  s.logs[logKey(TODAY, 'bedtime', 'sleep')] = taken('2026-11-30T04:31:00.000Z', '10 mg');
  assert.equal(reminderBody(s, 'bedtime', TODAY), 'All bedtime meds already logged.');
  assert.equal(reminderBody(state([daily()]), 'bedtime', TODAY), 'No bedtime meds scheduled today.');
});

test('bedtime defaults to 11:30 PM and old settings pick it up without losing anything', () => {
  const s = migrate({ meds: [], logs: {}, settings: { breakfast: '07:30', afternoon: '13:00', dinner: '19:00', updatedAt: '2026-10-01T00:00:00.000Z' } });
  assert.equal(s.settings.bedtime, '23:30');
  assert.equal(s.settings.inrNextCheck, '');
  assert.deepEqual([s.settings.breakfast, s.settings.afternoon, s.settings.dinner, s.settings.updatedAt], ['07:30', '13:00', '19:00', '2026-10-01T00:00:00.000Z']);
});

test('moving a med from dinner to bedtime starts on the chosen day; earlier days and logs keep dinner', () => {
  const s = state([daily()]);
  s.logs[logKey('2026-11-28', 'evening', 'daily')] = taken('2026-11-28T23:10:00.000Z', '10 mg');
  const moved = editSchedule(s.meds[0], '2026-11-29', { doses: { morning: null, afternoon: null, evening: null, bedtime: '10 mg' } }, TODAY, NOW);
  const after = { ...s, meds: [moved] };
  assert.deepEqual(slotMeds(after, 'evening', '2026-11-28').map((x) => x.med.id), ['daily'], 'yesterday was dinner');
  assert.deepEqual(slotMeds(after, 'evening', TODAY), [], 'not dinner from today');
  assert.deepEqual(slotMeds(after, 'bedtime', TODAY).map((x) => [x.med.id, x.dose]), [['daily', '10 mg']]);
  assert.equal(after.logs[logKey('2026-11-28', 'evening', 'daily')].dose, '10 mg', 'the logged dose is untouched');
  assert.equal(moved.schedule.length, 2, 'both schedules are kept');
});

test('from midnight to 4 AM, bedtime means last night; other slots and other hours do not shift', () => {
  const at = (h, m = 0) => new Date(2026, 10, 30, h, m); // Nov 30, local time
  assert.equal(slotDayKey('bedtime', at(0, 20)), '2026-11-29');
  assert.equal(slotDayKey('bedtime', at(3, 59)), '2026-11-29');
  assert.equal(slotDayKey('bedtime', at(4, 0)), '2026-11-30');
  assert.equal(slotDayKey('bedtime', at(23, 30)), '2026-11-30');
  assert.equal(slotDayKey('evening', at(0, 20)), '2026-11-30');
  assert.equal(slotDayKey('bedtime', new Date(2027, 0, 1, 1, 0)), '2026-12-31', 'across a year');
});

// ---------- existing data ----------

test('the real med list from v3.2 comes through v4.0 with every dose, on every day and slot, unchanged', () => {
  const old = medListState(v32, ENTERED);
  old.logs[logKey('2026-11-26', 'evening', 'weekday')] = taken('2026-11-26T23:00:00.000Z', '8 mg');
  old.logs[logKey('2026-11-27', 'morning', 'splitA')] = taken('2026-11-27T13:00:00.000Z', '200 mg');
  const now = migrate(clone(old));
  assert.deepEqual(now.logs, old.logs, 'logs identical');
  assert.equal(now.meds.length, old.meds.length);
  for (let d = 0; d < 14; d++) {
    const day = core.addDayKey('2026-11-23', d);
    for (const slot of ['morning', 'afternoon', 'evening']) {
      assert.deepEqual(slotMeds(now, slot, day).map((x) => [x.med.id, x.dose]), v32.slotMeds(old, slot, day).map((x) => [x.med.id, x.dose]), `${day} ${slot}`);
    }
    assert.deepEqual(slotMeds(now, 'bedtime', day), [], 'nothing moves to bedtime by itself');
  }
  // And a v3.2 device reading the v4.0 copy sees the same as before.
  const back = v32.migrate(clone(now));
  for (const slot of ['morning', 'afternoon', 'evening']) assert.deepEqual(v32.slotMeds(back, slot, TODAY).map((x) => x.dose), v32.slotMeds(old, slot, TODAY).map((x) => x.dose));
});

// ---------- syncing with a device still on v3.2 ----------

test('a v3.2 device drops bedtime doses, but its copy never wins: bedtime survives the round trip', () => {
  const updated = state([sleepy(), dinnerAndBed(), daily(), warfarin()], {}, { inrNextCheck: '2026-12-03', bedtime: '23:00', updatedAt: '2026-11-20T00:00:00.000Z' });
  const old = v32.merge(v32.emptyState(), clone(updated));
  // The hazard, so this test notices if it ever stops being one.
  assert.equal(old.meds.find((m) => m.id === 'sleep').schedule[0].doses.bedtime, undefined, 'v3.2 drops the bedtime dose');
  assert.deepEqual(v32.slotMeds(old, 'evening', TODAY).map((x) => x.med.id).sort(), ['daily', 'db', 'wf'], 'v3.2 still shows dinner');
  // What it keeps: the INR flag and the new settings.
  assert.equal(old.meds.find((m) => m.id === 'wf').inr, true, 'v3.2 keeps the INR flag');
  assert.equal(old.settings.inrNextCheck, '2026-12-03', 'v3.2 keeps the INR check date');
  assert.equal(old.settings.bedtime, '23:00', 'v3.2 keeps the bedtime time');

  // The v3.2 device logs dinner and writes its whole stripped copy back.
  old.logs[logKey(TODAY, 'evening', 'daily')] = taken('2026-11-29T23:00:00.000Z', '10 mg');
  for (const [local, remote] of [[updated, old], [old, updated]]) {
    const r = reconcile(clone(local), clone(remote), NOW);
    assert.deepEqual(slotMeds(r.merged, 'bedtime', TODAY).map((x) => [x.med.id, x.dose]), [['sleep', '10 mg'], ['db', '2 mg']], 'bedtime doses survive');
    assert.deepEqual(slotMeds(r.merged, 'evening', TODAY).map((x) => [x.med.id, x.dose]), [['db', '5 mg'], ['daily', '10 mg'], ['wf', '8 mg']]);
    assert.ok(r.merged.logs[logKey(TODAY, 'evening', 'daily')].takenAt, 'the v3.2 log is kept');
    assert.equal(inrMeds(r.merged).length, 1);
    assert.equal(r.merged.settings.inrNextCheck, '2026-12-03');
  }
  same(merge(updated, clone(old)), merge(clone(old), updated));

  // Converges: once the full copy is on the gist, the v4.0 device has nothing more to write.
  const gist = reconcile(updated, clone(old), NOW).merged;
  assert.equal(reconcile(gist, clone(gist), NOW).remoteNeedsWrite, false);
});

test('after the Mac updates too, its old stripped copy merges into the full one', () => {
  const updated = state([sleepy(), dinnerAndBed()]);
  const stripped = migrate(clone(v32.merge(v32.emptyState(), clone(updated)))); // Mac's v3.2 copy, read by v4.0
  const r = merge(stripped, updated);
  assert.deepEqual(slotMeds(r, 'bedtime', TODAY).map((x) => x.dose), ['10 mg', '2 mg']);
  same(r, merge(updated, stripped));
});

// ---------- INR-dosed meds ----------

test('mg helpers read clinic doses', () => {
  assert.equal(parseMg('7.5'), 7.5);
  assert.equal(parseMg(' 5 mg '), 5);
  assert.equal(parseMg('0'), 0);
  assert.ok(Number.isNaN(parseMg('half')));
  assert.ok(Number.isNaN(parseMg('')));
  assert.equal(mgText(7.5), '7.5 mg');
  assert.equal(mgText(5), '5 mg');
  assert.equal(mgText(1.25), '1.25 mg');
  assert.equal(weeklyMg(['5 mg', '5 mg', '7.5 mg', '5 mg', '5 mg', '5 mg', '5 mg']), 37.5);
  assert.equal(weeklyMg(['5 mg', '1 tablet', '5 mg', '5 mg', '5 mg', '5 mg', '5 mg']), null);
});

test('a new weekly schedule after an INR check starts on its day; earlier days and logs keep the old doses', () => {
  const s = state([warfarin(), daily()]);
  s.logs[logKey('2026-11-26', 'evening', 'wf')] = taken('2026-11-26T23:00:00.000Z', '8 mg'); // Thursday
  //                         Sun Mon Tue  Wed Thu Fri Sat
  const fields = inrWeekFields('evening', [5, 5, 7.5, 5, 5, 5, 5]);
  const next = editSchedule(s.meds[0], '2026-12-01', fields, TODAY, NOW); // starts Tuesday
  const after = { ...s, meds: [next, s.meds[1]] };
  assert.equal(doseOn(scheduleOn(next, '2026-11-26'), '2026-11-26', 'evening'), '8 mg', 'last Thursday unchanged');
  assert.equal(doseOn(scheduleOn(next, '2026-11-30'), '2026-11-30', 'evening'), '6 mg', 'Monday before the change');
  assert.equal(doseOn(scheduleOn(next, '2026-12-01'), '2026-12-01', 'evening'), '7.5 mg', 'Tuesday on the new schedule');
  assert.equal(doseOn(scheduleOn(next, '2026-12-03'), '2026-12-03', 'evening'), '5 mg', 'Thursday on the new schedule');
  assert.equal(after.logs[logKey('2026-11-26', 'evening', 'wf')].dose, '8 mg');
  assert.equal(next.inr, true, 'the INR flag stays on');
});

test('the same dose every day is stored as one dose; a zero day is allowed', () => {
  assert.deepEqual(inrWeekFields('bedtime', [5, 5, 5, 5, 5, 5, 5]).doses, { morning: null, afternoon: null, evening: null, bedtime: '5 mg' });
  assert.deepEqual(inrWeekFields('evening', [0, 5, 5, 5, 5, 5, 5]).doses.evening[0], '0 mg');
  assert.throws(() => inrWeekFields('evening', [5, 5, 5]), /7 doses/);
  assert.throws(() => inrWeekFields('evening', [5, 5, 5, -1, 5, 5, 5]), /7 doses/);
  assert.throws(() => inrWeekFields('lunch', [5, 5, 5, 5, 5, 5, 5]), /unknown slot/);
});

test('history lists every schedule newest first, with start dates and what changed', () => {
  let m = warfarin();
  m = editSchedule(m, '2026-11-10', inrWeekFields('evening', [5, 5, 5, 5, 5, 5, 5]), TODAY, new Date('2026-11-10T15:00:00Z'));
  m = editSchedule(m, '2026-11-24', inrWeekFields('evening', [5, 5, 7.5, 5, 5, 5, 5]), TODAY, new Date('2026-11-24T15:00:00Z'));
  const h = inrHistory(m);
  assert.deepEqual(h.map((x) => [x.from, x.until]), [['2026-11-24', null], ['2026-11-10', '2026-11-23'], ['', '2026-11-09']]);
  assert.deepEqual(h[0].changes, [{ day: 2, from: '5 mg', to: '7.5 mg' }]);
  assert.equal(h[0].weeklyMg, 37.5);
  assert.equal(h[1].changes.length, 7, 'every day changed from the old 8/6 pattern');
  assert.deepEqual(h[1].changes.find((c) => c.day === 4), { day: 4, from: '8 mg', to: '5 mg' });
  assert.equal(h[2].first, true);
  assert.equal(h[2].weeklyMg, 46);
});

test('the Coumadin reminder names tonight\'s dose first; the day before a check it says so', () => {
  const s = state([warfarin(), daily()], {}, { inrNextCheck: '2026-11-30' });
  // Sunday: 8 mg.
  assert.equal(reminderBody(s, 'evening', TODAY), 'Thinner 8 mg tonight. Also with dinner: Dinner-daily 10 mg. Tap to log. INR check tomorrow.');
  s.logs[logKey(TODAY, 'evening', 'daily')] = taken('2026-11-29T23:00:00.000Z', '10 mg');
  assert.equal(reminderBody(s, 'evening', TODAY), 'Thinner 8 mg tonight. Tap to log. INR check tomorrow.');
  assert.equal(reminderBody(s, 'morning', TODAY), 'No breakfast meds scheduled today. INR check tomorrow.');
  assert.equal(reminderBody(s, 'morning', '2026-11-30'), 'No breakfast meds scheduled today. INR check today.');
  assert.equal(reminderBody(s, 'evening', '2026-12-01'), 'Thinner 6 mg tonight. Also with dinner: Dinner-daily 10 mg. Tap to log.', 'nothing once it has passed');
  // At bedtime it's still "tonight", and a 0 mg day says there's no dose.
  const bed = { ...warfarin(), schedule: [] };
  const zero = editSchedule(bed, '', inrWeekFields('bedtime', [0, 5, 5, 5, 5, 5, 5]), TODAY, NOW);
  const z = state([zero]);
  assert.equal(reminderBody(z, 'bedtime', TODAY), 'Thinner: no dose tonight (0 mg). Tap to log.');
  assert.equal(reminderBody(z, 'bedtime', '2026-11-30'), 'Thinner 5 mg tonight. Tap to log.');
});

test('inrCheckNote ignores blank and malformed dates', () => {
  assert.equal(inrCheckNote({ inrNextCheck: '' }, TODAY), '');
  assert.equal(inrCheckNote({ inrNextCheck: 'soon' }, TODAY), '');
  assert.equal(inrCheckNote({}, TODAY), '');
  assert.equal(inrCheckNote({ inrNextCheck: '2027-01-01' }, '2026-12-31'), 'INR check tomorrow.');
});

test('every slot the app knows is one the core knows', () => {
  assert.deepEqual(SLOT_IDS, ['morning', 'afternoon', 'evening', 'bedtime']);
  const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'app.js'), 'utf8');
  for (const id of SLOT_IDS) assert.match(app, new RegExp(`id: '${id}'`), `app.js has a ${id} slot`);
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  for (const id of SLOT_IDS) assert.match(html, new RegExp(`name="${id}"`), `the med form has a ${id} checkbox`);
});
