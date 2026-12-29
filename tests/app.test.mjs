import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createApp, workoutTitle } from '../static/app.mjs';
import { DraftStore } from '../static/drafts.mjs';
import { choiceContainer, choose, listed, toggleList, type } from './fake-choice-field.mjs';
import { searchContainer, shown, tapOption, typeSearch } from './fake-exercise-search.mjs';

// Pin the device time zone so local-time assertions do not depend on the test machine.
// Central European Summer Time is UTC+2 until 25 October 2026, then UTC+1.
process.env.TZ = 'Europe/Prague';

const settle = () => new Promise((resolve) => setImmediate(resolve));
const response = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
function storage() {
  const data = new Map();
  return { get length() { return data.size; }, key: (i) => [...data.keys()][i],
    getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key) };
}
function node() {
  return { innerHTML: '', textContent: '', hidden: false, disabled: false, events: {},
    showModal() { this.open = true; }, close() { this.open = false; this.events.close?.(); },
    classList: { toggle() {}, add() {}, remove() {} }, addEventListener(event, callback) { this.events[event] = callback; },
    focus() { this.focused = true; }, setAttribute() {}, removeAttribute() {},
    querySelectorAll() {
      this.buttons = [...this.innerHTML.matchAll(/data-history-id="(\d+)"/g)].map((match) =>
        Object.assign(node(), { dataset: { historyId: match[1] } }));
      return this.buttons;
    },
  };
}

function setForm(setId, position) {
  const formNodes = { fieldset: node(), '.set-status': node(), '.remove-set': node(), '.set-retry': Object.assign(node(), { hidden: true }),
    '.fill-previous': node(), '[data-set-effort]': Object.assign(node(), { dataset: {} }),
    '[data-set-record]': Object.assign(node(), { hidden: true }) };
  const form = Object.assign(node(), {
    isConnected: true, dataset: { setId: String(setId), entryId: '3', setLabel: `set ${position}` },
    elements: { weight: Object.assign(node(), { value: '', attributes: { 'aria-label': `Bench Press, set ${position} weight in kilograms` },
      getAttribute(name) { return this.attributes[name]; }, setAttribute(name, value) { this.attributes[name] = value; } }),
    result: Object.assign(node(), { value: '', required: false }),
      completed: Object.assign(node(), { checked: false }) },
    querySelector: (selector) => formNodes[selector],
    checkValidity: () => !form.elements.result.required || form.elements.result.value !== '',
    reportValidity: () => form.checkValidity(), scrollIntoView() {},
    requestSubmit: () => form.events.submit({ preventDefault() {} }),
  });
  return form;
}

// Like a browser, expose the rendered Last workout button's data attributes as its dataset.
function readPreviousButton(form, html) {
  const match = html.match(/data-previous-weight="([^"]*)" data-previous-result="([^"]*)"/);
  if (match) form.querySelector('.fill-previous').dataset = { previousWeight: match[1], previousResult: match[2] };
}

// The harness workout started 2026-09-22 10:00 UTC; by default the clock reads 25 minutes later.
async function harness(disk = storage(), initialData = {}, { now = Date.parse('2026-09-22T10:25:00Z'), location } = {}) {
  // These tests drive every set form at once, as Pulse shows them; Pop is covered by the browser suite.
  if (!disk.getItem("gymdex:theme")) disk.setItem("gymdex:theme", "pulse");
  const nodes = Object.fromEntries(['#app', '#toast', '#sync-status', '#picker-results', 'main',
    '#muscle-group-filter', '#clear-muscle-group-filter', '#muscle-group-chip', '#open-picker', '#open-settings', '#open-history', '#open-progress', '#open-manage', '#cancel-workout', '#finish', '#add-gym-form', '#start-workout', '#create-exercise',
    '#rest-enabled', '#rest-controls', '#rest-duration', '#rest-clock', '#rest-status', '#rest-start', '#rest-pause', '#rest-stop',
    '#workout-elapsed', '#stale-banner', '#stale-finish', '#stale-keep']
    .map((key) => [key, node()]));
  const timers = new Map();
  const intervals = new Map();
  const clock = { now };
  let timerId = 0;
  const forms = [];
  const form = setForm(2, 1);
  forms.push(form);
  const list = { insertAdjacentHTML(_, html) {
    this.html = html;
    const [, id, position] = html.match(/data-set-id="(-?\d+)"[\s\S]*?data-set-type[^>]*>(\d+)/);
    const added = setForm(Number(id), Number(position));
    added.elements.weight.value = html.match(/name="weight"[^>]*value="([^"]*)"/)[1];
    added.elements.result.value = html.match(/name="result"[^>]*value="([^"]*)"/)[1];
    readPreviousButton(added, html);
    forms.push(added);
    this.lastElementChild = added;
  } };
  // Like a browser, each render creates fresh note textareas with the rendered text as their value.
  const rendered = { html: null, fields: [] };
  const noteFields = (html) => {
    if (rendered.html !== html) {
      rendered.html = html;
      rendered.fields = [...html.matchAll(/<textarea data-note-target="([^"]+)"[^>]*>([^<]*)<\/textarea>/g)]
        .map(([, target, value]) => Object.assign(node(), { dataset: { noteTarget: target }, value }));
    }
    return rendered.fields;
  };
  // Like a browser, the workout's set forms exist only while the rendered workout contains them;
  // forms appended by Add set live in their exercise's list.
  const isRendered = (item) => item.isConnected
    && (item !== form || nodes['#app'].innerHTML.includes(`data-set-id="${item.dataset.setId}"`));
  // The stale banner's Finish it is a finish button too when the rendered workout marks it as one.
  const finishButtons = () => [nodes['#finish'],
    ...(/id="stale-finish" data-finish-workout/.test(nodes['#app'].innerHTML) ? [nodes['#stale-finish']] : [])];
  const entryNode = { querySelector: (selector) => selector === '.sets-list' ? list : null };
  const addSetButton = Object.assign(node(), { dataset: { addSet: '3' }, closest: () => entryNode });
  const data = { gyms: [], active_workout: { id: 1, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' },
    workout_exercises: [{ id: 3, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell',
      previous_sets: [], sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] }], ...initialData };
  const env = {
    // Gymdex asks in its own confirmation sheet: some in-app browsers answer window.confirm() with false unseen.
    window: { localStorage: disk, location, history: { replaceState(state, title, url) { this.url = url; } }, addEventListener() {}, scrollTo(options) { this.scrollPosition = options; }, confirm: () => { throw new Error('window.confirm() is not used'); } },
    // Answers the confirmation sheet; tests replace it to record the questions and decline.
    ask: async () => true,
    // Answers the text sheet; tests replace it to name a routine through its submit().
    askText: async () => null,
    // Answers the choice sheet, such as a Set's Effort; undefined leaves it without a choice.
    choose: async () => undefined,
    navigator: { onLine: true },
    document: {
      visibilityState: 'visible', addEventListener() {},
      querySelector: (selector) => selector === '.set-form[data-dirty="true"]'
        ? forms.find((item) => isRendered(item) && item.dataset.dirty) ?? null : nodes[selector] ?? null,
      querySelectorAll: (selector) => {
        if (selector === '.set-form') return forms.filter(isRendered);
        if (selector === '.set-form[data-dirty="true"]') return forms.filter((item) => isRendered(item) && item.dataset.dirty);
        if (selector === '[data-add-set]') return form.isConnected ? [addSetButton] : [];
        if (selector === '[data-finish-workout]') return finishButtons();
        if (selector === '[data-finish-workout], #cancel-workout') return [...finishButtons(), nodes['#cancel-workout']];
        if (selector === '[data-note-target]') return noteFields(nodes['#app'].innerHTML);
        return [];
      },
    },
    setTimeout: (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (callback, delay) => { intervals.set(++timerId, { callback, delay }); return timerId; },
    clearInterval: (id) => intervals.delete(id), now: () => clock.now,
    fetch: async (path) => {
      if (path === '/api/bootstrap') return response(structuredClone(data));
      throw new Error('Offline');
    },
  };
  const app = createApp({ ...env, fetch: (...args) => env.fetch(...args), ask: (...args) => env.ask(...args),
    askText: (...args) => env.askText(...args), choose: (...args) => env.choose(...args) });
  await app.load();
  readPreviousButton(form, nodes['#app'].innerHTML);
  const noteField = (target) => env.document.querySelectorAll('[data-note-target]').find((field) => field.dataset.noteTarget === target);
  return { env, nodes, form, forms, list, addSetButton, disk, timers, intervals, clock, app, noteField };
}

function historyDOM(app) {
  const nodes = {};
  const dialog = node();
  dialog.querySelector = (selector) => nodes[selector] ??= node();
  dialog.showModal = () => { dialog.open = true; };
  dialog.remove = () => { dialog.removed = true; delete app.nodes['#history']; };
  dialog.close = () => { dialog.open = false; dialog.events.close(); };
  app.env.document.createElement = () => dialog;
  app.env.document.body = { append: () => { app.nodes['#history'] = dialog; } };
  return { dialog, nodes };
}

test('input events persist drafts and a new app restores them', async () => {
  const app = await harness();
  app.form.elements.weight.value = '12.5';
  app.form.elements.result.value = '8';
  app.form.events.input();
  const second = await harness(app.disk);
  assert.equal(second.form.elements.weight.value, '12.5');
  assert.equal(new DraftStore(() => second.disk).get(1, 2).assistance, false);
  assert.equal(second.form.dataset.dirty, 'true');
});

test('assisted variations label the weight Assist kg and save it as negative', async () => {
  const assistedEntry = { id: 3, variation_id: 18, exercise_name: 'Pull-up', variation_name: 'Assisted', equipment: 'Machine', assisted: 1,
    tracking_type: 'repetitions', previous_sets: [{ weight: -25, result: 8 }], sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] };
  const app = await harness(storage(), { workout_exercises: [assistedEntry] });
  const html = app.nodes['#app'].innerHTML;
  assert.match(html, /data-assisted="true"/);
  assert.match(html, /Assist kg <input name="weight"[^>]*aria-label="Assisted Pull-up, set 1 assistance in kilograms"/);
  assert.match(html, /Last workout: 25 kg assistance × 8 reps/);
  assert.doesNotMatch(html, /Assist kg is the counterweight/, 'the tracking hint lives in the ⋯ sheet');
  assert.match((await openExerciseMenu(app, 3)).html, /Repetitions\. Assist kg is the counterweight and is optional\./);
  app.env.document.querySelector('#close-picker')?.events.click?.();
  assert.doesNotMatch(html, /name="assistance"|Select Assistance/);
  const bodies = [];
  app.env.fetch = async (path, options) => { bodies.push(JSON.parse(options.body)); return response({ id: 2, position: 1, weight: -20, result: 8, completed: true }); };
  app.form.dataset.assisted = 'true';
  app.form.elements.weight.value = '20';
  app.form.elements.result.value = '8';
  app.form.elements.completed.checked = true;
  app.form.elements.completed.events.change();
  await settle();
  assert.deepEqual(bodies, [{ weight: -20, result: 8, completed: true }]);
});

test('earlier negative sets and restored assistance drafts stay assisted on unassisted variations', async () => {
  const legacy = await harness(storage(), { workout_exercises: [{ id: 3, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell', assisted: 0,
    previous_sets: [], sets: [{ id: 2, position: 1, weight: -10, result: 5, completed: true }] }] });
  assert.match(legacy.nodes['#app'].innerHTML, /data-assisted="true"[\s\S]*Assist kg <input name="weight"[^>]*value="10"/);
  const disk = storage();
  new DraftStore(() => disk).put(1, 2, { weight: '7.5', result: '', completed: false, assistance: true });
  const restored = await harness(disk);
  assert.match(restored.nodes['#app'].innerHTML, /data-assisted="true"/);
  const plain = await harness();
  assert.match(plain.nodes['#app'].innerHTML, /data-assisted="false"[\s\S]*>kg <input name="weight"/);
  // A number input would drop a decimal comma, so weight is text with the decimal keypad.
  assert.match(plain.nodes['#app'].innerHTML, /<input name="weight" type="text" inputmode="decimal" pattern="[^"]*\[\.,\][^"]*" autocomplete="off"/);
});

test('finish and cancel keep an acknowledged terminal state when bootstrap fails', async () => {
  for (const button of ['#finish', '#cancel-workout']) {
    const app = await harness();
    const ending = deferred();
    app.env.fetch = async (path) => {
      if (path.startsWith('/api/workouts/')) return ending.promise;
      throw new Error('Refresh unavailable');
    };
    const asked = [];
    app.env.ask = async (question, options) => { asked.push(options); return true; };
    const pending = app.nodes[button].events.click();
    assert.equal(app.nodes.main.inert, true);
    assert.equal(app.nodes[button].disabled, true);
    ending.resolve(response({ ok: true }));
    await pending;
    assert.deepEqual(asked, [button === '#finish' ? { confirmLabel: 'Finish', cancelLabel: 'Back' }
      : { confirmLabel: 'Cancel workout', danger: true }]);
    assert.match(app.nodes['#app'].innerHTML, /No active workout/);
    assert.equal(new DraftStore(() => app.disk).cachedWorkout().active_workout, null);
    assert.equal(app.nodes.main.inert, false);
  }
});

test('finish summary uses acknowledged set edits and survives a failed bootstrap refresh', async () => {
  const app = await harness();
  app.env.fetch = async (path, options) => {
    if (path === '/api/sets/2') return response({ id: 2, position: 1, ...JSON.parse(options.body) });
    if (path === '/api/workouts/1/complete') return response({ ok: true });
    throw new Error('Refresh unavailable');
  };
  app.form.elements.weight.value = '42.5';
  app.form.elements.result.value = '8';
  app.form.elements.completed.checked = true;
  app.form.events.input();
  await app.nodes['#finish'].events.click();
  assert.match(app.nodes['#app'].innerHTML, /Workout complete/);
  assert.match(app.nodes['#app'].innerHTML, /Home · 25 min/);
  assert.match(app.nodes['#app'].innerHTML, /1 exercise with completed sets · 1 completed set/);
  assert.deepEqual(app.env.window.scrollPosition, { top: 0, left: 0, behavior: 'instant' });
  assert.equal(new DraftStore(() => app.disk).cachedWorkout().active_workout, null);
});

test('a completed set that beats earlier bests is marked, unmarked when edited or uncompleted, and listed when finishing', async () => {
  const app = await harness(storage(), { workout_exercises: [{ id: 3, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell',
    previous_sets: [], record_bests: { '': { weight: 40, volume: 400, e1rm: 50 } },
    sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] }] });
  app.env.fetch = async (path, options) => {
    if (path === '/api/sets/2') return response({ id: 2, position: 1, ...JSON.parse(options.body) });
    if (path === '/api/workouts/1/complete') return response({ ok: true });
    throw new Error('Refresh unavailable');
  };
  const badge = app.form.querySelector('[data-set-record]');
  app.form.elements.weight.value = '42.5';
  app.form.elements.result.value = '8';
  assert.equal(badge.hidden, true);
  app.form.elements.completed.checked = true;
  app.form.elements.completed.events.change();
  await settle();
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, 'New best · Weight, Est. 1RM');
  // Unsaved edits hide it until they are saved; then it reflects the saved set.
  app.form.elements.weight.value = '30';
  app.form.events.input();
  assert.equal(badge.hidden, true);
  app.form.elements.completed.checked = false;
  app.form.elements.completed.events.change();
  await settle();
  assert.equal(badge.hidden, true, 'an uncompleted set is no record');
  app.form.elements.weight.value = '45';
  app.form.elements.completed.checked = true;
  app.form.elements.completed.events.change();
  await settle();
  assert.equal(badge.textContent, 'New best · Weight, Est. 1RM');
  await app.nodes['#finish'].events.click();
  const html = app.nodes['#app'].innerHTML;
  assert.match(html, /2 new bests/);
  assert.match(html, /Bench Press<\/span><span>Weight 45 kg \(was 40 kg\)/);
  assert.match(html, /Est\. 1RM 55\.9 kg \(was 50 kg\)/);
});

test('the finish summary lists no bests without earlier ones to beat', async () => {
  const app = await harness();
  app.env.fetch = async (path, options) => {
    if (path === '/api/sets/2') return response({ id: 2, position: 1, ...JSON.parse(options.body) });
    if (path === '/api/workouts/1/complete') return response({ ok: true });
    throw new Error('Refresh unavailable');
  };
  app.form.elements.weight.value = '100';
  app.form.elements.result.value = '5';
  app.form.elements.completed.checked = true;
  app.form.events.input();
  await app.nodes['#finish'].events.click();
  assert.match(app.nodes['#app'].innerHTML, /Workout complete/);
  assert.doesNotMatch(app.nodes['#app'].innerHTML, /new best/);
  assert.equal(app.form.querySelector('[data-set-record]').hidden, true);
});

test('Save as routine on the finish summary defaults to the trained Muscle Groups, or the Gym offline', async () => {
  for (const [history, expected] of [[{ workout: { id: 1, gym_id: 1, gym_name: 'Home', muscle_groups: ['Hamstrings', 'Glutes'] }, workout_exercises: [] }, 'Hamstrings & Glutes'], [null, 'Home']]) {
    const app = await harness();
    const requests = [];
    app.env.fetch = async (path, options) => {
      requests.push(path);
      if (path === '/api/sets/2') return response({ id: 2, position: 1, ...JSON.parse(options.body) });
      if (path === '/api/workouts/1/complete') return response({ ok: true });
      if (path === '/api/history/1' && history) return response(history);
      throw new Error('Refresh unavailable');
    };
    app.nodes['#summary-routine'] = node();
    app.form.elements.weight.value = '130';
    app.form.elements.result.value = '6';
    app.form.elements.completed.checked = true;
    app.form.events.input();
    await app.nodes['#finish'].events.click();
    await settle();
    assert.match(app.nodes['#app'].innerHTML, /Workout complete/);
    const asked = [];
    app.env.askText = async (question, options) => { asked.push([question, options.value]); return null; };
    await app.nodes['#summary-routine'].events.click();
    assert.ok(requests.includes('/api/history/1'));
    assert.deepEqual(asked, [['Save this workout as a routine at Home', expected]]);
  }
});

test('Save as routine offers to replace the routine that has the name, asks first, and replaces it in place', async () => {
  const app = await harness();
  const posts = [];
  app.env.fetch = async (path, options) => {
    if (path === '/api/sets/2') return response({ id: 2, position: 1, ...JSON.parse(options.body) });
    if (path === '/api/workouts/1/complete') return response({ ok: true });
    if (path === '/api/history/1') return response({ workout: { id: 1, gym_id: 1, gym_name: 'Home', muscle_groups: ['Back', 'Biceps'] }, workout_exercises: [] });
    if (path === '/api/history/1/routine') {
      const body = JSON.parse(options.body);
      posts.push(body);
      if (!body.replace) return response({ error: 'Home already has a routine named Back & Biceps.', existing_routine: { id: 7, name: 'Back & Biceps' } }, 409);
      return response({ id: 7, gym_id: 1, name: 'Back & Biceps', exercises: [{}, {}, {}], skipped: 0, replaced: true });
    }
    throw new Error('Refresh unavailable');
  };
  app.nodes['#summary-routine'] = node();
  app.form.elements.weight.value = '130';
  app.form.elements.result.value = '6';
  app.form.elements.completed.checked = true;
  app.form.events.input();
  await app.nodes['#finish'].events.click();
  await settle();
  const questions = [];
  app.env.ask = async (question, options) => { questions.push([question, options]); return true; };
  let opened = 0;
  app.env.askText = async (question, { value, submit, errorAction }) => {
    opened++;
    const refused = await submit(value).catch((error) => error);
    assert.equal(refused.message, 'Home already has a routine named Back & Biceps.');
    assert.equal(errorAction(new Error('Cannot reach the server.')), null, 'other errors offer nothing');
    const offer = errorAction(refused);
    assert.equal(offer.label, 'Replace routine');
    assert.equal(await offer.confirm(), true);
    return offer.run(value);
  };
  await Promise.all([app.nodes['#summary-routine'].events.click(), app.nodes['#summary-routine'].events.click()]);
  assert.equal(opened, 1, 'a second tap does not open a second sheet');
  assert.deepEqual(questions, [["Replace Back & Biceps? Its exercises will be replaced by this workout's.",
    { confirmLabel: 'Replace routine', cancelLabel: 'Keep', danger: true }]]);
  assert.deepEqual(posts, [{ name: 'Back & Biceps' }, { name: 'Back & Biceps', replace: true }]);
  assert.equal(app.nodes['#toast'].textContent, 'Routine Back & Biceps replaced with 3 exercises.');
});

