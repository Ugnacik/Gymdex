import { bindReorderNameHold, openExerciseReorder } from "./exercise-reorder.mjs";

export const ROUTINE_MAX_SETS = 20;

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// The start screen's Routines section for the selected Gym; plain Start stays the bottom action.
export function renderRoutineStarts(routines, gym, escapeHtml) {
  const mine = (routines ?? []).filter((routine) => routine.gym_id === gym.id);
  return `<section class="routine-starts" aria-labelledby="routines-title">
    <div class="section-title"><h2 id="routines-title">Routines</h2><button type="button" class="text-button manage-open" id="open-routines" aria-label="Edit routines at ${escapeHtml(gym.name)}">Edit</button></div>
    ${mine.length ? `<div class="recent-list">${mine.map((routine) => `<button type="button" class="recent-card" data-start-routine="${routine.id}" data-routine-name="${escapeHtml(routine.name)}" aria-label="Start ${escapeHtml(routine.name)}, ${plural(routine.exercise_count, "exercise")}"><strong>${escapeHtml(routine.name)}</strong><span>${plural(routine.exercise_count, "exercise")}</span></button>`).join("")}</div>`
      : `<p class="routine-empty">No routines at ${escapeHtml(gym.name)} yet. Save a finished workout as a routine in History, or create one with Edit.</p>`}
  </section>`;
}

