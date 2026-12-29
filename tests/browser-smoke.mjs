// Optional browser regression test. See README for the Playwright setup command.
// Owns a temporary DB, an OS-assigned loopback port, and a separate headless browser.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.GYMDEX_PLAYWRIGHT_PATH || 'playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const artifacts = process.env.GYMDEX_BROWSER_ARTIFACTS || await mkdtemp(join(tmpdir(), 'gymdex-browser-'));
await mkdir(artifacts, { recursive: true });
const server = spawn('python3', ['-u', '-c',
  "import os; from pathlib import Path; from gymdex.server import GymdexServer; s=GymdexServer(('127.0.0.1',0),Path(os.environ['GYMDEX_DB_PATH'])); print('READY:'+str(s.server_port),flush=True); s.serve_forever()"], {
  cwd: root, env: { ...process.env, GYMDEX_DB_PATH: join(artifacts, 'test.sqlite3') }, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '', browser, page;
server.stderr.on('data', data => { log += data; });
server.stdout.on('data', data => { log += data; });
const checks = [];
try {
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Test server did not start')), 10000);
    server.on('error', reject);
    server.on('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited: ${code}\n${log}`)); });
    server.stdout.on('data', () => {
      const match = log.match(/READY:(\d+)/);
      if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
    });
  });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true,
    hasTouch: true, locale: 'en-GB', timezoneId: 'Europe/Bratislava' });
  page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  const base = `http://127.0.0.1:${port}`;
  const read = async path => (await context.request.get(base + path)).json();
  // Keep the failure capture below even on a routine run without a screenshot directory.
  async function screenshot(name, target = page) {
    if (process.env.GYMDEX_BROWSER_ARTIFACTS) {
      await target.screenshot({ path: join(artifacts, name + '.png') });
    }
  }
  const check = (name, value) => { assert.ok(value, name); checks.push(name); };
  // A confirm sheet ignores its action button for a moment after opening (the rest of a double tap), as a person reads it.
  const readQuestion = () => page.waitForTimeout(450);
  async function verifyCreateAccessible(surface) {
    // Measure only after the sheet's entrance slide, or results and Create are read on different frames.
    await page.locator('#picker .sheet').evaluate(sheet => Promise.all(sheet.getAnimations().map(animation => animation.finished)));
    const search = page.locator('#exercise-search');
    await search.fill('');
    await page.locator('#muscle-group-filter').selectOption('');
    const create = page.locator('#create-exercise');
    const results = page.locator('#picker-results');
    for (const [width, height] of [[390, 844], [320, 844], [390, 500]]) {
      await page.setViewportSize({ width, height });
      // Scroll on each poll, since the sheet relayouts after the resize.
      const reachable = await page.waitForFunction(([width, height]) => {
        const list = document.querySelector('#picker-results');
        list.scrollTop = list.scrollHeight;
        const resultBox = list.getBoundingClientRect(), createBox = document.querySelector('#create-exercise').getBoundingClientRect();
        return createBox.height >= 44 && createBox.left >= 0 && createBox.right <= width
          && createBox.top >= resultBox.top - 1 && createBox.bottom <= resultBox.bottom + 1 && resultBox.bottom <= height;
      }, [width, height], { timeout: 3000 }).then(() => true, () => false);
      check(`${surface}: Create ends the scrolled results at ${width}x${height}`, reachable);
      await results.evaluate(list => { list.scrollTop = 0; });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#muscle-group-filter').selectOption('Back');
    const roomBefore = (await results.boundingBox()).height;
    // Simulate an overlay keyboard through the same VisualViewport resize event as keyboard.mjs.
    const keyboard = open => page.evaluate(open => {
      if (open) Object.defineProperties(window.visualViewport, { height: { configurable: true, value: 500 }, offsetTop: { configurable: true, value: 0 } });
      else { delete window.visualViewport.height; delete window.visualViewport.offsetTop; }
      window.visualViewport.dispatchEvent(new Event('resize'));
    }, open);
    await keyboard(true);
    await search.focus();
    const chip = page.locator('#muscle-group-chip');
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-keyboard'));
    const typingBox = await results.boundingBox();
    check(`${surface}: typing hides the Muscle Group filter and keeps the set filter as a chip`,
      !await page.locator('.picker-filters').isVisible() && await chip.isVisible() && (await chip.innerText()).includes('Back'));
    check(`${surface}: typing leaves the results most of the room above the keyboard`,
      typingBox.y + typingBox.height <= 501 && typingBox.height >= 200);
    await screenshot('picker-typing-' + surface.toLowerCase() + '-simulated-keyboard');
    await chip.click();
    check(`${surface}: the chip clears the filter without leaving the search`, await page.locator('#muscle-group-filter').inputValue() === ''
      && !await chip.isVisible() && await search.evaluate(input => input === document.activeElement));
    const beforeBlur = await results.boundingBox();
    await search.blur();
    check(`${surface}: search blur keeps results under the finger`, (await results.boundingBox()).y === beforeBlur.y);
    await keyboard(false);
    await page.locator('.picker-filters').waitFor();
    check(`${surface}: without a keyboard the filter stays while typing`, await search.focus().then(() => page.locator('.picker-filters').isVisible())
      && (await results.boundingBox()).height >= roomBefore - 1);
    await page.locator('#muscle-group-filter').selectOption('Back');
    await search.fill('New filtered exercise');
    check(`${surface}: Create follows No matches in the results`, await create.isVisible()
      && await create.evaluate(button => Boolean(button.closest('#picker-results'))));
    await create.click();
    check(`${surface}: Create prefills the current search and restores ordinary form scrolling`,
      await page.locator('#custom-exercise-form input[name=name]').inputValue() === 'New filtered exercise'
      && await page.locator('#picker .sheet').evaluate(sheet => !sheet.classList.contains('picker-catalog') && getComputedStyle(sheet).overflowY === 'auto'));
    await page.locator('#back-to-picker').click();
    check(`${surface}: creation Back preserves query and filter`, await search.inputValue() === 'New filtered exercise'
      && await page.locator('#muscle-group-filter').inputValue() === 'Back');
    await page.locator('#clear-muscle-group-filter').click();
    check(`${surface}: Clear filter keeps the query`, await search.inputValue() === 'New filtered exercise');
    await search.fill('Bench');
    await page.locator('#picker-results [data-variation-id]').first().click();
    check(`${surface}: ordinary Exercise still opens Configuration in one tap with form scrolling`, await page.locator('#configuration-form').isVisible()
      && await page.locator('#picker .sheet').evaluate(sheet => !sheet.classList.contains('picker-catalog') && getComputedStyle(sheet).overflowY === 'auto'));
    await page.locator('#back-to-picker').click();
    await search.fill('');
  }
  async function verifyMuscleGroupPicker(surface) {
    const search = page.locator('#exercise-search');
    await page.locator('#muscle-group-filter').selectOption('Back');
    await search.fill('bAcK');
    const searchControl = await search.elementHandle();
    await search.evaluate(input => { input.setSelectionRange(2, 2); input.dispatchEvent(new Event('input', { bubbles: true })); });
    check(`${surface}: typing keeps search input, focus and caret`, await searchControl.evaluate(input =>
      input === document.querySelector('#exercise-search') && input === document.activeElement && input.selectionStart === 2));
    check(`${surface}: Back search includes muscle targets`, await page.locator('[data-variation-id]', { hasText: 'Row' }).count() > 0
      && await page.locator('[data-variation-id]', { hasText: 'Pull-up' }).count() > 0);
    check(`${surface}: Back dropdown excludes Back Squat`, await page.locator('[data-variation-id]', { hasText: 'Back Squat' }).count() === 0);
    await search.fill('Bench');
    check(`${surface}: search and Muscle Group intersect`, await page.getByRole('heading', { name: 'No matches', exact: true }).isVisible());
    check(`${surface}: custom creation remains available with no matches`, await page.locator('#create-exercise').isVisible());
    await page.locator('#clear-muscle-group-filter').click();
    check(`${surface}: Clear retains text and restores matches`, await search.inputValue() === 'Bench'
      && await page.locator('[data-variation-id]', { hasText: 'Bench Press' }).count() > 0);
    await search.fill('');
    await page.locator('#muscle-group-filter').selectOption('Back');
    check(`${surface}: picker has no phone overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot('muscle-filter-' + surface.toLowerCase());
    await page.locator('#clear-muscle-group-filter').click();
  }

  const holdName = async locator => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.locator('#exercise-reorder').waitFor();
    // The held exercise opens lifted under the pointer; letting go leaves it where it was.
    check('A held name opens the order list with that exercise lifted', await page.locator('#reorder-list .reorder-row.is-lifted').count() === 1);
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('#reorder-list .is-lifted, #reorder-list .is-settling'));
  };
  // Move up / Move down are for keyboards and screen readers (hidden until focused).
  const pressMove = async name => {
    await page.locator('#reorder-list').getByRole('button', { name, exact: true }).focus();
    await page.keyboard.press('Enter');
  };
  const dragPreview = async (from, to) => {
    const handle = await page.locator('#reorder-list .reorder-handle').nth(from).boundingBox();
    const target = await page.locator('#reorder-list .reorder-row').nth(to).boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, to < from ? target.y + 2 : target.y + target.height - 2, { steps: 5 });
  };
  // Opens a Set's Effort sheet from its RIR button and waits for the entrance slide before measuring.
  const openEffort = async form => {
    await form.locator('[data-set-effort]').click();
    await page.locator('.choice-sheet').evaluate(sheet => Promise.all(sheet.getAnimations().map(animation => animation.finished)));
    return page.locator('.choice-sheet');
  };
  // Picks an option by its accessible name; the sheet's close event runs after the click returns.
  const pickEffort = async name => {
    await page.locator('.choice-sheet').getByRole('button', { name, exact: true }).click();
    await page.locator('.choice-sheet').waitFor({ state: 'detached' });
  };
  const setEffortOf = async index => (await read('/api/bootstrap')).workout_exercises[0].sets[index].effort;
  const effortButton = form => form.locator('[data-set-effort]');
  // The Effort button's 44px tap area (its ::before) must sit above the result input, left of Done.
  const effortTapArea = form => form.evaluate(form => {
    const button = form.querySelector('[data-set-effort]').getBoundingClientRect();
    const area = getComputedStyle(form.querySelector('[data-set-effort]'), '::before');
    const bottom = button.bottom - parseFloat(area.bottom);
    return { width: parseFloat(area.width), height: parseFloat(area.height), bottom, right: button.right,
      resultTop: form.elements.result.getBoundingClientRect().top, doneLeft: form.elements.completed.getBoundingClientRect().left,
      labelTop: form.elements.result.labels[0].getBoundingClientRect().top, buttonTop: button.top };
  });
  // The sync status can already read saved before a new save starts, so poll the server instead.
  const eventually = async condition => {
    for (let attempt = 0; attempt < 70; attempt++) {
      if (await condition()) return true;
      await page.waitForTimeout(100);
    }
    return false;
  };
  await page.goto(base);
  await page.locator('#open-settings').click();
  assert.equal(await page.locator('#settings-rest-duration').inputValue(), '120');
  const settingsBounds = await page.locator('#settings').boundingBox();
  check('Settings fills the phone viewport', settingsBounds.x === 0 && settingsBounds.y === 0
    && settingsBounds.width === 390 && settingsBounds.height === 844);
  await screenshot('settings-mobile');
  await page.selectOption('#settings-theme', 'petal');
  await page.locator('#settings-rest-duration').selectOption('90');
  await page.locator('#close-settings').click();
  await page.reload();
  await page.locator('#open-settings').click();
  check('Theme survives reload', await page.getAttribute('html', 'data-theme') === 'petal');
  await page.selectOption('#settings-theme', 'pulse');
  check('Saved 90 second preference survives reload', await page.locator('#settings-rest-duration').inputValue() === '90');
  await page.locator('#close-settings').click();
  await page.locator('#gym-name').fill('Browser Test Gym');
  await page.locator('#add-gym-form button').click();
  await page.locator('#open-routines').click();
  await page.locator('[data-new-routine]').click();
  await page.getByRole('textbox', { name: 'Routine name' }).fill('First plan');
  await page.getByRole('button', { name: 'Create routine', exact: true }).click();
  await page.locator('[data-add-routine-exercise]').click();
  await verifyCreateAccessible('Routine');
  await verifyMuscleGroupPicker('Routine');
  await page.locator('#exercise-search').fill('Bench');
  await page.getByRole('button', { name: 'Bench Press Barbell · Dumbbell · Machine', exact: true }).click();
  await page.getByRole('button', { name: 'Dumbbell', exact: true }).click();
  await page.locator('#manufacturer').fill('Acme');
  await page.locator('#machine-label').fill('Rack 1');
  await page.getByRole('button', { name: 'Add to routine', exact: true }).click();
  await page.locator('[data-set-count]').waitFor();
  await page.locator('[data-set-count]').selectOption('2');
  await page.waitForFunction(() => document.querySelector('[data-set-count]')?.value === '2');
  check('Routine built without a workout', (await read('/api/history')).workouts.length === 0
    && (await read('/api/bootstrap')).active_workout === null);
  await page.locator('[data-add-routine-exercise]').click();
  await page.locator('#exercise-search').fill('bench');
  check('Routine search lists saved configurations beside the catalog',
    await page.locator('#picker-results h3', { hasText: 'Saved at Browser Test Gym' }).isVisible()
    && await page.locator('#picker-results [data-profile-id]', { hasText: 'Acme · Rack 1' }).isVisible()
    && await page.locator('#picker-results [data-variation-id]', { hasText: 'Bench Press' }).first().isVisible());
  await page.locator('#muscle-group-filter').selectOption('Chest');
  await page.locator('#exercise-search').fill('Acme');
  check('Routine: muscle filter matches saved configuration machine details', await page.locator('[data-profile-id]', { hasText: 'Acme · Rack 1' }).isVisible()
    && await page.locator('[data-variation-id]').count() === 0);
  await page.locator('#muscle-group-filter').selectOption('Back');
  check('Routine: saved configurations obey Muscle Group intersection', await page.locator('[data-profile-id]').count() === 0);
  await page.locator('#clear-muscle-group-filter').click();
  check('Routine: Clear retains machine search', await page.locator('#exercise-search').inputValue() === 'Acme'
    && await page.locator('[data-profile-id]', { hasText: 'Acme · Rack 1' }).isVisible());
  await page.locator('#exercise-search').fill('Long Custom Duration Exercise For Browser Testing');
  await page.locator('#create-exercise').click();
  await page.getByRole('radio', { name: 'Duration in seconds' }).check();
  await page.locator('#equipment-entry-toggle').click();
  await page.locator('#picker-title').click();
  check('Tapping elsewhere closes a choice list', await page.locator('#equipment-entry-list').isHidden());
  await page.locator('#equipment-entry-toggle').click();
  await screenshot('choice-list-open');
  await page.locator('#equipment-entry-list').getByRole('option', { name: 'Machine', exact: true }).click();
  check('Picking a listed equipment option adds it', await page.locator('#equipment-chips', { hasText: 'Machine' }).isVisible()
    && await page.locator('#equipment-entry-list').isHidden() && await page.locator('#equipment-entry').inputValue() === '');
  await page.locator('.custom-muscle-groups summary').click();
  await page.locator('#custom-exercise-form').getByLabel('Back', { exact: true }).check();
  await page.locator('#custom-exercise-form').getByLabel('Abs', { exact: true }).check();
  await page.locator('#custom-exercise-form button[type=submit]').click();
  await page.getByRole('button', { name: 'Add to routine', exact: true }).click();
  await page.locator('.routine-exercise').nth(1).waitFor();
  await screenshot('routine-from-catalog');
  check('Custom exercise can be created in a routine', (await read('/api/routines?gym_id=1')).routines[0].exercises.length === 2);
  const customVariation = (await read('/api/catalog?gym_id=1')).catalog.find(item => item.exercise_name === 'Long Custom Duration Exercise For Browser Testing');
  check('Custom Duration Variation keeps optional multiple Muscle Groups', JSON.stringify(customVariation.muscle_groups) === JSON.stringify(['Back', 'Abs']));

  const routineBeforeOrder = (await read('/api/routines?gym_id=1')).routines[0].exercises;
  await holdName(page.locator('.routine-exercise h3').first());
  await dragPreview(0, 1);
  await page.locator('#reorder-list').dispatchEvent('pointercancel', { pointerId: 1 });
  await page.mouse.up();
  check('Cancelled Routine drag restores the saved list', await page.locator('#reorder-list .reorder-name strong').first().innerText() === 'Bench Press'
    && (await read('/api/routines?gym_id=1')).routines[0].exercises[0].profile_id === routineBeforeOrder[0].profile_id);
  await dragPreview(0, 1);
  await page.mouse.up();
  await page.locator('#reorder-status').filter({ hasText: 'moved to position 2' }).waitFor();
  const reorderedRoutine = (await read('/api/routines?gym_id=1')).routines[0].exercises;
  check('Routine drag saves the order with its original Set counts', reorderedRoutine[0].profile_id === routineBeforeOrder[1].profile_id
    && reorderedRoutine[0].set_count === routineBeforeOrder[1].set_count && reorderedRoutine[1].set_count === routineBeforeOrder[0].set_count);
  await pressMove('Move Bench Press up');
  await page.locator('#reorder-status').filter({ hasText: 'Bench Press moved to position 1' }).waitFor();
  await screenshot('routine-reorder-mobile');
  await page.locator('#close-reorder').click();
  const longRoutineResponse = await context.request.post(base + '/api/routines', { data: { gym_id: 1, name: 'Long order test',
    exercises: Array.from({ length: 15 }, (_, index) => ({ profile_id: routineBeforeOrder[0].profile_id, set_count: index + 1 })) } });
  assert.equal(longRoutineResponse.status(), 201);
  const longRoutine = await longRoutineResponse.json();
  await page.locator('#close-routines').click();
  await page.locator('#open-routines').click();
  await page.locator(`[data-open-routine="${longRoutine.id}"]`).click();
  await page.locator('[data-reorder-routine]').click();
  // Raw mouse coordinates must wait for the entrance slide, or pointerdown can miss the handle.
  await page.locator('#exercise-reorder').evaluate(dialog => Promise.all(dialog.getAnimations().map(animation => animation.finished)));
  const listBounds = await page.locator('#reorder-list').boundingBox();
  const firstHandle = await page.locator('#reorder-list .reorder-handle').first().boundingBox();
  await page.mouse.move(firstHandle.x + 22, firstHandle.y + 22);
  await page.mouse.down();
  for (let step = 0; step < 65; step++) {
    await page.mouse.move(firstHandle.x + 22, listBounds.y + listBounds.height - 5 - (step % 2));
  }
  check('Held handle reaches destinations below the visible list', await page.locator('#reorder-list').evaluate(list => list.scrollTop > 300));
  await page.mouse.up();
  await page.locator('#reorder-status').filter({ hasText: 'Bench Press moved to position 15' }).waitFor();
  const savedLongRoutine = (await read('/api/routines?gym_id=1')).routines.find(routine => routine.id === longRoutine.id);
  check('Long-list drag moves the right repeated Configuration occurrence', savedLongRoutine.exercises.at(-1).set_count === 1
    && savedLongRoutine.exercises[0].set_count === 2);
  const stoppedScroll = await page.locator('#reorder-list').evaluate(list => list.scrollTop);
  await page.mouse.move(firstHandle.x + 22, listBounds.y + listBounds.height - 5);
  check('Edge scrolling stops after dropping', await page.locator('#reorder-list').evaluate(list => list.scrollTop) === stoppedScroll);
  await screenshot('long-routine-reorder-mobile');
  await page.locator('#close-reorder').click();
  await context.request.delete(base + `/api/routines/${longRoutine.id}`);
  await page.locator('#close-routines').click();
  await page.locator('[data-start-routine="1"]').click();
  await page.locator('.set-form').first().waitFor();
  check('Routine starts with correct empty slots', await page.locator('.set-form').count() === 5
    && await page.locator('.set-form input[name=weight], .set-form input[name=result]').evaluateAll(inputs => inputs.every(input => input.value === '')));
  await page.click('#open-settings');
  await page.selectOption('#settings-theme', 'pop');
  await page.click('#close-settings');
  const multi = page.locator('.sets-list:has(.set-form + .set-form)').first();
  const slots = multi.locator('.set-form');
  const togglePopSides = async () => {
    await multi.locator('xpath=ancestor::article').locator('[data-exercise-more]').click();
    await page.locator('#picker [data-record-sides]').click();
    await page.locator('#close-picker').click();
  };
  await togglePopSides();
  check('Pop spells out the active side', await multi.locator('.current-side:visible').innerText() === 'Right side');
  await multi.locator('.set-picker button').nth(1).click();
  check('Pop follows the selected side', await multi.locator('.current-side:visible').innerText() === 'Left side'
    && await multi.getByRole('button', { name: 'set 2, Left side', exact: true }).getAttribute('aria-pressed') === 'true');
  await togglePopSides();
  await multi.locator('.set-picker button').nth(1).click();
  check('Pop switches the visible Set', await slots.first().isHidden() && await slots.nth(1).isVisible());
  await page.click('#open-settings');
  await page.selectOption('#settings-theme', 'pop-dark');
  await page.click('#close-settings');
  check('Pop Dark keeps the selected Set', await slots.first().isHidden() && await slots.nth(1).isVisible());
  await page.click('#open-settings');
  await page.selectOption('#settings-theme', 'pulse');
  await page.click('#close-settings');
  check('Leaving Pop restores every Set', await page.locator('.set-form:visible').count() === 5);
  await page.locator('#open-picker').click();
  await verifyCreateAccessible('Active');
  await verifyMuscleGroupPicker('Active');
  await page.locator('#muscle-group-filter').selectOption('Abs');
  check('Active: a Variation matches either of its Muscle Groups', await page.locator('[data-variation-id]', { hasText: 'Long Custom Duration' }).count() === 1);
  await page.locator('#close-picker').click();
  await page.locator('#open-picker').click();
  check('Active: new picker resets Muscle Group and query', await page.locator('#muscle-group-filter').inputValue() === ''
    && await page.locator('#exercise-search').inputValue() === '');
  await page.locator('#close-picker').click();
  const machineEdit = page.getByRole('button', { name: /^Edit machine for Bench Press: / });
  check('The machine line is the visible manufacturer editor, with no separate link', await machineEdit.isVisible()
    && await page.getByText('Edit manufacturer / machine').count() === 0 && await page.locator('.exercise-options, [data-move-exercise]').count() === 0);
  const editBounds = await machineEdit.boundingBox();
  check('Manufacturer edit has a touch target at least 44px high', editBounds.height >= 44);
  const moreBounds = await page.locator('[data-exercise-more]').first().boundingBox();
  check('The ⋯ button is touch-sized and sits in the card header', moreBounds.width >= 44 && moreBounds.height >= 44
    && Math.abs((moreBounds.y + moreBounds.height / 2) - await page.locator('.exercise-summary').first().evaluate(summary => { const box = summary.getBoundingClientRect(); return box.y + box.height / 2; })) <= 4);
  await machineEdit.click();
  check('Manufacturer editing opens the clearly named sheet', await page.locator('#picker-title').innerText() === 'Edit manufacturer / machine'
    && await page.getByText('Manufacturer', { exact: false }).count() > 0);
  await page.locator('#close-picker').click();
  await page.locator('#rest-enabled').check();
  await page.evaluate(() => scrollTo(0, 0));
  await screenshot('compact-workout-mobile');
  check('First set visible with timer enabled', (await page.locator('.set-form').first().boundingBox()).y < 750);
  const draftSet = page.locator('.set-form').first();
  await draftSet.locator('[name=weight]').fill('43.5');
  await draftSet.locator('[name=result]').fill('7');
  await page.locator('[data-note-summary="workout"]').click();
  await page.locator('[data-note-target="workout"]').fill('Workout draft through Settings');
  await page.locator('#rest-start').click();
  await page.locator('#rest-pause').click();
  const pausedClock = await page.locator('#rest-clock').innerText();
  await page.locator('#open-settings').click();
  await page.locator('#settings-rest-duration').selectOption('120');
  await page.locator('#close-settings').click();
  check('Settings retains draft Sets and Notes', await draftSet.locator('[name=weight]').inputValue() === '43.5'
    && await draftSet.locator('[name=result]').inputValue() === '7'
    && await page.locator('[data-note-target="workout"]').inputValue() === 'Workout draft through Settings');
  check('Settings retains paused countdown while updating next rest', await page.locator('#rest-clock').innerText() === pausedClock
    && await page.locator('#rest-status').innerText() === 'Paused'
    && await page.locator('#rest-duration').inputValue() === '120');
  await draftSet.locator('[name=weight]').fill('');
  await draftSet.locator('[name=result]').fill('');
  await page.locator('[data-note-target="workout"]').fill('');
  await page.locator('[data-note-summary="workout"]').click();

  assert.equal(await page.locator('#rest-status').innerText(), 'Paused');
  await page.locator('.rest-settings summary').click();
  await page.locator('#rest-duration').selectOption('60');
  await page.locator('#rest-stop').click();
  await page.locator('.rest-settings summary').click();
  await page.locator('#rest-enabled').uncheck();
  check('Disabling rest hides timer controls', !await page.locator('#rest-controls').isVisible());
  const set = page.locator('.set-form').first();
  const setStep = async value => {
    await page.locator('[data-exercise-more]').first().click();
    await page.locator('#weight-step').selectOption(value);
    await page.locator('#close-picker').click();
  };
  check('The default Weight buttons are available', await set.locator('[data-weight-delta="2.5"]').isVisible());
  await set.locator('[name=weight]').fill('40,5');
  await set.locator('[data-weight-delta="2.5"]').tap();
  check('A Weight adjustment keeps the keyboard on its field', await set.locator('[name=weight]').evaluate(input => input === document.activeElement));
  check('Weight buttons adjust decimal commas without completing the Set',
    await set.locator('[name=weight]').inputValue() === '43' && !await set.locator('[name=completed]').isChecked()
    && await set.locator('[name=result]').inputValue() === '');
  await set.locator('[data-weight-delta="-2.5"]').tap();
  check('Decreasing reverses the adjustment', await set.locator('[name=weight]').inputValue() === '40.5');
  await setStep('0');
  check('Turning buttons off keeps the draft', !await set.locator('[data-weight-delta]').count()
    && await set.locator('[name=weight]').inputValue() === '40.5');
  await set.locator('[name=result]').fill('10');
  await set.locator('[name=weight]').tap();
  await page.keyboard.type('42.5');
  await set.locator('[name=result]').tap();
  await page.keyboard.type('8');
  check('First tap lets typing replace a Set value', await set.locator('[name=weight]').inputValue() === '42.5'
    && await set.locator('[name=result]').inputValue() === '8');
  await set.locator('[name=weight]').tap();
  await page.waitForTimeout(600); // A separate tap, outside the browser double-tap gesture.
  await set.locator('[name=weight]').tap();
  check('Second tap places the caret', await set.locator('[name=weight]').evaluate(input => input.selectionStart === input.selectionEnd));
  await set.locator('[name=completed]').check();
  await page.waitForFunction(() => document.querySelector('[data-exercise-count]')?.textContent === '1/2 done');
  // The counter updates optimistically. Wait for the write without tapping a second time.
  check('Done completes a Set in one tap', await eventually(async () =>
    (await read('/api/bootstrap')).workout_exercises[0].sets[0].completed === 1));
  check('The set marker leads the inputs and shows the working set number', await set.locator('[data-set-type]').innerText() === '1'
    && await set.locator('.set-inputs > :first-child').evaluate(node => node.matches('[data-set-type]')));
  check('An unrecorded Repetitions Set shows RIR beside Reps', await effortButton(set).innerText() === 'RIR'
    && await effortButton(set).getAttribute('aria-label') === 'Effort for Bench Press, set 1: none');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const area = await effortTapArea(set);
    check(`RIR sits in the label row with a 44px tap area clear of the input and Done at ${width}px`, area.width >= 44 && area.height >= 44
      && area.bottom <= area.resultTop && area.right <= area.doneLeft && Math.abs(area.buttonTop - area.labelTop) < 1);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  let effortSheet = await openEffort(set);
  await screenshot('effort-sheet');
  check('Repetitions Effort offers Failure and 0 to 4+ reps left', JSON.stringify(await effortSheet.locator('.choice-option').evaluateAll(buttons =>
    buttons.map(button => button.getAttribute('aria-label') || button.textContent))) === JSON.stringify(['Failure', '0 reps left', '1 rep left', '2 reps left', '3 reps left', '4+ reps left']));
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const smallest = await effortSheet.locator('.choice-option').evaluateAll(buttons => Math.min(...buttons.map(button => Math.min(button.offsetWidth, button.offsetHeight))));
    check(`Effort sheet fits ${width}px with touch-sized options`, smallest >= 44
      && await effortSheet.evaluate(sheet => sheet.scrollWidth <= sheet.clientWidth && sheet.getBoundingClientRect().right <= innerWidth));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await pickEffort('2 reps left');
  check('Picking an Effort closes the sheet and shows it on the completed Set', await page.locator('.choice-sheet').count() === 0
    && await effortButton(set).innerText() === 'RIR 2' && await effortButton(set).getAttribute('aria-label') === 'Effort for Bench Press, set 1: 2 reps left'
    && await set.locator('[name=completed]').isChecked()
    && await eventually(async () => await setEffortOf(0) === '2') && (await read('/api/bootstrap')).workout_exercises[0].sets[0].completed === 1);
  await screenshot('effort-set-row');
  effortSheet = await openEffort(set);
  check('The recorded Effort shows as selected', await effortSheet.getByRole('button', { name: '2 reps left', exact: true }).getAttribute('aria-pressed') === 'true');
  await pickEffort('2 reps left');
  check('Picking the selected Effort again clears it', await effortButton(set).innerText() === 'RIR' && await eventually(async () => await setEffortOf(0) === null));
  effortSheet = await openEffort(set);
  await pickEffort('Cancel');
  check('Cancel leaves the Effort unchanged', await page.locator('.choice-sheet').count() === 0 && await effortButton(set).innerText() === 'RIR');
  await openEffort(set);
  await pickEffort('Failure');
  check('Failure is recorded on the Set', await effortButton(set).innerText() === 'Failure' && await eventually(async () => await setEffortOf(0) === 'failure'));
  const durationSet = page.locator('.workout-exercise-card', { hasText: 'Long Custom Duration' }).locator('.set-form').first();
  const durationEffort = async () => (await read('/api/bootstrap')).workout_exercises[1].sets[0].effort;
  check('A Duration Set offers a Failure toggle beside Sec', await effortButton(durationSet).innerText() === 'Failure'
    && await effortButton(durationSet).getAttribute('aria-pressed') === 'false');
  await effortButton(durationSet).click();
  check('Tapping Failure on a Duration Set records it without a sheet', await page.locator('.choice-sheet').count() === 0
    && await effortButton(durationSet).getAttribute('aria-pressed') === 'true' && await eventually(async () => await durationEffort() === 'failure'));
  await durationSet.scrollIntoViewIfNeeded();
  await screenshot('effort-duration-failure', durationSet);
  await effortButton(durationSet).click();
  check('Tapping Failure again clears it', await effortButton(durationSet).getAttribute('aria-pressed') === 'false'
    && await eventually(async () => await durationEffort() === null));
  await effortButton(durationSet).click();
  await eventually(async () => await durationEffort() === 'failure');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const area = await effortTapArea(durationSet);
    const clear = await durationSet.evaluate(form => {
      const range = document.createRange();
      range.selectNodeContents(form.elements.result.labels[0].firstChild);
      return range.getBoundingClientRect().right <= form.querySelector('[data-set-effort]').getBoundingClientRect().left;
    });
    check(`Duration Failure clears the Sec label, input and Done at ${width}px`, clear && area.bottom <= area.resultTop && area.right <= area.doneLeft);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const benchCard = page.locator('.workout-exercise-card').first();
  const sideOf = async index => (await read('/api/bootstrap')).workout_exercises[0].sets[index].side;
  const toggleSides = async () => {
    await benchCard.locator('[data-exercise-more]').click();
    await page.locator('#picker .sheet').evaluate(sheet => Promise.all(sheet.getAnimations().map(animation => animation.finished)));
    await page.locator('#picker [data-record-sides]').click();
    await page.locator('#close-picker').click();
  };
  await toggleSides();
  const marker = set.locator('[data-set-type]');
  const openMarker = async () => { await marker.click(); await page.locator('.choice-sheet').evaluate(sheet => Promise.all(sheet.getAnimations().map(animation => animation.finished))); };
  check('Record sides marks the first set R in red and saves it', await marker.locator('sup').innerText() === 'R'
    && await marker.locator('sup').evaluate(sup => getComputedStyle(sup).color) === 'rgb(255, 100, 100)' && await eventually(async () => await sideOf(0) === 'right'));
  await openMarker();
  check('The set sheet shows the Side and the Set Type as chosen', await page.locator('.choice-sheet').getByRole('button', { name: 'Right side', exact: true }).getAttribute('aria-pressed') === 'true'
    && await page.locator('.choice-sheet').getByRole('button', { name: 'Working set', exact: true }).getAttribute('aria-pressed') === 'true');
  await pickEffort('Left side');
  check('Picking Left side marks the set L in purple', await marker.locator('sup').innerText() === 'L'
    && await marker.locator('sup').evaluate(sup => getComputedStyle(sup).color) === 'rgb(185, 154, 255)' && await eventually(async () => await sideOf(0) === 'left'));
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const area = await marker.evaluate(button => { const box = button.getBoundingClientRect(); const style = getComputedStyle(button, '::before');
      return { width: box.width - 2 * parseFloat(style.left), height: box.height }; });
    const weight = await set.locator('[name=weight]').evaluate(input => { input.value = '142.5'; return input.scrollWidth <= input.clientWidth; });
    const repsClear = await set.evaluate(form => {
      const button = form.querySelector('[data-set-effort]');
      const saved = button.textContent; button.textContent = 'Failure';
      const range = document.createRange(); range.selectNodeContents(form.elements.result.labels[0].firstChild);
      const clear = range.getBoundingClientRect().right <= button.getBoundingClientRect().left
        && button.getBoundingClientRect().right <= form.elements.completed.getBoundingClientRect().left;
      button.textContent = saved; return clear;
    });
    check(`A Repetitions Failure pill clears the Reps label and Done at ${width}px`, repsClear);
    check(`Set marker is touch-sized, 142.5 kg fits and the set fits ${width}px`, area.width >= 44 && area.height >= 44 && weight
      && await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await set.locator('[name=weight]').evaluate(input => { input.value = '42.5'; });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await set.scrollIntoViewIfNeeded();
  await screenshot('set-marker-side');
  await toggleSides();
  check('Turning Record sides off removes the side marks and the saved sides', await marker.locator('sup').count() === 0
    && await eventually(async () => await sideOf(0) === null));
  const setTypeOf = async index => (await read('/api/bootstrap')).workout_exercises[0].sets[index].set_type;
  const setTypeButton = set.locator('[data-set-type]');

  await setTypeButton.click();
  await page.locator('.choice-sheet').evaluate(sheet => Promise.all(sheet.getAnimations().map(animation => animation.finished)));
  check('The Set Type sheet marks Working set as chosen', await page.locator('.choice-sheet').getByRole('button', { name: 'Working set', exact: true }).getAttribute('aria-pressed') === 'true');
  await screenshot('set-type-sheet');
  await pickEffort('Warm-up');
  check('Picking Warm-up shows W and saves it', await set.locator('[data-set-type]').innerText() === 'W' && await eventually(async () => await setTypeOf(0) === 'warmup'));
  check('A warm-up is named after its marker, not its position', await set.getAttribute('data-set-label') === 'warm-up'
    && await set.locator('[name=weight]').getAttribute('aria-label') === 'Bench Press, warm-up weight in kilograms');
  const typeBox = await set.locator('[data-set-type]').boundingBox();
  check('The set marker keeps its size when typed', typeBox.width >= 32 && typeBox.height >= 44);
  await screenshot('set-type-warmup');
  await set.locator('[data-set-type]').click();
  await pickEffort('Working set');
  check('Picking Working set brings the number back and clears it', await set.locator('[data-set-type]').innerText() === '1' && await eventually(async () => await setTypeOf(0) === null));
  await page.locator('.exercise-summary').first().click();
  check('Exercise can collapse', !await page.locator('.workout-exercise').first().evaluate(card => card.open));
  await page.locator('.exercise-summary').first().click();
  check('Collapsing retains set values', await set.locator('[name=weight]').inputValue() === '42.5');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  check('An exercise without a note has no note row', await benchCard.locator('.note').count() === 0);
  await benchCard.locator('[data-exercise-more]').click();
  await page.getByRole('button', { name: 'Add note for Bench Press', exact: true }).click();
  check('Add note in the ⋯ sheet opens the note with focus', await page.evaluate(() => document.activeElement?.dataset.noteTarget === 'exercise:1'));
  await page.locator('[data-note-target="exercise:1"]').fill('Seat setting 3. Keep shoulders down through the whole set.');
  await page.locator('[data-note-target="exercise:1"]').blur();
  await page.waitForFunction(() => document.querySelector('#sync-status')?.textContent.trim() === 'Synced');
  await page.locator('.workout-exercise-card > .note summary').first().click();
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    check(`Saved exercise note fits ${width}px`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    const note = await page.locator('.workout-exercise-card > .note').first().boundingBox();
    const heading = await page.locator('.exercise-summary').first().boundingBox();
    check(`Exercise note is above heading at ${width}px`, note.y + note.height <= heading.y);
    const done = await set.locator('[name=completed]').boundingBox();
    check(`Done stays within ${width}px`, done.x >= 0 && done.x + done.width <= width);
  }
  await page.locator('.exercise-summary').first().click();
  check('Saved note stays visible when the exercise collapses', await page.locator('.workout-exercise-card > .note summary').first().isVisible());
  await page.locator('.exercise-summary').first().click();
  await screenshot('exercise-note-above-heading');
  const exerciseName = page.locator('.exercise-summary h3').first();
  await exerciseName.scrollIntoViewIfNeeded();
  let nameBox = await exerciseName.boundingBox();
  await page.mouse.move(nameBox.x + 20, nameBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(nameBox.x + 20, nameBox.y + 30);
  await page.waitForTimeout(500);
  await page.mouse.up();
  check('Moving on an exercise name cancels its hold', await page.locator('#exercise-reorder').count() === 0);
  await exerciseName.scrollIntoViewIfNeeded();
  nameBox = await exerciseName.boundingBox();
  await page.mouse.move(nameBox.x + 20, nameBox.y + 10);
  await page.mouse.down();
  await page.evaluate(() => scrollBy(0, 40));
  await page.waitForTimeout(500);
  await page.mouse.up();
  check('Scrolling cancels the name hold', await page.locator('#exercise-reorder').count() === 0);
  if (!await page.locator('.workout-exercise').first().evaluate(card => card.open)) await exerciseName.click();
  const workoutBeforeOrder = (await read('/api/bootstrap')).workout_exercises;
  await holdName(exerciseName);
  check('Reorder list fits the phone and uses touch-sized handles', await page.locator('#exercise-reorder').evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth)
    && (await page.locator('#reorder-list .reorder-handle').first().boundingBox()).width >= 44);
  // Touch input exercises the dedicated handle's pointer capture and touch-action.
  const touch = await context.newCDPSession(page);
  const touchHandle = await page.locator('#reorder-list .reorder-handle').first().boundingBox();
  const touchTarget = await page.locator('#reorder-list .reorder-row').nth(1).boundingBox();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: touchHandle.x + 22, y: touchHandle.y + 22 }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: touchHandle.x + 22, y: touchTarget.y + touchTarget.height - 2 }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await touch.detach();
  await page.locator('#reorder-status').filter({ hasText: 'Bench Press moved to position 2' }).waitFor();
  const workoutAfterOrder = (await read('/api/bootstrap')).workout_exercises;
  check('Active Workout touch drag preserves recorded Sets and Notes', workoutAfterOrder[1].id === workoutBeforeOrder[0].id
    && JSON.stringify(workoutAfterOrder[1].sets) === JSON.stringify(workoutBeforeOrder[0].sets)
    && workoutAfterOrder[1].note === workoutBeforeOrder[0].note);
  await pressMove('Move Bench Press up');
  await page.locator('#reorder-status').filter({ hasText: 'Bench Press moved to position 1' }).waitFor();
  await screenshot('workout-reorder-mobile');
  // A refused move stays on the phone with Retry and Discard; Discard asks, then shows the server's order.
  await page.route('**/api/workout-exercises/1', route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":"Test move rejected."}' }) : route.continue());
  await pressMove('Move Bench Press down');
  await page.locator('#reorder-status').filter({ hasText: 'Bench Press moved to position 2' }).waitFor();
  await page.locator('#close-reorder').click();
  await page.locator('#sync-status[data-sync="error"]').waitFor();
  check('A refused move is shown with Retry and Discard, not dropped', (await page.locator('#sync-status').innerText()).includes('Not synced: reordering exercises was refused. Test move rejected.')
    && await page.locator('[data-sync-retry]').isVisible() && await page.locator('[data-sync-discard]').isVisible());
  check('The server keeps its order while the move is refused', (await read('/api/bootstrap')).workout_exercises[0].id === workoutBeforeOrder[0].id);
  await page.evaluate(() => scrollTo(0, 0));
  await screenshot('sync-refused');
  await page.locator('[data-sync-discard]').click();
  await readQuestion();
  await page.locator('.confirm-sheet', { hasText: 'Discard reordering exercises?' }).getByRole('button', { name: 'Discard change' }).click();
  await page.locator('#sync-status[data-sync="synced"]').waitFor();
  await page.waitForFunction(() => document.querySelector('.exercise-summary h3')?.textContent === 'Bench Press');
  check('Discard asks, then shows the server order again', await page.locator('.exercise-summary h3').first().innerText() === 'Bench Press');
  await page.unroute('**/api/workout-exercises/1');
  // Like Strong: hold an exercise name and drag in the same touch. The list opens with it lifted,
  // the others slide apart, the page does not scroll, and the drop saves one move.
  const movePuts = [];
  const countMoves = request => { if (request.method() === 'PUT' && /\/api\/workout-exercises\/\d+$/.test(request.url())) movePuts.push(request.url()); };
  page.on('request', countMoves);
  const heldHeading = page.locator('.exercise-summary h3').first();
  await heldHeading.scrollIntoViewIfNeeded();
  const heldName = await heldHeading.boundingBox();
  const scrollBeforeHold = await page.evaluate(() => scrollY);
  const finger = await context.newCDPSession(page);
  const at = (x, y) => ({ touchPoints: [{ x, y, id: 1 }] });
  const hx = heldName.x + 30, hy = heldName.y + heldName.height / 2;
  await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', ...at(hx, hy) });
  await page.locator('#reorder-list .reorder-row.is-lifted').waitFor({ timeout: 3000 });
  const liftedRow = await page.locator('#reorder-list .reorder-row.is-lifted').boundingBox();
  const secondRow = await page.locator('#reorder-list .reorder-row').nth(1).boundingBox();
  const goal = secondRow.y + secondRow.height * 0.85 - (liftedRow.y + liftedRow.height / 2);
  for (let step = 1; step <= 8; step++) await finger.send('Input.dispatchTouchEvent', { type: 'touchMove', ...at(hx, hy + goal * step / 8) });
  await page.waitForTimeout(250);
  check('Mid-drag the lifted row follows the finger and the next row slides up to open a gap', await page.evaluate(() => {
    const [first, second] = document.querySelectorAll('#reorder-list .reorder-row');
    return first.classList.contains('is-lifted') && /translateY\(\d/.test(first.style.transform) && /translateY\(-\d/.test(second.style.transform);
  }));
  check('Holding and dragging does not scroll the page', await page.evaluate(() => scrollY) === scrollBeforeHold);
  await screenshot('reorder-mid-drag');
  await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await finger.detach();
  await page.locator('#reorder-status').filter({ hasText: 'Bench Press moved to position 2' }).waitFor();
  check('A held-name drag saves one move for the whole drop', await eventually(async () => (await read('/api/bootstrap')).workout_exercises[1].exercise_name === 'Bench Press')
    && movePuts.length === 1);
  page.off('request', countMoves);
  check('The workout behind the list shows the new order', await page.locator('.exercise-summary h3').nth(1).innerText() === 'Bench Press');
  await pressMove('Move Bench Press up');
  await page.locator('#reorder-status').filter({ hasText: 'Bench Press moved to position 1' }).waitFor();
  await page.locator('#close-reorder').click();
  check('Name hold leaves the Workout exercise expanded', await page.locator('.workout-exercise').first().evaluate(card => card.open));
  await page.locator('[data-exercise-more]').first().click();
  await page.locator('#picker').getByRole('button', { name: 'Reorder exercises', exact: true }).click();
  check('Reorder exercises in the ⋯ sheet opens the reorder list', await page.locator('#exercise-reorder').isVisible() && await page.locator('#picker').count() === 0);
  await page.locator('#close-reorder').click();
  await page.getByRole('button', { name: /^Edit machine for Bench Press: / }).click();
  await page.getByRole('button', { name: 'Machine', exact: true }).click();
  await page.locator('#configuration-form button[type=submit]').click();
  await page.waitForFunction(() => document.querySelector('.exercise-body .meta')?.textContent.startsWith('Machine'));
  check('Machine change shows at once and keeps the trigger focused', await page.evaluate(() => document.activeElement.matches('[data-change-machine]') && document.activeElement.getClientRects().length > 0));
  check('Machine change syncs and preserves sets', await eventually(async () => (await read('/api/bootstrap')).workout_exercises[0].equipment === 'Machine')
    && (await read('/api/bootstrap')).workout_exercises[0].sets[0].weight === 42.5);
  await page.waitForFunction(() => document.querySelector('#sync-status')?.textContent.trim() === 'Synced');
  check('Machine change still keeps the trigger focused after it syncs', await page.evaluate(() => document.activeElement.matches('[data-change-machine]') && document.activeElement.getClientRects().length > 0));
  await page.locator('.workout-exercise-card > .note summary').first().click();
  await context.setOffline(true);
  await set.locator('[name=weight]').fill('45.5');
  await set.locator('[name=weight]').blur();
  await page.locator('[data-note-target="exercise:1"]').fill('Offline seat setting');
  await page.locator('[data-note-target="exercise:1"]').blur();
  await openEffort(set);
  await pickEffort('1 rep left');
  await page.reload();
  await page.locator('.set-form').first().waitFor();
  check('Offline draft survives reload', await page.locator('.set-form').first().locator('[name=weight]').inputValue() === '45.5');
  check('Offline Effort survives reload', await effortButton(page.locator('.set-form').first()).innerText() === 'RIR 1');
  check('Offline note draft is visible above the restored exercise', await page.locator('[data-note-target="exercise:1"]').isVisible()
    && await page.locator('[data-note-target="exercise:1"]').inputValue() === 'Offline seat setting');
  await context.setOffline(false);
  await page.waitForFunction(() => document.querySelector('#sync-status')?.textContent.trim() === 'Synced');
  check('Offline draft syncs', (await read('/api/bootstrap')).workout_exercises[0].sets[0].weight === 45.5);
  check('Offline Effort syncs', await eventually(async () => await setEffortOf(0) === '1'));
  await page.locator('#open-picker').click();
  await page.locator('#create-exercise').focus();
  await page.keyboard.press('Tab');
  check('Picker wraps forward focus', await page.evaluate(() => !!document.activeElement.closest('#picker')));
  await page.locator('#close-picker').focus();
  await page.keyboard.press('Shift+Tab');
  check('Picker wraps backward focus', await page.evaluate(() => document.activeElement.id === 'create-exercise'));
  await page.keyboard.press('Escape');
  await page.locator('#picker').waitFor({ state: 'detached' });
  check('Escape restores picker trigger focus', await page.evaluate(() => document.activeElement.id === 'open-picker'));
  const second = page.locator('.set-form').nth(1);
  await second.locator('[name=completed]').check();
  await page.locator('.exercise-summary').first().click();
  await page.locator('[data-finish-workout]').click();
  check('Invalid collapsed set expands and prevents finish', await page.locator('.workout-exercise').first().evaluate(card => card.open)
    && await page.locator('dialog').count() === 0);
  await second.locator('[name=result]').fill('6');
  await second.locator('[name=weight]').fill('50');
  await page.locator('[data-finish-workout]').click();
  await readQuestion();
  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  await page.locator('.finish-summary').waitFor();
  check('Finish shows summary heading without a manual scroll', (await page.locator('#finish-summary-title').boundingBox()).y >= 0);
  check('Finish moves focus to summary heading', await page.evaluate(() => document.activeElement.id === 'finish-summary-title'));
  check('Summary counts only completed sets and exercises', (await page.locator('.finish-totals').innerText()).includes('1 exercise with completed sets · 2 completed sets'));
  await page.evaluate(() => scrollTo(0, 0));
  await screenshot('finish-summary-mobile');
  await page.locator('#summary-routine').click();
  const finishedGroups = (await read('/api/history')).workouts[0].muscle_groups;
  const routineName = await page.getByRole('textbox', { name: 'Routine name' }).inputValue();
  check('Summary routine name defaults to the trained Muscle Groups', finishedGroups.length > 0
    && routineName === (finishedGroups.length === 1 ? finishedGroups[0] : `${finishedGroups.slice(0, -1).join(', ')} & ${finishedGroups.at(-1)}`));
  const nameField = page.getByRole('textbox', { name: 'Routine name' });
  check('Save routine opens centered with the suggestion selected', await nameField.evaluate(input => {
    const box = input.closest('dialog').getBoundingClientRect();
    return Math.abs(box.top + box.height / 2 - innerHeight / 2) < 2 && document.activeElement === input
      && input.selectionStart === 0 && input.selectionEnd === input.value.length;
  }));
  await page.keyboard.type('Saved from summary');
  check('Typing replaces the suggestion', await nameField.inputValue() === 'Saved from summary');
  await page.getByRole('button', { name: 'Save routine', exact: true }).click();
  await page.getByRole('button', { name: 'Start Saved from summary', exact: false }).waitFor();
  check('Summary saves a routine', (await read('/api/routines?gym_id=1')).routines.length === 2);
  await page.locator('#open-history').click();
  await page.locator('[data-history-id]').waitFor();
  check('Header History opens the list', await page.locator('#history-list-view').isVisible());
  await page.locator('#close-history').click();
  await page.locator('#summary-history').click();
  await page.locator('[data-repeat-workout]').waitFor();
  // Save as routine under a name the gym already uses offers Replace routine, asks first, and replaces in place.
  const savedRoutine = (await read('/api/routines?gym_id=1')).routines.find(routine => routine.name === 'Saved from summary');
  await context.request.put(`${base}/api/routines/${savedRoutine.id}`, { data: { exercises: [] } });
  const routineCount = (await read('/api/routines?gym_id=1')).routines.length;
  await page.locator('#history-detail [data-save-routine]').click();
  await page.getByRole('textbox', { name: 'Routine name' }).fill('saved FROM summary');
  await page.getByRole('button', { name: 'Save routine', exact: true }).click();
  const textSheet = page.locator('.confirm-sheet', { has: page.getByRole('textbox', { name: 'Routine name' }) });
  const offerReplace = textSheet.getByRole('button', { name: 'Replace routine', exact: true });
  await offerReplace.waitFor();
  check('A taken routine name keeps its message and offers Replace routine', (await textSheet.locator('[role=status]').innerText()) === 'Browser Test Gym already has a routine named Saved from summary.'
    && /\bdanger\b/.test(await offerReplace.getAttribute('class')) && (await offerReplace.boundingBox()).height >= 44);
  await screenshot('routine-replace-offer');
  const replaceQuestion = page.locator('.confirm-sheet', { hasText: 'Replace Saved from summary?' });
  await offerReplace.click();
  await replaceQuestion.waitFor();
  check('Replace routine asks first', (await replaceQuestion.innerText()).includes("Its exercises will be replaced by this workout's."));
  await screenshot('routine-replace-confirm');
  await replaceQuestion.getByRole('button', { name: 'Keep', exact: true }).click();
  await replaceQuestion.waitFor({ state: 'detached' });
  check('Keeping the routine changes nothing', (await read('/api/routines?gym_id=1')).routines.find(routine => routine.id === savedRoutine.id).exercises.length === 0
    && await offerReplace.isVisible());
  await offerReplace.click();
  await readQuestion();
  await replaceQuestion.getByRole('button', { name: 'Replace routine', exact: true }).click();
  await textSheet.waitFor({ state: 'detached' });
  const afterReplace = (await read('/api/routines?gym_id=1')).routines;
  const replacedRoutine = afterReplace.find(routine => routine.id === savedRoutine.id);
  check('Replace keeps the routine and its name and swaps in the workout\'s exercises', afterReplace.length === routineCount
    && replacedRoutine.name === 'Saved from summary' && replacedRoutine.exercises.length === savedRoutine.exercises.length && savedRoutine.exercises.length > 0
    && await eventually(async () => (await page.locator('#toast').innerText()).startsWith('Routine Saved from summary replaced with')));
  await screenshot('routine-replace-done');
  const historyNote = await page.locator('#history-detail .exercise-entry .note-text').first().boundingBox();
  const historyHeading = await page.locator('#history-detail .history-exercise-heading').first().boundingBox();
  check('Completed workout note is above its exercise heading', historyNote.y + historyNote.height <= historyHeading.y);
  for (const selector of ['#close-history', '#history-back']) {
    const bounds = await page.locator(selector).boundingBox();
    check(selector + ' visible when detail opens', bounds.y >= 0 && bounds.y + bounds.height <= 844);
  }
  await page.locator('#history').evaluate(dialog => { dialog.scrollTop = dialog.scrollHeight; });
  for (const selector of ['#close-history', '#history-back']) {
    const bounds = await page.locator(selector).boundingBox();
    check(selector + ' stays visible after scrolling', bounds.y >= 0 && bounds.y + bounds.height <= 844);
  }
  await screenshot('history-sticky-navigation');
  const historySet = page.locator('#history-detail .history-sets li').first();
  check('Completed Workout shows the Effort on its Set', (await historySet.locator('span').first().innerText()) === 'Set 1: 8 reps · 45.5 kg · 1 rep left');
  const historyWorkoutId = (await read('/api/history')).workouts[0].id;
  const historyEffort = async () => (await read(`/api/history/${historyWorkoutId}`)).workout_exercises[0].sets[0].effort;
  const correctEffort = async name => {
    await historySet.getByRole('button', { name: 'Edit set 1', exact: true }).click();
    await historySet.locator('form').getByRole('radio', { name, exact: true }).check();
    await historySet.getByRole('button', { name: 'Save correction', exact: true }).click();
    await page.locator('#history-detail .history-sets li form[hidden]').first().waitFor({ state: 'attached' });
  };
  await historySet.getByRole('button', { name: 'Edit set 1', exact: true }).click();
  check('Correction form starts from the recorded Effort', await historySet.locator('form').getByRole('radio', { name: '1 rep left', exact: true }).isChecked());
  check('Correction Effort fits a phone', await page.locator('#history').evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth));
  await screenshot('effort-history-edit');
  await historySet.locator('form').getByRole('radio', { name: 'Failure', exact: true }).check();
  await historySet.getByRole('button', { name: 'Cancel', exact: true }).click();
  check('Cancel leaves a Completed Set Effort unchanged', await historyEffort() === '1'
    && (await historySet.locator('span').first().innerText()).endsWith('1 rep left'));
  await correctEffort('No effort');
  await page.waitForFunction(() => document.querySelector('#history-detail .history-sets li span')?.textContent === 'Set 1: 8 reps · 45.5 kg');
  check('Correction clears the Effort', await historyEffort() === null);
  await correctEffort('Failure');
  await page.waitForFunction(() => document.querySelector('#history-detail .history-sets li span')?.textContent.endsWith('· Failure'));
  check('Correction records the Effort', await historyEffort() === 'failure');
  const durationHistorySet = page.locator('#history-detail .exercise-entry', { hasText: 'Long Custom Duration' }).locator('.history-sets li').first();
  await durationHistorySet.getByRole('button', { name: 'Edit set 1', exact: true }).click();
  check('Duration correction offers only None and Failure', JSON.stringify(await durationHistorySet.locator('form [name=effort]').evaluateAll(inputs => inputs.map(input => input.value))) === JSON.stringify(['', 'failure'])
    && await durationHistorySet.locator('form').getByRole('radio', { name: 'Failure', exact: true }).isChecked());
  await durationHistorySet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 568 });
  const shortClose = await page.locator('#close-history').boundingBox();
  check('History navigation fits a short phone viewport', shortClose.y >= 0 && shortClose.y + shortClose.height <= 568);
  await screenshot('history-small-phone');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#history-back').click();
  await page.locator('[data-history-id]').waitFor();
  await page.locator('#close-history').click();
  await page.locator('#open-progress').click();
  // The Exercise picker: alphabetical, searchable, chosen by tapping a match.
  const exerciseCurrent = page.locator('#progress-exercise-current');
  const exerciseSearch = page.locator('#progress-exercise-search');
  const exerciseOptions = page.locator('#progress-exercise-list [role=option]');
  await exerciseCurrent.click();
  check('Opening the Exercise picker focuses its search box', await exerciseSearch.evaluate(input => input === document.activeElement)
    && await exerciseCurrent.getAttribute('aria-expanded') === 'true');
  const listedNames = await exerciseOptions.evaluateAll(options => options.map(option => option.firstChild.textContent.trim()));
  check('Exercise picker lists exercises alphabetically', listedNames.length > 3
    && JSON.stringify(listedNames) === JSON.stringify([...listedNames].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))));
  check('Exercise picker options are 44px tap targets', (await exerciseOptions.evaluateAll(options => options.map(option => option.getBoundingClientRect().height))).every(height => height >= 44)
    && (await exerciseCurrent.boundingBox()).height >= 44);
  await screenshot('progress-picker-sorted');
  await exerciseSearch.fill('BENCH');
  check('Exercise search ignores case', (await exerciseOptions.allInnerTexts()).every(text => /bench/i.test(text)) && await exerciseOptions.count() >= 1);
  await screenshot('progress-picker-filtered');
  await exerciseSearch.fill('zzzz');
  check('Exercise search says when nothing matches', await exerciseOptions.count() === 0
    && await page.locator('#progress-exercise-status').innerText() === 'No exercises match “zzzz”.');
  await screenshot('progress-picker-empty');
  await exerciseSearch.fill('bench pr');
  await page.keyboard.press('ArrowDown');
  check('Arrow keys move from the search box into the matches', await page.evaluate(() => document.activeElement?.getAttribute('role') === 'option'));
  await page.keyboard.press('Escape');
  check('Escape closes the picker and returns focus', await page.locator('#progress-exercise-panel').isHidden()
    && await exerciseCurrent.evaluate(button => button === document.activeElement));
  await exerciseCurrent.click();
  await exerciseSearch.fill('bench pr');
  await exerciseOptions.filter({ hasText: /^Bench Press$/ }).click();
  check('Tapping a match chooses it and keeps it shown', await exerciseCurrent.innerText() === 'Bench Press'
    && await page.locator('#progress-exercise-panel').isHidden());
  await page.locator('.progress-chart [data-progress-point]').waitFor();
  await page.locator('.progress-chart [data-progress-point]').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#progress-point-details')?.textContent.includes('45.5 kg'));
  const detail = await page.locator('#progress-point-details').innerText();
  check('Chart point exposes actual paired sets', detail.includes('8 reps · 45.5 kg') && detail.includes('6 reps · 50 kg'));
  check('Chart point detail shows each Set Effort', detail.includes('8 reps · 45.5 kg · Failure') && !detail.includes('6 reps · 50 kg ·'));
  check('Chart includes date labels', await page.locator('.progress-chart text').count() >= 3);
  await screenshot('progress-point-mobile');
  await page.locator('#progress-metric').selectOption('best_weight');
  await page.locator('.progress-chart [data-progress-point]').click();
  await page.waitForFunction(() => document.querySelector('#progress-point-details')?.textContent.includes('50 kg'));
  check('Chart supports tapping after changing metric', (await page.locator('#progress-point-details').innerText()).includes('6 reps · 50 kg'));
  for (const [width, height] of [[320, 568], [768, 1024], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    check(`Progress has no horizontal overflow at ${width}px`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot('progress-' + width);
  }
  await page.locator('#close-progress').click();
  for (const [width, height] of [[320, 568], [390, 844], [768, 1024], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    check(`No horizontal overflow at ${width}px`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot('start-' + width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#open-manage').click();
  await page.locator('[data-section="exercises"] > summary').click();
  await page.locator(`[data-manage-muscle-groups="variation:${customVariation.id}"]`).click();
  const muscleGroupForm = page.locator(`[data-manage-muscle-groups-form="variation:${customVariation.id}"]`);
  check('Manage restores checked Muscle Groups', await muscleGroupForm.getByLabel('Back', { exact: true }).isChecked()
    && await muscleGroupForm.getByLabel('Abs', { exact: true }).isChecked());
  await muscleGroupForm.getByLabel('Back', { exact: true }).uncheck();
  await muscleGroupForm.getByLabel('Forearms', { exact: true }).check();
  await muscleGroupForm.getByRole('button', { name: 'Save Muscle Groups', exact: true }).click();
  await page.waitForFunction(id => document.querySelector(`[data-manage-muscle-groups-form="variation:${id}"] input[value="Forearms"]`)?.checked, customVariation.id);
  check('Manage corrects Muscle Groups', JSON.stringify((await read('/api/catalog?gym_id=1')).catalog.find(item => item.id === customVariation.id).muscle_groups) === JSON.stringify(['Forearms', 'Abs']));
  await muscleGroupForm.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.waitForFunction(id => !document.querySelector(`[data-manage-muscle-groups-form="variation:${id}"] input:checked`), customVariation.id);
  check('Manage clears Muscle Groups', (await read('/api/catalog?gym_id=1')).catalog.find(item => item.id === customVariation.id).muscle_groups.length === 0);
  check('Muscle Group editor has no phone overflow', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await screenshot('manage-muscle-groups');
  await page.locator('#close-manage').click();
  // A later workout where Bench Press was added but no set was completed must not hide Last workout.
  const benchEntry = (await read(`/api/history/${historyWorkoutId}`)).workout_exercises[0];
  const post = async (path, data = {}) => (await context.request.post(base + path, { data })).json();
  const emptyWorkout = await post('/api/workouts', { gym_id: 1 });
  await post(`/api/workouts/${emptyWorkout.id}/exercises`, { variation_id: benchEntry.variation_id, equipment: benchEntry.equipment,
    manufacturer: benchEntry.manufacturer ?? '', label: benchEntry.label ?? '' });
  await post(`/api/workouts/${emptyWorkout.id}/complete`);
  check('The empty workout is the newest completed one', (await read('/api/history')).workouts[0].completed_set_count === 0);
  await page.reload();
  await page.locator('#open-history').click();
  await page.locator(`[data-history-id="${historyWorkoutId}"]`).click();
  await page.locator('[data-repeat-workout]').click();
  await page.locator('.set-form').first().waitFor();
  check('Last workout skips a later workout with no completed set', (await read('/api/bootstrap')).workout_exercises[0].previous_sets.length > 0);
  check('Last workout shows the Effort', (await page.locator('.set-form').first().locator('.previous-set').innerText()) === 'Last workout: 45.5 kg × 8 reps · Failure');
  check('Last workout is one line', await page.locator('.set-form').first().locator('.previous-set').evaluate(line => line.getBoundingClientRect().height <= 44));
  check('A repeated Workout starts without Effort', await effortButton(page.locator('.set-form').first()).innerText() === 'RIR');
  await setStep('1.25');
  await page.reload();
  await page.locator('#open-history').click();
  await page.locator(`[data-history-id="${historyWorkoutId}"]`).click();
  await historySet.locator('[data-edit-set]').click();
  check('Edit selects the recorded Weight in History', await historySet.locator('[name=weight]').evaluate(input =>
    input.selectionStart === 0 && input.selectionEnd === input.value.length));
  await historySet.locator('[data-weight-delta="-1.25"]').tap();
  await historySet.locator('[data-rep-delta="-1"]').tap();
  check('History can adjust reps before saving', await historySet.locator('[name=result]').inputValue() === '7');
  check('History uses the saved increment after reload', await historySet.locator('[name=weight]').inputValue() === '44.25');
  await historySet.locator('[data-cancel-edit]').click();
  await page.locator('#close-history').click();
  check('Cancelling a Weight adjustment leaves History intact',
    (await read(`/api/history/${historyWorkoutId}`)).workout_exercises[0].sets[0].weight === 45.5);
  await set.locator('[data-rep-delta="1"]').tap();
  check('Blank reps adjust from Last workout and leave weight and Done untouched',
    await set.locator('[name=result]').inputValue() === '9' && await set.locator('[name=weight]').inputValue() === ''
    && !await set.locator('[name=completed]').isChecked());
  await set.locator('[name=result]').fill('');
  await set.locator('[data-weight-delta="1.25"]').tap();
  check('An empty Set adjusts Last workout Weight only', await set.locator('[name=weight]').inputValue() === '46.75'
    && await set.locator('[name=result]').inputValue() === '' && !await set.locator('[name=completed]').isChecked());
  await set.locator('[name=weight]').fill('');
  await setStep('0');
  await page.locator('.set-form').first().locator('.previous-set').click();
  check('Fill from Last workout copies only weight and result', await eventually(async () => (await read('/api/bootstrap')).workout_exercises[0].sets[0].result === 8)
    && await setEffortOf(0) === null);
  const savedStatus = page.locator('.set-form').first().locator('.set-status');
  check('A saved set says so briefly', await eventually(async () => await savedStatus.innerText() === 'Saved to server'));
  check('The saved message then goes away', await eventually(async () => await savedStatus.innerText() === ''));
  await page.evaluate(() => scrollTo(0, 0));
  await screenshot('effort-last-workout');
  const repeatedSet = page.locator('.set-form').first();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const plain = (await repeatedSet.boundingBox()).height;
    if (width === 390) await screenshot('effort-row-none', repeatedSet);
    await openEffort(repeatedSet);
    await pickEffort('2 reps left');
    const recorded = (await repeatedSet.boundingBox()).height;
    await screenshot(width === 390 ? 'effort-row-rir2' : 'effort-row-320', repeatedSet);
    await openEffort(repeatedSet);
    await pickEffort('Failure');
    const failure = (await repeatedSet.boundingBox()).height;
    if (width === 390) await screenshot('effort-row-failure', repeatedSet);
    check(`A Set row with Last workout is exactly as tall with an Effort at ${width}px`, plain === recorded && plain === failure);
    await openEffort(repeatedSet);
    await pickEffort('Failure');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    check(`The Last workout line never covers the RIR pill at ${width}px`, await repeatedSet.evaluate(form => {
      const line = form.querySelector('.fill-previous').getBoundingClientRect();
      const pill = form.querySelector('[data-set-effort]').getBoundingClientRect();
      const x = pill.left + pill.width / 2;
      const hits = [pill.top + 1, pill.top + pill.height / 2, pill.bottom - 1, pill.top - 8]
        .map(y => document.elementFromPoint(x, y)?.closest('[data-set-effort]') !== null);
      return line.bottom <= pill.top && hits.every(Boolean)
        && document.elementFromPoint(line.left + 10, line.top + line.height / 2).closest('.fill-previous') !== null;
    }));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  // Last workout on an Add set copy: the untouched copy is filled completely; typed values stay.
  const cardOf = name => page.locator('.workout-exercise-card', { has: page.locator('.exercise-summary h3', { hasText: name }) });
  const confirmSheet = page.locator('.confirm-sheet');
  const answer = async label => {
    await readQuestion();
    await confirmSheet.getByRole('button', { name: label, exact: true }).click();
    await confirmSheet.waitFor({ state: 'detached' });
  };
  const sheetSettled = () => page.locator('#picker .sheet').evaluate(sheet => Promise.all(sheet.getAnimations().map(animation => animation.finished)));
  const bench = cardOf('Bench Press');
  const benchSets = async () => (await read('/api/bootstrap')).workout_exercises.find(entry => entry.exercise_name === 'Bench Press').sets;
  while (await bench.locator('.set-form').count() > 1) {
    await bench.locator('.set-form').last().locator('.remove-set').click();
    await answer('Remove');
  }
  await page.evaluate(() => {
    document.addEventListener('focusin', function onFocus(event) {
      if (!event.target.matches('.set-form [name=weight]')) return;
      window.newSetField = event.target;
      document.removeEventListener('focusin', onFocus);
    });
  });
  await bench.locator('.add-set').click();
  await bench.locator('.set-form').nth(1).waitFor();
  const copied = bench.locator('.set-form').nth(1);
  await page.waitForFunction(() => document.querySelector('#sync-status')?.textContent === 'Synced');
  check('Sync leaves the added Set input mounted and focused', await copied.locator('[name=weight]').evaluate(input =>
    input === window.newSetField && input === document.activeElement));
  check('Add set copies the set above', await copied.locator('[name=weight]').inputValue() === '45.5' && await copied.locator('[name=result]').inputValue() === '8');
  await copied.locator('.fill-previous').click();
  check('Last workout fills an untouched Add set copy completely', await eventually(async () => {
    const sets = await benchSets(); return sets[1].weight === 50 && sets[1].result === 6;
  }) && await copied.locator('[name=weight]').inputValue() === '50' && await copied.locator('[name=result]').inputValue() === '6');
  await copied.locator('[name=result]').fill('7');
  await copied.locator('.fill-previous').click();
  check('Last workout keeps reps typed into a copy', await copied.locator('[name=result]').inputValue() === '7'
    && (await page.locator('#toast').innerText()).includes('fills only empty fields'));
  await copied.locator('[name=result]').blur();
  await eventually(async () => (await benchSets())[1].result === 7);
  await page.evaluate(() => scrollTo(0, 0));
  await screenshot('review-add-set-copy-filled');

  // Replace from Recent: same tracking keeps the values, asks nothing, and sends once on a double tap.
  const replaceRequests = [];
  page.on('request', request => { if (request.url().endsWith('/replace')) replaceRequests.push(request.url()); });
  const openReplace = async card => {
    await card.locator('[data-exercise-more]').click();
    await sheetSettled();
    await page.locator('#picker [data-replace-exercise]').click();
    await page.locator('#picker-title', { hasText: 'Replace exercise' }).waitFor();
  };
  await openReplace(bench);
  await screenshot('review-replace-picker');
  const chip = page.locator('#picker [data-profile-id]', { hasText: 'Dumbbell' }).first();
  await chip.evaluate(button => { button.click(); button.click(); });
  await page.locator('#picker').waitFor({ state: 'detached' });
  check('Replace from a Recent chip sends one request on a double tap, without asking', replaceRequests.length === 1
    && await confirmSheet.count() === 0);
  check('A matching replacement keeps the logged values', await eventually(async () => {
    const entry = (await read('/api/bootstrap')).workout_exercises.find(item => item.exercise_name === 'Bench Press');
    return entry.equipment === 'Dumbbell' && entry.sets[0].weight === 45.5 && entry.sets[1].result === 7;
  }));

  // Change variation: a name makes a new Variation with the same equipment and keeps the sets.
  const openVariations = async card => {
    await card.locator('[data-exercise-more]').click();
    await sheetSettled();
    await screenshot('review-exercise-menu');
    await page.locator('#picker [data-change-variation]').click();
    await page.locator('#picker-title', { hasText: 'Change variation' }).waitFor();
    await sheetSettled();
  };
  const beforeChange = (await read('/api/bootstrap')).workout_exercises.find(item => item.exercise_name === 'Bench Press');
  await openVariations(bench);
  await screenshot('review-change-variation');
  await page.locator('#variation-form input').fill('Smoke Archer');
  await page.locator('#variation-form button[type=submit]').click();
  await page.locator('#picker').waitFor({ state: 'detached' });
  await screenshot('review-change-variation-done');
  check('A new variation replaces the current one and keeps its sets and equipment', await eventually(async () => {
    const entry = (await read('/api/bootstrap')).workout_exercises.find(item => item.id === beforeChange.id);
    return entry.variation_name === 'Smoke Archer' && entry.equipment === beforeChange.equipment
      && JSON.stringify(entry.sets) === JSON.stringify(beforeChange.sets);
  }) && await confirmSheet.count() === 0);
  await openVariations(page.locator(".workout-exercise-card", { has: page.locator(`[data-exercise-more="${beforeChange.id}"]`) }));
  await page.locator('#picker [data-choose-variation="' + beforeChange.variation_id + '"]').click();
  await page.locator('#picker').waitFor({ state: 'detached' });
  check('An existing variation switches in one tap', await eventually(async () =>
    (await read('/api/bootstrap')).workout_exercises.find(item => item.id === beforeChange.id).variation_id === beforeChange.variation_id));
  replaceRequests.length = 1;

  // Replace with a Duration Variation clears logged values, so it asks first; Keep changes nothing.
  await openReplace(bench);
  await page.locator('#exercise-search').fill('Plank');
  await page.locator('#picker [data-variation-id]', { hasText: 'Front Plank' }).click();
  await page.getByRole('button', { name: 'Replace exercise', exact: true }).click();
  await confirmSheet.waitFor();
  check('Replace asks before clearing logged values', (await confirmSheet.innerText()).includes('2 sets will be cleared'));
  await screenshot('review-replace-confirm');
  await answer('Keep');
  check('Keep leaves the exercise and its sets alone', replaceRequests.length === 1 && await page.locator('#picker').isVisible()
    && (await benchSets())[0].weight === 45.5);
  await page.getByRole('button', { name: 'Replace exercise', exact: true }).click();
  await answer('Replace and clear');
  await page.locator('#picker').waitFor({ state: 'detached' });
  const plankCard = cardOf('Front Plank');
  await plankCard.waitFor();
  const plank = (await read('/api/bootstrap')).workout_exercises.find(item => item.variation_name === 'Front Plank');
  check('Confirmed replace clears the sets and keeps their slots', plank.sets.length === 2
    && plank.sets.every(set => set.weight === null && set.result === null && !set.completed));
  check('Focus returns to the replaced card\'s ⋯', await page.evaluate(() => document.activeElement?.matches('[data-exercise-more]')));

  // Replace with a new custom exercise: an exercise without logged values is replaced without asking.
  const durationCard = cardOf('Long Custom Duration');
  await openReplace(durationCard);
  await page.locator('#exercise-search').fill('Smoke Replacement Row');
  await page.locator('#create-exercise').click();
  await page.locator('#equipment-entry-toggle').click();
  await page.locator('#equipment-entry-list').getByRole('option', { name: 'Machine', exact: true }).click();
  await page.locator('#custom-exercise-form button[type=submit]').click();
  await page.getByRole('button', { name: 'Replace exercise', exact: true }).click();
  await page.locator('#picker').waitFor({ state: 'detached' });
  check('A custom exercise created while replacing replaces the exercise', await cardOf('Smoke Replacement Row').isVisible()
    && await confirmSheet.count() === 0 && replaceRequests.length === 3);

  // The collapse chevron is its own 44px target beside ⋯, and a two-line name leaves both on its first line.
  await page.locator('#open-picker').click();
  await page.locator('#exercise-search').fill('Long Custom Duration');
  await page.locator('#picker [data-variation-id]', { hasText: 'Long Custom Duration' }).click();
  await page.locator('#configuration-form button[type=submit]').click();
  await page.locator('#picker').waitFor({ state: 'detached' });
  const longCard = cardOf('Long Custom Duration');
  await longCard.waitFor();
  // The add shows at once; let its sync settle so the layout holds still for the taps below.
  await page.waitForFunction(() => document.querySelector('#sync-status')?.textContent.trim() === 'Synced');
  const header = await longCard.evaluate(card => {
    const summary = card.querySelector('.exercise-summary');
    const box = summary.getBoundingClientRect();
    const after = getComputedStyle(summary, '::after');
    const chevron = { right: box.right, left: box.right - parseFloat(after.width), top: box.top + parseFloat(getComputedStyle(summary).paddingTop), height: parseFloat(after.height) };
    const more = card.querySelector('[data-exercise-more]').getBoundingClientRect();
    const title = card.querySelector('.exercise-summary h3').getBoundingClientRect();
    const hit = document.elementFromPoint(chevron.left + 22, chevron.top + 22);
    return { chevronWidth: chevron.right - chevron.left, chevronHeight: chevron.height, gap: chevron.left - more.right,
      centers: Math.abs((chevron.top + chevron.height / 2) - (more.top + more.height / 2)),
      twoLines: title.height > 40, chevronHit: hit?.closest('.exercise-summary') === summary && !hit.closest('[data-exercise-more]') };
  });
  check('The collapse chevron is a 44px target that ⋯ does not cover', header.chevronWidth >= 44 && header.chevronHeight >= 44 && header.gap >= -0.5 && header.chevronHit);
  check('A two-line name keeps ⋯ and the chevron level on its first line', header.twoLines && header.centers <= 2);
  await longCard.scrollIntoViewIfNeeded();
  await screenshot('review-two-line-header', longCard);
  const toggled = await longCard.evaluate(card => {
    const summary = card.querySelector('.exercise-summary');
    const box = summary.getBoundingClientRect();
    return { x: box.right - 22, y: box.top + parseFloat(getComputedStyle(summary).paddingTop) + 22 };
  });
  await page.touchscreen.tap(toggled.x, toggled.y);
  check('Tapping the chevron collapses the exercise', await longCard.locator('.workout-exercise').evaluate(details => !details.open));
  await longCard.scrollIntoViewIfNeeded();
  const reopen = await longCard.evaluate(card => {
    const summary = card.querySelector('.exercise-summary');
    const box = summary.getBoundingClientRect();
    return { x: box.right - 22, y: box.top + parseFloat(getComputedStyle(summary).paddingTop) + 22 };
  });
  await page.touchscreen.tap(reopen.x, reopen.y);
  check('Tapping the chevron again expands it', await longCard.locator('.workout-exercise').evaluate(details => details.open));

  // Add exercise on a slow connection: rapid repeated taps on a Recent choice add it exactly once.
  const addedCount = async () => (await read('/api/bootstrap')).workout_exercises.length;
  const countBeforeTaps = await addedCount();
  let addRequests = 0;
  const slowAdd = async route => {
    if (route.request().method() !== 'POST') return route.continue();
    addRequests++;
    await new Promise(resolve => setTimeout(resolve, 1500));
    return route.continue();
  };
  await page.route('**/api/workouts/*/exercises', slowAdd);
  await page.locator('#open-picker').click();
  const recentChoice = page.locator('#picker .recent-card').first();
  await recentChoice.waitFor();
  const choiceBox = await recentChoice.boundingBox();
  const cardsBefore = await page.locator('.workout-exercise-card').count();
  const setsBefore = await page.locator('.set-form').count();
  for (let tap = 0; tap < 7; tap++) await page.touchscreen.tap(choiceBox.x + choiceBox.width / 2, choiceBox.y + choiceBox.height / 2);
  await page.locator('#picker').waitFor({ state: 'detached' });
  check('On a slow connection the added exercise shows at once, saved on the phone', await page.locator('.workout-exercise-card').count() === cardsBefore + 1
    && (await page.locator('#sync-status').innerText()).startsWith('Saved on phone, syncing'));
  check('The rest of a rapid tap burst does not land on the workout underneath', await confirmSheet.count() === 0
    && await page.locator('.set-form').count() === setsBefore + 1);
  await page.evaluate(() => scrollTo(0, 0));
  await screenshot('sync-saved-on-phone-syncing');
  await page.waitForFunction(() => document.querySelector('#sync-status')?.textContent.trim() === 'Synced', null, { timeout: 10000 });
  await screenshot('sync-synced');
  await page.unroute('**/api/workouts/*/exercises', slowAdd);
  check('Seven rapid taps on a slow connection add the exercise once', addRequests === 1
    && await eventually(async () => await addedCount() === countBeforeTaps + 1)
    && await page.locator('.workout-exercise-card').count() === cardsBefore + 1);

  // Swipe-to-remove with touch input: a confirmed removal keeps focus inside the Reorder sheet.
  const exerciseCount = async () => (await read('/api/bootstrap')).workout_exercises.length;
  const before = await exerciseCount();
  await plankCard.locator('[data-exercise-more]').click();
  await sheetSettled();
  await page.locator('#picker [data-reorder-exercises]').click();
  await page.locator('#exercise-reorder').waitFor();
  await page.locator('#exercise-reorder').evaluate(dialog => Promise.all(dialog.getAnimations().map(animation => animation.finished)));
  const cdp = await context.newCDPSession(page);
  const swipeLeft = async row => {
    const box = await row.locator('.reorder-name').boundingBox();
    const y = box.y + box.height / 2;
    const x = box.x + box.width - 10;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let step = 1; step <= 8; step++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - step * 13, y: y + step * 0.5 }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const firstRow = page.locator('#reorder-list .reorder-row').first();
  const firstName = await firstRow.locator('.reorder-name strong').innerText();
  await swipeLeft(firstRow);
  await confirmSheet.waitFor();
  check('A touch swipe asks before removing, without claiming it is removing yet', !(await page.locator('#reorder-status').innerText()).includes('Removing'));
  await screenshot('review-swipe-confirm');
  await answer('Remove');
  await page.locator('#reorder-status', { hasText: `${firstName} removed.` }).waitFor();
  check('A confirmed touch swipe removes the exercise', await exerciseCount() === before - 1);
  check('Focus stays in the Reorder sheet after a removal', await page.evaluate(() => !!document.activeElement?.closest('#exercise-reorder')
    && document.activeElement.closest('.reorder-row') !== null));
  // Screen readers and keyboards reach Remove as a button; focusing it slides the row open.
  const removeButton = page.locator('#reorder-list .reorder-row').first().locator('[data-reorder-remove]');
  await removeButton.focus();
  check('A focused Remove button is shown', await page.locator('#reorder-list .reorder-row').first().locator('.reorder-swipe')
    .evaluate(surface => getComputedStyle(surface).transform !== 'none'));
  await page.keyboard.press('Enter');
  await confirmSheet.waitFor();
  await answer('Keep');
  check('Declining from the Remove button keeps the exercise and focus in the sheet', await exerciseCount() === before - 1
    && await page.evaluate(() => !!document.activeElement?.closest('#exercise-reorder')));
  await page.locator('#close-reorder').click();
  await page.locator('#exercise-reorder').waitFor({ state: 'detached' });
  check('Closing the sheet after removing its exercise returns focus to the workout', await page.evaluate(() =>
    !!document.activeElement?.closest('.exercise-summary, #open-picker')));
  // New bests: a completed set that beats earlier Bench Press sets is marked, unmarked when
  // uncompleted, listed on the finish summary and in history detail.
  const ongoing = (await read('/api/bootstrap')).active_workout;
  if (ongoing) await post(`/api/workouts/${ongoing.id}/complete`);
  const recordWorkout = await post('/api/workouts', { gym_id: 1 });
  await post(`/api/workouts/${recordWorkout.id}/exercises`, { variation_id: benchEntry.variation_id, equipment: benchEntry.equipment,
    manufacturer: benchEntry.manufacturer ?? '', label: benchEntry.label ?? '' });
  await page.reload();
  const recordSet = page.locator('.set-form').first();
  const recordBadge = recordSet.locator('[data-set-record]');
  check('Bootstrap sends earlier bests for the active exercise', Object.keys((await read('/api/bootstrap')).workout_exercises[0].record_bests).length > 0);
  await recordSet.locator('[name=weight]').fill('200');
  await recordSet.locator('[name=result]').fill('5');
  check('An uncompleted heavy set is no record', await recordBadge.isHidden());
  await recordSet.locator('[name=completed]').check();
  if (await recordSet.isHidden()) await page.locator(".exercise-summary").first().click();
  await recordBadge.waitFor();
  check('A completed set that beats earlier bests is marked', (await recordBadge.innerText()).startsWith('New best · Weight'));
  check('The record badge fits the phone width', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await screenshot('record-set', recordSet);
  await recordSet.locator('[name=completed]').uncheck();
  check('Uncompleting the set removes its record mark', await eventually(async () => await recordBadge.isHidden()));
  await recordSet.locator('[name=completed]').check();
  if (await recordSet.isHidden()) await page.locator(".exercise-summary").first().click();
  await recordBadge.waitFor();
  await recordSet.locator('[name=weight]').fill('1');
  check('Editing the set below the earlier best removes its record mark', await recordBadge.isHidden());
  await recordSet.locator('[name=weight]').fill('200');
  await page.locator('[data-finish-workout]').first().click();
  await readQuestion();
  await confirmSheet.getByRole('button', { name: 'Finish', exact: true }).click();
  await page.locator('.finish-summary').waitFor();
  const summaryRecords = await page.locator('.finish-summary .record-list').innerText();
  check('The finish summary lists the new bests', /new best/.test(summaryRecords) && summaryRecords.includes('Weight 200 kg'));
  await screenshot('finish-summary-records');
  await page.locator('#summary-history').click();
  await page.locator('#history-detail .record-list').waitFor();
  check('History detail lists the new bests and marks the set', (await page.locator('#history-detail .record-list').innerText()).includes('Weight 200 kg')
    && await page.locator('#history-detail .history-set-record').count() === 1);
  const recordHistory = await read(`/api/history/${recordWorkout.id}`);
  check('The server computes the same records', recordHistory.workout.record_count === recordHistory.workout_exercises[0].records.length
    && recordHistory.workout_exercises[0].records.some(record => record.type === 'weight' && record.value === 200));

  // Offline-first logging: log offline, reload offline mid-queue, then sync over a slow network
  // that loses one answer, and finish offline. Nothing is lost or added twice.
  const offlineWorkout = await post('/api/workouts', { gym_id: 1 });
  await post(`/api/workouts/${offlineWorkout.id}/exercises`, { variation_id: benchEntry.variation_id, equipment: benchEntry.equipment,
    manufacturer: benchEntry.manufacturer ?? '', label: benchEntry.label ?? '' });
  await page.reload();
  await page.locator('.set-form').first().waitFor();
  // Opening Add exercise once online keeps its list on the phone for offline adds.
  await page.locator('#open-picker').click();
  await page.locator('#picker .recent-card').first().waitFor();
  await page.locator('#close-picker').click();
  await page.locator('#picker').waitFor({ state: 'detached' });
  const serverWorkout = async () => (await read('/api/bootstrap')).workout_exercises;
  await context.setOffline(true);
  await page.locator('[data-add-set]').first().click();
  const offlineSet = page.locator('.workout-exercise-card').first().locator('.set-form').nth(1);
  await offlineSet.locator('[name=weight]').fill('50');
  await offlineSet.locator('[name=result]').fill('5');
  await offlineSet.locator('[name=completed]').check();
  await page.locator('#open-picker').click();
  const offlineChoice = page.locator('#picker .recent-card').first();
  await offlineChoice.waitFor();
  const offlineName = (await offlineChoice.locator('strong').innerText()).trim();
  await offlineChoice.click();
  await page.locator('#picker').waitFor({ state: 'detached' });
  const offlineCard = page.locator('.workout-exercise-card').nth(1);
  await offlineCard.locator('[name=weight]').first().fill('20');
  await offlineCard.locator('[name=result]').first().fill('10');
  await offlineCard.locator('[name=completed]').first().check();
  await page.locator('#sync-status[data-sync="offline"]').waitFor();
  check('Offline logging says it is saved on the phone', (await page.locator('#sync-status').innerText()).startsWith('Offline. Saved on phone; syncs when you are back online.'));
  check('Nothing reached the server while offline', (await serverWorkout()).length === 1 && (await serverWorkout())[0].sets.length === 1);
  await page.evaluate(() => scrollTo(0, 0));
  await screenshot('sync-offline-saved-on-phone');
  const queued = await page.evaluate(() => JSON.parse(localStorage.getItem('gymdex:outbox:v1')).ops.map(op => op.kind));
  check('The outbox holds the offline changes in order', queued[0] === 'addSet' && queued.includes('addExercise'));
  await page.reload();
  await page.locator('.set-form').first().waitFor();
  check('An offline reload mid-queue shows every logged set', await page.locator('.workout-exercise-card').count() === 2
    && await page.locator('.workout-exercise-card').first().locator('.set-form').nth(1).locator('[name=weight]').inputValue() === '50'
    && await page.locator('.workout-exercise-card').nth(1).locator('[name=result]').first().inputValue() === '10'
    && await page.locator('.workout-exercise-card').nth(1).locator('[name=completed]').first().isChecked());
  check('After an offline reload the Add exercise list still opens from the phone', await (async () => {
    await page.locator('#open-picker').click();
    const ok = await page.locator('#picker .recent-card').first().isVisible().catch(() => false) || await page.locator('#picker .recent-card').first().waitFor().then(() => true, () => false);
    await page.locator('#close-picker').click();
    await page.locator('#picker').waitFor({ state: 'detached' });
    return ok;
  })());
  // Back online over a slow network whose first Add set answer is lost after the server saved it.
  let lostAnswer = false;
  const slowNetwork = async route => {
    await new Promise(resolve => setTimeout(resolve, 600));
    if (!lostAnswer && route.request().method() === 'POST' && /\/api\/workout-exercises\/\d+\/sets$/.test(route.request().url())) {
      lostAnswer = true;
      await route.fetch();
      return route.abort('failed');
    }
    return route.continue();
  };
  await page.route('**/api/**', slowNetwork);
  await context.setOffline(false);
  // No "online" event follows an offline reload here, so this also covers the outbox looking again on its own.
  await page.locator('#sync-status[data-sync="pending"]').waitFor({ timeout: 20000 });
  check('Back online it says it is syncing', (await page.locator('#sync-status').innerText()).startsWith('Saved on phone, syncing'));
  await page.waitForFunction(() => document.querySelector('#sync-status')?.textContent.trim() === 'Synced', null, { timeout: 30000 });
  const synced = await serverWorkout();
  check('A lost answer is retried without adding the set twice', lostAnswer && synced[0].sets.length === 2);
  check('Offline sets reach the server with their values', synced[0].sets[1].weight === 50 && synced[0].sets[1].result === 5 && synced[0].sets[1].completed === 1);
  check('The exercise added offline reaches the server once, with its set', synced.length === 2
    && (offlineName.includes(synced[1].exercise_name) || offlineName.includes(synced[1].variation_name))
    && synced[1].sets[0].weight === 20 && synced[1].sets[0].result === 10 && synced[1].sets[0].completed === 1);
  check('The phone now shows the server ids', await page.locator(`[data-exercise-more="${synced[1].id}"]`).count() === 1
    && await page.locator('.set-form[data-set-id^="-"]').count() === 0);
  // Reload while an Add set is still on its way over the slow network: it is sent once.
  await page.locator('[data-add-set]').first().click();
  await page.waitForTimeout(150);
  await page.reload();
  await page.locator('.set-form').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#sync-status')?.textContent.trim() === 'Synced', null, { timeout: 30000 });
  check('A reload with a change in flight sends it once', (await serverWorkout())[0].sets.length === 3
    && await page.locator('.workout-exercise-card').first().locator('.set-form').count() === 3);
  await page.unroute('**/api/**', slowNetwork);
  // Reordering offline: the drop is queued as one move on the phone, survives an offline reload,
  // and syncs once.
  const orderOnPage = () => page.locator('[data-reorder-name]').evaluateAll(names => names.map(name => Number(name.dataset.reorderName)));
  const offlineOrderBefore = await orderOnPage();
  const offlineMoves = [];
  const countOfflineMoves = request => { if (request.method() === 'PUT' && /\/api\/workout-exercises\/\d+$/.test(request.url())) offlineMoves.push(request.url()); };
  page.on('requestfinished', countOfflineMoves);
  await context.setOffline(true);
  const lastHeading = page.locator('.exercise-summary h3').last();
  await lastHeading.scrollIntoViewIfNeeded();
  const lastBox = await lastHeading.boundingBox();
  const offlineFinger = await context.newCDPSession(page);
  const ox = lastBox.x + 30, oy = lastBox.y + lastBox.height / 2;
  await offlineFinger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: ox, y: oy, id: 2 }] });
  await page.locator('#reorder-list .reorder-row.is-lifted').waitFor({ timeout: 3000 });
  for (let step = 1; step <= 10; step++) await offlineFinger.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: ox, y: oy - 30 * step, id: 2 }] });
  await offlineFinger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await offlineFinger.detach();
  await page.locator('#reorder-status').filter({ hasText: 'moved to position 1' }).waitFor();
  await page.locator('#close-reorder').click();
  const offlineQueue = await page.evaluate(() => JSON.parse(localStorage.getItem('gymdex:outbox:v1')).ops.map(op => op.kind));
  check('An offline drag queues exactly one move', offlineQueue.filter(kind => kind === 'moveExercise').length === 1);
  const offlineOrder = await orderOnPage();
  check('The moved exercise is first on the phone', offlineOrder[0] === offlineOrderBefore.at(-1));
  await page.reload();
  await page.locator('.set-form').first().waitFor();
  check('An offline reload keeps the new order', JSON.stringify(await orderOnPage()) === JSON.stringify(offlineOrder));
  await context.setOffline(false);
  await page.waitForFunction(() => document.querySelector('#sync-status')?.textContent.trim() === 'Synced', null, { timeout: 30000 });
  check('The offline reorder reaches the server once', offlineMoves.length === 1
    && JSON.stringify((await read('/api/bootstrap')).workout_exercises.map(entry => entry.id)) === JSON.stringify(offlineOrder));
  page.off('requestfinished', countOfflineMoves);
  // Finishing offline queues the finish behind everything else.
  await context.setOffline(true);
  await page.locator('[data-finish-workout]').first().click();
  await readQuestion();
  await confirmSheet.getByRole('button', { name: 'Finish', exact: true }).click();
  await page.locator('#toast', { hasText: 'Workout finished on this phone' }).waitFor();
  check('An offline finish is kept on the phone', (await read('/api/bootstrap')).active_workout?.id === offlineWorkout.id
    && await page.evaluate(() => JSON.parse(localStorage.getItem('gymdex:outbox:v1')).ops.some(op => op.kind === 'finish')));
  await context.setOffline(false);
  check('The offline finish syncs once back online', await eventually(async () => (await read('/api/bootstrap')).active_workout === null)
    && (await read(`/api/history/${offlineWorkout.id}`)).workout.completed_at);
  // Pair two new configurations with unequal set counts. Work from Pop on a small phone.
  const pairedWorkout = await post('/api/workouts', { gym_id: 1 });
  for (const [entry, label] of [[benchEntry, 'Station A'], [plank, 'Station B']]) {
    const added = await post(`/api/workouts/${pairedWorkout.id}/exercises`, {
      variation_id: entry.variation_id, equipment: entry.equipment, label,
    });
    if (entry === benchEntry) await post(`/api/workout-exercises/${added.id}/sets`);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload();
  await page.click('#open-settings');
  await page.selectOption('#settings-theme', 'pop');
  await page.click('#close-settings');
  await page.locator('#rest-enabled').check();
  const pairCards = page.locator('.workout-exercise');
  const pressCard = pairCards.first(), partnerCard = pairCards.last();
  const pairMenu = async () => {
    await page.locator('[data-exercise-more]').first().click();
    await page.locator('#picker [data-superset]').click();
  };
  await pairMenu();
  await page.locator('.choice-option', { hasText: 'Station B' }).click();
  await page.locator('.superset-link').first().waitFor();
  await context.setOffline(true);
  await page.reload();
  await page.locator('.superset-link').first().waitFor();
  check('Superset survives offline reload and only reps have ±1', await page.locator('.superset-link').count() === 2
    && await partnerCard.locator('[data-rep-delta]').count() === 0);
  await partnerCard.locator('summary').click();
  const pressSlots = pressCard.locator('.set-form');
  const firstPress = pressSlots.first(), lastPress = pressSlots.last();
  const repPlus = firstPress.locator('[data-rep-delta="1"]'), repMinus = firstPress.locator('[data-rep-delta="-1"]');
  await repPlus.tap();
  await repMinus.tap();
  check('Rep buttons start at one and never set zero', await firstPress.locator('[name=result]').inputValue() === '1');
  await firstPress.locator('[name=result]').fill('8');
  await repPlus.tap();
  check('Rep buttons keep focus and only change reps', await firstPress.locator('[name=result]').evaluate(field =>
    field.value === '9' && field === document.activeElement && !field.form.elements.completed.checked && field.form.elements.weight.value === ''));
  await repMinus.tap();
  await firstPress.locator('[name=completed]').check();
  check('Done opens the other exercise without starting rest mid-round',
    await firstPress.isHidden() && await lastPress.isVisible() && await partnerCard.locator('[name=result]').isVisible()
    && await page.locator('#rest-status').innerText() === 'Ready after a completed set'
    && await partnerCard.evaluate(card => card.querySelector('summary') === document.activeElement));
  const recentEffort = page.locator('[data-last-effort]');
  await screenshot('superset-after-done');
  await recentEffort.tap();
  await pickEffort('2 reps left');
  check('RIR after a switch edits only the completed set', await effortButton(firstPress).textContent() === 'RIR 2'
    && await effortButton(lastPress).textContent() === 'RIR' && await recentEffort.isHidden());
  await partnerCard.locator('[name=result]').fill('30');
  await partnerCard.locator('[name=completed]').check();
  check('Completing the round collapses the finished partner, returns to the press and starts rest',
    await partnerCard.evaluate(card => !card.open) && await pressCard.evaluate(card => card.querySelector('summary') === document.activeElement)
    && await page.locator('#rest-status').innerText() === 'Resting');
  await page.locator('[data-dismiss-effort]').tap();
  await lastPress.locator('[name=result]').fill('7');
  await lastPress.locator('[name=completed]').check();
  check('Last set collapses the exercise and keeps RIR accessible',
    await pressCard.evaluate(card => !card.open) && (await recentEffort.innerText()).includes('set 2')
    && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await screenshot('last-effort-collapsed');
  await recentEffort.tap();
  await pickEffort('1 rep left');
  await pressCard.locator('summary').click();
  check('Reopening keeps the final RIR and both set values', await effortButton(lastPress).innerText() === 'RIR 1'
    && await firstPress.locator('[name=result]').inputValue() === '8' && await lastPress.locator('[name=result]').inputValue() === '7');
  await screenshot('superset-reopened');
  await pairMenu();
  check('Unpairing leaves both exercises intact', await page.locator('.superset-link').count() === 0 && await pairCards.count() === 2);
  await context.setOffline(false);
  await page.waitForFunction(() => document.querySelector('#sync-status')?.textContent.trim() === 'Synced', null, { timeout: 30000 });
  const loggedPair = await serverWorkout();
  check('Both offline RIR entries sync on their original sets', loggedPair[0].sets[0].effort === '2'
    && loggedPair[0].sets[1].effort === '1' && loggedPair[1].sets[0].effort === null);
  // Pair in a workout, finish offline and turn that exact pairing into a reusable routine.
  await pairMenu();
  await page.locator('.choice-option', { hasText: 'Station B' }).click();
  await page.locator('.superset-link').first().waitFor();
  await context.setOffline(true);
  await page.locator('[data-finish-workout]').first().click();
  await readQuestion();
  await page.locator('.confirm-sheet').getByRole('button', { name: 'Finish', exact: true }).click();
  await page.locator('.finish-summary').waitFor();
  await context.setOffline(false);
  await page.locator('#sync-status[data-sync="synced"]').waitFor({ timeout: 30000 });
  await page.locator('#summary-routine').click();
  await page.getByRole('textbox', { name: 'Routine name' }).fill('Superset plan');
  await page.getByRole('button', { name: 'Save routine', exact: true }).click();
  const startPlan = page.getByRole('button', { name: /^Start Superset plan/ });
  await startPlan.waitFor();
  const planId = await startPlan.getAttribute('data-start-routine');
  await page.locator('#open-routines').click();
  await page.locator(`[data-open-routine="${planId}"]`).click();
  const planPairs = page.locator('[data-routine-pair]');
  await planPairs.first().waitFor();
  check('Save as routine carries the offline pairing', await planPairs.filter({ hasText: 'Unpair' }).count() === 2);
  await screenshot('routine-paired');
  await planPairs.last().click();
  await planPairs.first().filter({ hasText: 'Superset with' }).waitFor();
  await planPairs.first().click();
  await page.locator('.choice-option', { hasText: 'Station B' }).click();
  await planPairs.last().filter({ hasText: 'Unpair' }).waitFor();
  await page.locator('[data-set-count]').last().selectOption('4');
  check('Set count edits keep the pair', await eventually(async () => {
    const saved = (await read('/api/routines?gym_id=1')).routines.find(item => item.id === Number(planId));
    return saved.exercises[1].set_count === 4 && saved.exercises[0].superset && saved.exercises[0].superset === saved.exercises[1].superset;
  }));
  await page.locator('#close-routines').click();
  await page.reload();
  await startPlan.click();
  await page.locator('.superset-link').first().waitFor();
  check('Starting the saved routine restores the pair with fresh sets', await page.locator('.superset-link').count() === 2
    && await partnerCard.locator('.set-form').count() === 4 && await page.locator('[name=completed]:checked').count() === 0);
  await pairMenu();
  await page.reload();
  await page.locator('.workout-exercise').first().waitFor();
  check('Unpairing during a workout overrides the starting plan after reload', await page.locator('.superset-link').count() === 0);
  check('No unexpected JavaScript exceptions', errors.length === 0);
  await writeFile(join(artifacts, 'results.json'), JSON.stringify({ checks, errors, port }, null, 2));
  console.log(`${checks.length} browser checks passed. Artifacts: ${artifacts}`);
} catch (error) {
  if (page) await page.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true }).catch(() => {});
  console.error(`Browser test failed. Artifacts: ${artifacts}`);
  throw error;
} finally {
  await browser?.close();
  if (server.exitCode === null) { server.kill('SIGTERM'); await once(server, 'exit'); }
  await writeFile(join(artifacts, 'server.log'), log);
}