test('a stalled HTTP save times out without disabling entry or discarding its draft', async () => {
  const app = await harness();
  app.form.elements.result.value = '8';
  app.form.events.input();
  app.env.fetch = (_, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  app.form.events.submit({ preventDefault() {} });
  [...app.timers.values()].find((timer) => timer.delay === 8000).callback();
  await settle();
  assert.equal(app.form.querySelector('fieldset').disabled, false);
  assert.equal(app.form.dataset.dirty, 'true');
  assert.equal(new DraftStore(() => app.disk).get(1, 2).result, '8');
  assert.match(app.form.querySelector('.set-status').textContent, /Will retry automatically/);
});

test('history paginates and filters without replacing the active form or draft', async () => {
  const app = await harness();
  app.form.elements.result.value = '9';
  app.form.events.input();
  const { dialog, nodes } = historyDOM(app);
  const urls = [];
  app.env.fetch = async (url) => {
    urls.push(url);
    const older = { id: 7, gym_name: 'Home', started_at: '2026-09-01 10:00:00', exercise_count: 1, completed_set_count: 1 };
    return response({ workouts: url.endsWith('offset=20') ? [older] : [], next_offset: urls.length === 1 ? 20 : null });
  };
  app.nodes['#open-history'].events.click();
  await settle();
  assert.equal(dialog.open, true);
  assert.equal(nodes['#history-next'].disabled, false);
  nodes['#history-next'].events.click();
  await settle();
  assert.equal(urls[1], '/api/history?offset=20');
  assert.equal(nodes['#history-previous'].disabled, false);
  // This Node form adapter supplies the same entries as a browser HTMLFormElement.
  const originalFormData = globalThis.FormData;
  globalThis.FormData = class { constructor() { return [['gym_id', '2'], ['start', '2026-09-21'], ['end', '2026-09-22']]; } };
  try { nodes['#history-filters'].events.submit({ preventDefault() {} }); }
  finally { globalThis.FormData = originalFormData; }
  await settle();
  // Local 21-22 September become the UTC instants of the phone's midnights.
  assert.equal(urls[2], '/api/history?gym_id=2&start=2026-09-20T22%3A00%3A00.000Z&end=2026-09-22T22%3A00%3A00.000Z&offset=0');
  assert.match(nodes['#history-message'].textContent, /No completed workouts/);
  nodes['#close-history'].events.click();
  assert.equal(dialog.removed, true);
  assert.equal(app.form.elements.result.value, '9');
  assert.equal(new DraftStore(() => app.disk).get(1, 2).result, '9');
  assert.ok(urls.every((url) => url.startsWith('/api/history?')));
});

test('history and the active workout show times in the device time zone', async () => {
  const app = await harness();
  // The harness workout started 2026-09-22 10:00 UTC, which is 12:00 in Prague.
  assert.match(app.nodes['#app'].innerHTML, /Started 12:00/);
  const { dialog, nodes } = historyDOM(app);
  // 23:30 UTC on 21 September is already 01:30 on 22 September in Prague.
  const workout = { id: 5, gym_id: 1, gym_name: 'Home', started_at: '2026-09-21 23:30:00', completed_at: '2026-09-22 10:00:00' };
  app.env.fetch = async (url) => response(url.includes('?')
    ? { workouts: [{ ...workout, exercise_count: 0, completed_set_count: 0 }], next_offset: null }
    : { workout, workout_exercises: [] });
  app.nodes['#open-history'].events.click();
  await settle();
  const listed = nodes['#history-results'].innerHTML;
  assert.match(listed, /22[^<]*1:30/);
  assert.doesNotMatch(listed, /11:30|23:30/);
  await nodes['#history-results'].buttons[0].events.click();
  const detail = nodes['#history-detail'].innerHTML;
  assert.match(detail, /Started [^<]*1:30[\s\S]*Finished [^<]*12:00/);
  assert.doesNotMatch(detail, /10:00|UTC/);
  assert.doesNotMatch(dialog.innerHTML, /UTC/);
});

test('history date filters cover whole local days across a daylight saving change', async () => {
  const app = await harness();
  const { nodes } = historyDOM(app);
  const urls = [];
  app.env.fetch = async (url) => { urls.push(url); return response({ workouts: [], next_offset: null }); };
  app.nodes['#open-history'].events.click();
  await settle();
  const originalFormData = globalThis.FormData;
  const submit = async (entries) => {
    globalThis.FormData = class { constructor() { return entries; } };
    try { nodes['#history-filters'].events.submit({ preventDefault() {} }); }
    finally { globalThis.FormData = originalFormData; }
    await settle();
    return new URLSearchParams(urls.at(-1).split('?')[1]);
  };
  // 25 October 2026 is 25 hours long in Prague: clocks go back from UTC+2 to UTC+1.
  let params = await submit([['gym_id', ''], ['start', '2026-10-25'], ['end', '2026-10-25']]);
  assert.equal(params.get('start'), '2026-10-24T22:00:00.000Z');
  assert.equal(params.get('end'), '2026-10-25T23:00:00.000Z');
  params = await submit([['gym_id', ''], ['start', ''], ['end', '2026-12-31']]);
  assert.equal(params.get('start'), '');
  assert.equal(params.get('end'), '2026-12-31T23:00:00.000Z');
});

test('history shows errors and ignores stale responses after filtering or closing', async () => {
  const app = await harness();
  const { dialog, nodes } = historyDOM(app);
  app.nodes['#open-history'].events.click();
  await settle();
  assert.match(nodes['#history-message'].textContent, /History requires a connection/);
  const old = deferred();
  app.env.fetch = () => old.promise;
  const originalFormData = globalThis.FormData;
  globalThis.FormData = class { constructor() { return []; } };
  try {
    nodes['#history-filters'].events.submit({ preventDefault() {} });
    app.env.fetch = async () => response({ workouts: [], next_offset: null });
    nodes['#history-filters'].events.submit({ preventDefault() {} });
    await settle();
    old.resolve(response({ workouts: [{ id: 99 }], next_offset: 20 }));
    await settle();
    assert.match(nodes['#history-message'].textContent, /No completed workouts/);
    assert.equal(nodes['#history-next'].disabled, true);
    const closing = deferred();
    app.env.fetch = () => closing.promise;
    nodes['#history-filters'].events.submit({ preventDefault() {} });
    dialog.close();
    closing.resolve(response({ workouts: [{ id: 99 }], next_offset: 20 }));
    await settle();
    assert.equal(nodes['#history-results'].innerHTML, '');
  } finally { globalThis.FormData = originalFormData; }
});

test('history detail escapes saved text and shows duration, assistance and unfinished sets', async () => {
  const app = await harness();
  const { nodes } = historyDOM(app);
  const workout = { id: 1, gym_name: '<img src=x>', started_at: '2026-09-22 10:00:00', completed_at: '2026-09-22 11:00:00' };
  const entry = { exercise_name: 'Plank', variation_name: 'Front Plank', equipment: 'Bodyweight',
    manufacturer: '<script>', label: 'A&B', tracking_type: 'duration',
    sets: [{ result: 60, weight: -12.5, completed: 1 }, { result: null, weight: null, completed: 0 }] };
  const detail = { workout, workout_exercises: [entry] };
  app.env.fetch = async (path) => response(path.includes('?') ? { workouts: [workout], next_offset: null } : detail);
  app.nodes['#open-history'].events.click();
  await settle();
  const button = nodes['#history-results'].buttons[0];
  button.events.click();
  await settle();
  const html = nodes['#history-detail'].innerHTML;
  for (const text of ['60 seconds', '12.5 kg assistance', 'Not completed', 'No result recorded', 'No weight recorded', '&lt;img src=x&gt;', '&lt;script&gt;', 'A&amp;B']) assert.ok(html.includes(text));
  assert.doesNotMatch(html, /<img|<script|set-form/);
  entry.tracking_type = 'repetitions';
  button.events.click();
  await settle();
  assert.match(nodes['#history-detail'].innerHTML, /60 reps/);
  entry.sets = [];
  button.events.click();
  await settle();
  assert.match(nodes['#history-detail'].innerHTML, /No sets recorded/);
  detail.workout_exercises = [];
  button.events.click();
  await settle();
  assert.match(nodes['#history-detail'].innerHTML, /No exercises recorded/);
  nodes['#history-back'].events.click();
  assert.equal(button.focused, true);
});

test('filtering exercise search changes only the results container', async () => {
  const app = await harness();
  const wrapper = node();
  wrapper.remove = () => { delete app.nodes['#picker']; };
  const search = Object.assign(node(), { value: '', setSelectionRange() {} });
  app.nodes['#exercise-search'] = search;
  app.nodes['#picker .sheet'] = node();
  app.nodes['#close-picker'] = node();
  app.env.document.createElement = () => wrapper;
  app.env.document.body = { append: () => { app.nodes['#picker'] = wrapper; } };
  app.env.fetch = async () => response({ recent: [], catalog: [{ id: 1, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: ['Barbell'] }] });
  await app.nodes['#open-picker'].events.click();
  const original = wrapper.innerHTML;
  search.events.input({ target: { value: 'Bench' } });
  assert.match(app.nodes['#picker-results'].innerHTML, /Bench Press/);
  search.events.input({ target: { value: 'no match' } });
  assert.match(app.nodes['#picker-results'].innerHTML, /No matches/);
  assert.equal(wrapper.innerHTML, original);
});

test('a valid completed set starts the optional rest timer while offline', async () => {
  const disk = storage();
  disk.setItem('gymdex:rest:v1', JSON.stringify({ enabled: true, duration: 30 }));
  const app = await harness(disk);
  app.env.navigator.onLine = false;
  app.form.elements.completed.checked = true;
  app.form.elements.completed.events.change();
  assert.equal(app.nodes['#rest-clock'].textContent, '0:30', 'an idle timer shows the chosen interval');
  assert.equal(app.nodes['#rest-status'].textContent, 'Ready after a completed set');
  app.form.elements.result.value = '8';
  app.form.elements.completed.events.change();
  assert.equal(app.nodes['#rest-clock'].textContent, '0:30');
  assert.equal(app.nodes['#rest-status'].textContent, 'Resting');
  app.nodes['#rest-pause'].events.click();
  assert.equal(app.nodes['#rest-status'].textContent, 'Paused');
  app.nodes['#rest-pause'].events.click();
  assert.equal(app.nodes['#rest-status'].textContent, 'Resting');
});

test('Done before the reps takes you to them and starts the rest once they are typed', async () => {
  const disk = storage();
  disk.setItem('gymdex:rest:v1', JSON.stringify({ enabled: true, duration: 30 }));
  const app = await harness(disk);
  app.form.elements.completed.checked = true;
  app.form.elements.completed.events.change();
  assert.equal(app.form.elements.result.focused, true);
  assert.equal(app.nodes['#rest-status'].textContent, 'Ready after a completed set');
  app.form.elements.result.value = '8';
  app.form.events.input();
  assert.equal(app.nodes['#rest-status'].textContent, 'Resting');
});

// A stand-in for the browser's Web Audio API that records what was played.
function fakeAudio() {
  const audio = { contexts: 0, resumes: 0, beeps: 0 };
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  audio.AudioContext = class {
    constructor() { audio.contexts += 1; this.state = 'suspended'; this.currentTime = 0; this.destination = {}; }
    resume() { audio.resumes += 1; this.state = 'running'; return Promise.resolve(); }
    createGain() { return { gain: param(), connect() {} }; }
    createOscillator() {
      return { frequency: param(), connect() {}, start: () => { audio.beeps += 1; }, stop() {} };
    }
  };
  return audio;
}

function runTimers(timers) {
  for (const [id, task] of [...timers]) { timers.delete(id); task.callback(); }
}

test('a finished rest plays a beep and vibrates after Done unlocks audio', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-09-22T10:30:00Z') });
  const disk = storage();
  disk.setItem('gymdex:rest:v1', JSON.stringify({ enabled: true, duration: 30 }));
  const app = await harness(disk);
  const audio = fakeAudio();
  const vibrations = [];
  app.env.window.AudioContext = audio.AudioContext;
  app.env.navigator.vibrate = (pattern) => { vibrations.push(pattern); return true; };
  app.env.navigator.onLine = false;
  app.form.elements.result.value = '8';
  app.form.elements.completed.checked = true;
  app.form.elements.completed.events.change();
  assert.equal(audio.resumes, 1);
  t.mock.timers.tick(29_000);
  runTimers(app.timers);
  assert.equal(audio.beeps, 0);
  assert.deepEqual(vibrations, []);
  t.mock.timers.tick(1_000);
  runTimers(app.timers);
  assert.equal(app.nodes['#rest-status'].textContent, 'Rest complete');
  assert.ok(audio.beeps > 0);
  assert.equal(vibrations.length, 1);
  assert.equal(audio.contexts, 1);
});

test('Start unlocks audio and a finished rest works without vibration support', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-09-22T10:30:00Z') });
  const disk = storage();
  disk.setItem('gymdex:rest:v1', JSON.stringify({ enabled: true, duration: 30 }));
  const app = await harness(disk);
  const audio = fakeAudio();
  app.env.window.webkitAudioContext = audio.AudioContext;
  app.nodes['#rest-start'].events.click();
  assert.equal(audio.resumes, 1);
  t.mock.timers.tick(30_000);
  runTimers(app.timers);
  assert.equal(app.nodes['#rest-status'].textContent, 'Rest complete');
  assert.ok(audio.beeps > 0);
});

test('a finished rest still completes when the browser has no Web Audio', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-09-22T10:30:00Z') });
  const disk = storage();
  disk.setItem('gymdex:rest:v1', JSON.stringify({ enabled: true, duration: 30 }));
  const app = await harness(disk);
  app.nodes['#rest-start'].events.click();
  t.mock.timers.tick(30_000);
  runTimers(app.timers);
  assert.equal(app.nodes['#rest-status'].textContent, 'Rest complete');
});

// Stand-ins for the elements of the picker sheet, which Add exercise and Edit manufacturer / machine open.
function pickerSheet(app) {
  const wrapper = node();
  wrapper.remove = () => { delete app.nodes['#picker']; };
  const sheet = node();
  const customForm = Object.assign(node(), { querySelector: () => node() });
  const sheetNodes = {
    '#back-to-picker': node(), '#close-picker': node(), '#custom-exercise-form': customForm,
    '[name="name"]': Object.assign(node(), { value: '' }), '#add-equipment': node(), '#equipment-chips': node(),
    '#variation-field': choiceContainer(), '#equipment-choice': choiceContainer(), '#variation-help': node(),
  };
  sheet.querySelector = (selector) => sheetNodes[selector];
  Object.assign(app.nodes, { '#picker .sheet': sheet, '#exercise-search': Object.assign(node(), { value: '', setSelectionRange() {} }),
    '#muscle-group-filter': Object.assign(node(), { value: '' }), '#clear-muscle-group-filter': node(), '#muscle-group-chip': node(),
    '#close-picker': node(), '#back-to-picker': node(), '#configuration-form': Object.assign(node(), { querySelector: () => node() }),
    '#manufacturer-field': choiceContainer(), '#machine-label-field': choiceContainer() });
  app.env.document.createElement = () => wrapper;
  app.env.document.body = { append: () => { app.nodes['#picker'] = wrapper; } };
  return { sheet, sheetNodes, customForm };
}

// Opens the picker with the catalog response and returns the sheet's stand-in elements.
async function openPickerSheet(app, catalog, respond = () => { throw new Error('Unexpected request'); }) {
  const { sheet, sheetNodes, customForm } = pickerSheet(app);
  const requests = [];
  app.env.fetch = async (path, options) => {
    requests.push([path, options]);
    if (path.startsWith('/api/catalog')) return response(structuredClone(catalog));
    return respond(path, options);
  };
  await app.nodes['#open-picker'].events.click();
  return { sheet, sheetNodes, customForm, requests };
}

test('Muscle Group and search intersect across Catalog and all saved choices, and Clear retains text', async () => {
  const app = await harness();
  const catalog = { muscle_groups: ['Chest', 'Back', 'Shoulders', 'Abs'], catalog: [
    { id: 1, exercise_name: 'Row', variation_name: 'Seated', equipment: ['Cable'], muscle_groups: ['Back'] },
    { id: 2, exercise_name: 'Squat', variation_name: 'Back Squat', equipment: ['Barbell'], muscle_groups: ['Glutes', 'Quadriceps'] },
    { id: 3, exercise_name: 'Face Pull', variation_name: 'Standard', equipment: ['Cable'], muscle_groups: ['Back', 'Shoulders'] },
    { id: 4, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: ['Barbell'], muscle_groups: ['Chest'] },
  ], recent: [], saved: [] };
  const saved = (profile_id, variation_id, name, variation, label) => ({ profile_id, variation_id,
    exercise_name: name, variation_name: variation, equipment: 'Cable', manufacturer: 'Acme', label });
  catalog.recent = [saved(10, 1, 'Row', 'Seated', 'Pulley'), saved(20, 2, 'Squat', 'Back Squat', 'Rack')];
  catalog.saved = [...catalog.recent, saved(11, 1, 'Row', 'Seated', 'Rack upstairs')];
  await openPickerSheet(app, catalog);
  const wrapper = app.nodes['#picker'], search = app.nodes['#exercise-search'];
  const selector = app.nodes['#muscle-group-filter'], clear = app.nodes['#clear-muscle-group-filter'];
  const initial = wrapper.innerHTML;
  const results = () => app.nodes['#picker-results'].innerHTML;
  const query = value => { search.value = value; search.events.input({ target: search }); };
  const select = value => { selector.value = value; selector.events.change(); };
  assert.match(initial, /<option value="">All Muscle Groups<\/option><option value="Chest">Chest<\/option>/);
  assert.match(results(), /Recent at Home/);
  assert.doesNotMatch(results(), /data-profile-id="11"/);
  query('bAcK');
  assert.match(results(), /data-variation-id="1"/);
  assert.match(results(), /data-variation-id="2"/);
  assert.match(results(), /data-variation-id="3"/);
  assert.match(results(), /data-profile-id="11"/);
  select('Back');
  assert.match(results(), /data-variation-id="1"/);
  assert.match(results(), /data-variation-id="3"/);
  assert.doesNotMatch(results(), /data-variation-id="2"|data-profile-id="20"/);
  assert.equal(clear.hidden, false);
  query('rAcK');
  assert.match(results(), /data-profile-id="11"/);
  assert.doesNotMatch(results(), /data-profile-id="20"|data-variation-id=/);
  assert.match(results(), /No catalog exercises match/);
  assert.doesNotMatch(results(), /<h3>No matches/);
  clear.events.click();
  assert.equal(search.value, 'rAcK');
  assert.equal(selector.value, '');
  assert.equal(clear.hidden, true);
  assert.match(results(), /data-profile-id="20"/);
  select('Shoulders');
  assert.match(results(), /<h3>No matches/);
  assert.match(results(), /No matches[\s\S]*id="create-exercise"/, 'Create ends the results, so it is there when nothing matches');
  query('');
  assert.match(results(), /data-variation-id="3"/);
  assert.doesNotMatch(results(), /data-variation-id="1"|data-variation-id="2"|data-variation-id="4"/);
  select('Abs');
  assert.match(results(), /<h3>No matches/);
  select('');
  assert.match(results(), /Recent at Home/);
  assert.match(results(), /data-variation-id="4"/);
  assert.equal(wrapper.innerHTML, initial, 'only results change; controls and search selection remain intact');
  assert.equal(app.nodes['#exercise-search'], search);
  assert.equal(app.nodes['#muscle-group-filter'], selector);
});

test('new picker openings reset Muscle Group and query; creation Back retains both', async () => {
  const app = await harness();
  const catalog = { muscle_groups: ['Back'], recent: [], catalog: [
    { id: 1, exercise_name: 'Row', variation_name: 'Seated', equipment: ['Cable'], muscle_groups: ['Back'] },
    { id: 2, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: ['Barbell'], muscle_groups: ['Chest'] },
  ] };
  const { sheetNodes } = await openPickerSheet(app, catalog);
  const search = app.nodes['#exercise-search'];
  search.value = 'Row'; search.events.input({ target: search });
  app.nodes['#muscle-group-filter'].value = 'Back';
  app.nodes['#muscle-group-filter'].events.change();
  assert.equal(app.nodes['#picker .sheet'].className, 'sheet picker-catalog');
  app.nodes['#create-exercise'].events.click();
  assert.equal(app.nodes['#picker .sheet'].className, 'sheet');
  assert.match(app.nodes['#picker .sheet'].innerHTML, /name="name"[^>]*value="Row"/);
  sheetNodes['#back-to-picker'].events.click();
  assert.equal(app.nodes['#picker .sheet'].className, 'sheet picker-catalog');
  assert.match(app.nodes['#picker'].innerHTML, /value="Row"/);
  assert.match(app.nodes['#picker'].innerHTML, /value="Back" selected/);
  app.nodes['#close-picker'].events.click();
  await app.nodes['#open-picker'].events.click();
  assert.doesNotMatch(app.nodes['#picker'].innerHTML, /value="Back" selected/);
  assert.match(app.nodes['#picker'].innerHTML, /id="exercise-search"[^>]*value=""/);
  assert.match(app.nodes['#picker-results'].innerHTML, /data-variation-id="2"/);
});

// Chooses a catalog variation in the picker, which opens its Exercise Configuration form.
function pickVariation(app, variationId) {
  const button = Object.assign(node(), { dataset: { variationId: String(variationId) } });
  const querySelectorAll = app.env.document.querySelectorAll;
  app.env.document.querySelectorAll = (selector) => selector === '[data-variation-id]' ? [button] : querySelectorAll(selector);
  app.nodes['#exercise-search'].events.input({ target: { value: '' } });
  app.env.document.querySelectorAll = querySelectorAll;
  button.events.click();
}

// The values a ChoiceField's chevron lists, closing the list again.
const optionValues = (container, id) => {
  toggleList(container, id);
  const values = listed(container, id);
  toggleList(container, id);
  return values;
};