// Opens the Routines screen for one Gym. context supplies the app's api, ask, askText,
// showToast and text helpers; onClose runs after the screen closes when something changed.
export function openRoutines(context, gym) {
  const { document, api, ask, askText, choose, showToast, escapeHtml, exerciseDisplayName, configurationLabel, onClose, openCatalog } = context;
  if (document.querySelector("#routines")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "routines";
  dialog.className = "history-dialog routines-dialog";
  dialog.setAttribute("aria-labelledby", "routines-title-sheet");
  dialog.innerHTML = `<div class="sheet-header"><h2 id="routines-title-sheet">Routines at ${escapeHtml(gym.name)}</h2><button class="text-button" id="close-routines" autofocus>Close</button></div>
    <p id="routines-message" role="status">Loading…</p>
    <div id="routines-content" tabindex="-1"></div>`;
  document.body.append(dialog);
  const find = (selector) => dialog.querySelector(selector);
  const message = find("#routines-message");
  const content = find("#routines-content");
  let data = null;
  let openId = null;
  let view = "list";
  let busy = false;
  let changed = false;
  // Holding a routine in the list, or an exercise name in a routine, lifts it in the order sheet.
  const stopNameHold = bindReorderNameHold(content, document, (name, pointer) => (view === "list" ? reorderRoutines : reorderExercises)(Number(name.dataset.reorderName), pointer));
  dialog.addEventListener("close", () => {
    stopNameHold();
    dialog.remove();
    if (changed) onClose();
    document.querySelector("#open-routines")?.focus();
  });
  find("#close-routines").addEventListener("click", () => dialog.close());

  const current = () => data?.routines.find((routine) => routine.id === openId);
  const render = () => {
    const routine = current();
    if (view === "list" || !routine) { view = "list"; content.innerHTML = renderList(); }
    else content.innerHTML = renderDetail(routine);
  };

  function renderList() {
    const count = data.routines.length;
    return `<button type="button" class="secondary routine-new" data-new-routine>New routine</button>
      ${count ? `<div class="recent-list">${data.routines.map((routine) => `<button type="button" class="recent-card" data-open-routine="${routine.id}"${count > 1 ? ` data-reorder-name="${routine.id}"` : ""}><strong>${escapeHtml(routine.name)}</strong><span>${plural(routine.exercises.length, "exercise")}</span></button>`).join("")}</div>`
        : `<p>No routines yet. A routine is a saved list of exercises and set counts to start a workout from.</p>`}
      ${count > 1 ? `<p class="muted routine-order-hint">The start screen lists them in this order. Hold a routine to drag it to a new place.</p>
      <button type="button" class="secondary routine-reorder" data-reorder-routines>Reorder routines</button>` : ""}`;
  }

  function renderDetail(routine) {
    const name = escapeHtml(routine.name);
    const count = routine.exercises.length;
    return `<button type="button" class="text-button" data-routine-back>Back to routines</button>
      <div class="routine-heading"><h3>${name}</h3><div class="manage-actions">
        <button type="button" class="text-button" data-rename-routine aria-label="Rename ${name}">Rename</button>
        <button type="button" class="text-button manage-remove" data-delete-routine aria-label="Delete ${name}">Delete</button>
      </div></div>
      <p>Starting it adds each exercise with this many empty sets. Last workout values show as usual.${count > 1 ? " Hold an exercise name to drag it to a new place." : ""}</p>
      ${count > 1 ? `<button type="button" class="secondary" data-reorder-routine>Reorder exercises</button>` : ""}
      ${count ? `<ol class="routine-exercises">${routine.exercises.map((item, index) => {
        const label = escapeHtml(exerciseDisplayName(item));
        const partner = partnerOf(routine.exercises, item);
        const canPair = !item.archived && routine.exercises.some(other => other !== item && !other.archived && !other.superset);
        return `<li class="exercise-entry routine-exercise">
          <div class="history-exercise-heading"><h3 data-reorder-name="${index}">${label}</h3><button type="button" class="remove-exercise" data-remove-routine-exercise="${index}" aria-label="Remove ${label}"><span aria-hidden="true">×</span></button></div>
          <p class="meta">${escapeHtml(configurationLabel(item))}</p>
          ${item.archived ? `<p class="history-notice">Archived: skipped when this routine starts. Restore it in Manage.</p>` : ""}
          ${partner ? `<p class="meta">Superset · ${partner.position}. ${escapeHtml(exerciseDisplayName(partner))}</p>` : ""}
          <div class="routine-controls">
          <label class="field routine-sets">Sets<select data-set-count="${index}" aria-label="Sets of ${label}">${Array.from({ length: ROUTINE_MAX_SETS }, (_, step) => step + 1)
            .map((sets) => `<option value="${sets}"${sets === item.set_count ? " selected" : ""}>${sets}</option>`).join("")}</select></label>
          ${partner || canPair ? `<button type="button" class="text-button" data-routine-pair="${index}" aria-label="${partner ? "Unpair" : "Superset"} ${label}">${partner ? "Unpair" : "Superset with…"}</button>` : ""}
          </div>
        </li>`;
      }).join("")}</ol>` : `<p>No exercises yet.</p>`}
      <button type="button" class="primary accent routine-add" data-add-routine-exercise>Add exercise</button>`;
  }

  // Hold a name (or tap Reorder exercises) for the compact list: drag, or Move up / Move down
  // for keyboards and screen readers. index and pointer lift that exercise under a held finger.
  function reorderExercises(index = null, pointer = null) {
    const routine = current();
    if (busy || !routine || routine.exercises.length < 2) return;
    // Saves replace row ids, and a Configuration may occur more than once.
    // Stable tokens identify each occurrence for the lifetime of this order list.
    const occurrences = routine.exercises.map((_, index) => index);
    openExerciseReorder(document, {
      items: routine.exercises.map((item, position) => ({ id: occurrences[position], name: exerciseDisplayName(item), detail: `${configurationLabel(item)} · ${plural(item.set_count, "set")}` })),
      escapeHtml,
      lift: pointer && index !== null && occurrences[index] !== undefined ? { id: occurrences[index], ...pointer } : null,
      onMove: async (id, to) => {
        const exercises = [...current().exercises];
        const from = occurrences.indexOf(id);
        exercises.splice(to, 0, ...exercises.splice(from, 1));
        const saved = await saveExercises(exercises);
        if (saved) occurrences.splice(to, 0, ...occurrences.splice(from, 1));
        return saved;
      },
      onRemove: async (id, removing) => {
        const from = occurrences.indexOf(id);
        if (from < 0) return false;
        const item = current().exercises[from];
        const name = exerciseDisplayName(item);
        if (!await ask(`Remove ${name} from ${current().name}?`, { confirmLabel: "Remove", danger: true })) return false;
        removing?.();
        const exercises = current().exercises.filter((_, index) => index !== from);
        const saved = await saveExercises(exercises, `${name} removed.`);
        if (saved) occurrences.splice(from, 1);
        return saved;
      },
      onClose: () => find('[data-reorder-routine]')?.focus(),
    });
  }

  // Hold a routine (or tap Reorder routines) to arrange the Gym's Routines; the start screen
  // shows them in the same order. Each drop saves, so reordering needs a connection.
  function reorderRoutines(id = null, pointer = null) {
    if (busy || view !== "list" || data.routines.length < 2) return;
    openExerciseReorder(document, {
      title: "Reorder routines", noun: "routine",
      items: data.routines.map((routine) => ({ id: routine.id, name: routine.name, detail: plural(routine.exercises.length, "exercise") })),
      escapeHtml,
      lift: pointer && data.routines.some((routine) => routine.id === id) ? { id, ...pointer } : null,
      onMove: async (moving, to) => {
        await api(`/api/routines/${moving}`, { method: "PUT", body: JSON.stringify({ position: to + 1 }) });
        const routines = [...data.routines];
        routines.splice(to, 0, ...routines.splice(routines.findIndex((routine) => routine.id === moving), 1));
        data.routines = routines;
        changed = true;
        render();
      },
      onClose: () => (id !== null && pointer ? find(`[data-open-routine="${id}"]`) : find("[data-reorder-routines]"))?.focus(),
    });
  }

  // Keeps the Routine's place in the list; a new one goes last, as on the server.
  function replaceRoutine(saved) {
    const { skipped, ...routine } = saved;
    const index = data.routines.findIndex((item) => item.id === routine.id);
    data.routines = index < 0 ? [...data.routines, routine] : data.routines.map((item) => item.id === routine.id ? routine : item);
    changed = true;
    return routine;
  }

  function partnerOf(exercises, item) {
    return item.superset && exercises.find(other => other !== item && other.superset === item.superset);
  }

  async function changePair(routine, index) {
    const exercises = routine.exercises;
    const item = exercises[index];
    const partner = partnerOf(exercises, item);
    let other = partner;
    let group = null;
    if (!partner) {
      const choices = exercises.flatMap((entry, position) => entry === item || entry.superset || entry.archived ? [] : [{
        value: position, wide: true, label: `${position + 1}. ${exerciseDisplayName(entry)} · ${configurationLabel(entry)}`,
      }]);
      const picked = await choose("Superset with…", { choices, hint: "Done switches to the other exercise. Rest starts after both sets." });
      if (picked === undefined || busy || routine !== current()) return;
      other = exercises[picked];
      group = 1;
      while (exercises.some(entry => entry.superset === group)) group++;
    }
    await saveExercises(exercises.map(entry => entry === item || entry === other ? { ...entry, superset: group } : entry));
    find(`[data-routine-pair="${index}"]`)?.focus({ preventScroll: true });
  }

  // Saves the open Routine's whole ordered exercise list and shows the result.
  async function saveExercises(exercises, notice, { countOnly = false } = {}) {
    const routine = current();
    busy = true;
    try {
      replaceRoutine(await api(`/api/routines/${routine.id}`, { method: "PUT", body: JSON.stringify({
        // Removing either half (also from the reorder sheet) clears the surviving half.
        exercises: exercises.map(item => ({ profile_id: item.profile_id, set_count: item.set_count,
          superset: partnerOf(exercises, item) ? item.superset : undefined })),
      }) }));
      if (!countOnly) render();
      if (notice) showToast(notice);
      return true;
    } catch (error) { showToast(error.message); render(); return false; }
    finally { busy = false; }
  }

  content.addEventListener("click", async (event) => {
    const target = event.target;
    const hit = (selector) => target.closest?.(selector);
    if (busy) return;
    if (hit("[data-new-routine]")) {
      const created = await askText(`New routine at ${gym.name}`, { label: "Routine name", confirmLabel: "Create routine",
        submit: (name) => api("/api/routines", { method: "POST", body: JSON.stringify({ gym_id: gym.id, name }) }) });
      if (!created) return;
      openId = replaceRoutine(created).id;
      view = "detail";
      render();
      content.focus();
      showToast(`Routine ${created.name} created. Add its exercises.`);
      return;
    }
    const open = hit("[data-open-routine]");
    if (open) { openId = Number(open.dataset.openRoutine); view = "detail"; render(); content.focus(); return; }
    if (hit("[data-routine-back]")) { view = "list"; render(); content.focus(); return; }
    if (hit("[data-reorder-routines]")) return reorderRoutines();
    const routine = current();
    if (!routine) return;
    const pair = hit("[data-routine-pair]");
    if (pair) return changePair(routine, Number(pair.dataset.routinePair));
    if (hit("[data-reorder-routine]")) return reorderExercises();
    // Add exercise opens the workout's picker: its search covers this Gym's saved
    // configurations and the catalog together.
    if (hit("[data-add-routine-exercise]")) {
      busy = true;
      try {
        await openCatalog(gym, routine, (saved) => {
          replaceRoutine(saved);
          view = "detail";
          render();
          find("[data-add-routine-exercise]")?.focus();
        });
      } catch (error) { showToast(error.message); }
      finally { busy = false; }
      return;
    }
    const remove = hit("[data-remove-routine-exercise]");
    if (remove) {
      const index = Number(remove.dataset.removeRoutineExercise);
      const name = exerciseDisplayName(routine.exercises[index]);
      if (!await ask(`Remove ${name} from ${routine.name}?`, { confirmLabel: "Remove", danger: true })) return;
      await saveExercises(routine.exercises.filter((_, position) => position !== index), `${name} removed.`);
      return;
    }
    if (hit("[data-rename-routine]")) {
      const saved = await askText(`Rename ${routine.name}`, { label: "Routine name", value: routine.name, confirmLabel: "Save name",
        submit: (name) => api(`/api/routines/${routine.id}`, { method: "PUT", body: JSON.stringify({ name }) }) });
      if (!saved) return;
      replaceRoutine(saved);
      render();
      showToast(`Renamed to ${saved.name}.`);
      return;
    }
    if (hit("[data-delete-routine]")) {
      if (!await ask(`Delete the routine ${routine.name}? Workouts started from it stay in history.`, { confirmLabel: "Delete", danger: true })) return;
      busy = true;
      try {
        await api(`/api/routines/${routine.id}`, { method: "DELETE" });
        data.routines = data.routines.filter((item) => item.id !== routine.id);
        changed = true;
        view = "list";
        render();
        content.focus();
        showToast(`${routine.name} deleted.`);
      } catch (error) { showToast(error.message); }
      finally { busy = false; }
    }
  });
  let pendingCounts;
  content.addEventListener("change", async (event) => {
    const select = event.target.closest?.("[data-set-count]");
    const routine = current();
    if (!select || !routine || (busy && !pendingCounts)) return;
    const index = Number(select.dataset.setCount);
    pendingCounts = (pendingCounts ?? routine.exercises).map((item, position) => position === index ? { ...item, set_count: Number(select.value) } : item);
    // Keep the selects mounted and combine edits made during an earlier save.
    if (busy) return;
    while (pendingCounts) {
      const saving = pendingCounts;
      const saved = await saveExercises(saving, null, { countOnly: true });
      if (!saved || saving === pendingCounts) pendingCounts = null;
    }
  });

  dialog.showModal();
  return (async () => {
    try {
      data = await api(`/api/routines?gym_id=${gym.id}`);
      if (!dialog.open) return;
      message.textContent = "";
      render();
    } catch (error) {
      if (dialog.open) message.textContent = `${error.message} Routines require a connection. Close and open them again to retry.`;
    }
  })();
}