test('custom exercise creation offers the new variation for the active workout', async () => {
  const app = await harness();
  const { sheet, sheetNodes, customForm, requests } = await openPickerSheet(app, { recent: [], catalog: [] }, (path) => {
    if (path === '/api/exercises') return response({ id: 17, exercise_name: 'Leg Press', variation_name: 'Single Leg', tracking_type: 'repetitions', equipment: ['Machine'] }, 201);
    throw new Error('Unexpected request');
  });
  const equipmentField = sheetNodes['#equipment-choice'];
  const entry = () => equipmentField.querySelector('#equipment-entry');
  const chips = sheetNodes['#equipment-chips'];
  app.nodes['#create-exercise'].events.click();
  assert.match(sheet.innerHTML, /Create custom exercise/);
  assert.match(sheet.innerHTML, /<input name="assisted" type="checkbox" \/> Assisted \(weight is counterweight\)/);
  assert.doesNotMatch(sheet.innerHTML, /commas/);
  assert.match(sheet.innerHTML, /<legend>Track by<\/legend>\s*<label class="radio-option"><input type="radio" name="tracking_type" value="repetitions" checked \/> Repetitions<\/label>\s*<label class="radio-option"><input type="radio" name="tracking_type" value="duration" \/> Duration in seconds<\/label>/);
  assert.doesNotMatch(sheet.innerHTML, /<select/);
  // Without suggestions (an older server), equipment remains a plain text input.
  assert.match(equipmentField.innerHTML, /<input id="equipment-entry" maxlength="80"[^>]*aria-describedby="equipment-help"/);
  type(sheetNodes['#variation-field'], 'variation-name', 'Single Leg');
  const originalFormData = globalThis.FormData;
  globalThis.FormData = class { constructor() { return new Map([['name', 'Leg Press'], ['tracking_type', 'repetitions']]); } };
  try {
    await customForm.events.submit({ preventDefault() {}, currentTarget: customForm });
    assert.equal(requests.length, 1);
    assert.equal(app.nodes['#toast'].textContent, 'Add at least one equipment option.');
    assert.equal(entry().focused, true);
    let prevented = false;
    type(equipmentField, 'equipment-entry', '  Plate-loaded,   45° ');
    entry().events.keydown({ key: 'Enter', preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(entry().value, '');
    type(equipmentField, 'equipment-entry', 'Machine');
    sheetNodes['#add-equipment'].events.click();
    type(equipmentField, 'equipment-entry', 'machine');
    sheetNodes['#add-equipment'].events.click();
    assert.equal(app.nodes['#toast'].textContent, 'machine is already added.');
    assert.equal(entry().value, 'machine');
    assert.match(chips.innerHTML, /<span>Plate-loaded, 45°<\/span>.*aria-label="Remove Plate-loaded, 45°"/);
    assert.match(chips.innerHTML, /data-remove-equipment="1" aria-label="Remove Machine"/);
    const removeFirst = { dataset: { removeEquipment: '0' } };
    chips.events.click({ target: { closest: () => removeFirst } });
    assert.doesNotMatch(chips.innerHTML, /Plate-loaded/);
    type(equipmentField, 'equipment-entry', 'Cable');
    await customForm.events.submit({ preventDefault() {}, currentTarget: customForm });
  } finally { globalThis.FormData = originalFormData; }
  assert.equal(requests[1][0], '/api/exercises');
  assert.deepEqual(JSON.parse(requests[1][1].body), { name: 'Leg Press', variation_name: 'Single Leg', tracking_type: 'repetitions', equipment: ['Machine', 'Cable'], assisted: false, muscle_groups: [] });
  assert.match(sheet.innerHTML, /Single Leg Leg Press/);
  assert.match(sheet.innerHTML, /data-equipment="Machine"/);
});

const suggestionCatalog = {
  recent: [],
  catalog: [
    { id: 16, exercise_name: 'Leg Press', variation_name: 'Standard', tracking_type: 'repetitions', equipment: ['Machine'] },
    { id: 17, exercise_name: 'Leg Press', variation_name: 'Single Leg', tracking_type: 'repetitions', equipment: ['Sled', 'Machine'] },
    { id: 30, exercise_name: 'Plank', variation_name: 'Front Plank', tracking_type: 'duration', equipment: ['Bodyweight'] },
  ],
  suggestions: {
    equipment: ['Barbell', 'Machine'],
    manufacturers: ['Eleiko', 'Hammer Strength', 'Technogym'],
    exercises: [
      { name: 'Bench Press', variations: ['Standard'], equipment: ['Barbell', 'Machine'], manufacturers: ['Eleiko'], labels: ['Rack 2'] },
      { name: 'Leg Press', variations: ['Single Leg', 'Standard'], equipment: ['Barbell', 'Machine', 'Sled'],
        manufacturers: ['Hammer Strength', 'Technogym'], labels: ['Upstairs'] },
      { name: 'Plank', variations: ['Front Plank'], equipment: ['Barbell', 'Bodyweight', 'Machine'], manufacturers: [], labels: [] },
    ],
  },
};

test('custom creation offers the typed Exercise\'s Variations and Equipment', async () => {
  const app = await harness();
  const { sheetNodes, customForm, requests } = await openPickerSheet(app, suggestionCatalog, () => response({ id: 18,
    exercise_name: 'Leg Press', variation_name: 'Wide', tracking_type: 'duration', equipment: ['Sled', 'Hack'] }, 201));
  const variationField = sheetNodes['#variation-field'];
  const equipmentField = sheetNodes['#equipment-choice'];
  app.nodes['#create-exercise'].events.click();
  assert.deepEqual(optionValues(variationField, 'variation-name'), ['Standard']);
  assert.equal(variationField.querySelector('#variation-name').value, '');
  assert.match(variationField.innerHTML, /placeholder="Standard"/);
  assert.deepEqual(optionValues(equipmentField, 'equipment-entry'), ['Barbell', 'Machine']);
  const name = sheetNodes['[name="name"]'];
  name.value = ' leg  press';
  name.events.input();
  assert.match(sheetNodes['#variation-help'].textContent, /Choose an existing variation to keep its tracking, equipment, Muscle Groups and Assisted settings/);
  assert.deepEqual(optionValues(variationField, 'variation-name'), ['Standard', 'Single Leg']);
  type(variationField, 'variation-name', 'Wide');
  assert.deepEqual(optionValues(equipmentField, 'equipment-entry'), ['Barbell', 'Machine', 'Sled']);
  // Picking a listed option adds it straight away, without raising the keyboard.
  choose(equipmentField, 'equipment-entry', 'Sled');
  assert.match(sheetNodes['#equipment-chips'].innerHTML, /<span>Sled<\/span>/);
  assert.equal(equipmentField.querySelector('#equipment-entry').focused, false);
  assert.deepEqual(optionValues(equipmentField, 'equipment-entry'), ['Barbell', 'Machine']);
  type(equipmentField, 'equipment-entry', 'Hack');
  const originalFormData = globalThis.FormData;
  globalThis.FormData = class { constructor() { return new Map([['name', 'leg press'], ['tracking_type', 'duration']]); } };
  try { await customForm.events.submit({ preventDefault() {}, currentTarget: customForm }); }
  finally { globalThis.FormData = originalFormData; }
  assert.deepEqual(JSON.parse(requests.at(-1)[1].body), { name: 'leg press', variation_name: 'Wide', tracking_type: 'duration', equipment: ['Sled', 'Hack'], assisted: false, muscle_groups: [] });
});

test('a reused Variation name creates a new Exercise, while an existing Variation is selected with its metadata', async () => {
  const app = await harness();
  const catalog = structuredClone(suggestionCatalog);
  catalog.catalog[2].assisted = true;
  catalog.catalog[2].muscle_groups = ['Abs'];
  const { sheet, sheetNodes, customForm, requests } = await openPickerSheet(app, catalog, () => response({ id: 40,
    exercise_name: 'New Exercise', variation_name: 'Boy', tracking_type: 'repetitions', equipment: ['Machine'] }, 201));
  app.nodes['#create-exercise'].events.click();
  const variationField = sheetNodes['#variation-field'];
  type(variationField, 'variation-name', 'Boy');
  choose(sheetNodes['#equipment-choice'], 'equipment-entry', 'Machine');
  const originalFormData = globalThis.FormData;
  globalThis.FormData = class { constructor() { return new Map([['name', 'New Exercise'], ['tracking_type', 'repetitions']]); } };
  try { await customForm.events.submit({ preventDefault() {}, currentTarget: customForm }); }
  finally { globalThis.FormData = originalFormData; }
  assert.equal(JSON.parse(requests.at(-1)[1].body).variation_name, 'Boy');
  app.nodes['#create-exercise'].events.click();
  sheetNodes['[name="name"]'].value = ' plank ';
  sheetNodes['[name="name"]'].events.input();
  choose(variationField, 'variation-name', 'Front Plank');
  globalThis.FormData = class { constructor() { return new Map([['name', ' plank '], ['tracking_type', 'repetitions']]); } };
  try { await customForm.events.submit({ preventDefault() {}, currentTarget: customForm }); }
  finally { globalThis.FormData = originalFormData; }
  assert.equal(requests.filter(([path]) => path === '/api/exercises').length, 1, 'no duplicate or metadata update');
  assert.match(sheet.innerHTML, /<h2 id="picker-title">Front Plank<\/h2>/);
  assert.match(sheet.innerHTML, /data-equipment="Bodyweight"/);
  assert.equal(catalog.catalog[2].tracking_type, 'duration');
  assert.equal(catalog.catalog[2].assisted, true);
  assert.deepEqual(catalog.catalog[2].muscle_groups, ['Abs']);
  await app.nodes['#configuration-form'].events.submit({ preventDefault() {}, currentTarget: app.nodes['#configuration-form'] });
  const added = requests.find(([path]) => path === '/api/workouts/1/exercises');
  assert.equal(JSON.parse(added[1].body).variation_id, 30);
});

test('typing an existing Variation name ignores case and uses it without requiring new Equipment', async () => {
  const app = await harness();
  const { sheetNodes, customForm, requests } = await openPickerSheet(app, suggestionCatalog);
  app.nodes['#create-exercise'].events.click();
  type(sheetNodes['#variation-field'], 'variation-name', ' single  LEG ');
  const originalFormData = globalThis.FormData;
  globalThis.FormData = class { constructor() { return new Map([['name', ' LEG  PRESS '], ['tracking_type', 'duration'], ['assisted', 'on']]); } };
  try { await customForm.events.submit({ preventDefault() {}, currentTarget: customForm }); }
  finally { globalThis.FormData = originalFormData; }
  assert.equal(requests.length, 1, 'only the catalogue was fetched');
  assert.match(app.nodes['#picker .sheet'].innerHTML, /data-equipment="Sled"/);
  assert.match(app.nodes['#picker .sheet'].innerHTML, /data-equipment="Machine"/);
});

test('custom creation sends optional multiple Muscle Groups', async () => {
  const app = await harness();
  const catalog = { ...suggestionCatalog, muscle_groups: ['Chest', 'Back', 'Abs'] };
  const { sheet, sheetNodes, customForm, requests } = await openPickerSheet(app, catalog, () => response({
    id: 40, exercise_name: 'New Exercise', variation_name: 'Standard', tracking_type: 'repetitions',
    equipment: ['Machine'], muscle_groups: ['Back', 'Abs'],
  }, 201));
  app.nodes['#create-exercise'].events.click();
  assert.match(sheet.innerHTML, /<summary>Muscle Groups \(optional\)<\/summary>/);
  assert.match(sheet.innerHTML, /name="muscle_group" value="Back"/);
  choose(sheetNodes['#equipment-choice'], 'equipment-entry', 'Machine');
  customForm.querySelectorAll = selector => selector === 'input[name="muscle_group"]:checked'
    ? [{ value: 'Back' }, { value: 'Abs' }] : [];
  const originalFormData = globalThis.FormData;
  globalThis.FormData = class { constructor() { return new Map([['name', 'New Exercise'], ['tracking_type', 'repetitions']]); } };
  try { await customForm.events.submit({ preventDefault() {}, currentTarget: customForm }); }
  finally { globalThis.FormData = originalFormData; }
  assert.deepEqual(JSON.parse(requests.at(-1)[1].body).muscle_groups, ['Back', 'Abs']);
});

test('the Exercise Configuration form offers manufacturers from all Exercises and machine labels of the same Exercise', async () => {
  const app = await harness();
  const { requests } = await openPickerSheet(app, suggestionCatalog, () => response({ id: 9 }, 201));
  pickVariation(app, 17);
  const manufacturer = app.nodes['#manufacturer-field'];
  const label = app.nodes['#machine-label-field'];
  assert.deepEqual(optionValues(manufacturer, 'manufacturer'), ['Eleiko', 'Hammer Strength', 'Technogym']);
  assert.deepEqual(optionValues(label, 'machine-label'), ['Upstairs']);
  assert.match(manufacturer.innerHTML, /Manufacturer <small>\(optional\)<\/small>/);
  choose(manufacturer, 'manufacturer', 'Technogym');
  type(label, 'machine-label', 'Downstairs');
  await app.nodes['#configuration-form'].events.submit({ preventDefault() {}, currentTarget: app.nodes['#configuration-form'] });
  const added = requests.find(([path]) => path === '/api/workouts/1/exercises');
  const { request_id: requestId, ...sent } = JSON.parse(added[1].body);
  assert.deepEqual(sent, { variation_id: 17, equipment: 'Sled', manufacturer: 'Technogym', label: 'Downstairs' });
  assert.ok(requestId.endsWith(JSON.stringify(sent)), 'the request id names this choice');
});

test('an Exercise never configured offers global manufacturers, no machine labels, and starts empty', async () => {
  const app = await harness();
  const { requests } = await openPickerSheet(app, suggestionCatalog, () => response({ id: 9 }, 201));
  pickVariation(app, 30);
  const manufacturer = app.nodes['#manufacturer-field'];
  assert.equal(manufacturer.querySelector('#manufacturer').value, '');
  assert.deepEqual(optionValues(manufacturer, 'manufacturer'), ['Eleiko', 'Hammer Strength', 'Technogym']);
  assert.equal(app.nodes['#machine-label-field'].querySelector('#machine-label').value, '');
  assert.equal(app.nodes['#machine-label-field'].querySelector('#machine-label-toggle').hidden, true, 'no machine labels to list yet');
  await app.nodes['#configuration-form'].events.submit({ preventDefault() {}, currentTarget: app.nodes['#configuration-form'] });
  const added = requests.find(([path]) => path === '/api/workouts/1/exercises');
  const { request_id: requestId, ...sent } = JSON.parse(added[1].body);
  assert.deepEqual(sent, { variation_id: 30, equipment: 'Bodyweight', manufacturer: '', label: '' });
  assert.ok(requestId.endsWith(JSON.stringify(sent)), 'the request id names this choice');
});

const legPressEntry = { id: 3, variation_id: 17, exercise_name: 'Leg Press', variation_name: 'Single Leg', equipment: 'Machine',
  manufacturer: 'Cybex', label: '', note: 'Seat 4', tracking_type: 'repetitions', previous_sets: [],
  sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] };

test('Edit manufacturer / machine switches the exercise at once, then syncs it before the set and note drafts', async () => {
  const app = await harness(storage(), { workout_exercises: [legPressEntry] });
  assert.match(app.nodes['#app'].innerHTML, /<button type="button" class="machine-line" data-change-machine="3" aria-label="Edit machine for Single Leg Leg Press: Machine · Cybex"><span class="meta">Machine · Cybex<\/span><\/button>/,
    'the machine line itself opens the editor');
  const html = app.nodes['#app'].innerHTML;
  assert.equal((html.match(/data-change-machine="3"/g) ?? []).length, 1);
  assert.doesNotMatch(html, /Edit manufacturer \/ machine/, 'no separate link on the card');
  assert.ok(html.indexOf('data-change-machine="3"') < html.indexOf('class="sets-list"'));
  const { sheet } = pickerSheet(app);
  const changed = { ...structuredClone(legPressEntry), equipment: 'Sled', manufacturer: 'Technogym', label: 'Upstairs',
    note: 'Seat 5', previous_sets: [{ position: 1, weight: 70, result: 12 }],
    sets: [{ id: 2, position: 1, weight: 100, result: null, completed: false }] };
  const requests = [];
  app.env.fetch = async (url, options = {}) => {
    requests.push([`${options.method ?? 'GET'} ${url}`, options.body && JSON.parse(options.body)]);
    if (url === '/api/sets/2') return response({ id: 2, position: 1, weight: 100, result: null, completed: false });
    if (url === '/api/workout-exercises/3/note') return response({ id: 3, note: 'Seat 5' });
    if (url.startsWith('/api/catalog')) return response(structuredClone(suggestionCatalog));
    if (url.endsWith('/configuration')) return response({ id: 3, equipment: 'Sled', manufacturer: 'Technogym', label: 'Upstairs', entry: changed });
    if (url === '/api/bootstrap') return response({ gyms: [], active_workout: { id: 1, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' }, workout_exercises: [changed] });
    throw new Error(`Unexpected ${url}`);
  };
  // Like a browser, the sheet's equipment buttons exist while it is open.
  const equipmentButtons = ['Sled', 'Machine'].map((equipment) => Object.assign(node(), { dataset: { equipment },
    pressed: null, setAttribute(name, value) { if (name === 'aria-pressed') this.pressed = value; } }));
  const querySelectorAll = app.env.document.querySelectorAll;
  app.env.document.querySelectorAll = (selector) => selector === '[data-equipment]' ? equipmentButtons : querySelectorAll(selector);
  app.form.elements.weight.value = '100';
  app.form.events.input();
  const note = app.noteField('exercise:3');
  note.value = 'Seat 5';
  note.events.input();

  await clickIn(app, '[data-change-machine]', { changeMachine: '3' });
  assert.deepEqual(requests.map(([request]) => request), ['GET /api/catalog?gym_id=1'], 'drafts no longer have to reach the server first');
  assert.match(sheet.innerHTML, /<h2 id="picker-title">Edit manufacturer \/ machine<\/h2><button class="text-button" id="close-picker">Cancel<\/button>/);
  assert.match(sheet.innerHTML, /Single Leg Leg Press keeps its sets and note\./);
  assert.match(sheet.innerHTML, /data-equipment="Sled" aria-pressed="false"[\s\S]*data-equipment="Machine" aria-pressed="true"/);
  assert.match(sheet.innerHTML, /<button class="primary accent" type="submit">Save<\/button>/);
  assert.doesNotMatch(sheet.innerHTML, /back-to-picker/);
  const manufacturer = app.nodes['#manufacturer-field'];
  const label = app.nodes['#machine-label-field'];
  // The current details start in the fields, even when they are not among the suggestions.
  assert.equal(manufacturer.querySelector('#manufacturer').value, 'Cybex');
  assert.equal(label.querySelector('#machine-label').value, '');
  choose(manufacturer, 'manufacturer', 'Technogym');
  assert.equal(manufacturer.querySelector('#manufacturer').value, 'Technogym');
  choose(label, 'machine-label', 'Upstairs');
  equipmentButtons[0].events.click();
  assert.deepEqual(equipmentButtons.map((button) => button.pressed), ['true', 'false']);

  await app.nodes['#configuration-form'].events.submit({ preventDefault() {}, currentTarget: app.nodes['#configuration-form'] });
  // Shown at once, before any answer.
  assert.equal(app.nodes['#picker'], undefined, 'the sheet closes');
  assert.match(app.nodes['#app'].innerHTML, /<span class="meta">Sled · Technogym · Upstairs<\/span>/);
  assert.match(app.nodes['#app'].innerHTML, /data-set-id="2"/);
  assert.equal(app.noteField('exercise:3').value, 'Seat 5');
  assert.equal(app.nodes['#toast'].textContent, 'Changed to Sled · Technogym · Upstairs.');
  for (let i = 0; i < 10; i += 1) await settle();
  assert.deepEqual(requests.slice(1), [
    ['PUT /api/workouts/1/exercises/3/configuration', { equipment: 'Sled', manufacturer: 'Technogym', label: 'Upstairs' }],
    ['PUT /api/sets/2', { weight: 100, result: null, completed: false }],
    ['PUT /api/workout-exercises/3/note', { note: 'Seat 5' }]]);
  // The server's Last workout for the new machine shows after its answer.
  [...app.timers.values()].filter((timer) => timer.delay === 0).forEach((timer) => timer.callback());
  assert.match(app.nodes['#app'].innerHTML, /data-previous-weight="70" data-previous-result="12"/);
});

test('Replace exercise in an Active Workout picks another Variation, keeps the card and clears what no longer fits', async () => {
  const app = await harness(storage(), { workout_exercises: [legPressEntry] });
  assert.doesNotMatch(app.nodes['#app'].innerHTML, /data-replace-exercise/, 'Replace exercise lives in the ⋯ sheet');
  const menu = await openExerciseMenu(app, 3);
  assert.match(menu.html, /data-replace-exercise="3" aria-label="Replace Single Leg Leg Press">Replace exercise<\/button>/);
  app.nodes['#picker'].close();
  const { sheet } = pickerSheet(app);
  const replaced = { ...structuredClone(legPressEntry), variation_id: 30, exercise_name: 'Plank', variation_name: 'Front Plank',
    equipment: 'Bodyweight', manufacturer: '', tracking_type: 'duration',
    sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] };
  const requests = [];
  app.env.fetch = async (url, options = {}) => {
    requests.push([`${options.method ?? 'GET'} ${url}`, options.body && JSON.parse(options.body)]);
    if (url === '/api/sets/2') return response({ id: 2, position: 1, weight: 100, result: null, completed: false });
    if (url.startsWith('/api/catalog')) return response(structuredClone(suggestionCatalog));
    if (url.endsWith('/replace')) return response({ id: 3, variation_id: 30, exercise_name: 'Plank', variation_name: 'Front Plank',
      equipment: 'Bodyweight', manufacturer: '', label: '', tracking_type: 'duration', assisted: false, cleared: true, entry: replaced });
    if (url === '/api/bootstrap') return response({ gyms: [], active_workout: { id: 1, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' }, workout_exercises: [replaced] });
    throw new Error(`Unexpected ${url}`);
  };
  const equipmentButtons = ['Bodyweight'].map((equipment) => Object.assign(node(), { dataset: { equipment }, setAttribute() {} }));
  const querySelectorAll = app.env.document.querySelectorAll;
  app.env.document.querySelectorAll = (selector) => selector === '[data-equipment]' ? equipmentButtons : querySelectorAll(selector);
  app.form.elements.weight.value = '100';
  app.form.events.input();

  await clickIn(app, '[data-replace-exercise]', { replaceExercise: '3' });
  assert.deepEqual(requests.map(([request]) => request), ['GET /api/catalog?gym_id=1']);
  assert.match(app.nodes['#picker'].innerHTML, /<h2 id="picker-title">Replace exercise<\/h2>/);
  assert.match(app.nodes['#picker'].innerHTML, /Single Leg Leg Press keeps its note and set slots\./);
  pickVariation(app, 30);
  assert.match(sheet.innerHTML, /<button class="primary accent" type="submit">Replace exercise<\/button>/);
  equipmentButtons[0].events.click();
  const questions = [];
  app.env.ask = async (question, options) => { questions.push([question, options.confirmLabel]); return true; };
  await app.nodes['#configuration-form'].events.submit({ preventDefault() {}, currentTarget: app.nodes['#configuration-form'] });
  assert.deepEqual(questions, [['Replace Single Leg Leg Press with Front Plank? It records sets differently, so weight, reps or seconds, and effort on 1 set will be cleared and done sets marked not done. This cannot be undone.', 'Replace and clear']],
    'a Duration Variation would clear the logged weight, so it asks first');
  assert.equal(app.nodes['#picker'], undefined, 'the sheet closes');
  for (let i = 0; i < 10; i += 1) await settle();
  // The cleared set's draft is gone with its values, so only the replace is sent.
  assert.deepEqual(requests.slice(1), [
    ['PUT /api/workouts/1/exercises/3/replace', { variation_id: 30, equipment: 'Bodyweight', manufacturer: '', label: '' }]]);
  assert.match(app.nodes['#app'].innerHTML, /data-set-id="2"/, 'the set slot stays');
  assert.match(app.nodes['#toast'].textContent, /Replaced with Front Plank\. Cleared set values that no longer match\./);
});

test('Change variation creates a named Variation like the current one and keeps the sets and machine', async () => {
  const entry = { ...structuredClone(legPressEntry), sets: [{ id: 2, position: 1, weight: 100, result: 8, effort: null, completed: true }] };
  const app = await harness(storage(), { workout_exercises: [entry] });
  const { sheetNodes, choose } = await openExerciseMenu(app, 3);
  const submit = node();
  const form = Object.assign(node(), { elements: { variation_name: { value: '  Narrow  stance ' } }, querySelector: () => submit });
  Object.assign(sheetNodes, { '.equipment-grid': node(), '#variation-form': form });
  const requests = [];
  let refuse = true;
  app.env.fetch = async (url, options = {}) => {
    requests.push([`${options.method ?? 'GET'} ${url}`, options.body && JSON.parse(options.body)]);
    if (url.startsWith('/api/catalog')) return response(structuredClone(suggestionCatalog));
    if (url === '/api/exercises' && refuse) return response({ error: 'Refused' }, 400);
    if (url === '/api/exercises') return response({ id: 40, exercise_name: 'Leg Press', variation_name: 'Narrow stance',
      tracking_type: 'repetitions', assisted: 0, equipment: ['Sled', 'Machine'], muscle_groups: [] }, 201);
    throw new Error('Offline');
  };
  await choose('[data-change-variation]', { changeVariation: '3' });
  const html = app.nodes['#picker'].innerHTML;
  assert.deepEqual([...html.matchAll(/data-choose-variation="(\d+)" aria-pressed="(\w+)"/g)].map((match) => [match[1], match[2]]),
    [['16', 'false'], ['17', 'true']], 'only this Exercise, with the current Variation marked');
  const send = () => form.events.submit({ preventDefault() {}, currentTarget: form });
  await send();
  assert.ok(app.nodes['#picker'], 'a refused creation keeps the sheet open');
  assert.equal(submit.disabled, false);
  refuse = false;
  await send();
  for (let i = 0; i < 10; i += 1) await settle();
  assert.deepEqual(requests.slice(2), [
    ['POST /api/exercises', { name: 'Leg Press', variation_name: 'Narrow stance', tracking_type: 'repetitions',
      equipment: ['Sled', 'Machine'], assisted: false, muscle_groups: [] }],
    ['PUT /api/workouts/1/exercises/3/replace', { variation_id: 40, equipment: 'Machine', manufacturer: 'Cybex', label: '' }]]);
  assert.match(app.nodes['#app'].innerHTML, /Narrow stance Leg Press/);
  assert.match(app.nodes['#app'].innerHTML, /value="100"/, 'the logged values stay');
  assert.equal(app.nodes['#toast'].textContent, 'Changed to Narrow stance Leg Press.');
});

test('Replace from Recent asks before clearing, shows the replacement at once and sends it once', async () => {
  const entry = { ...structuredClone(legPressEntry), sets: [{ id: 2, position: 1, weight: 100, result: 8, effort: '2', completed: true }] };
  const app = await harness(storage(), { workout_exercises: [entry] });
  const catalog = { ...structuredClone(suggestionCatalog), recent: [{ profile_id: 77, variation_id: 30, exercise_name: 'Plank',
    variation_name: 'Front Plank', equipment: 'Bodyweight', manufacturer: '', label: '' }] };
  catalog.saved = catalog.recent;
  const requests = [];
  let replace = null;
  app.env.fetch = async (url, options = {}) => {
    requests.push(`${options.method ?? 'GET'} ${url}`);
    if (url.startsWith('/api/catalog')) return response(structuredClone(catalog));
    if (url.endsWith('/replace')) { await (replace = deferred()).promise; return response({ id: 3, variation_id: 30, exercise_name: 'Plank',
      variation_name: 'Front Plank', equipment: 'Bodyweight', manufacturer: '', label: '', tracking_type: 'duration', assisted: false, cleared: true }); }
    throw new Error('Offline');
  };
  pickerSheet(app);
  const recent = Object.assign(node(), { dataset: { profileId: '77' } });
  const missing = Object.assign(node(), { dataset: { profileId: '404' } });
  const querySelectorAll = app.env.document.querySelectorAll;
  app.env.document.querySelectorAll = (selector) => selector === '[data-profile-id]' ? [recent, missing] : querySelectorAll(selector);
  await clickIn(app, '[data-replace-exercise]', { replaceExercise: '3' });
  // A choice that is gone from the list says so instead of throwing.
  await missing.events.click();
  assert.match(app.nodes['#toast'].textContent, /no longer available/);
  // Declining keeps the exercise and sends nothing.
  const questions = [];
  app.env.ask = async (question) => { questions.push(question); return false; };
  await recent.events.click();
  assert.equal(questions.length, 1);
  assert.match(questions[0], /^Replace Single Leg Leg Press with Front Plank\?.*on 1 set will be cleared/);
  assert.equal(requests.filter((request) => request.endsWith('/replace')).length, 0);
  assert.ok(app.nodes['#picker'], 'the sheet stays open');
  // Confirmed: the card shows the replacement and its cleared set at once, before any answer,
  // and a second tap sends nothing more.
  app.env.ask = async () => true;
  await recent.events.click();
  await recent.events.click();
  const html = app.nodes['#app'].innerHTML;
  assert.match(html, /Front Plank/);
  assert.doesNotMatch(html, /Single Leg Leg Press/);
  assert.match(html, /data-set-id="2"/);
  assert.doesNotMatch(html, /is-complete|value="100"/);
  assert.match(app.nodes['#toast'].textContent, /^Replaced with Front Plank\. Cleared set values that no longer match\./);
  await settle();
  assert.equal(requests.filter((request) => request.endsWith('/replace')).length, 1);
  replace.resolve();
  for (let i = 0; i < 10; i += 1) await settle();
  assert.deepEqual(JSON.parse(app.disk.getItem('gymdex:outbox:v1')).ops, []);
});

test('Add exercise is instant and happens once: repeat taps add one exercise, and a failed send retries with the same request id', async () => {
  const app = await harness();
  const catalog = { ...structuredClone(suggestionCatalog), recent: [{ profile_id: 77, variation_id: 99, exercise_name: 'Hammer Curl',
    variation_name: 'Standard', equipment: 'Dumbbell', manufacturer: '', label: '' }] };
  catalog.saved = catalog.recent;
  const posts = [];
  let pending = null;
  let fail = false;
  pickerSheet(app);
  const serverEntry = { id: 9, variation_id: 99, exercise_name: 'Hammer Curl', variation_name: 'Standard', equipment: 'Dumbbell',
    manufacturer: '', label: '', tracking_type: 'repetitions', assisted: 0, previous_sets: [{ weight: 16, result: 10 }],
    record_bests: { '': { weight: 16 } }, sets: [{ id: 11, position: 1, weight: null, result: null, completed: 0, side: null, set_type: null }] };
  app.env.fetch = async (url, options = {}) => {
    if (url.startsWith('/api/catalog')) return response(structuredClone(catalog));
    if (url === '/api/workouts/1/exercises') {
      posts.push(JSON.parse(options.body));
      await (pending = deferred()).promise;
      return fail ? response({ error: 'The gym signal dropped.' }, 503) : response({ id: 9, entry: serverEntry }, 201);
    }
    throw new Error('Offline');
  };
  await app.nodes['#open-picker'].events.click();
  const span = Object.assign(node(), { textContent: 'Dumbbell' });
  const recent = Object.assign(node(), { dataset: { profileId: '77' }, querySelector: (selector) => selector === 'span' ? span : null });
  app.nodes['#picker'].querySelectorAll = () => [recent];
  const querySelectorAll = app.env.document.querySelectorAll;
  app.env.document.querySelectorAll = (selector) => selector === '[data-profile-id]' ? [recent] : querySelectorAll(selector);
  app.nodes['#picker-results'].innerHTML = '';
  // Re-render the results so the stand-in Recent button gets its click listener.
  app.nodes['#exercise-search'].events.input({ target: { value: '' } });
  fail = true;
  await recent.events.click();
  // Shown and the picker closed before the server answers.
  assert.equal(app.nodes['#picker'], undefined, 'the picker closes at once');
  assert.equal(app.nodes['#toast'].textContent, 'Exercise added.');
  assert.match(app.nodes['#app'].innerHTML, /Hammer Curl/);
  for (let tap = 0; tap < 6; tap++) await recent.events.click();
  await settle();
  assert.equal(posts.length, 1, 'seven taps, one request');
  assert.equal((app.nodes['#app'].innerHTML.match(/data-exercise-more="/g) ?? []).length, 2, 'Bench Press and one Hammer Curl');
  pending.resolve();
  for (let i = 0; i < 5; i += 1) await settle();
  // A server error is retried later, and the exercise stays on the phone meanwhile.
  assert.equal(app.nodes['#sync-status'].textContent, 'Saved on phone, syncing…');
  assert.equal(JSON.parse(app.disk.getItem('gymdex:outbox:v1')).ops.length, 1);
  fail = false;
  [...app.timers.values()].find((timer) => timer.delay >= 1000 && timer.delay < 2000).callback();
  await settle();
  assert.equal(posts.length, 2);
  assert.equal(posts[1].request_id, posts[0].request_id, 'the retry carries the same request id');
  assert.deepEqual({ ...posts[1], request_id: undefined }, { profile_id: 77, request_id: undefined });
  pending.resolve();
  for (let i = 0; i < 5; i += 1) await settle();
  assert.deepEqual(JSON.parse(app.disk.getItem('gymdex:outbox:v1')).ops, []);
  // The server's ids and Last workout replace the phone's.
  const cached = new DraftStore(() => app.disk).cachedWorkout().workout_exercises.at(-1);
  assert.deepEqual([cached.id, cached.sets.map((set) => set.id), cached.previous_sets], [9, [11], [{ weight: 16, result: 10 }]]);
});

test('a second tap on Add exercise while the catalog loads opens one picker', async () => {
  const app = await harness();
  pickerSheet(app);
  let catalogRequests = 0;
  let pending = null;
  app.env.fetch = async (url) => {
    if (url.startsWith('/api/catalog')) { catalogRequests++; await (pending = deferred()).promise; return response(structuredClone(suggestionCatalog)); }
    throw new Error('Unexpected request');
  };
  const first = app.nodes['#open-picker'].events.click();
  await settle();
  await app.nodes['#open-picker'].events.click();
  assert.equal(catalogRequests, 1);
  pending.resolve();
  await first;
  assert.ok(app.nodes['#picker']);
});

test('Close in the picker and the custom exercise form returns focus to Add exercise', async () => {
  const app = await harness();
  const { sheetNodes } = await openPickerSheet(app, suggestionCatalog);
  // A browser passes the click event to the listener.
  app.env.document.querySelector = ((querySelector) => (selector) => {
    if (typeof selector !== 'string') throw new SyntaxError(`'${selector}' is not a valid selector`);
    return querySelector(selector);
  })(app.env.document.querySelector);
  app.nodes['#close-picker'].events.click({ type: 'click' });
  assert.equal(app.nodes['#picker'], undefined);
  assert.equal(app.nodes['#open-picker'].focused, true);

  await app.nodes['#open-picker'].events.click();
  app.nodes['#open-picker'].focused = false;
  app.nodes['#create-exercise'].events.click();
  sheetNodes['#close-picker'].events.click({ type: 'click' });
  assert.equal(app.nodes['#open-picker'].focused, true);
});

test('Edit manufacturer / machine opens even with a set that cannot be saved yet, and Cancel changes nothing', async () => {
  const app = await harness(storage(), { workout_exercises: [legPressEntry] });
  pickerSheet(app);
  const requests = [];
  app.env.fetch = async (url, options = {}) => {
    requests.push(`${options.method ?? 'GET'} ${url}`);
    if (url.startsWith('/api/catalog')) return response(structuredClone(suggestionCatalog));
    return response({ id: 2, position: 1, weight: null, result: 8, completed: false });
  };
  app.form.elements.completed.checked = true;
  app.form.events.input();
  await clickIn(app, '[data-change-machine]', { changeMachine: '3' });
  assert.deepEqual(requests, ['GET /api/catalog?gym_id=1'], 'the invalid draft stays on the phone');
  assert.ok(app.nodes['#picker']);
  app.nodes['#close-picker'].events.click();
  assert.equal(app.nodes['#picker'], undefined);
  assert.equal(requests.length, 1);
  assert.equal(app.form.dataset.dirty, 'true');
});

test('manufacturer editing offline uses the exercise list kept on the phone and keeps unsaved Sets and Notes', async () => {
  const app = await harness(storage(), { workout_exercises: [legPressEntry] });
  pickerSheet(app);
  app.env.navigator.onLine = false;
  app.form.elements.weight.value = '85';
  app.form.events.input();
  const note = app.noteField('exercise:3');
  note.value = 'Seat 6';
  note.events.input();
  const requests = [];
  app.env.fetch = async (url) => { requests.push(url); throw new TypeError('Offline'); };
  // Never loaded on this phone: the list needs a connection once.
  await clickIn(app, '[data-change-machine]', { changeMachine: '3' });
  assert.equal(app.nodes['#picker'], undefined);
  assert.match(app.nodes['#toast'].textContent, /needs a connection the first time/);
  assert.equal(app.form.elements.weight.value, '85');
  assert.equal(note.value, 'Seat 6');
  assert.ok(!requests.some(url => url.endsWith('/configuration')));
  // Kept from an earlier visit: it opens offline without asking the server.
  app.disk.setItem('gymdex:catalog:v1:1', JSON.stringify(suggestionCatalog));
  requests.length = 0;
  await clickIn(app, '[data-change-machine]', { changeMachine: '3' });
  assert.ok(app.nodes['#picker']);
  assert.deepEqual(requests, []);
  const reopened = await harness(app.disk, { workout_exercises: [legPressEntry] });
  assert.equal(reopened.form.elements.weight.value, '85');
  assert.equal(reopened.noteField('exercise:3').value, 'Seat 6');
});

test('Edit manufacturer / machine explains that an archived exercise must be restored first', async () => {
  const app = await harness(storage(), { workout_exercises: [{ ...legPressEntry, variation_id: 99 }] });
  pickerSheet(app);
  app.env.fetch = async () => response(structuredClone(suggestionCatalog));
  await clickIn(app, '[data-change-machine]', { changeMachine: '3' });
  assert.equal(app.nodes['#picker'], undefined);
  assert.equal(app.nodes['#toast'].textContent, 'Single Leg Leg Press is archived. Restore it in Manage to edit its manufacturer or machine.');
});

test('progress shows a chart and numeric history for an exercise', async () => {
  const app = await harness(storage(), { gyms: [{ id: 1, name: 'Home' }] });
  const nodes = {};
  const dialog = node();
  dialog.querySelector = (selector) => nodes[selector] ??= node();
  dialog.showModal = () => { dialog.open = true; };
  dialog.remove = () => { delete app.nodes['#progress']; };
  dialog.close = () => { dialog.open = false; dialog.events.close(); };
  nodes['#progress-exercise-field'] = searchContainer();
  nodes['#progress-filters'] = Object.assign(node(), { elements: { gym_id: { value: '' } } });
  app.env.document.createElement = () => dialog;
  app.env.document.body = { append: () => { app.nodes['#progress'] = dialog; } };
  const urls = [];
  app.env.fetch = async (url) => {
    urls.push(url);
    if (url.startsWith('/api/catalog')) return response({ catalog: [{ id: 17, exercise_name: 'Leg Press', variation_name: 'Standard', equipment: ['Machine'] }] });
    return response({ variation_id: 17, exercise_name: 'Leg Press', variation_name: 'Standard', tracking_type: 'repetitions', points: [
      { workout_id: 1, started_at: '2026-09-21 10:00:00', side: 'left', best_weight: 35, best_result: 6, completed_sets: 1 },
      { workout_id: 1, started_at: '2026-09-21 10:00:00', best_weight: 80, best_result: 8, completed_sets: 3 },
      { workout_id: 2, started_at: '2026-09-22 10:00:00', best_weight: 90, best_result: 10, completed_sets: 3 },
    ] });
  };
  await app.nodes['#open-progress'].events.click();
  assert.equal(urls[1], '/api/progress?variation_id=17');
  assert.match(nodes['#progress-results'].innerHTML, /<svg/);
  assert.match(nodes['#progress-results'].innerHTML, /90 kg/);
  assert.match(nodes['#progress-results'].innerHTML, /10<\/td>/);
  assert.match(nodes['#progress-results'].innerHTML, /Completed workout progress/);
  assert.doesNotMatch(nodes['#progress-results'].innerHTML, /35 kg/);
  nodes['#progress-results'].events.change({ target: { id: 'progress-side', value: 'left' } });
  assert.match(nodes['#progress-results'].innerHTML, /35 kg/);
  assert.doesNotMatch(nodes['#progress-results'].innerHTML, /90 kg|80 kg/);
});

for (const [skipped, notice] of [[0, 'Workout repeated. Sets are ready to log.'],
  [1, 'Workout repeated. Sets are ready to log. 1 archived exercise skipped.'],
  [2, 'Workout repeated. Sets are ready to log. 2 archived exercises skipped.']]) {
  test(`repeating a workout with ${skipped} archived exercises says so`, async () => {
    const gym = { id: 1, name: 'Home' };
    const app = await harness(storage(), { gyms: [gym], active_workout: null, workout_exercises: [] });
    const { nodes } = historyDOM(app);
    const workout = { id: 22, gym_id: 1, gym_name: 'Home', started_at: '2026-09-21 10:00:00', completed_at: '2026-09-21 11:00:00' };
    const active = { id: 23, gym_id: 1, gym_name: 'Home', started_at: '2026-09-24 10:00:00' };
    app.env.fetch = async (url) => {
      if (url.startsWith('/api/history?')) return response({ workouts: [{ ...workout, exercise_count: 1, completed_set_count: 3 }], next_offset: null });
      if (url === '/api/history/22') return response({ workout, workout_exercises: [] });
      if (url === '/api/history/22/repeat') return response({ ...active, skipped }, 201);
      // The fake DOM always holds the set form of set 2.
      if (url === '/api/bootstrap') return response({ gyms: [gym], active_workout: active, workout_exercises: [{
        id: 3, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell',
        previous_sets: [], sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] }] });
      throw new Error('Unexpected request');
    };
    app.nodes['#open-history'].events.click();
    await settle();
    await nodes['#history-results'].buttons[0].events.click();
    const repeat = Object.assign(node(), { dataset: { repeatWorkout: '22' } });
    await nodes['#history-detail'].events.click({ target: { closest: (selector) => selector === '[data-repeat-workout]' ? repeat : null } });
    assert.equal(app.nodes['#toast'].textContent, notice);
  });
}

test('history repeats a completed workout when no workout is active', async () => {
  const gym = { id: 1, name: 'Home' };
  const app = await harness(storage(), { gyms: [gym], active_workout: null, workout_exercises: [] });
  const { dialog, nodes } = historyDOM(app);
  const workout = { id: 22, gym_id: 1, gym_name: 'Home', started_at: '2026-09-21 10:00:00', completed_at: '2026-09-21 11:00:00' };
  const requests = [];
  app.env.fetch = async (url, options) => {
    requests.push([url, options]);
    if (url.startsWith('/api/history?')) return response({ workouts: [{ ...workout, exercise_count: 1, completed_set_count: 3 }], next_offset: null });
    if (url === '/api/history/22') return response({ workout, workout_exercises: [] });
    if (url === '/api/history/22/repeat') return response({ id: 23, gym_id: 1, gym_name: 'Home', started_at: '2026-09-24 10:00:00' }, 201);
    if (url === '/api/bootstrap') return response({ gyms: [gym], active_workout: { id: 23, gym_id: 1, gym_name: 'Home', started_at: '2026-09-24 10:00:00' }, workout_exercises: [] });
    throw new Error('Unexpected request');
  };
  app.nodes['#open-history'].events.click();
  await settle();
  await nodes['#history-results'].buttons[0].events.click();
  assert.match(nodes['#history-detail'].innerHTML, /Repeat this workout/);
  const repeat = Object.assign(node(), { dataset: { repeatWorkout: '22' } });
  await nodes['#history-detail'].events.click({ target: { closest: (selector) => selector === '[data-repeat-workout]' ? repeat : null } });
  assert.equal(requests.find(([url]) => url.endsWith('/repeat'))[1].method, 'POST');
  assert.equal(dialog.removed, true);
  assert.match(app.nodes['#app'].innerHTML, /Workout active/);
  assert.match(app.nodes['#toast'].textContent, /^Workout repeated\. Sets are ready to log\.$/);
});

test('correcting a completed set refreshes active references and the history count without losing a draft', async () => {
  const app = await harness();
  app.form.elements.result.value = '9';
  app.form.events.input();
  const { nodes } = historyDOM(app);
  const workout = { id: 22, gym_id: 1, gym_name: 'Home', started_at: '2026-09-21 10:00:00', completed_at: '2026-09-21 11:00:00' };
  const detail = { workout, workout_exercises: [{ id: 33, variation_id: 11, exercise_name: 'Bench Press', variation_name: 'Standard',
    equipment: 'Barbell', manufacturer: '', label: '', tracking_type: 'repetitions',
    sets: [{ id: 44, position: 1, weight: 80, result: 8, completed: 1 }] }] };
  const requests = [];
  app.env.fetch = async (url, options) => {
    requests.push([url, options]);
    if (url.startsWith('/api/history?')) return response({ workouts: [{ ...workout, exercise_count: 1, completed_set_count: 0 }], next_offset: null });
    if (url === '/api/history/22') return response(detail);
    if (url === '/api/history/22/sets/44') return response({ id: 44, position: 1, weight: -75, result: 10, completed: true });
    if (url === '/api/bootstrap') return response({ gyms: [], active_workout: { id: 1, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' },
      workout_exercises: [{ id: 3, variation_id: 11, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell',
        tracking_type: 'repetitions', previous_sets: [{ result: 10, weight: -75 }], sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] }] });
    throw new Error('Unexpected request');
  };
  app.nodes['#open-history'].events.click();
  await settle();
  await nodes['#history-results'].buttons[0].events.click();
  assert.match(nodes['#history-detail'].innerHTML, /Edit set 1/);
  const status = node();
  const submit = node();
  const form = Object.assign(node(), {
    dataset: { historySet: '44', assisted: 'true' },
    elements: { weight: { value: '75' }, result: { value: '10', required: false }, completed: { checked: true } },
    closest: (selector) => selector === '[data-history-set]' ? form : null, reportValidity: () => true,
    querySelector: (selector) => selector === '.set-status' ? status : submit,
  });
  nodes['#history-detail'].querySelector = () => node();
  await nodes['#history-detail'].events.submit({ target: form, preventDefault() {} });
  const correction = requests.find(([url]) => url === '/api/history/22/sets/44');
  assert.deepEqual(JSON.parse(correction[1].body), { weight: -75, result: 10, completed: true });
  assert.match(app.nodes['#app'].innerHTML, /10 reps/);
  assert.equal(app.form.elements.result.value, '9');
  await nodes['#history-back'].events.click();
  assert.equal(requests.filter(([url]) => url.startsWith('/api/history?')).length, 2);
});

test('set card puts completion beside the inputs and has no separate save button', async () => {
  const app = await harness();
  const html = app.nodes['#app'].innerHTML;
  assert.match(html, /<div class="set-inputs">[\s\S]*name="result"[\s\S]*<label class="set-complete">Done <input name="completed"[\s\S]*?<\/div>/);
  assert.match(html, /aria-label="Mark Bench Press, set 1 completed and save"/);
  assert.match(html, /<button type="button" class="remove-set" aria-label="Remove Bench Press, set 1">/);
  assert.doesNotMatch(html, /Save changes|completion-hint/);
  assert.equal(app.form.querySelector('.set-retry').hidden, true);
});

test('a blocked set offers Retry, which saves it again', async () => {
  const app = await harness();
  const puts = [];
  app.env.fetch = async (path, options) => {
    puts.push(path);
    return puts.length === 1 ? response({ error: 'Set not found.' }, 404) : response({ id: 2, position: 1, weight: null, result: 8, completed: false });
  };
  app.form.elements.result.value = '8';
  app.form.events.input();
  app.form.events.submit({ preventDefault() {} });
  await settle();
  assert.match(app.form.querySelector('.set-status').textContent, /Set not found\. Review the set, then tap Retry\./);
  assert.equal([...app.timers.values()].filter((task) => task.delay === 1500).length, 0, 'a blocked save keeps its message');
  assert.equal(app.form.querySelector('.set-retry').hidden, false);
  app.form.querySelector('.set-retry').events.click();
  await settle();
  assert.deepEqual(puts, ['/api/sets/2', '/api/sets/2']);
  assert.equal(app.form.querySelector('.set-status').textContent, 'Saved to server');
  const statusTimers = () => [...app.timers].filter(([, task]) => task.delay === 1500 || task.delay === 400);
  for (let i = 0; i < 2; i += 1) for (const [id, task] of statusTimers()) { app.timers.delete(id); task.callback(); }
  assert.equal(app.form.querySelector('.set-status').textContent, '', 'a save that reached the server fades');
  assert.equal(app.form.querySelector('.set-retry').hidden, true);
  assert.equal(app.form.dataset.dirty, undefined);
});

test('pressing Enter in a set input saves immediately', async () => {
  const app = await harness();
  const puts = [];
  app.env.fetch = async (path, options) => { puts.push(JSON.parse(options.body)); return response({ id: 2, position: 1, weight: 40, result: 8, completed: false }); };
  app.form.elements.weight.value = '40';
  app.form.elements.result.value = '8';
  let prevented = false;
  app.form.events.keydown({ key: 'Enter', target: { type: 'number', tagName: 'INPUT' }, preventDefault() { prevented = true; } });
  await settle();
  assert.equal(prevented, true);
  assert.deepEqual(puts, [{ weight: 40, result: 8, completed: false }]);
  app.form.events.keydown({ key: 'Enter', target: { type: 'checkbox', tagName: 'INPUT' }, preventDefault() { assert.fail('checkbox Enter intercepted'); } });
});

test('Add exercise follows the exercise list and precedes Finish and Cancel without a fixed bar', async () => {
  const app = await harness();
  for (const empty of [false, true]) {
    if (empty) {
      app.form.isConnected = false;
      app.env.fetch = async () => response({ gyms: [], active_workout: { id: 1, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' }, workout_exercises: [] });
      await app.app.load();
    }
    const html = app.nodes['#app'].innerHTML;
    const order = ['class="exercise-list"', 'id="open-picker"', 'class="secondary" data-finish-workout', 'id="cancel-workout"', '</main>']
      .map((marker) => html.indexOf(marker));
    assert.ok(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])), `unexpected order ${order}`);
    assert.doesNotMatch(html, /bottom-action/);
    if (empty) assert.match(html, /No exercises yet[\s\S]*?<\/section>\s*<button class="primary accent add-exercise" id="open-picker">/);
  }
});

test('Add set shows the copy of the set above at once, then the server creates it before the set above is saved', async () => {
  const app = await harness();
  const requests = [];
  app.env.fetch = async (path, options) => {
    requests.push([`${options.method} ${path}`, options.body && JSON.parse(options.body)]);
    if (path === '/api/sets/2') return response({ id: 2, position: 1, weight: 60, result: 8, completed: false });
    return response({ id: 5, position: 2, weight: 60, result: 8, completed: false }, 201);
  };
  app.form.elements.weight.value = '60';
  app.form.elements.result.value = '8';
  app.form.events.input();
  app.addSetButton.events.click();
  // Shown before any answer, with the values typed into the set above.
  const added = app.forms.at(-1);
  assert.ok(Number(added.dataset.setId) < 0, 'a temporary id until the server answers');
  assert.equal(added.elements.weight.value, '60');
  assert.equal(added.elements.result.value, '8');
  assert.doesNotMatch(app.list.html, /is-complete|checked/);
  assert.equal(added.elements.weight.focused, true);
  for (let i = 0; i < 10; i += 1) await settle();
  // The new set is created first (with the values the phone showed), then the waiting draft is saved.
  assert.deepEqual(requests.map(([request]) => request), ['POST /api/workout-exercises/3/sets', 'PUT /api/sets/2']);
  const { request_id: requestId, ...values } = requests[0][1];
  assert.deepEqual(values, { weight: 60, result: 8, side: null, set_type: null });
  assert.ok(requestId);
  assert.deepEqual(JSON.parse(app.disk.getItem('gymdex:outbox:v1')).ops, []);
  assert.equal(app.nodes['#sync-status'].textContent, 'Synced');
});

test('duration sets distinguish the current side from last workout even when untagged', async () => {
  for (const [side, label] of [[null, 'Both sides'], ['right', 'Right side']]) {
    const app = await harness(storage(), { workout_exercises: [{ id: 3, exercise_name: 'Front Lever',
      variation_name: 'One Leg', equipment: 'Bodyweight', tracking_type: 'duration',
      previous_sets: [{ weight: 0, result: 7, side: 'left' }],
      sets: [{ id: 2, position: 1, weight: null, result: null, completed: false, side }] }] });
    const html = app.nodes['#app'].innerHTML;
    assert.ok(html.includes(`<strong class="current-side">${label}</strong>`));
    assert.doesNotMatch(html, /Last workout: Left|fill-previous/);
  }
});

test('tapping Last workout fills the set and saves it without completing it', async () => {
  const entry = (assisted, previous) => ({ workout_exercises: [{ id: 3, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell',
    assisted, tracking_type: 'repetitions', previous_sets: [previous], sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] }] });
  for (const [assisted, previous, shown, saved] of [
    [0, { weight: 50, result: 10 }, '50', 50],
    [1, { weight: -25, result: 8 }, '25', -25],
    [0, { weight: -10, result: 6 }, '10', -10],
    [0, { weight: null, result: 12 }, '', null],
  ]) {
    const app = await harness(storage(), entry(assisted, previous));
    assert.match(app.nodes['#app'].innerHTML, /<button type="button" class="previous-set fill-previous"[^>]*aria-label="Fill Bench Press, set 1 from last workout: [^"]+">Last workout: /);
    const bodies = [];
    app.env.fetch = async (path, options) => { bodies.push(JSON.parse(options.body)); return response({ id: 2, position: 1, weight: saved, result: previous.result, completed: false }); };
    app.form.querySelector('.fill-previous').events.click();
    await settle();
    assert.equal(app.form.elements.weight.value, shown);
    assert.equal(app.form.elements.weight.getAttribute('aria-label'),
      `Bench Press, set 1 ${previous.weight < 0 ? 'assistance' : 'weight'} in kilograms`);
    assert.equal(app.form.elements.result.value, String(previous.result));
    assert.deepEqual(bodies, [{ weight: saved, result: previous.result, completed: false }]);
  }
  const none = await harness();
  assert.match(none.nodes['#app'].innerHTML, /<div class="set-top"><\/div>/, 'nothing to show without a completed set last time');
  assert.doesNotMatch(none.nodes['#app'].innerHTML, /Last workout|No completed set/);
});

test('Last workout fills only empty fields, so a stray tap never overwrites typed values', async () => {
  const data = { workout_exercises: [{ id: 3, exercise_name: 'Deadlift', variation_name: 'Romanian', equipment: 'Barbell',
    tracking_type: 'repetitions', previous_sets: [{ weight: 130, result: 1, effort: '0' }], sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] }] };
  const app = await harness(storage(), data);
  const bodies = [];
  app.env.fetch = async (path, options) => { const body = JSON.parse(options.body); bodies.push(body); return response({ id: 2, position: 1, ...body }); };
  app.form.elements.weight.value = '130';
  app.form.elements.result.value = '2';
  app.form.querySelector('.fill-previous').events.click();
  await settle();
  assert.equal(app.form.elements.result.value, '2', 'typed reps stay');
  assert.deepEqual(bodies, []);
  assert.match(app.nodes['#toast'].textContent, /fills only empty fields/);
  app.form.elements.result.value = '';
  app.form.elements.weight.value = '125';
  app.form.querySelector('.fill-previous').events.click();
  await settle();
  assert.equal(app.form.elements.weight.value, '125', 'a typed weight stays');
  assert.equal(app.form.elements.result.value, '1', 'the empty reps are filled');
  assert.deepEqual(bodies, [{ weight: 125, result: 1, completed: false }]);
});

test('Last workout fills an untouched Add set copy completely, but not once its values are typed', async () => {
  const data = { workout_exercises: [{ id: 3, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell',
    tracking_type: 'repetitions', previous_sets: [{ weight: 50, result: 10 }, { weight: 55, result: 6 }, { weight: 57.5, result: 4 }],
    sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] }] };
  const app = await harness(storage(), data);
  const bodies = [];
  let nextId = 5;
  app.env.fetch = async (path, options) => {
    if (options.method === 'POST') return response({ id: nextId++, position: 2, weight: 60, result: 8, completed: false }, 201);
    const body = JSON.parse(options.body);
    bodies.push([path, body]);
    return response({ id: Number(path.split('/').at(-1)), position: 2, ...body });
  };
  app.form.elements.weight.value = '60';
  app.form.elements.result.value = '8';
  app.form.events.input();
  app.addSetButton.events.click();
  const copy = app.forms.at(-1);
  assert.equal(copy.elements.result.value, '8', 'Add set copied the set above');
  // Filled before the server answered: the fill follows the set to its server id.
  copy.querySelector('.fill-previous').events.click();
  for (let i = 0; i < 10; i += 1) await settle();
  assert.equal(copy.elements.weight.value, '55');
  assert.equal(copy.elements.result.value, '6');
  assert.deepEqual(bodies.find(([path]) => path === '/api/sets/5'), ['/api/sets/5', { weight: 55, result: 6, completed: false }]);

  // A copy whose reps were typed over keeps them, like any typed set.
  app.addSetButton.events.click();
  const typed = app.forms.at(-1);
  typed.elements.result.value = '2';
  typed.events.input();
  bodies.length = 0;
  typed.querySelector('.fill-previous').events.click();
  await settle();
  assert.equal(typed.elements.result.value, '2', 'typed reps stay');
  assert.equal(typed.elements.weight.value, '55');
  assert.match(app.nodes['#toast'].textContent, /fills only empty fields/);
});

test('Add set works without signal: the copy shows at once and waits on the phone, also across a reload', async () => {
  const app = await harness();
  const requests = [];
  app.env.navigator.onLine = false;
  app.env.fetch = async (path) => { requests.push(path); throw new Error('Offline'); };
  app.form.elements.result.value = '8';
  app.form.events.input();
  app.addSetButton.events.click();
  await settle();
  assert.deepEqual(requests, []);
  assert.equal(app.forms.length, 2);
  assert.equal(app.forms.at(-1).elements.result.value, '8');
  assert.match(app.nodes['#sync-status'].textContent, /^Offline\. Saved on phone; syncs when you are back online\./);
  const queued = JSON.parse(app.disk.getItem('gymdex:outbox:v1')).ops;
  assert.deepEqual(queued.map((op) => [op.kind, op.entryId, op.values.result]), [['addSet', 3, 8]]);
  // Reopened with the server reachable again: the queued set is shown on top of the server's copy, then sent.
  const posted = [];
  const reopened = await harness(app.disk);
  const bootstrap = reopened.env.fetch;
  reopened.env.fetch = async (path, options) => {
    if (path === '/api/bootstrap') return bootstrap(path, options);
    posted.push(`${options.method} ${path}`);
    return response({ id: 9, position: 2, weight: null, result: 8, completed: false }, 201);
  };
  assert.match(reopened.nodes['#app'].innerHTML, new RegExp(`data-set-id="${queued[0].setId}"`));
  await reopened.app.load();
  for (let i = 0; i < 10; i += 1) await settle();
  assert.ok(posted.includes('POST /api/workout-exercises/3/sets'));
  assert.deepEqual(JSON.parse(reopened.disk.getItem('gymdex:outbox:v1')).ops, []);
});

test('removing a set renumbers the remaining sets and pairs them with Last workout again', async () => {
  const blankSet = (id, position) => ({ id, position, weight: null, result: null, completed: false });
  const app = await harness(storage(), { workout_exercises: [{ id: 3, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell',
    tracking_type: 'repetitions', previous_sets: [{ weight: 80, result: 8 }, { weight: 85, result: 6 }, { weight: 90, result: 4 }],
    sets: [blankSet(2, 1), blankSet(5, 2), blankSet(6, 3)] }] });
  const questions = [];
  app.env.ask = async (question, options) => { questions.push(question, options); return true; };
  const requests = [];
  app.env.fetch = async (path, options) => {
    requests.push(`${options.method} ${path}`);
    return response({ ok: true, sets: [{ id: 5, position: 1 }, { id: 6, position: 2 }] });
  };
  const list = node();
  const addButton = node();
  const entryNode = { querySelector: (selector) => ({ '.sets-list': list, '.add-set': addButton })[selector] };
  Object.assign(app.form, { closest: () => entryNode, remove() { app.form.isConnected = false; } });
  await app.form.querySelector('.remove-set').events.click();
  assert.deepEqual(questions, ['Remove set 1?', { confirmLabel: 'Remove', danger: true }]);
  assert.deepEqual(requests, ['DELETE /api/sets/2']);
  const legends = [...list.innerHTML.matchAll(/data-set-id="(\d+)"[\s\S]*?data-set-type[^>]*>(\d+)<\/button>/g)].map(([, id, position]) => [id, position]);
  assert.deepEqual(legends, [['5', '1'], ['6', '2']]);
  assert.match(list.innerHTML, /aria-label="Remove Bench Press, set 2"/);
  assert.match(list.innerHTML, /data-set-id="5"[\s\S]*?Last workout: 80 kg × 8 reps[\s\S]*?data-set-id="6"[\s\S]*?Last workout: 85 kg × 6 reps/);
  assert.equal(addButton.focused, true);
});

test('the RIR button saves an Effort without changing completion, and picking it again clears it', async () => {
  const app = await harness(storage(), { workout_exercises: [{ ...pressEntry,
    sets: [{ id: 2, position: 1, weight: 60, result: 8, completed: true, effort: null }] }] });
  Object.assign(app.form.elements, { effort: { value: '' } });
  Object.assign(app.form.elements.weight, { value: '60' });
  Object.assign(app.form.elements.result, { value: '8' });
  app.form.elements.completed.checked = true;
  const offered = [];
  app.env.choose = async (question, options) => { offered.push({ question, ...options }); return '2'; };
  const bodies = [];
  app.env.fetch = async (path, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    return response({ id: 2, position: 1, weight: body.weight, result: body.result, completed: body.completed, effort: body.effort });
  };
  assert.match(app.nodes['#app'].innerHTML, /<button type="button" class="effort-button" data-set-effort data-recorded="false" aria-label="Effort for Bench Press, set 1: none"\s+aria-haspopup="dialog">RIR<\/button>/);
  await tapEffort(app);
  assert.equal(offered[0].question, 'Effort for Bench Press, set 1');
  assert.deepEqual(offered[0].choices.map((choice) => choice.name ?? choice.label), ['Failure', '0 reps left', '1 rep left', '2 reps left', '3 reps left', '4+ reps left']);
  assert.equal(offered[0].selected, null);
  assert.deepEqual(bodies, [{ weight: 60, result: 8, completed: true, effort: '2' }]);
  assert.equal(app.form.querySelector('[data-set-effort]').textContent, 'RIR 2');
  await tapEffort(app);
  assert.equal(offered[1].selected, '2');
  assert.deepEqual(bodies[1], { weight: 60, result: 8, completed: true, effort: null });
  assert.equal(app.form.querySelector('[data-set-effort]').textContent, 'RIR');
});

test('an Effort picked while the set is still saving is kept and saved', async () => {
  const app = await harness(storage(), { workout_exercises: [{ ...pressEntry,
    sets: [{ id: 2, position: 1, weight: null, result: null, completed: false, effort: null }] }] });
  Object.assign(app.form.elements, { effort: { value: '' } });
  const bodies = [];
  app.env.fetch = async (path, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    return response({ id: 2, position: 1, weight: body.weight, result: body.result, completed: body.completed, effort: body.effort });
  };
  app.form.elements.weight.value = '130';
  app.form.elements.result.value = '6';
  app.form.events.input();
  // The typing pause ends while the sheet is open: the save replaces the set in the workout data.
  app.env.choose = async () => {
    const [id, timer] = [...app.timers].find(([, task]) => task.delay === 800);
    app.timers.delete(id);
    await timer.callback();
    return '2';
  };
  await tapEffort(app);
  await settle();
  assert.deepEqual(bodies, [{ weight: 130, result: 6, completed: false, effort: null },
    { weight: 130, result: 6, completed: false, effort: '2' }]);
  assert.equal(app.form.querySelector('[data-set-effort]').textContent, 'RIR 2');
});

test('a Duration Set toggles Failure from its button without a sheet', async () => {
  const app = await harness(storage(), { workout_exercises: [{ ...pressEntry, tracking_type: 'duration',
    sets: [{ id: 2, position: 1, weight: null, result: null, completed: false, effort: null }] }] });
  Object.assign(app.form.elements, { effort: { value: '' } });
  app.env.choose = async () => { throw new Error('Duration Sets have no Effort sheet'); };
  const bodies = [];
  app.env.fetch = async (path, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    return response({ id: 2, position: 1, weight: null, result: null, completed: false, effort: body.effort });
  };
  assert.match(app.nodes['#app'].innerHTML, /aria-label="Effort for Bench Press, set 1: none"\s+aria-pressed="false">Failure<\/button>/);
  await tapEffort(app);
  await tapEffort(app);
  assert.deepEqual(bodies.map((body) => body.effort), ['failure', null]);
});

// Taps the harness form's Effort button through the app's delegated click handler.
async function tapEffort(app) {
  const button = { closest: () => app.form };
  await app.nodes['#app'].events.click({ target: { closest: (selector) => selector === '[data-set-effort]' ? button : null } });
  await settle();
}

test('the set marker sheet takes one sided set back to both sides', async () => {
  const app = await harness(storage(), { workout_exercises: [{ ...pressEntry,
    sets: [{ id: 2, position: 1, weight: 60, result: 8, completed: true, side: 'right' }] }] });
  Object.assign(app.form.elements, { side: { value: 'right' }, set_type: { value: '' } });
  Object.assign(app.form.elements.weight, { value: '60' });
  Object.assign(app.form.elements.result, { value: '8' });
  app.form.elements.completed.checked = true;
  const list = node();
  app.form.closest = (selector) => selector === '.sets-list' ? list : null;
  let offered;
  app.env.choose = async (question, options) => { offered = options; return 'side:'; };
  const bodies = [];
  app.env.fetch = async (path, options) => { bodies.push(JSON.parse(options.body)); return response({ id: 2, ...JSON.parse(options.body) }); };
  const marker = { closest: () => app.form };
  await app.nodes['#app'].events.click({ target: { closest: (selector) => selector === '[data-set-type]' ? marker : null } });
  await settle();
  assert.deepEqual(offered.choices.filter((choice) => choice.value?.startsWith?.('side:')).map((choice) => choice.label), ['Both sides', 'Right side', 'Left side']);
  assert.equal(app.form.elements.side.value, '');
  assert.equal(bodies.at(-1).side, null);
});

const pressEntry = { id: 3, variation_id: 11, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell',
  tracking_type: 'repetitions', previous_sets: [], sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] };
const plankEntry = { id: 4, variation_id: 12, exercise_name: 'Plank', variation_name: 'Front Plank', equipment: 'Bodyweight',
  tracking_type: 'duration', previous_sets: [], sets: [
    { id: 5, position: 1, weight: null, result: 60, completed: true }, { id: 6, position: 2, weight: null, result: null, completed: false }] };
function clickIn(app, selector, dataset) {
  const button = Object.assign(node(), { dataset });
  return app.nodes['#app'].events.click({ target: { closest: (wanted) => wanted === selector ? button : null } });
}

// Opens a Workout Exercise's ⋯ sheet. choose() taps one of its items, like a browser click
// whose target sits inside the item with these data attributes.
async function openExerciseMenu(app, entryId) {
  const opened = pickerSheet(app);
  opened.sheetNodes['[data-record-sides]'] = node();
  opened.sheetNodes['#weight-step'] = node();
  await clickIn(app, '[data-exercise-more]', { exerciseMore: String(entryId) });
  const html = app.nodes['#picker']?.innerHTML ?? '';
  const choose = (attribute, dataset) => opened.sheet.events.click({ target: {
    closest: (wanted) => wanted.split(', ').includes(attribute) ? Object.assign(node(), { dataset }) : null } });
  return { ...opened, html, choose };
}

test('supersets follow exercises across reordering and stay scoped to the current workout', async () => {
  const disk = storage();
  const data = { workout_exercises: [pressEntry, plankEntry] };
  const app = await harness(disk, data);
  app.env.choose = async (_, { choices }) => {
    assert.deepEqual(choices.map(choice => choice.value), [4]);
    return 4;
  };
  await (await openExerciseMenu(app, 3)).choose('[data-superset]', { superset: '3' });
  assert.match(app.nodes['#app'].innerHTML, /data-partner="4">Superset · Front Plank/);
  const reopened = await harness(disk, { workout_exercises: [plankEntry, pressEntry] });
  assert.match(reopened.nodes['#app'].innerHTML, /data-partner="3">Superset · Bench Press/);
  const next = await harness(disk, { ...data, active_workout: { id: 1, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:20:00' } });
  assert.doesNotMatch(next.nodes['#app'].innerHTML, /data-partner/);
  await (await openExerciseMenu(reopened, 4)).choose('[data-superset]', { superset: '4' });
  assert.doesNotMatch((await harness(disk, data)).nodes['#app'].innerHTML, /data-partner/);
});

test('supersets survive a refresh in memory and warn only if their own write failed', async () => {
  for (const failedKey of ['gymdex:supersets:v1', 'gymdex:workout:v1']) {
    const disk = storage();
    const save = disk.setItem;
    disk.setItem = (key, value) => {
      if (key === failedKey) throw new Error('Storage full');
      save(key, value);
    };
    const app = await harness(disk, { workout_exercises: [pressEntry, plankEntry] });
    app.env.choose = async () => 4;
    await (await openExerciseMenu(app, 3)).choose('[data-superset]', { superset: '3' });
    assert.match(app.nodes['#sync-status'].textContent, /Phone storage is unavailable/);
    assert.equal(app.nodes['#toast'].textContent, failedKey === 'gymdex:supersets:v1'
      ? 'Supersets will last until this page closes.' : '');
    await app.app.load();
    assert.match(app.nodes['#app'].innerHTML, /data-partner="4">Superset · Front Plank/);
  }
});

test('each exercise card has a ⋯ sheet with its tracking, sides, progress, replace, reorder, note and removal', async () => {
  const app = await harness(storage(), { workout_exercises: [pressEntry, { ...plankEntry, note: 'Elbows under shoulders' }] });
  const html = app.nodes['#app'].innerHTML;
  assert.doesNotMatch(html, /data-move-exercise|Move up|Move down|Exercise options|data-remove-exercise|data-record-sides/,
    'the card keeps to its sets');
  assert.match(html, /<summary class="exercise-summary"><h3 data-reorder-name="4">Front Plank<\/h3><span data-exercise-count="4">1\/2 done<\/span><\/summary>[\s\S]*?<button type="button" class="exercise-more" data-exercise-more="4" aria-label="More for Front Plank" aria-haspopup="dialog">/);
  const press = await openExerciseMenu(app, 3);
  assert.match(press.html, /<h2 id="picker-title">Bench Press<\/h2>/);
  const items = [...press.html.matchAll(/class="exercise-menu-item[^"]*"[^>]*>([^<]+)</g)].map((match) => match[1]);
  assert.deepEqual(items, ['View progress', 'Change variation', 'Replace exercise', 'Superset with…', 'Reorder exercises', 'Add note', 'Remove exercise']);
  assert.match(press.html, /Repetitions\. Weight is optional\.[\s\S]*?data-record-sides="3" aria-label="Record sides for Bench Press"/);
  assert.match(press.html, /class="exercise-menu-item danger" data-remove-exercise="3" aria-label="Remove Bench Press">Remove exercise/);
  app.nodes['#picker'].close();
  const plank = await openExerciseMenu(app, 4);
  assert.match(plank.html, /Duration in seconds\./);
  assert.doesNotMatch(plank.html, /Add note/, 'a note already shows on the card');
  app.nodes['#picker'].close();
  const alone = await harness(storage(), { workout_exercises: [pressEntry] });
  assert.match((await openExerciseMenu(alone, 3)).html, /data-reorder-exercises="3" disabled>Reorder exercises/);
});

test('Remove exercise in the ⋯ sheet closes the sheet and asks before removing', async () => {
  const app = await harness(storage(), { workout_exercises: [pressEntry, plankEntry] });
  const questions = [];
  app.env.ask = async (question) => { questions.push(question); return false; };
  const menu = await openExerciseMenu(app, 4);
  await menu.choose('[data-remove-exercise]', { removeExercise: '4' });
  assert.equal(app.nodes['#picker'], undefined, 'the sheet closes first');
  assert.deepEqual(questions, ['Remove Front Plank and its 2 sets from this workout? This cannot be undone.']);
  assert.match(app.nodes['#app'].innerHTML, /Front Plank/);
});

test('Add note in the ⋯ sheet opens an empty note on the card, which an empty render drops again', async () => {
  const app = await harness(storage(), { workout_exercises: [pressEntry] });
  assert.doesNotMatch(app.nodes['#app'].innerHTML, /data-note-target="exercise:3"|Add note/, 'no note row on the card');
  const menu = await openExerciseMenu(app, 3);
  await menu.choose('[data-add-note]', { addNote: '3' });
  assert.equal(app.nodes['#picker'], undefined);
  assert.match(app.nodes['#app'].innerHTML, /<details class="note" open>[\s\S]*?<textarea data-note-target="exercise:3"[^>]*aria-label="Note for Bench Press"/);
  await app.app.load();
  assert.doesNotMatch(app.nodes['#app'].innerHTML, /data-note-target="exercise:3"/, 'left empty, it goes away');
});

test('removing an exercise asks first, then drops it and its drafts from the workout', async () => {
  const disk = storage();
  new DraftStore(() => disk).put(1, 6, { weight: '', result: '45', completed: false, assistance: false });
  const app = await harness(disk, { workout_exercises: [pressEntry, plankEntry] });
  const requests = [];
  const questions = [];
  app.env.fetch = async (url, options) => { requests.push(`${options.method} ${url}`); return response({ ok: true }); };
  app.env.ask = async (question, options) => { questions.push(question, options); return false; };
  await clickIn(app, '[data-remove-exercise]', { removeExercise: '4' });
  assert.deepEqual(requests, []);
  assert.deepEqual(questions, ['Remove Front Plank and its 2 sets from this workout? This cannot be undone.',
    { confirmLabel: 'Remove', danger: true }]);
  assert.equal(app.nodes['#toast'].textContent, '', 'declining is not a blocked removal');
  app.env.ask = async () => true;
  await clickIn(app, '[data-remove-exercise]', { removeExercise: '4' });
  assert.deepEqual(requests, ['DELETE /api/workout-exercises/4']);
  assert.doesNotMatch(app.nodes['#app'].innerHTML, /Plank/);
  assert.match(app.nodes['#app'].innerHTML, /<h2>Exercises<\/h2><span>1<\/span>/);
  assert.equal(app.nodes['#toast'].textContent, 'Front Plank removed.');
  assert.equal(new DraftStore(() => disk).get(1, 6), null);
  assert.deepEqual(new DraftStore(() => disk).cachedWorkout().workout_exercises.map((entry) => entry.id), [3]);
});

test('the workout header shows elapsed time and ticks without re-rendering the set forms', async () => {
  const app = await harness();
  assert.match(app.nodes['#app'].innerHTML, /Started 12:00[\s\S]*id="workout-elapsed"[^>]*>25 min</);
  assert.equal(app.nodes['#app'].innerHTML.match(/Finish workout/g).length, 1, 'only the Finish workout button below the exercises');
  app.form.elements.weight.value = '40';
  app.form.elements.weight.focus();
  const html = app.nodes['#app'].innerHTML;
  app.clock.now = Date.parse('2026-09-22T11:07:30Z');
  for (const { callback } of app.intervals.values()) callback();
  assert.equal(app.nodes['#workout-elapsed'].textContent, '1 h 07 min');
  assert.equal(app.nodes['#app'].innerHTML, html);
  assert.equal(app.form.elements.weight.value, '40');
  assert.equal(app.form.elements.weight.focused, true);
});

test('the elapsed time stops ticking once the workout is finished', async () => {
  const app = await harness();
  const tickers = () => [...app.intervals.values()].filter(({ callback }) => {
    app.nodes['#workout-elapsed'].textContent = '';
    callback();
    return app.nodes['#workout-elapsed'].textContent !== '';
  }).length;
  await app.app.load();
  assert.equal(tickers(), 1);
  app.env.fetch = async (path) => response(path === '/api/bootstrap' ? { gyms: [], active_workout: null, workout_exercises: [] } : { ok: true });
  await app.nodes['#finish'].events.click();
  assert.match(app.nodes['#app'].innerHTML, /No active workout/);
  assert.equal(app.intervals.size, 1, 'only the pending-set retry interval remains');
  assert.equal(tickers(), 0);
});

test('a workout started more than 3 hours ago offers Finish it, which uses the normal finish flow', async () => {
  const fresh = await harness(storage(), {}, { now: Date.parse('2026-09-22T12:59:00Z') });
  assert.doesNotMatch(fresh.nodes['#app'].innerHTML, /stale-banner/);
  const app = await harness(storage(), {}, { now: Date.parse('2026-09-22T13:01:00Z') });
  assert.match(app.nodes['#app'].innerHTML,
    /id="stale-banner"[\s\S]*started 3 h 01 min ago[\s\S]*id="stale-finish"[^>]*>Finish it<[\s\S]*id="stale-keep"[^>]*>Keep going</);
  const requests = [];
  app.env.fetch = async (path, options) => {
    requests.push(`${options?.method ?? 'GET'} ${path}`);
    return response(path === '/api/bootstrap' ? { gyms: [], active_workout: null, workout_exercises: [] } : { ok: true });
  };
  const finishing = deferred();
  const reply = app.env.fetch;
  app.env.fetch = async (path, options) => path === '/api/workouts/1/complete' ? finishing.promise.then(() => reply(path, options)) : reply(path, options);
  const pending = app.nodes['#stale-finish'].events.click();
  // Like the other finish buttons, Finish it is disabled while the workout finishes.
  assert.equal(app.nodes['#stale-finish'].disabled, true);
  finishing.resolve();
  await pending;
  assert.ok(requests.includes('POST /api/workouts/1/complete'), requests.join());
  assert.match(app.nodes['#app'].innerHTML, /No active workout/);
  assert.match(app.nodes['#toast'].textContent, /Workout finished/);
});

test('a tapped Still working out? notification asks in the banner however recent the workout, until Keep going', async () => {
  const app = await harness(storage(), {}, { now: Date.parse('2026-09-22T11:00:30Z'), location: { search: '?still-training=1' } });
  assert.match(app.nodes['#app'].innerHTML, /id="stale-banner"[\s\S]*started 1 h 00 min ago/);
  // The question is asked once: reloading the page does not ask again.
  assert.equal(app.env.window.history.url, '/');
  app.nodes['#stale-keep'].events.click();
  assert.equal(app.nodes['#stale-banner'].hidden, true);
  await app.app.load();
  assert.doesNotMatch(app.nodes['#app'].innerHTML, /stale-banner/);
});

test('Finish it explains why a workout with an unsaved set cannot finish yet', async () => {
  const disk = storage();
  new DraftStore(() => disk).put(1, 2, { weight: '', result: '', completed: true, assistance: false });
  const app = await harness(disk, {}, { now: Date.parse('2026-09-22T16:00:00Z') });
  const requests = [];
  app.env.fetch = async (path, options) => { requests.push(`${options?.method ?? 'GET'} ${path}`); return response({ ok: true }); };
  let scrolled = false;
  app.form.scrollIntoView = () => { scrolled = true; };
  await app.nodes['#stale-finish'].events.click();
  assert.deepEqual(requests, []);
  assert.equal(scrolled, true);
  assert.equal(app.nodes['#toast'].textContent, 'Not finished yet: fix the highlighted set, then try again.');

  // Without signal a valid workout finishes on the phone; its sets and Finish wait in the outbox.
  app.env.navigator.onLine = false;
  app.env.fetch = async (path, options) => { requests.push(`${options?.method ?? 'GET'} ${path}`); throw new Error('Offline'); };
  app.form.elements.result.value = '5';
  app.form.events.input();
  app.nodes['#summary-history'] = node();
  app.nodes['#summary-routine'] = node();
  await app.nodes['#stale-finish'].events.click();
  assert.deepEqual(requests, ['GET /api/bootstrap']);
  assert.match(app.nodes['#app'].innerHTML, /Workout complete/);
  assert.equal(app.nodes['#toast'].textContent, 'Workout finished on this phone. It syncs when you are back online.');
  assert.deepEqual(JSON.parse(app.disk.getItem('gymdex:outbox:v1')).ops.map((op) => [op.kind, op.body?.result]),
    [['saveSet', 5], ['finish', undefined]]);
  assert.match(app.nodes['#sync-status'].textContent, /^Offline\. Saved on phone/);
  // Until Finish syncs, history has no such workout to show or save as a routine.
  for (const button of ['#summary-history', '#summary-routine']) {
    app.nodes['#toast'].textContent = '';
    await app.nodes[button].events.click();
    assert.equal(app.nodes['#toast'].textContent, 'This workout is still syncing. Try again once it has synced.');
  }
  assert.deepEqual(requests, ['GET /api/bootstrap']);
});

test('Finish says how many sets have values but are not marked Done', async () => {
  const sets = [{ id: 2, position: 1, weight: 60, result: 8, completed: true }, { id: 4, position: 2, weight: 60, result: 8, completed: false },
    { id: 5, position: 3, weight: null, result: null, completed: false }];
  const app = await harness(storage(), { workout_exercises: [{ id: 3, exercise_name: 'Bench Press', variation_name: 'Standard',
    equipment: 'Barbell', previous_sets: [], sets }] }, { now: Date.parse('2026-09-22T16:00:00Z') });
  const questions = [];
  app.env.ask = async (question) => { questions.push(question); return false; };
  await app.nodes['#stale-finish'].events.click();
  assert.deepEqual(questions, ["Finish this workout? 1 set has values but isn't marked Done, so it won't count."]);
});

test('declining the finish question leaves the workout without a warning', async () => {
  const app = await harness(storage(), {}, { now: Date.parse('2026-09-22T16:00:00Z') });
  const answer = deferred();
  const questions = [];
  app.env.ask = (question) => { questions.push(question); return answer.promise; };
  const pending = app.nodes['#stale-finish'].events.click();
  await settle();
  assert.deepEqual(questions, ['Finish this workout?']);
  // The workout stays frozen while the sheet waits for an answer.
  assert.equal(app.nodes['#stale-finish'].disabled, true);
  assert.equal(app.nodes.main.inert, true);
  answer.resolve(false);
  await pending;
  assert.equal(app.nodes['#stale-finish'].disabled, false);
  assert.equal(app.nodes.main.inert, false);
  assert.equal(app.nodes['#toast'].textContent, '');
  assert.match(app.nodes['#app'].innerHTML, /id="stale-banner"/);
});

test('workout and exercise notes stay collapsed, keep drafts on the phone, and autosave after a typing pause', async () => {
  const noted = { active_workout: { id: 1, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00', note: 'Slept <5h' },
    workout_exercises: [{ ...pressEntry, note: 'Grip' }] };
  const app = await harness(storage(), noted);
  const html = app.nodes['#app'].innerHTML;
  assert.match(html, /<details class="note"[^>]*>\s*<summary[^>]*>[\s\S]*?Workout note[\s\S]*?<textarea data-note-target="workout"[^>]*maxlength="1000"[^>]*>Slept &lt;5h<\/textarea>/);
  assert.match(html, /<span class="note-label" data-note-summary="exercise:3" data-label="Note">Note<\/span>[\s\S]*?<textarea data-note-target="exercise:3"[^>]*aria-label="Note for Bench Press"[^>]*>Grip<\/textarea>/);
  assert.doesNotMatch(html, /<details class="note"[^>]*\bopen\b/, 'notes are collapsed so the recording path stays short');
  const order = ['id="workout-elapsed"', 'data-note-target="workout"', 'class="rest-timer"', 'data-note-target="exercise:3"',
    'class="exercise-summary"', 'class="machine-line"', 'class="sets-list"', 'data-add-set="3"', 'data-exercise-more="3"', 'id="open-picker"', 'data-finish-workout'].map((marker) => html.indexOf(marker));
  assert.ok(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])), `unexpected order ${order}`);

  const requests = [];
  app.env.fetch = async (path, options) => {
    requests.push([`${options.method} ${path}`, JSON.parse(options.body)]);
    return response({ id: 3, note: 'Seat 4' });
  };
  const field = app.noteField('exercise:3');
  field.value = 'Seat 4';
  field.events.input();
  assert.equal(app.nodes['#sync-status'].textContent, 'Saved on phone, syncing…');
  const reopened = await harness(app.disk, noted);
  assert.match(reopened.nodes['#app'].innerHTML, /<details class="note" open[^>]*>[\s\S]*?<textarea data-note-target="exercise:3"[^>]*>Seat 4<\/textarea>/);
  // The name starts with the visible label, so Voice Control's "Tap Note" finds it, and an open note
  // says it collapses rather than reading like a delete.
  assert.match(reopened.nodes['#app'].innerHTML, /<details class="note" open[^>]*>\s*<summary><span class="note-label"[^>]*>Note<\/span><span class="visually-hidden"> for Bench Press<\/span><span class="note-preview"[^>]*>[^<]*<\/span><span class="visually-hidden" data-note-collapse>, collapse<\/span><\/summary>/,
    'an open note is named for collapsing, not deleting');
  assert.doesNotMatch(reopened.nodes['#app'].innerHTML, /<summary[^>]*aria-label/, 'no summary hides its visible label behind aria-label');
  assert.match(html, /<summary><span class="note-label"[^>]*>Workout note<\/span><span class="note-preview"[^>]*>[^<]*<\/span><span class="visually-hidden" data-note-collapse><\/span><\/summary>/, 'a closed note keeps its visible label as its name');
  assert.deepEqual(requests, []);
  [...app.timers.values()].find((timer) => timer.delay === 800).callback();
  await settle();
  assert.deepEqual(requests, [['PUT /api/workout-exercises/3/note', { note: 'Seat 4' }]]);
  assert.equal(app.nodes['#sync-status'].textContent, 'Synced');
  assert.equal(new DraftStore(() => app.disk).cachedWorkout().workout_exercises[0].note, 'Seat 4');
});

test('history detail lists the workout\'s new bests and marks their sets', async () => {
  const app = await harness();
  const { nodes } = historyDOM(app);
  const workout = { id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00', completed_at: '2026-09-22 11:00:00' };
  const entry = { id: 5, variation_id: 7, exercise_name: 'Dip', variation_name: 'Assisted', equipment: 'Machine', tracking_type: 'repetitions',
    sets: [{ id: 8, result: 8, weight: -25, completed: 1, side: 'left' }, { id: 9, result: 8, weight: -30, completed: 1 }],
    records: [{ set_id: 8, type: 'weight', side: 'left', value: -25, previous: -30 }] };
  app.env.fetch = async (path) => response(path.includes('?') ? { workouts: [workout], next_offset: null } : { workout, workout_exercises: [entry] });
  app.nodes['#open-history'].events.click();
  await settle();
  nodes['#history-results'].buttons[0].events.click();
  await settle();
  const html = nodes['#history-detail'].innerHTML;
  assert.match(html, /1 new best<\/h2>/);
  assert.match(html, /Assisted Dip · Left<\/span><span>Least assistance 25 kg assist \(was 30 kg assist\)/);
  assert.equal(html.match(/New best · Least assistance/g).length, 1);
});

test('history detail shows notes as text and saves an added exercise note', async () => {
  const app = await harness();
  const { nodes } = historyDOM(app);
  const workout = { id: 22, gym_id: 1, gym_name: 'Home', started_at: '2026-09-21 10:00:00', completed_at: '2026-09-21 11:00:00',
    note: 'Line one\n<b>bold</b>' };
  const detail = { workout, workout_exercises: [{ id: 33, variation_id: 11, exercise_name: 'Bench Press', variation_name: 'Standard',
    equipment: 'Barbell', manufacturer: '', label: '', tracking_type: 'repetitions', note: '', sets: [] }] };
  const requests = [];
  app.env.fetch = async (url, options) => {
    requests.push([url, options]);
    if (url.startsWith('/api/history?')) return response({ workouts: [{ ...workout, exercise_count: 1, completed_set_count: 0 }], next_offset: null });
    if (url === '/api/history/22') return response(detail);
    if (url === '/api/workout-exercises/33/note') return response({ id: 33, note: 'Paused reps' });
    throw new Error('Unexpected request');
  };
  app.nodes['#open-history'].events.click();
  await settle();
  await nodes['#history-results'].buttons[0].events.click();
  let html = nodes['#history-detail'].innerHTML;
  assert.match(html, /<p class="note-text">Line one\n&lt;b&gt;bold&lt;\/b&gt;<\/p>/);
  assert.match(html, /data-edit-note="exercise:33"[\s\S]*?<div class="history-exercise-heading"><h3>Bench Press<\/h3>[\s\S]*?<p class="meta">Barbell<\/p>/, 'the exercise note sits above the exercise heading');
  assert.doesNotMatch(html, /<b>/);
  assert.doesNotMatch(html, /data-replace-exercise|Replace exercise/, 'a Completed Workout cannot replace an exercise');
  assert.match(html, /data-edit-note="workout"[^>]*>Edit workout note</);
  assert.match(html, /data-edit-note="exercise:33"[^>]*aria-label="Add note for Bench Press"[^>]*>Add note</);
  assert.match(html, /<form class="history-note-form" data-history-note="exercise:33" hidden>[\s\S]*?<textarea name="note"[^>]*maxlength="1000"/);
  const status = node();
  const form = Object.assign(node(), {
    dataset: { historyNote: 'exercise:33' }, elements: { note: { value: 'Paused reps' } },
    closest: (selector) => selector === '[data-history-note]' ? form : null,
    querySelector: (selector) => selector === '.set-status' ? status : node(),
  });
  nodes['#history-detail'].querySelector = () => node();
  await nodes['#history-detail'].events.submit({ target: form, preventDefault() {} });
  const saved = requests.find(([url]) => url === '/api/workout-exercises/33/note');
  assert.equal(saved[1].method, 'PUT');
  assert.deepEqual(JSON.parse(saved[1].body), { note: 'Paused reps' });
  html = nodes['#history-detail'].innerHTML;
  assert.match(html, /<p class="note-text">Paused reps<\/p>/);
  assert.match(html, /data-edit-note="exercise:33"[^>]*>Edit note</);
  assert.equal(app.nodes['#toast'].textContent, 'Note saved.');
});

test('Keep going hides the stale workout banner for that workout, also after reopening', async () => {
  const late = { now: Date.parse('2026-09-22T16:00:00Z') };
  const app = await harness(storage(), {}, late);
  app.nodes['#stale-keep'].events.click();
  assert.equal(app.nodes['#stale-banner'].hidden, true);
  const reopened = await harness(app.disk, {}, late);
  assert.doesNotMatch(reopened.nodes['#app'].innerHTML, /stale-banner/);
  const nextWorkout = await harness(app.disk, { active_workout: { id: 2, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' } }, late);
  assert.match(nextWorkout.nodes['#app'].innerHTML, /id="stale-banner"/);
});

// Opens history detail for a Completed Workout with fetch answered by routes ("METHOD url" keys).
async function openHistoryDetail(app, detail, routes) {
  const { dialog, nodes } = historyDOM(app);
  const requests = [];
  app.env.fetch = async (url, options = {}) => {
    const key = `${options.method ?? 'GET'} ${url}`;
    requests.push(key);
    if (url.startsWith('/api/history?')) return response({ workouts: [{ ...detail.workout, exercise_count: 1, completed_set_count: 1 }], next_offset: null });
    if (key === `GET /api/history/${detail.workout.id}`) return response(structuredClone(detail));
    if (key in routes) return response(routes[key]);
    throw new Error('Unexpected request');
  };
  app.nodes['#open-history'].events.click();
  await settle();
  await nodes['#history-results'].buttons[0].events.click();
  const click = (selector, dataset) => nodes['#history-detail'].events.click({
    target: { closest: (wanted) => wanted === selector ? Object.assign(node(), { dataset }) : null },
  });
  return { dialog, nodes, requests, click };
}

const completedDetail = () => ({
  workout: { id: 22, gym_id: 1, gym_name: 'Home', started_at: '2026-09-21 10:00:00', completed_at: '2026-09-21 11:00:00' },
  workout_exercises: [{ id: 33, variation_id: 11, exercise_name: 'Bench Press', variation_name: 'Standard',
    equipment: 'Barbell', manufacturer: '', label: '', tracking_type: 'repetitions',
    sets: [{ id: 44, position: 1, weight: 80, result: 8, completed: 1 }] }],
});
const refreshedBootstrap = (previousSets) => ({ gyms: [], active_workout: { id: 1, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' },
  workout_exercises: [{ id: 3, variation_id: 11, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell',
    tracking_type: 'repetitions', previous_sets: previousSets, sets: [{ id: 2, position: 1, weight: null, result: null, completed: false }] }] });

test('adding a set to a completed workout copies the set above and opens it for correction', async () => {
  const app = await harness();
  const { nodes, requests, click } = await openHistoryDetail(app, completedDetail(), {
    'POST /api/history/22/exercises/33/sets': { id: 45, position: 2, weight: 80, result: 8, completed: 0 },
    'GET /api/bootstrap': refreshedBootstrap([{ weight: 70, result: 5 }]),
  });
  assert.match(nodes['#history-detail'].innerHTML, /<button type="button" class="secondary history-add-set" data-add-history-set="33" aria-label="Add set to Bench Press">Add set<\/button>/);
  const added = Object.assign(node(), { hidden: true, elements: { weight: node() } });
  nodes['#history-detail'].querySelector = (selector) => selector === '[data-history-set="45"]' ? added : node();
  await click('[data-add-history-set]', { addHistorySet: '33' });
  assert.ok(requests.includes('POST /api/history/22/exercises/33/sets'));
  assert.match(nodes['#history-detail'].innerHTML, /Set 2: 8 reps · 80 kg<\/span><span class="meta">Not completed/);
  assert.equal(added.hidden, false);
  assert.equal(added.elements.weight.focused, true);
  // Last workout references in the active workout are refreshed from the server.
  assert.match(app.nodes['#app'].innerHTML, /Last workout: 70 kg × 5 reps/);
  assert.equal(app.nodes['#toast'].textContent, 'Set 2 added. Correct it and mark it completed.');
});

test('deleting a set from a completed workout asks first and renumbers the remaining sets', async () => {
  const app = await harness();
  const detail = completedDetail();
  detail.workout_exercises[0].sets.push({ id: 46, position: 2, weight: 85, result: 6, completed: 1 });
  const { nodes, requests, click } = await openHistoryDetail(app, detail, {
    'DELETE /api/history/22/sets/44': { ok: true },
    'GET /api/bootstrap': refreshedBootstrap([{ weight: 85, result: 6 }]),
  });
  assert.match(nodes['#history-detail'].innerHTML, /<button type="button" class="text-button history-delete-set" data-delete-history-set="44">Delete set 1<\/button>/);
  const questions = [];
  app.env.ask = async (question, options) => { questions.push(question, options); return false; };
  await click('[data-delete-history-set]', { deleteHistorySet: '44' });
  assert.deepEqual(questions, ['Delete set 1 of Bench Press from this completed workout? This cannot be undone.',
    { confirmLabel: 'Delete', danger: true }]);
  assert.ok(!requests.some((request) => request.startsWith('DELETE')));
  app.env.ask = async () => true;
  await click('[data-delete-history-set]', { deleteHistorySet: '44' });
  assert.ok(requests.includes('DELETE /api/history/22/sets/44'));
  const html = nodes['#history-detail'].innerHTML;
  assert.match(html, /Set 1: 6 reps · 85 kg/);
  assert.doesNotMatch(html, /Set 2:|80 kg/);
  assert.match(app.nodes['#app'].innerHTML, /Last workout: 85 kg × 6 reps/);
  assert.equal(app.nodes['#toast'].textContent, 'Set 1 deleted.');
  await nodes['#history-back'].events.click();
  assert.equal(requests.filter((request) => request.startsWith('GET /api/history?')).length, 2);
});

test('deleting a completed workout needs the typed word DELETE and returns to the refreshed list', async () => {
  const app = await harness();
  app.form.elements.result.value = '9';
  app.form.events.input();
  const { nodes, requests, click } = await openHistoryDetail(app, completedDetail(), {
    'DELETE /api/history/22': { ok: true },
    'GET /api/bootstrap': refreshedBootstrap([]),
  });
  const html = nodes['#history-detail'].innerHTML;
  assert.match(html, /<button type="button" class="text-button history-delete-workout" data-delete-workout-toggle>Delete workout<\/button>/);
  assert.match(html, /<form class="history-delete-form" data-delete-workout hidden>[\s\S]*Type DELETE to confirm <input name="confirmation"/);
  const status = node();
  const form = Object.assign(node(), { hidden: true, elements: { confirmation: Object.assign(node(), { value: '' }) },
    closest: (selector) => selector === '[data-delete-workout]' ? form : null,
    querySelector: (selector) => selector === '.set-status' ? status : node(), reset() { form.elements.confirmation.value = ''; } });
  nodes['#history-detail'].querySelector = (selector) => selector === '[data-delete-workout]' ? form : node();
  await click('[data-delete-workout-toggle]', {});
  assert.equal(form.hidden, false);
  assert.equal(form.elements.confirmation.focused, true);
  const submit = () => nodes['#history-detail'].events.submit({ target: form, preventDefault() {} });
  form.elements.confirmation.value = 'yes';
  await submit();
  assert.equal(status.textContent, 'Type DELETE to delete this workout.');
  assert.ok(!requests.some((request) => request.startsWith('DELETE')));
  form.elements.confirmation.value = ' delete ';
  await submit();
  assert.ok(requests.includes('DELETE /api/history/22'));
  assert.equal(nodes['#history-detail-view'].hidden, true);
  assert.equal(nodes['#history-list-view'].hidden, false);
  assert.equal(requests.filter((request) => request.startsWith('GET /api/history?')).length, 2);
  assert.equal(app.nodes['#toast'].textContent, 'Workout deleted.');
  // The active workout and its unsaved draft survive the refresh.
  assert.match(app.nodes['#app'].innerHTML, /Workout active/);
  assert.equal(app.form.elements.result.value, '9');
});

test('deleting the only workout on an older history page returns to the newer page', async () => {
  const app = await harness();
  const { nodes } = historyDOM(app);
  const detail = completedDetail();
  const listed = (id) => ({ ...detail.workout, id, exercise_count: 1, completed_set_count: 1 });
  const newer = Array.from({ length: 20 }, (_, index) => listed(100 + index));
  let deleted = false;
  const urls = [];
  app.env.fetch = async (url, options = {}) => {
    urls.push(`${options.method ?? 'GET'} ${url}`);
    if (url === '/api/history?offset=0') return response({ workouts: newer, next_offset: deleted ? null : 20 });
    if (url === '/api/history?offset=20') return response({ workouts: deleted ? [] : [listed(22)], next_offset: null });
    if (url === '/api/history/22' && options.method === 'DELETE') { deleted = true; return response({ ok: true }); }
    if (url === '/api/history/22') return response(structuredClone(detail));
    if (url === '/api/bootstrap') return response(refreshedBootstrap([]));
    throw new Error('Unexpected request');
  };
  app.nodes['#open-history'].events.click();
  await settle();
  nodes['#history-next'].events.click();
  await settle();
  await nodes['#history-results'].buttons[0].events.click();
  const form = Object.assign(node(), { elements: { confirmation: Object.assign(node(), { value: 'DELETE' }) },
    closest: (selector) => selector === '[data-delete-workout]' ? form : null, querySelector: () => node() });
  await nodes['#history-detail'].events.submit({ target: form, preventDefault() {} });
  await settle();
  assert.equal(urls.at(-1), 'GET /api/history?offset=0');
  assert.match(nodes['#history-message'].textContent, /Completed workouts, newest first/);
  assert.equal(nodes['#history-results'].buttons.length, 20);
  assert.equal(nodes['#history-previous'].disabled, true);
  assert.equal(app.nodes['#toast'].textContent, 'Workout deleted.');
});

const reply = (status, body) => ({ reply: true, status, body });
const manageOverview = (gyms, extra = {}) => ({ gyms, configurations: [], exercises: [], ...extra });

// Opens Manage from the start screen. Each route is a body, a reply(), or a function returning either.
async function openManage(app, routes) {
  const nodes = {};
  const dialog = node();
  dialog.querySelector = (selector) => nodes[selector] ??= node();
  dialog.showModal = () => { dialog.open = true; };
  dialog.remove = () => { dialog.removed = true; delete app.nodes['#manage']; };
  dialog.close = () => { dialog.open = false; dialog.events.close(); };
  app.env.document.createElement = () => dialog;
  app.env.document.body = { append: () => { app.nodes['#manage'] = dialog; } };
  const requests = [];
  app.env.fetch = async (url, options = {}) => {
    const key = `${options.method ?? 'GET'} ${url}`;
    requests.push([key, options.body && JSON.parse(options.body)]);
    if (!(key in routes)) throw new Error(`Unexpected request ${key}`);
    const route = typeof routes[key] === 'function' ? routes[key]() : routes[key];
    return route?.reply ? response(route.body, route.status) : response(structuredClone(route));
  };
  await app.nodes['#open-manage'].events.click();
  await settle();
  const content = nodes['#manage-content'];
  const click = (selector, dataset) => content.events.click({
    target: { closest: (wanted) => wanted === selector ? Object.assign(node(), { dataset }) : null },
  });
  return { dialog, nodes, content, requests, click };
}

const startData = (gyms, archived = []) => ({ gyms, archived_gyms: archived, active_workout: null, workout_exercises: [] });
const home = { id: 1, name: 'Home' };
const annex = { id: 2, name: 'Annex <b>' };

test('Manage is on the start screen but not during a workout', async () => {
  const active = await harness();
  assert.doesNotMatch(active.nodes['#app'].innerHTML, /open-manage|>Manage</);
  const start = await harness(storage(), startData([home]));
  assert.match(start.nodes['#app'].innerHTML, /<div class="section-title"><h2>Your gyms<\/h2><button type="button" class="text-button manage-open" id="open-manage">Manage<\/button><\/div>/);
});

test('Manage lists gyms with Delete or Archive, and archiving hides the gym from the start screen', async () => {
  const app = await harness(storage(), startData([home, annex]));
  let archived = false;
  const questions = [];
  const options = [];
  app.env.ask = async (question, asked) => { questions.push(question); options.push(asked); return questions.length > 1; };
  const { content, requests, click, nodes } = await openManage(app, {
    'GET /api/manage': () => manageOverview([
      { ...annex, archived, used: true }, { ...home, archived: false, used: false },
    ], { configurations: [{ id: 5, gym_id: 1, gym_name: 'Home', gym_archived: false, variation_id: 11, exercise_name: 'Bench Press',
      variation_name: 'Incline', equipment: 'Machine', manufacturer: 'Technogym', label: 'Press 1', archived: false, used: true }] }),
    'DELETE /api/manage/gyms/2': () => { archived = true; return { outcome: 'archived' }; },
    'GET /api/bootstrap': () => startData([home], [annex]),
  });
  assert.equal(nodes['#manage-message'].textContent, '');
  let html = content.innerHTML;
  assert.match(html, /<details class="manage-section" data-section="gyms" open>/);
  assert.match(html, /Exercise Configurations/);
  assert.match(html, /Incline Bench Press[\s\S]*Machine · Technogym · Press 1/);
  assert.match(html, /Custom Exercise Variations[\s\S]*No custom variations yet/);
  assert.match(html, /Annex &lt;b&gt;[\s\S]*data-manage-remove="gym:2"[^>]*>Archive<\/button>/);
  assert.match(html, /data-manage-remove="gym:1"[^>]*>Delete<\/button>/);
  assert.doesNotMatch(html, /<b>/);
  await click('[data-manage-remove]', { manageRemove: 'gym:2' });
  assert.match(questions[0], /^Archive Annex <b>\? /);
  assert.deepEqual(options[0], { confirmLabel: 'Archive', danger: true });
  assert.ok(!requests.some(([key]) => key.startsWith('DELETE')));
  await click('[data-manage-remove]', { manageRemove: 'gym:2' });
  assert.ok(requests.some(([key]) => key === 'DELETE /api/manage/gyms/2'));
  assert.equal(app.nodes['#toast'].textContent, 'Annex <b> archived.');
  assert.doesNotMatch(app.nodes['#app'].innerHTML, /data-gym-id="2"/);
  assert.match(app.nodes['#app'].innerHTML, /data-gym-id="1"/);
  html = content.innerHTML;
  assert.match(html, /Archived \(1\)[\s\S]*Annex &lt;b&gt;[\s\S]*data-manage-restore="gym:2"[^>]*>Restore<\/button>/);
});

test('a rename conflict shows the server error beside the new name', async () => {
  const app = await harness(storage(), startData([home, annex]));
  const { content, requests, click } = await openManage(app, {
    'GET /api/manage': manageOverview([{ ...annex, archived: false, used: false }, { ...home, archived: false, used: true }]),
    'PUT /api/manage/gyms/2': reply(409, { error: 'A gym named Home already exists.' }),
  });
  assert.match(content.innerHTML, /<form class="manage-rename-form" data-manage-rename-form="gym:2" hidden>[\s\S]*<input name="name" maxlength="80" value="Annex &lt;b&gt;"/);
  const status = node();
  const save = node();
  const form = Object.assign(node(), { hidden: true, dataset: { manageRenameForm: 'gym:2' },
    elements: { name: Object.assign(node(), { value: 'Annex <b>' }) },
    closest: (selector) => selector === '[data-manage-rename-form]' ? form : null,
    querySelector: (selector) => ({ '.set-status': status, '[type="submit"]': save })[selector] ?? node() });
  content.querySelector = (selector) => selector === '[data-manage-rename-form="gym:2"]' ? form : node();
  await click('[data-manage-rename]', { manageRename: 'gym:2' });
  assert.equal(form.hidden, false);
  assert.equal(form.elements.name.focused, true);
  form.elements.name.value = 'home';
  await content.events.submit({ target: form, preventDefault() {} });
  assert.deepEqual(requests.at(-1), ['PUT /api/manage/gyms/2', { name: 'home' }]);
  assert.equal(status.textContent, 'A gym named Home already exists.');
  assert.equal(form.hidden, false);
  assert.equal(save.disabled, false);
});

test('renaming and restoring a gym refresh Manage and the start screen', async () => {
  const app = await harness(storage(), startData([home], [annex]));
  let gyms = [{ ...annex, archived: true, used: true }, { ...home, archived: false, used: true }];
  const { content, requests, click } = await openManage(app, {
    'GET /api/manage': () => manageOverview(gyms),
    'PUT /api/manage/gyms/1': () => { gyms = [gyms[0], { ...home, name: 'City Gym', archived: false, used: true }]; return gyms[1]; },
    'POST /api/manage/gyms/2/restore': () => { gyms = [{ ...annex, archived: false, used: true }, gyms[1]]; return gyms[0]; },
    'GET /api/bootstrap': () => startData(gyms.filter((gym) => !gym.archived).map(({ id, name }) => ({ id, name }))),
  });
  assert.match(content.innerHTML, /Archived \(1\)/);
  const form = Object.assign(node(), { dataset: { manageRenameForm: 'gym:1' }, elements: { name: Object.assign(node(), { value: ' City Gym ' }) },
    closest: (selector) => selector === '[data-manage-rename-form]' ? form : null, querySelector: () => node() });
  await content.events.submit({ target: form, preventDefault() {} });
  assert.deepEqual(requests.find(([key]) => key.startsWith('PUT')), ['PUT /api/manage/gyms/1', { name: ' City Gym ' }]);
  assert.equal(app.nodes['#toast'].textContent, 'Renamed to City Gym.');
  assert.match(app.nodes['#app'].innerHTML, /City Gym/);
  await click('[data-manage-restore]', { manageRestore: 'gym:2' });
  assert.ok(requests.some(([key]) => key === 'POST /api/manage/gyms/2/restore'));
  assert.equal(app.nodes['#toast'].textContent, 'Annex <b> restored.');
  assert.match(app.nodes['#app'].innerHTML, /data-gym-id="2"/);
  assert.doesNotMatch(content.innerHTML, /Archived \(/);
});

test('history offers archived gyms as filters and hides Repeat for a workout at one', async () => {
  const app = await harness(storage(), startData([home], [annex]));
  const detail = completedDetail();
  detail.workout = { ...detail.workout, gym_id: 2, gym_name: 'Annex <b>', gym_archived: true };
  const { dialog, nodes } = await openHistoryDetail(app, detail, {});
  assert.match(dialog.innerHTML, /<option value="1">Home<\/option><option value="2">Annex &lt;b&gt; \(archived\)<\/option>/);
  const html = nodes['#history-detail'].innerHTML;
  assert.doesNotMatch(html, /data-repeat-workout/);
  assert.match(html, /Restore Annex &lt;b&gt; in Manage to repeat this workout\./);
});

test('Manage uses Delete for all Exercise Configurations and preserves Restore', async () => {
  const app = await harness(storage(), startData([home]));
  const questions = [];
  const labels = [];
  app.env.ask = async (question, options) => { questions.push(question); labels.push(options.confirmLabel); return true; };
  const configuration = (id, fields) => ({ id, gym_id: 1, gym_name: 'Home', gym_archived: false, variation_id: 11,
    exercise_name: 'Bench Press', variation_name: 'Incline', variation_archived: false, equipment: 'Machine',
    manufacturer: '', label: '', archived: false, used: true, ...fields });
  let configurations = [
    configuration(5, { label: 'Press <1>' }),
    configuration(6, { label: 'Press 2', used: false }),
    configuration(7, { exercise_name: 'Sled Push', variation_name: 'Heavy', variation_archived: true, equipment: 'Sled' }),
    configuration(8, { label: 'Old', archived: true }),
  ];
  const { content, requests, click } = await openManage(app, {
    'GET /api/manage': () => manageOverview([{ ...home, archived: false, used: true }], { configurations }),
    'DELETE /api/manage/configurations/5': () => {
      configurations = configurations.map((item) => item.id === 5 ? { ...item, archived: true } : item);
      return { outcome: 'archived' };
    },
    'DELETE /api/manage/configurations/6': () => {
      configurations = configurations.filter((item) => item.id !== 6);
      return { outcome: 'deleted' };
    },
    'POST /api/manage/configurations/8/restore': () => {
      configurations = configurations.map((item) => item.id === 8 ? { ...item, archived: false } : item);
      return configurations.find((item) => item.id === 8);
    },
    'GET /api/bootstrap': () => startData([home]),
  });
  let html = content.innerHTML;
  assert.match(html, /data-section="configurations">\s*<summary><h3>Exercise Configurations<\/h3><span>3<\/span>/);
  assert.match(html, /Machine · Press &lt;1&gt;[\s\S]*data-manage-remove="configuration:5"[^>]*>Delete<\/button>/);
  assert.match(html, /data-manage-remove="configuration:6"[^>]*>Delete<\/button>/);
  assert.match(html, /Sled · Recent hides it while Heavy Sled Push is archived/);
  assert.match(html, /Archived \(1\)[\s\S]*Home · Machine · Old[\s\S]*data-manage-restore="configuration:8"[^>]*>Restore<\/button>/);
  assert.doesNotMatch(html, /<1>/);
  assert.match(html, /Delete removes this saved choice without deleting recorded Sets or history/);
  assert.match(html, /Choosing the same exercise, equipment, manufacturer and label again restores one/);
  // Several configurations of one exercise at a gym are told apart by their equipment details.
  assert.match(html, /<span class="manage-name">Incline Bench Press<\/span><span class="meta">Machine · Press &lt;1&gt;<\/span>/);
  assert.match(html, /aria-label="Delete Incline Bench Press \(Machine · Press &lt;1&gt;\)"/);

  await click('[data-manage-remove]', { manageRemove: 'configuration:5' });
  assert.match(questions[0], /^Delete Incline Bench Press \(Machine · Press <1>\)\? Recorded Sets and history stay/);
  assert.equal(app.nodes['#toast'].textContent, 'Incline Bench Press (Machine · Press <1>) deleted. Recorded Sets and history stay. Restore it under Archived.');
  assert.match(questions[0], /Restore it under Archived, or choose the same exercise, equipment, manufacturer and label again/);
  await click('[data-manage-remove]', { manageRemove: 'configuration:6' });
  assert.match(questions[1], /^Delete Incline Bench Press \(Machine · Press 2\)\? It has never been used[^?]*including from any routines that list it\.$/);
  assert.deepEqual(labels, ['Delete', 'Delete']);
  assert.equal(app.nodes['#toast'].textContent, 'Incline Bench Press (Machine · Press 2) deleted.');
  html = content.innerHTML;
  assert.doesNotMatch(html, /configuration:6/);
  assert.match(html, /Archived \(2\)[\s\S]*data-manage-restore="configuration:5"/);

  await click('[data-manage-restore]', { manageRestore: 'configuration:8' });
  assert.ok(requests.some(([key]) => key === 'POST /api/manage/configurations/8/restore'));
  assert.equal(app.nodes['#toast'].textContent, 'Incline Bench Press (Machine · Old) restored.');
  assert.match(content.innerHTML, /data-manage-remove="configuration:8"/);
});

const sled = (variations) => ({ id: 3, name: 'Sled <i>', archived: false, renamable: true, variations });
const heavy = { id: 7, name: 'Heavy', tracking_type: 'duration', assisted: 0, archived: false, used: true,
  equipment: [{ name: 'Sled', used: false }, { name: 'Prowler <b>', used: true }] };
const closeGrip = { id: 4, name: 'Bench Press', archived: false, renamable: false, variations: [
  { id: 9, name: 'Close Grip', tracking_type: 'repetitions', assisted: 0, archived: false, used: false, equipment: [{ name: 'Barbell', used: false }] }] };

test('Manage lists custom exercises with rename, equipment and Delete or Archive, and archived variations to restore', async () => {
  const app = await harness(storage(), startData([home]));
  let variations = [heavy, { ...heavy, id: 8, name: 'Old', archived: true, equipment: [{ name: 'Rope', used: true }] }];
  const questions = [];
  app.env.ask = async (question) => { questions.push(question); return true; };
  const { content, requests, click } = await openManage(app, {
    'GET /api/manage': () => manageOverview([{ ...home, archived: false, used: true }], { exercises: [sled(variations), closeGrip] }),
    'DELETE /api/manage/variations/7': () => { variations = variations.map((item) => ({ ...item, archived: true })); return { outcome: 'archived' }; },
    'POST /api/manage/variations/8/restore': () => { variations = [variations[0], { ...variations[1], archived: false }]; return variations[1]; },
    'GET /api/bootstrap': () => startData([home]),
  });
  let html = content.innerHTML;
  assert.doesNotMatch(html, /<[ib]>/);
  assert.match(html, /<summary><h3>Custom Exercise Variations<\/h3><span>2<\/span><\/summary>/);
  assert.match(html, /data-manage-rename="exercise:3" aria-label="Rename Sled &lt;i&gt;">Rename<\/button>/);
  assert.doesNotMatch(html, /data-manage-rename="exercise:4"/);
  assert.doesNotMatch(html, /data-manage-remove="exercise:/);
  assert.match(html, /data-manage-rename="variation:7"[^>]*>Rename<\/button><button[^>]*data-manage-equipment="variation:7"[^>]*>Equipment<\/button><button[^>]*data-manage-muscle-groups="variation:7"[^>]*>Muscle Groups<\/button><button[^>]*data-manage-remove="variation:7"[^>]*>Archive<\/button>/);
  assert.match(html, /data-manage-remove="variation:9"[^>]*>Delete<\/button>/);
  // × only on unused equipment, and never on the last value.
  const editor = html.match(/<form class="manage-rename-form manage-equipment-form" data-manage-equipment-form="variation:7" hidden>[\s\S]*?<\/form>/)[0];
  assert.match(editor, /<span>Sled<\/span><button type="button" class="chip-remove" data-remove-equipment="0" aria-label="Remove Sled">/);
  assert.match(editor, /<li class="equipment-chip equipment-chip-fixed"><span>Prowler &lt;b&gt;<\/span><\/li>/);
  assert.match(editor, /used in recorded workouts/);
  assert.doesNotMatch(html.match(/data-manage-equipment-form="variation:9"[\s\S]*?<\/form>/)[0], /chip-remove/);
  assert.match(html, /Archived \(1\)[\s\S]*Old Sled &lt;i&gt;[\s\S]*data-manage-restore="variation:8"[^>]*>Restore<\/button>/);

  await click('[data-manage-remove]', { manageRemove: 'variation:7' });
  assert.match(questions[0], /^Archive Heavy Sled <i>\? /);
  assert.ok(requests.some(([key]) => key === 'DELETE /api/manage/variations/7'));
  assert.equal(app.nodes['#toast'].textContent, 'Heavy Sled <i> archived.');
  html = content.innerHTML;
  assert.match(html, /Archived \(2\)/);
  assert.doesNotMatch(html, /data-manage-rename="exercise:3"/);
  await click('[data-manage-restore]', { manageRestore: 'variation:8' });
  assert.ok(requests.some(([key]) => key === 'POST /api/manage/variations/8/restore'));
  assert.equal(app.nodes['#toast'].textContent, 'Old Sled <i> restored.');
  assert.match(content.innerHTML, /data-manage-rename="exercise:3"/);
});

test('Manage saves, clears and displays Custom Variation Muscle Groups', async () => {
  const app = await harness(storage(), startData([home]));
  let groups = ['Back'];
  const { content, requests, click } = await openManage(app, {
    'GET /api/manage': () => manageOverview([], { muscle_groups: ['Back', 'Forearms', 'Abs'],
      exercises: [sled([{ ...heavy, muscle_groups: groups }])] }),
    'PUT /api/manage/variations/7': () => { groups = requests.at(-1)[1].muscle_groups; return { ...heavy, muscle_groups: groups }; },
  });
  assert.match(content.innerHTML, /Duration · Sled · Prowler &lt;b&gt; · Back/);
  assert.match(content.innerHTML, /name="muscle_group" value="Back" checked/);
  const status = node(), button = node(), input = node();
  const form = Object.assign(node(), { hidden: true, dataset: { manageMuscleGroupsForm: 'variation:7' },
    closest: selector => selector === '[data-manage-muscle-groups-form]' ? form : null,
    querySelector: selector => selector === '.set-status' ? status : input,
    querySelectorAll: selector => selector === '[type="submit"]' ? [button] : [{ value: 'Forearms' }, { value: 'Abs' }],
  });
  content.querySelector = () => form;
  await click('[data-manage-muscle-groups]', { manageMuscleGroups: 'variation:7' });
  assert.equal(form.hidden, false);
  await content.events.submit({ target: form, preventDefault() {} });
  assert.deepEqual(requests.find(([key]) => key === 'PUT /api/manage/variations/7')[1], { muscle_groups: ['Forearms', 'Abs'] });
  assert.equal(app.nodes['#toast'].textContent, 'Muscle Groups saved.');
  assert.match(content.innerHTML, /Forearms · Abs/);
  await content.events.submit({ target: form, submitter: { value: 'clear' }, preventDefault() {} });
  assert.deepEqual(requests.at(-2)[1], { muscle_groups: [] });
  assert.equal(app.nodes['#toast'].textContent, 'Muscle Groups cleared.');
  assert.doesNotMatch(content.innerHTML, /value="Back" checked|value="Forearms" checked|value="Abs" checked/);
});

test('Manage renames a custom exercise', async () => {
  const app = await harness(storage(), startData([home]));
  let name = 'Sled <i>';
  const { content, requests } = await openManage(app, {
    'GET /api/manage': () => manageOverview([], { exercises: [{ ...sled([heavy]), name }] }),
    'PUT /api/manage/exercises/3': () => { name = 'Sled Drive'; return { ...sled([heavy]), name }; },
    'GET /api/bootstrap': () => startData([home]),
  });
  assert.match(content.innerHTML, /data-manage-rename-form="exercise:3" hidden>[\s\S]*value="Sled &lt;i&gt;"/);
  const form = Object.assign(node(), { dataset: { manageRenameForm: 'exercise:3' }, elements: { name: Object.assign(node(), { value: 'Sled Drive' }) },
    closest: (selector) => selector === '[data-manage-rename-form]' ? form : null, querySelector: () => node() });
  await content.events.submit({ target: form, preventDefault() {} });
  assert.deepEqual(requests.find(([key]) => key.startsWith('PUT')), ['PUT /api/manage/exercises/3', { name: 'Sled Drive' }]);
  assert.equal(app.nodes['#toast'].textContent, 'Renamed to Sled Drive.');
  assert.match(content.innerHTML, /Sled Drive/);
});

test('Manage adds and removes equipment of a custom variation and shows refusals', async () => {
  const app = await harness(storage(), startData([home]));
  let equipment = heavy.equipment;
  const { content, requests, click } = await openManage(app, {
    'GET /api/manage': () => manageOverview([], { exercises: [sled([{ ...heavy, equipment }])] }),
    'PUT /api/manage/variations/7': () => {
      const names = requests.at(-1)[1].equipment;
      if (!names.includes('Sled')) return reply(409, { error: 'Sled is used in recorded workouts, so it cannot be removed.' });
      equipment = names.map((value) => ({ name: value, used: value === 'Prowler <b>' }));
      return { ...heavy, equipment };
    },
  });
  const status = node();
  const entry = Object.assign(node(), { value: '' });
  const form = Object.assign(node(), { hidden: true, dataset: { manageEquipmentForm: 'variation:7' }, elements: { equipment: entry },
    closest: (selector) => selector === '[data-manage-equipment-form]' ? form : null,
    querySelector: (selector) => selector === '.set-status' ? status : node() });
  content.querySelector = (selector) => selector === '[data-manage-equipment-form="variation:7"]' ? form : node();
  await click('[data-manage-equipment]', { manageEquipment: 'variation:7' });
  assert.equal(form.hidden, false);
  assert.equal(entry.focused, true);

  entry.value = 'sled';
  await content.events.submit({ target: form, preventDefault() {} });
  assert.equal(status.textContent, 'sled is already added.');
  assert.ok(!requests.some(([key]) => key.startsWith('PUT')));
  entry.value = '  Rope   Sled ';
  entry.focused = false;
  await content.events.submit({ target: form, preventDefault() {} });
  assert.deepEqual(requests.at(-2), ['PUT /api/manage/variations/7', { equipment: ['Sled', 'Prowler <b>', 'Rope Sled'] }]);
  assert.equal(app.nodes['#toast'].textContent, 'Added Rope Sled.');
  // The editor stays open after the refresh, ready for the next value.
  assert.match(content.innerHTML, /data-manage-equipment-form="variation:7">/);
  assert.match(content.innerHTML, /<span>Rope Sled<\/span><button type="button" class="chip-remove" data-remove-equipment="2"/);
  assert.equal(entry.focused, true);

  const chip = (index) => ({ target: { closest: (selector) => selector === '[data-remove-equipment]'
    ? Object.assign(node(), { dataset: { removeEquipment: String(index) }, closest: () => form }) : null } });
  await content.events.click(chip(2));
  assert.deepEqual(requests.at(-2), ['PUT /api/manage/variations/7', { equipment: ['Sled', 'Prowler <b>'] }]);
  assert.equal(app.nodes['#toast'].textContent, 'Removed Rope Sled.');
  await content.events.click(chip(0));
  assert.deepEqual(requests.at(-1), ['PUT /api/manage/variations/7', { equipment: ['Prowler <b>'] }]);
  assert.equal(status.textContent, 'Sled is used in recorded workouts, so it cannot be removed.');
});

test('progress keeps archived custom exercises selectable', async () => {
  const app = await harness(storage(), { gyms: [{ id: 1, name: 'Home' }] });
  const nodes = {};
  const dialog = node();
  dialog.querySelector = (selector) => nodes[selector] ??= node();
  dialog.showModal = () => { dialog.open = true; };
  nodes['#progress-exercise-field'] = searchContainer();
  nodes['#progress-filters'] = Object.assign(node(), { elements: { gym_id: { value: '' } } });
  app.env.document.createElement = () => dialog;
  app.env.document.body = { append: () => { app.nodes['#progress'] = dialog; } };
  const urls = [];
  app.env.fetch = async (url) => {
    urls.push(url);
    if (url.startsWith('/api/catalog')) return response({ catalog: [
      { id: 17, exercise_name: 'Sled <i>', variation_name: 'Heavy', equipment: ['Sled'], archived: true },
      { id: 18, exercise_name: 'Leg Press', variation_name: 'Standard', equipment: ['Machine'], archived: false }] });
    return response({ variation_id: 17, exercise_name: 'Sled', variation_name: 'Heavy', tracking_type: 'duration', points: [] });
  };
  await app.nodes['#open-progress'].events.click();
  assert.equal(urls[0], '/api/catalog?gym_id=1&include_archived=1');
  const field = nodes['#progress-exercise-field'];
  assert.equal(field.querySelector('#progress-exercise-current').textContent, 'Heavy Sled <i> (archived)');
  field.querySelector('#progress-exercise-current').events.click();
  assert.deepEqual(shown(field, 'progress-exercise'), ['Heavy Sled <i> (archived)', 'Leg Press']);
});

test('progress lists exercises alphabetically, searches them and loads the tapped one', async () => {
  const app = await harness(storage(), { gyms: [{ id: 1, name: 'Home' }] });
  const nodes = {};
  const dialog = node();
  dialog.querySelector = (selector) => nodes[selector] ??= node();
  dialog.showModal = () => { dialog.open = true; };
  nodes['#progress-exercise-field'] = searchContainer();
  nodes['#progress-filters'] = Object.assign(node(), { elements: { gym_id: { value: '' } } });
  nodes['#progress-config'] = Object.assign(node(), { hidden: false });
  app.env.document.createElement = () => dialog;
  app.env.document.body = { append: () => { app.nodes['#progress'] = dialog; } };
  const urls = [];
  app.env.fetch = async (url) => {
    urls.push(url);
    if (url.startsWith('/api/catalog')) return response({ catalog: [
      { id: 21, exercise_name: 'Bench Press', variation_name: 'Incline', equipment: ['Barbell'] },
      { id: 22, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: ['Barbell'] },
      { id: 23, exercise_name: 'Biceps Curl', variation_name: 'Standing', equipment: ['Dumbbell'] },
      { id: 24, exercise_name: 'Calf Press', variation_name: 'Leg Press', equipment: ['Machine'] },
      { id: 25, exercise_name: 'Preacher Curl', variation_name: 'Standard', equipment: ['Machine'] }] });
    return response({ variation_id: Number(new URLSearchParams(url.split('?')[1]).get('variation_id')), exercise_name: 'X', variation_name: 'Standard', tracking_type: 'repetitions', points: [] });
  };
  await app.nodes['#open-progress'].events.click();
  const field = nodes['#progress-exercise-field'];
  // With nothing preselected, the alphabetically first exercise is shown.
  assert.equal(urls[1], '/api/progress?variation_id=22');
  assert.equal(field.querySelector('#progress-exercise-current').textContent, 'Bench Press');
  field.querySelector('#progress-exercise-current').events.click();
  assert.deepEqual(shown(field, 'progress-exercise'), ['Bench Press', 'Incline Bench Press', 'Leg Press Calf Press', 'Preacher Curl', 'Standing Biceps Curl']);
  typeSearch(field, 'progress-exercise', 'CURL');
  assert.deepEqual(shown(field, 'progress-exercise'), ['Preacher Curl', 'Standing Biceps Curl']);
  // Typing narrows only; a change event from the search box does not reload progress.
  nodes['#progress-filters'].events.change({ target: field.querySelector('#progress-exercise-search') });
  assert.equal(urls.length, 2);
  tapOption(field, 'progress-exercise', 'Preacher Curl');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(urls[2], '/api/progress?variation_id=25');
  assert.equal(field.querySelector('#progress-exercise-current').textContent, 'Preacher Curl');
  assert.equal(nodes['#progress-config'].hidden, true);
});

// Routines

const clickApp = (app, selector, dataset) => app.nodes['#app'].events.click({
  target: { closest: (wanted) => wanted === selector ? Object.assign(node(), { dataset }) : null },
});

test('Start workout sends one request however often it is tapped, says Starting…, and re-enables on error', async () => {
  const app = await harness(storage(), startData([home]));
  const start = app.nodes['#start-workout'];
  const posts = [];
  let pending = null;
  app.env.fetch = async (url, options = {}) => {
    if (url === '/api/workouts') { posts.push(options.body); await (pending = deferred()).promise; return response({ error: 'Offline.' }, 503); }
    throw new Error('Unexpected request');
  };
  const first = start.events.click({ currentTarget: start });
  await settle();
  assert.equal(start.disabled, true);
  assert.equal(start.textContent, 'Starting…');
  for (let tap = 0; tap < 4; tap++) await Promise.race([start.events.click({ currentTarget: start }), settle()]);
  assert.equal(posts.length, 1);
  pending.resolve();
  await first;
  assert.equal(start.disabled, false);
  assert.equal(start.textContent, 'Start workout');
  assert.match(app.nodes['#toast'].textContent, /Offline/);
});

test('the start screen offers the selected gym\'s routines beside plain Start, and one tap starts one', async () => {
  const routines = [{ id: 4, gym_id: 1, name: 'Push <day>', exercise_count: 3 }, { id: 5, gym_id: 2, name: 'Annex plan', exercise_count: 1 }];
  const app = await harness(storage(), { ...startData([home]), routines });
  let html = app.nodes['#app'].innerHTML;
  assert.match(html, /<button class="primary accent" id="start-workout" >Start workout<\/button>/);
  assert.match(html, /data-start-routine="4" data-routine-name="Push &lt;day&gt;" aria-label="Start Push &lt;day&gt;, 3 exercises"><strong>Push &lt;day&gt;<\/strong><span>3 exercises<\/span>/);
  assert.doesNotMatch(html, /data-start-routine="5"|<day>/);
  assert.match(html, /id="open-routines" aria-label="Edit routines at Home">Edit<\/button>/);
  const requests = [];
  app.env.fetch = async (url, options = {}) => {
    requests.push(`${options.method ?? 'GET'} ${url}`);
    if (url === '/api/routines/4/start') return response({ id: 30, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00', skipped: 1 }, 201);
    if (url === '/api/bootstrap') return response({ ...startData([home]), routines, active_workout: { id: 30, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' } });
    throw new Error('Unexpected request');
  };
  await clickApp(app, '[data-start-routine]', { startRoutine: '4', routineName: 'Push <day>' });
  assert.deepEqual(requests, ['POST /api/routines/4/start', 'GET /api/bootstrap']);
  assert.match(app.nodes['#app'].innerHTML, /Workout active/);
  assert.equal(app.nodes['#toast'].textContent, 'Push <day> started. Sets are ready to log. 1 archived exercise skipped.');

  const empty = await harness(storage(), { ...startData([home]), routines: [] });
  html = empty.nodes['#app'].innerHTML;
  assert.match(html, /No routines at Home yet\. Save a finished workout as a routine in History, or create one with Edit\./);
  const unselected = await harness(storage(), { ...startData([home, { id: 2, name: 'Annex' }]), routines });
  assert.doesNotMatch(unselected.nodes['#app'].innerHTML, /routine/i);
});

test('a routine that cannot start says why and stays on the start screen', async () => {
  const app = await harness(storage(), { ...startData([home]), routines: [{ id: 4, gym_id: 1, name: 'Push', exercise_count: 1 }] });
  app.env.fetch = async () => response({ error: 'A workout is already active.' }, 409);
  await clickApp(app, '[data-start-routine]', { startRoutine: '4', routineName: 'Push' });
  assert.equal(app.nodes['#toast'].textContent, 'A workout is already active.');
  assert.match(app.nodes['#app'].innerHTML, /No active workout/);
});

test('a routine whose start answer was lost opens on the next tap, and a failed load never shows an empty stand-in', async () => {
  const routines = [{ id: 4, gym_id: 1, name: 'Push', exercise_count: 1 }];
  const app = await harness(storage(), { ...startData([home]), routines });
  const active = { ...startData([home]), routines, active_workout: { id: 30, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' } };
  // The server started it, but the phone saw only a timeout; the next tap is refused as already active.
  app.env.fetch = async (url) => {
    if (url === '/api/routines/4/start') throw new TypeError('Failed to fetch');
    throw new Error('Unexpected request');
  };
  await clickApp(app, '[data-start-routine]', { startRoutine: '4', routineName: 'Push' });
  assert.match(app.nodes['#app'].innerHTML, /No active workout/);
  app.env.fetch = async (url) => {
    if (url === '/api/routines/4/start') return response({ error: 'A workout is already active.' }, 409);
    if (url === '/api/bootstrap') return response(active);
    throw new Error('Unexpected request');
  };
  await clickApp(app, '[data-start-routine]', { startRoutine: '4', routineName: 'Push' });
  assert.match(app.nodes['#app'].innerHTML, /Workout active/);

  // Started, but bootstrap fails: the start screen stays, rather than an empty workout Cancel would discard.
  const slow = await harness(storage(), { ...startData([home]), routines });
  slow.env.fetch = async (url) => {
    if (url === '/api/routines/4/start') return response({ id: 30, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' }, 201);
    throw new TypeError('Failed to fetch');
  };
  await clickApp(slow, '[data-start-routine]', { startRoutine: '4', routineName: 'Push' });
  assert.match(slow.nodes['#app'].innerHTML, /No active workout/);
  assert.equal(slow.nodes['#toast'].textContent, 'Workout started, but this phone could not load it. Tap Start again to open it.');
});

test('history saves a completed workout as a routine named in the in-app sheet', async () => {
  const app = await harness(storage(), { ...startData([home]), routines: [] });
  const saved = { id: 9, gym_id: 1, name: 'Monday', skipped: 1, exercises: [{ id: 1 }, { id: 2 }] };
  const detail = completedDetail();
  detail.workout = { ...detail.workout, routine_name: 'Upper 1', muscle_groups: ['Chest', 'Triceps'] };
  const { nodes, requests, click } = await openHistoryDetail(app, detail, { 'POST /api/history/22/routine': saved });
  const html = nodes['#history-detail'].innerHTML;
  assert.match(html, /data-repeat-workout="22">Repeat this workout<\/button>\s*<button class="secondary history-save-routine" type="button" data-save-routine="22">Save as routine<\/button>/);
  assert.match(html, /<h3>Upper 1<\/h3>/);
  const asked = [];
  const submitted = [];
  app.env.askText = async (question, options) => {
    asked.push([question, options.label, options.value, options.confirmLabel]);
    submitted.push(await options.submit('Monday'));
    return submitted.at(-1);
  };
  const originalFetch = app.env.fetch;
  const bodies = [];
  app.env.fetch = async (url, options = {}) => { if (options.body) bodies.push(JSON.parse(options.body)); return originalFetch(url, options); };
  await click('[data-save-routine]', { saveRoutine: '22' });
  assert.equal(asked.length, 1);
  assert.equal(asked[0][0], 'Save this workout as a routine at Home');
  assert.equal(asked[0][1], 'Routine name');
  assert.equal(asked[0][2], 'Chest & Triceps');
  assert.equal(asked[0][3], 'Save routine');
  assert.ok(requests.includes('POST /api/history/22/routine'));
  assert.deepEqual(bodies, [{ name: 'Monday' }]);
  assert.equal(app.nodes['#toast'].textContent, 'Routine Monday saved with 2 exercises. 1 archived exercise skipped.');
  assert.match(app.nodes['#app'].innerHTML, /data-start-routine="9"/);

  // Leaving the sheet saves nothing.
  app.env.askText = async () => null;
  const before = requests.length;
  await click('[data-save-routine]', { saveRoutine: '22' });
  assert.equal(requests.length, before);

  // Without trained Muscle Groups, the default name is the Gym, matching history.
  const bare = await harness(storage(), { ...startData([home]), routines: [] });
  const { click: bareClick } = await openHistoryDetail(bare, completedDetail(), { 'POST /api/history/22/routine': saved });
  const bareAsked = [];
  bare.env.askText = async (question, options) => { bareAsked.push(options.value); return null; };
  await bareClick('[data-save-routine]', { saveRoutine: '22' });
  assert.deepEqual(bareAsked, ['Home']);
});

test('a routine saved from history goes after its gym\'s others on the start screen, as after a reload', async () => {
  const app = await harness(storage(), { ...startData([home]), routines: [{ id: 3, gym_id: 1, name: 'Pull', exercise_count: 2 }] });
  const saved = { id: 9, gym_id: 1, name: 'legs', skipped: 0, exercises: [{ id: 1 }] };
  const { click } = await openHistoryDetail(app, completedDetail(), { 'POST /api/history/22/routine': saved });
  app.env.askText = async (question, options) => options.submit('legs');
  await click('[data-save-routine]', { saveRoutine: '22' });
  const order = [...app.nodes['#app'].innerHTML.matchAll(/data-start-routine="(\d+)"/g)].map((match) => match[1]);
  assert.deepEqual(order, ['3', '9'], 'appended, like bootstrap orders new routines');
});

test('history offers Save as routine during a workout but not at an archived gym', async () => {
  const active = await harness();
  const { nodes } = await openHistoryDetail(active, completedDetail(), {});
  assert.match(nodes['#history-detail'].innerHTML, /Finish the active workout before repeating this one\.<\/p>\s*<button[^>]*data-save-routine="22">Save as routine/);
  const archived = await harness(storage(), startData([home], [annex]));
  const detail = completedDetail();
  detail.workout = { ...detail.workout, gym_id: 2, gym_name: 'Annex <b>', gym_archived: true };
  const opened = await openHistoryDetail(archived, detail, {});
  assert.doesNotMatch(opened.nodes['#history-detail'].innerHTML, /data-save-routine/);
});

// Opens the Routines screen from the start screen. Routes are like openManage's.
async function openRoutinesScreen(app, routes) {
  const nodes = {};
  const dialog = node();
  dialog.querySelector = (selector) => nodes[selector] ??= node();
  dialog.showModal = () => { dialog.open = true; };
  dialog.remove = () => { dialog.removed = true; delete app.nodes['#routines']; };
  dialog.close = () => { dialog.open = false; dialog.events.close(); };
  app.env.document.createElement = () => dialog;
  app.env.document.body = { append: () => { app.nodes['#routines'] = dialog; } };
  const requests = [];
  app.env.fetch = async (url, options = {}) => {
    const key = `${options.method ?? 'GET'} ${url}`;
    requests.push([key, options.body && JSON.parse(options.body)]);
    if (!(key in routes)) throw new Error(`Unexpected request ${key}`);
    const route = typeof routes[key] === 'function' ? routes[key](options.body && JSON.parse(options.body)) : routes[key];
    return route?.reply ? response(route.body, route.status) : response(structuredClone(route));
  };
  await clickApp(app, '#open-routines', {});
  await settle();
  const content = nodes['#routines-content'];
  const click = (selector, dataset) => content.events.click({
    target: { closest: (wanted) => wanted === selector ? Object.assign(node(), { dataset }) : null },
  });
  return { dialog, nodes, content, requests, click };
}

const routineExercise = (profile_id, exercise_name, set_count, fields = {}) => ({ id: profile_id * 10, profile_id, variation_id: profile_id,
  exercise_name, variation_name: 'Standard', equipment: 'Barbell', manufacturer: '', label: '', tracking_type: 'repetitions', set_count, archived: false, ...fields });

test('the Routines screen edits a routine\'s exercises, set counts and order', async () => {
  const app = await harness(storage(), { ...startData([home]), routines: [{ id: 4, gym_id: 1, name: 'Push', exercise_count: 2 }] });
  let routine = { id: 4, gym_id: 1, name: 'Push', exercises: [routineExercise(1, 'Bench Press', 3, { label: 'Rack <1>' }), routineExercise(2, 'Dip', 2, { archived: true })] };
  const configurations = [{ profile_id: 1, variation_id: 1, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: 'Barbell', manufacturer: '', label: 'Rack <1>' },
    { profile_id: 3, variation_id: 3, exercise_name: 'Squat', variation_name: 'Back Squat', equipment: 'Barbell', manufacturer: '', label: '' }];
  const byProfile = { 1: routineExercise(1, 'Bench Press', 0, { label: 'Rack <1>' }), 2: routineExercise(2, 'Dip', 0, { archived: true }), 3: routineExercise(3, 'Squat', 0, { variation_name: 'Back Squat' }) };
  const routes = {
    'GET /api/routines?gym_id=1': () => ({ routines: [routine] }),
    'PUT /api/routines/4': (body) => {
      if (body.exercises) routine = { ...routine, exercises: body.exercises.map((item) => ({ ...byProfile[item.profile_id], set_count: item.set_count })) };
      return routine;
    },
    'GET /api/bootstrap': () => ({ ...startData([home]), routines: [{ id: 4, gym_id: 1, name: 'Push', exercise_count: routine.exercises.length }] }),
  };
  const { dialog, nodes, content, requests, click } = await openRoutinesScreen(app, routes);
  assert.equal(dialog.open, true);
  assert.match(dialog.innerHTML, /Routines at Home/);
  assert.equal(nodes['#routines-message'].textContent, '');
  assert.match(content.innerHTML, /data-new-routine>New routine<\/button>/);
  assert.match(content.innerHTML, /data-open-routine="4"><strong>Push<\/strong><span>2 exercises<\/span>/);
  // One routine has no order to change, and holding it must not swallow the tap that opens it.
  assert.doesNotMatch(content.innerHTML, /data-reorder-routines|data-reorder-name/);

  await click('[data-open-routine]', { openRoutine: '4' });
  let html = content.innerHTML;
  assert.match(html, /<h3>Push<\/h3>/);
  assert.match(html, /Barbell · Rack &lt;1&gt;/);
  assert.match(html, /<select data-set-count="0" aria-label="Sets of Bench Press">[\s\S]*<option value="3" selected>3<\/option>/);
  assert.match(html, /<option value="20">20<\/option><\/select>/);
  assert.match(html, /Archived: skipped when this routine starts\. Restore it in Manage\./);
  // Order changes by holding a name or in Reorder exercises (drag, or Move up / Move down there), not per-card buttons.
  assert.doesNotMatch(html, /data-move-routine-exercise|Move up|Move down/);
  assert.match(html, /Hold an exercise name to drag it to a new place\./);
  assert.match(html, /<h3 data-reorder-name="1">Dip<\/h3>/);

  const changeCount = value => content.events.change({ target: { closest: () => Object.assign(node(), { dataset: { setCount: '1' }, value }) } });
  await Promise.all([changeCount('3'), changeCount('4')]);
  assert.deepEqual(requests.at(-1), ['PUT /api/routines/4', { exercises: [{ profile_id: 1, set_count: 3 }, { profile_id: 2, set_count: 4 }] }]);

  const questions = [];
  app.env.ask = async (question, options) => { questions.push([question, options]); return questions.length > 1; };
  await click('[data-remove-routine-exercise]', { removeRoutineExercise: '1' });
  assert.deepEqual(questions[0], ['Remove Dip from Push?', { confirmLabel: 'Remove', danger: true }]);
  assert.equal(requests.filter(([key]) => key.startsWith('PUT')).length, 2);
  await click('[data-remove-routine-exercise]', { removeRoutineExercise: '1' });
  assert.deepEqual(requests.at(-1), ['PUT /api/routines/4', { exercises: [{ profile_id: 1, set_count: 3 }] }]);
  assert.equal(app.nodes['#toast'].textContent, 'Dip removed.');

  // Add exercise opens the workout picker. A search covers the saved configurations and the catalog together.
  pickerSheet(app);
  const catalog = { recent: [configurations[0]], saved: configurations, catalog: [
    { id: 1, exercise_name: 'Bench Press', variation_name: 'Standard', equipment: ['Barbell'] },
    { id: 3, exercise_name: 'Squat', variation_name: 'Back Squat', equipment: ['Barbell'] }] };
  Object.assign(routes, {
    'GET /api/catalog?gym_id=1': catalog,
    'POST /api/routines/4/exercises': (body) => {
      routine = { ...routine, exercises: [...routine.exercises, { ...byProfile[body.variation_id], set_count: 3 }] };
      return routine;
    },
  });
  await click('[data-add-routine-exercise]', {});
  let results = app.nodes['#picker-results'].innerHTML;
  assert.match(results, /<h3>Recent at Home<\/h3>[\s\S]*data-profile-id="1"/);
  assert.doesNotMatch(results, /data-profile-id="3"/);
  assert.match(results, /<h3>Exercise catalog<\/h3><span>2<\/span>/);
  app.nodes['#exercise-search'].events.input({ target: { value: 'squat' } });
  results = app.nodes['#picker-results'].innerHTML;
  assert.match(results, /<h3>Saved at Home<\/h3><span>1<\/span>[\s\S]*data-profile-id="3"><strong>Back Squat<\/strong><span>Barbell<\/span>/);
  assert.doesNotMatch(results, /data-profile-id="1"/);
  assert.match(results, /<h3>Exercise catalog<\/h3><span>1<\/span>[\s\S]*data-variation-id="3"/);
  // A search matching only a saved configuration does not claim there are no matches.
  app.nodes['#exercise-search'].events.input({ target: { value: 'rack' } });
  results = app.nodes['#picker-results'].innerHTML;
  assert.match(results, /<h3>Saved at Home<\/h3><span>1<\/span>[\s\S]*data-profile-id="1"/);
  assert.match(results, /No catalog exercises match/);
  assert.doesNotMatch(results, /No matches/);
  app.nodes['#exercise-search'].events.input({ target: { value: 'zzz' } });
  assert.match(app.nodes['#picker-results'].innerHTML, /<h3>No matches<\/h3>/);
  const saved = Object.assign(node(), { dataset: { profileId: '3' } });
  const querySelectorAll = app.env.document.querySelectorAll;
  app.env.document.querySelectorAll = (selector) => selector === '[data-profile-id]' ? [saved] : querySelectorAll(selector);
  app.nodes['#exercise-search'].events.input({ target: { value: 'squat' } });
  app.env.document.querySelectorAll = querySelectorAll;
  await saved.events.click();
  await settle();
  assert.deepEqual(requests.at(-1), ['POST /api/routines/4/exercises', { variation_id: 3, equipment: 'Barbell', manufacturer: '', label: '' }]);
  assert.equal(app.nodes['#toast'].textContent, 'Exercise added to routine.');
  assert.match(content.innerHTML, /<h3>Push<\/h3>[\s\S]*Bench Press[\s\S]*Back Squat/);

  dialog.close();
  assert.equal(dialog.removed, true);
  await settle();
  assert.equal(requests.at(-1)[0], 'GET /api/bootstrap');
  assert.match(app.nodes['#app'].innerHTML, /<span>2 exercises<\/span>/);
});

test('the Routines screen creates, renames and deletes routines through in-app sheets', async () => {
  const app = await harness(storage(), { ...startData([home]), routines: [] });
  let routines = [];
  const { content, requests, click } = await openRoutinesScreen(app, {
    'GET /api/routines?gym_id=1': () => ({ routines }),
    'POST /api/routines': (body) => body.name === 'push' ? reply(409, { error: 'Home already has a routine named Push.' })
      : { id: 7, gym_id: 1, name: body.name, exercises: [] },
    'PUT /api/routines/7': (body) => ({ id: 7, gym_id: 1, name: body.name, exercises: [] }),
    'DELETE /api/routines/7': { ok: true },
  });
  assert.match(content.innerHTML, /No routines yet\./);
  const errors = [];
  app.env.askText = async (question, options) => {
    try { await options.submit('push'); } catch (error) { errors.push([question, error.message]); }
    return options.submit(question.startsWith('Rename') ? 'Legs' : 'Push');
  };
  await click('[data-new-routine]', {});
  assert.deepEqual(errors, [['New routine at Home', 'Home already has a routine named Push.']]);
  assert.deepEqual(requests.filter(([key]) => key === 'POST /api/routines').map(([, body]) => body), [{ gym_id: 1, name: 'push' }, { gym_id: 1, name: 'Push' }]);
  assert.equal(app.nodes['#toast'].textContent, 'Routine Push created. Add its exercises.');
  assert.match(content.innerHTML, /<h3>Push<\/h3>[\s\S]*No exercises yet\./);
  assert.match(content.innerHTML, /data-add-routine-exercise>Add exercise<\/button>/);

  await click('[data-rename-routine]', {});
  assert.deepEqual(requests.at(-1), ['PUT /api/routines/7', { name: 'Legs' }]);
  assert.equal(app.nodes['#toast'].textContent, 'Renamed to Legs.');
  assert.match(content.innerHTML, /<h3>Legs<\/h3>/);

  const questions = [];
  app.env.ask = async (question, options) => { questions.push([question, options]); return true; };
  await click('[data-delete-routine]', {});
  assert.deepEqual(questions, [['Delete the routine Legs? Workouts started from it stay in history.', { confirmLabel: 'Delete', danger: true }]]);
  assert.equal(requests.at(-1)[0], 'DELETE /api/routines/7');
  assert.equal(app.nodes['#toast'].textContent, 'Legs deleted.');
  assert.match(content.innerHTML, /No routines yet\./);
});

test('the Routines screen explains that it needs a connection', async () => {
  const app = await harness(storage(), { ...startData([home]), routines: [] });
  const { nodes } = await openRoutinesScreen(app, {});
  assert.match(nodes['#routines-message'].textContent, /Routines require a connection/);
});


test('rest defaults recover from missing or malformed preferences and preserve saved choices', async () => {
  for (const saved of [null, '{broken', '{}', 'null', '[]', '{"duration":0}', '{"duration":3601}', '{"duration":"90"}', '{"duration":1.5}', '{"enabled":true,"duration":0}']) {
    const disk = storage();
    if (saved !== null) disk.setItem('gymdex:rest:v1', saved);
    const app = await harness(disk);
    assert.equal(app.nodes['#rest-clock'].textContent, '2:00', saved);
    if (saved?.includes('enabled')) assert.match(app.nodes['#app'].innerHTML, /id="rest-enabled"[^>]*checked/);
  }
  for (const duration of [1, 90, 137, 3600]) {
    for (const enabled of [true, false]) {
      const disk = storage();
      disk.setItem('gymdex:rest:v1', JSON.stringify({ enabled, duration }));
      const app = await harness(disk);
      assert.match(app.nodes['#app'].innerHTML, new RegExp(`value="${duration}" selected`));
      assert.match(app.nodes['#app'].innerHTML, enabled ? /id="rest-enabled"[^>]*checked/ : /id="rest-controls" hidden/);
    }
  }
});

test('Settings shares preferences with workout controls and returns without replacing drafts or timer', async () => {
  const app = await harness();
  const { dialog, nodes } = historyDOM(app);
  app.form.elements.weight.value = '42.5';
  app.form.elements.result.value = '8';
  app.form.events.input();
  const note = app.noteField('workout');
  note.value = 'Still writing';
  const original = app.nodes['#app'].innerHTML;
  app.nodes['#open-settings'].events.click();
  assert.match(dialog.innerHTML, /Back to workout/);
  assert.equal(dialog.className, 'settings-screen');
  nodes['#settings-rest-enabled'].events.change({ target: { checked: true } });
  nodes['#settings-rest-duration'].events.change({ target: { value: '90' } });
  assert.deepEqual(JSON.parse(app.disk.getItem('gymdex:rest:v1')), { enabled: true, duration: 90 });
  assert.equal(app.nodes['#rest-duration'].value, '90');
  assert.equal(app.nodes['#rest-enabled'].checked, true);
  app.nodes['#rest-start'].events.click();
  nodes['#settings-rest-duration'].events.change({ target: { value: '180' } });
  assert.equal(app.nodes['#rest-clock'].textContent, '1:30', 'current countdown keeps its deadline');
  nodes['#close-settings'].events.click();
  assert.equal(dialog.removed, true);
  assert.equal(app.nodes['#app'].innerHTML, original);
  assert.equal(app.form.elements.weight.value, '42.5');
  assert.equal(app.noteField('workout'), note);
  assert.equal(note.value, 'Still writing');
  assert.equal(app.nodes['#rest-status'].textContent, 'Resting');
  app.nodes['#rest-duration'].events.change({ target: { value: '60' } });
  app.nodes['#open-settings'].events.click();
  assert.match(dialog.innerHTML, /value="60" selected/);
  nodes['#settings-rest-enabled'].events.change({ target: { checked: false } });
  assert.equal(app.nodes['#rest-controls'].hidden, true);
  assert.equal(app.nodes['#rest-status'].textContent, 'Ready after a completed set');
});

test('Settings is available before a workout and returns to start', async () => {
  const app = await harness(storage(), { active_workout: null, workout_exercises: [] });
  const { dialog, nodes } = historyDOM(app);
  const original = app.nodes['#app'].innerHTML;
  app.nodes['#open-settings'].events.click();
  assert.match(dialog.innerHTML, /Back to start/);
  nodes['#settings-rest-duration'].events.change({ target: { value: '120' } });
  nodes['#close-settings'].events.click();
  assert.equal(app.nodes['#app'].innerHTML, original);
  assert.deepEqual(JSON.parse(app.disk.getItem('gymdex:rest:v1')), { enabled: false, duration: 120 });
});

test('Notifications reading as blocked keep the switch live: a tap still asks iOS, and the answer decides', async () => {
  // Gymdex never asked, yet iOS reads denied (a managed work phone): the phone, not Nikolas, blocks them.
  const app = await harness(storage(), { active_workout: null, workout_exercises: [] });
  const { nodes } = historyDOM(app);
  const asked = [];
  const subscription = { endpoint: 'https://web.push.apple.com/abc', options: {}, toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'p', auth: 'a' } }; } };
  let subscribed = null;
  let promptMs = 0;
  app.env.window.Notification = { permission: 'denied', requestPermission: async () => { asked.push('asked'); app.clock.now += promptMs; return answer; } };
  app.env.window.PushManager = function PushManager() {};
  app.env.window.location = { host: 'wake-pi.tail1ecd6b.ts.net:8443' };
  app.env.window.matchMedia = () => ({ matches: true });
  app.env.navigator.serviceWorker = { controller: {}, ready: Promise.resolve({ pushManager: {
    getSubscription: async () => subscribed, subscribe: async () => (subscribed = subscription) } }) };
  const posted = [];
  app.env.fetch = async (path, options) => {
    if (options?.method === 'POST') posted.push(path);
    return response(path === '/api/push' ? { available: true, public_key: 'BAAA', subscriptions: 0 } : { ok: true });
  };
  let answer = 'denied';
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
  app.nodes['#open-settings'].events.click();
  await settle();
  assert.equal(nodes['#settings-push-enabled'].disabled, false);
  assert.match(nodes['#settings-push-status'].textContent, /^iOS refused without asking you/);
  assert.match(nodes['#settings-push-diagnostics'].textContent, /^asked: never · permission: denied · query: n\/a · standalone: yes · PushManager: yes · worker: controlling · host: wake-pi\.tail1ecd6b\.ts\.net:8443 · state: blocked-by-device$/);
  // iOS answers denied at once, without a prompt: still blocked by the phone, and the switch stays usable.
  nodes['#settings-push-enabled'].checked = true;
  nodes['#settings-push-enabled'].events.change();
  await settle();
  assert.deepEqual(asked, ['asked']);
  assert.equal(nodes['#settings-push-enabled'].checked, false);
  assert.equal(nodes['#settings-push-enabled'].disabled, false);
  assert.match(nodes['#settings-push-diagnostics'].textContent, /^asked: denied in 0 ms \(no prompt\) · .* state: blocked-by-device$/);
  // A prompt that he answered with Don't Allow is his choice, fixed in iPhone Settings.
  promptMs = 3000;
  nodes['#settings-push-enabled'].checked = true;
  nodes['#settings-push-enabled'].events.change();
  await settle();
  assert.match(nodes['#settings-push-status'].textContent, /^You turned notifications off/);
  assert.match(nodes['#settings-push-diagnostics'].textContent, /^asked: denied in 3000 ms · .* state: denied$/);
  // This time iOS asks and he allows: the phone subscribes.
  answer = 'granted';
  app.env.window.Notification.permission = 'granted';
  nodes['#settings-push-enabled'].checked = true;
  nodes['#settings-push-enabled'].events.change();
  await settle();
  assert.deepEqual(asked, ['asked', 'asked', 'asked']);
  assert.deepEqual(posted, ['/api/push/subscriptions']);
  assert.equal(nodes['#settings-push-enabled'].checked, true);
  assert.match(nodes['#settings-push-status'].textContent, /^On for this phone/);
  assert.equal(nodes['#settings-push-test'].hidden, false);
});

test('a failed notification tap explains itself and names the error', async () => {
  const app = await harness(storage(), { active_workout: null, workout_exercises: [] });
  const { nodes } = historyDOM(app);
  app.env.window.Notification = { permission: 'default', requestPermission: async () => 'granted' };
  app.env.window.PushManager = function PushManager() {};
  app.env.navigator.serviceWorker = { ready: Promise.resolve({ pushManager: {
    getSubscription: async () => null, subscribe: async () => { throw Object.assign(new Error('The operation is not allowed.'), { name: 'NotAllowedError' }); } } }) };
  app.env.fetch = async (path) => response(path === '/api/push' ? { available: true, public_key: 'BAAA', subscriptions: 0 } : { ok: true });
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
  app.nodes['#open-settings'].events.click();
  await settle();
  assert.match(nodes['#settings-push-status'].textContent, /^Off on this phone/);
  nodes['#settings-push-enabled'].checked = true;
  nodes['#settings-push-enabled'].events.change();
  await settle();
  assert.equal(nodes['#settings-push-status'].textContent, 'The operation is not allowed.');
  assert.match(nodes['#settings-push-diagnostics'].textContent, /^asked: granted in 0 ms · permission: default · .*standalone: no · PushManager: yes · worker: not controlling · .*state: off · error: NotAllowedError$/);
  assert.equal(nodes['#settings-push-enabled'].checked, false);
  assert.equal(nodes['#settings-push-enabled'].disabled, false);
});

function reorderDOM(app) {
  const opened = historyDOM(app);
  const step = (id, direction) => {
    const list = opened.nodes['#reorder-list'];
    list.querySelector = () => null;
    const row = { dataset: { reorderId: String(id) } };
    const button = { disabled: false, dataset: { reorderStep: String(direction) }, closest: () => row };
    return list.events.click({ target: { closest: () => button } });
  };
  return { ...opened, step };
}

test('the compact Active Workout reorder list moves at once, syncs the move before Sets and Notes, and preserves both Tracking Types', async () => {
  const app = await harness(storage(), { workout_exercises: [{ ...pressEntry, note: 'Seat 2' }, plankEntry] });
  const requests = [];
  app.env.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push([url, body]);
    if (url === '/api/sets/2') return response({ id: 2, position: 1, weight: 42.5, result: 8, completed: false });
    if (url.endsWith('/note')) return response({ note: body.note });
    return response({ workout_exercises: [{ id: 4, position: 1 }, { id: 3, position: 2 }] });
  };
  app.form.elements.weight.value = '42.5';
  app.form.elements.result.value = '8';
  app.form.events.input();
  const note = app.noteField('exercise:3');
  note.value = 'Seat 3';
  note.events.input();
  const opened = reorderDOM(app);
  await clickIn(app, '[data-reorder-exercises]', { reorderExercises: '4' });
  await opened.step(4, -1);
  assert.match(opened.nodes['#reorder-status'].textContent, /Front Plank moved to position 1/);
  for (let i = 0; i < 10; i += 1) await settle();
  assert.deepEqual(requests, [['/api/workout-exercises/4', { position: 1 }],
    ['/api/sets/2', { weight: 42.5, result: 8, completed: false }], ['/api/workout-exercises/3/note', { note: 'Seat 3' }]]);
  const saved = new DraftStore(() => app.disk).cachedWorkout();
  assert.deepEqual(saved.workout_exercises.map(entry => entry.id), [4, 3]);
  assert.equal(saved.workout_exercises[0].sets[0].result, 60);
  assert.equal(saved.workout_exercises[1].sets[0].weight, 42.5);
  assert.equal(saved.workout_exercises[1].note, 'Seat 3');
});

test('reordering offline queues one move per drop on the phone, survives a reload, and syncs once', async () => {
  const app = await harness(storage(), { workout_exercises: [pressEntry, plankEntry] });
  app.env.navigator.onLine = false;
  const calls = [];
  app.env.fetch = async (url, options) => { calls.push(`${options?.method ?? 'GET'} ${url}`); throw new TypeError('Offline'); };
  const opened = reorderDOM(app);
  await clickIn(app, '[data-reorder-exercises]', { reorderExercises: '4' });
  await opened.step(4, -1);
  assert.match(opened.nodes['#reorder-status'].textContent, /Front Plank moved to position 1/);
  const queued = JSON.parse(app.disk.getItem('gymdex:outbox:v1')).ops;
  assert.deepEqual(queued.map(({ kind, entryId, position }) => [kind, entryId, position]), [['moveExercise', 4, 1]]);
  assert.deepEqual(calls.filter((call) => call.startsWith('PUT')), [], 'nothing sent offline');
  assert.match(app.nodes['#app'].innerHTML, /Front Plank[\s\S]*Bench Press/);
  // Closed and reopened offline: the order is still the phone's.
  const reopened = await harness(app.disk, { workout_exercises: [pressEntry, plankEntry] });
  assert.match(reopened.nodes['#app'].innerHTML, /data-reorder-name="4"[\s\S]*data-reorder-name="3"/);
  const sent = [];
  reopened.env.fetch = async (url, options) => { sent.push([`${options?.method ?? 'GET'} ${url}`, options?.body && JSON.parse(options.body)]); return response({}); };
  reopened.env.navigator.onLine = true;
  // The reopened app tried once and is waiting to retry; the retry sends the move.
  for (const [id, timer] of [...reopened.timers]) if (timer.delay >= 1000 && timer.delay <= 31000) { reopened.timers.delete(id); timer.callback(); }
  for (let i = 0; i < 10; i += 1) await settle();
  assert.deepEqual(sent.filter(([call]) => call.startsWith('PUT')), [['PUT /api/workout-exercises/4', { position: 1 }]]);
});

test('a move happens at once even with an invalid draft; a refused move shows Retry and Discard, and Discard asks before restoring the server order', async () => {
  const app = await harness(storage(), { workout_exercises: [pressEntry, plankEntry] });
  const calls = [];
  const server = { gyms: [], active_workout: { id: 1, gym_id: 1, gym_name: 'Home', started_at: '2026-09-22 10:00:00' }, workout_exercises: [pressEntry, plankEntry] };
  app.env.fetch = async (url, options) => {
    calls.push(`${options?.method ?? 'GET'} ${url}`);
    return url === '/api/bootstrap' ? response(structuredClone(server)) : response({ error: 'Move rejected.' }, 409);
  };
  app.form.elements.weight.value = '42.5';
  app.form.elements.result.value = '';
  app.form.elements.completed.checked = true;
  app.form.events.input();
  const opened = reorderDOM(app);
  await clickIn(app, '[data-reorder-exercises]', { reorderExercises: '4' });
  await opened.step(4, -1);
  assert.match(opened.nodes['#reorder-list'].innerHTML, /Front Plank[\s\S]*Bench Press/);
  for (let i = 0; i < 10; i += 1) await settle();
  assert.deepEqual(calls, ['PUT /api/workout-exercises/4'], 'the invalid draft waits on the phone');
  const status = app.nodes['#sync-status'].innerHTML;
  assert.match(status, /Not synced: reordering exercises was refused\. Move rejected\./);
  assert.match(status, /data-sync-retry>Retry<\/button>/);
  const id = status.match(/data-sync-discard="([^"]+)"/)[1];
  // Retry sends it again as is.
  app.nodes['#app'].events.click({ target: { closest: (selector) => selector === '[data-sync-retry]' ? {} : null } });
  for (let i = 0; i < 10; i += 1) await settle();
  assert.deepEqual(calls, ['PUT /api/workout-exercises/4', 'PUT /api/workout-exercises/4']);
  // Discard asks first; declining keeps the change.
  const questions = [];
  app.env.ask = async (question) => { questions.push(question); return questions.length > 1; };
  const discard = { target: { closest: (selector) => selector === '[data-sync-discard]' ? { dataset: { syncDiscard: id } } : null } };
  await app.nodes['#app'].events.click(discard);
  assert.equal(JSON.parse(app.disk.getItem('gymdex:outbox:v1')).ops.length, 1);
  await app.nodes['#app'].events.click(discard);
  for (let i = 0; i < 10; i += 1) await settle();
  assert.match(questions[0], /^Discard reordering exercises\? The server refused it: Move rejected\./);
  assert.deepEqual(JSON.parse(app.disk.getItem('gymdex:outbox:v1')).ops, []);
  assert.deepEqual(new DraftStore(() => app.disk).cachedWorkout().workout_exercises.map((entry) => entry.id), [3, 4]);
  assert.equal(app.nodes['#toast'].textContent, 'Change discarded.');
  assert.equal(new DraftStore(() => app.disk).get(1, 2).weight, '42.5', 'the set draft is kept');
});

test('Routine compact reorder saves the whole order and keeps Set counts; failure leaves the saved order', async () => {
  const app = await harness(storage(), { ...startData([home]), routines: [{ id: 4, gym_id: 1, name: 'Push', exercise_count: 2 }] });
  let routine = { id: 4, gym_id: 1, name: 'Push', exercises: [routineExercise(1, 'Bench Press', 4), routineExercise(2, 'Plank', 2, { tracking_type: 'duration' })] };
  let fail = false;
  const openedRoutine = await openRoutinesScreen(app, {
    'GET /api/routines?gym_id=1': () => ({ routines: [routine] }),
    'PUT /api/routines/4': body => {
      if (fail) return { reply: true, status: 500, body: { error: 'Save rejected' } };
      routine = { ...routine, exercises: body.exercises.map(item => ({ ...routine.exercises.find(old => old.profile_id === item.profile_id), set_count: item.set_count })) };
      return routine;
    },
  });
  await openedRoutine.click('[data-open-routine]', { openRoutine: '4' });
  const opened = reorderDOM(app);
  await openedRoutine.click('[data-reorder-routine]', {});
  await opened.step(1, -1);
  assert.deepEqual(openedRoutine.requests.at(-1), ['PUT /api/routines/4', { exercises: [{ profile_id: 2, set_count: 2 }, { profile_id: 1, set_count: 4 }] }]);
  assert.match(openedRoutine.content.innerHTML, /Plank[\s\S]*Bench Press/);
  fail = true;
  await opened.step(1, 1);
  assert.deepEqual(routine.exercises.map(item => [item.profile_id, item.set_count]), [[2, 2], [1, 4]]);
  assert.match(opened.nodes['#reorder-list'].innerHTML, /Plank[\s\S]*Bench Press/);
  assert.match(opened.nodes['#reorder-status'].textContent, /Order unchanged/);
  assert.equal(opened.dialog.open, true);
});


test('Routine reordering identifies repeated Configurations separately through multiple saves', async () => {
  const app = await harness(storage(), { ...startData([home]), routines: [{ id: 4, gym_id: 1, name: 'Repeated', exercise_count: 3 }] });
  let nextId = 100;
  let routine = { id: 4, gym_id: 1, name: 'Repeated', exercises: [routineExercise(1, 'Bench Press', 2),
    routineExercise(1, 'Bench Press', 5), routineExercise(2, 'Plank', 3)] };
  const parent = await openRoutinesScreen(app, {
    'GET /api/routines?gym_id=1': () => ({ routines: [routine] }),
    'PUT /api/routines/4': body => {
      routine = { ...routine, exercises: body.exercises.map(item => ({ ...routineExercise(item.profile_id,
        item.profile_id === 1 ? 'Bench Press' : 'Plank', item.set_count), id: ++nextId })) };
      return routine;
    },
  });
  await parent.click('[data-open-routine]', { openRoutine: '4' });
  const opened = reorderDOM(app);
  await parent.click('[data-reorder-routine]', {});
  await opened.step(1, -1);
  assert.deepEqual(parent.requests.at(-1)[1].exercises, [{ profile_id: 1, set_count: 5 }, { profile_id: 1, set_count: 2 }, { profile_id: 2, set_count: 3 }]);
  await opened.step(1, 1);
  await opened.step(1, 1);
  assert.deepEqual(parent.requests.at(-1)[1].exercises, [{ profile_id: 1, set_count: 2 }, { profile_id: 2, set_count: 3 }, { profile_id: 1, set_count: 5 }]);
  assert.match(opened.nodes['#reorder-status'].textContent, /Bench Press moved to position 3/);
});

test('Completed Workout detail offers no reorder entry point or name hold', async () => {
  const app = await harness();
  const opened = await openHistoryDetail(app, completedDetail(), {});
  assert.doesNotMatch(opened.nodes['#history-detail'].innerHTML, /data-reorder|Reorder exercises|data-move-exercise/);
});

test('history uses the routine name and falls back to the gym for unplanned workouts', () => {
  const workout = { gym_name: 'VIP gym', muscle_groups: ['Chest', 'Triceps'] };
  assert.equal(workoutTitle({ ...workout, routine_name: 'Upper 1' }), 'Upper 1');
  assert.equal(workoutTitle(workout), 'VIP gym');
});

test('an open note shows a minus, not a rotated plus that reads as an x', async () => {
  const css = await readFile(new URL('../static/styles.css', import.meta.url), 'utf8');
  const open = css.match(/\.note\[open\] summary::after\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(open, /mask: var\(--icon-minus\)/);
  assert.doesNotMatch(open, /rotate/);
  assert.match(css, /--icon-minus: url\("data:image\/svg\+xml,[^"]*M5 12h14'/);
});
