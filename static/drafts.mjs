const SUPERSETS_KEY = "gymdex:supersets:v1";

// Separate keys keep saving one set from clearing another set's draft.
export class DraftStore {
  constructor(storage) {
    this.storage = storage;
    this.memory = new Map();
    this.failedKeys = new Set();
  }

  get error() { return this.failedKeys.size > 0; }
  get supersetsError() { return this.failedKeys.has(SUPERSETS_KEY); }

  read(key) {
    // This page's latest value wins even when storage still contains an older one.
    if (this.memory.has(key)) return this.memory.get(key);
    try {
      const raw = this.storage().getItem(key);
      const value = raw === null ? null : JSON.parse(raw);
      this.memory.set(key, value);
      this.failedKeys.delete(key);
      return value;
    } catch {
      this.failedKeys.add(key);
      return null;
    }
  }

  write(key, value) {
    this.memory.set(key, value);
    try {
      this.storage().setItem(key, JSON.stringify(value));
      this.failedKeys.delete(key);
      return true;
    } catch {
      this.failedKeys.add(key);
      return false;
    }
  }

  key(workoutId, setId) {
    return `gymdex:draft:v1:${workoutId}:${setId}`;
  }

  get(workoutId, setId) {
    const draft = this.read(this.key(workoutId, setId));
    // Drafts written before Effort, Side or Set Type existed have no such key and are still valid.
    if (!draft || typeof draft.weight !== "string" || typeof draft.result !== "string"
      || typeof draft.assistance !== "boolean" || typeof draft.completed !== "boolean"
      || ("effort" in draft && draft.effort !== null && !EFFORTS.includes(draft.effort))
      || ("side" in draft && draft.side !== null && !SIDES.includes(draft.side))
      || ("set_type" in draft && draft.set_type !== null && !SET_TYPES.includes(draft.set_type))) return null;
    return draft;
  }

  // Note drafts share the workout's key space as "note:<target>", so removeWorkout clears them too.
  getNote(workoutId, key) {
    const draft = this.read(this.key(workoutId, key));
    return draft && typeof draft.note === "string" ? draft : null;
  }

  // An explicit empty list overrides a routine's pairs. A reused workout id
  // with a different start time must never pick up the old workout's edits.
  getSupersets(workout) {
    const saved = this.read(SUPERSETS_KEY);
    return saved?.id === workout.id && saved.started === workout.started_at && Array.isArray(saved.pairs)
      ? saved.pairs : null;
  }

  putSupersets(workout, pairs) {
    return this.write(SUPERSETS_KEY, { id: workout.id, started: workout.started_at, pairs });
  }

  put(workoutId, setId, values) {
    const draft = { ...values, revision: `${Date.now()}-${Math.random()}` };
    this.write(this.key(workoutId, setId), draft);
    return draft;
  }

  remove(workoutId, setId, revision) {
    const key = this.key(workoutId, setId);
    // A response from an older request must not discard newer edits.
    if (revision && this.read(key)?.revision !== revision) return;
    this.erase(key);
  }

  erase(key) {
    // Keep a tombstone so a failed deletion cannot restore a stale draft here.
    this.memory.set(key, null);
    try {
      this.storage().removeItem(key);
      this.failedKeys.delete(key);
    } catch {
      this.failedKeys.add(key);
    }
  }

  removeWorkout(workout) {
    if (this.getSupersets(workout) !== null) this.erase(SUPERSETS_KEY);
    const prefix = `gymdex:draft:v1:${workout.id}:`;
    const keys = new Set([...this.memory.keys()].filter((key) => key.startsWith(prefix)));
    try {
      const storage = this.storage();
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key?.startsWith(prefix)) keys.add(key);
      }
      this.failedKeys.delete(prefix);
    } catch {
      this.failedKeys.add(prefix);
    }
    for (const key of keys) this.erase(key);
  }

  snapshot(data) {
    this.write("gymdex:workout:v1", data);
  }

  cachedWorkout() {
    const data = this.read("gymdex:workout:v1");
    return data && Array.isArray(data.gyms) && Array.isArray(data.workout_exercises)
      && (data.active_workout === null || Number.isInteger(data.active_workout?.id)) ? data : null;
  }
}

// Weight fields are text so a decimal comma survives (Chrome's number inputs drop it
// in English locales). Blank is null; anything but digits with one "." or "," is NaN.
export const WEIGHT_PATTERN = "\\s*(\\d+([.,]\\d*)?|[.,]\\d+)\\s*";

export function parseWeight(text) {
  const value = text.trim();
  if (value === "") return null;
  return new RegExp(`^(?:${WEIGHT_PATTERN})$`).test(value) ? Number(value.replace(",", ".")) : NaN;
}

// Values without an effort, side or set_type key (drafts from before they existed) leave the stored value unchanged.
export function setPayload(values) {
  const weight = parseWeight(values.weight);
  return {
    weight: weight === null ? null : Math.abs(weight) * (values.assistance ? -1 : 1),
    result: values.result === "" ? null : Number(values.result),
    completed: values.completed,
    ...("effort" in values ? { effort: values.effort } : {}),
    ...("side" in values ? { side: values.side } : {}),
    ...("set_type" in values ? { set_type: values.set_type } : {}),
  };
}

// A Set's optional Effort: Failure, or the repetitions left in reserve. Duration Sets record only Failure.
export const EFFORTS = ["failure", "0", "1", "2", "3", "4+"];

export function effortsFor(trackingType) {
  return trackingType === "duration" ? ["failure"] : EFFORTS;
}

// "Failure", "0 reps left", "1 rep left", ... "4+ reps left"; short gives "RIR 2" for the Set's Effort button.
export function effortText(effort, { short = false } = {}) {
  if (effort === "failure") return "Failure";
  return short ? `RIR ${effort}` : `${effort} rep${effort === "1" ? "" : "s"} left`;
}

// A Set's optional Side for single-limb exercises; a Set without one worked both sides.
export const SIDES = ["right", "left"];

// "R" or "L" for the Set's side tag; long gives "Right" or "Left".
export function sideText(side, { short = false } = {}) {
  const text = side === "left" ? "Left" : side === "right" ? "Right" : "Both";
  return short && side ? text[0] : text;
}

// A Set's optional Set Type; a Set without one is a working set.
export const SET_TYPES = ["warmup", "drop", "myo"];
const SET_TYPE_NAMES = { warmup: ["W", "Warm-up"], drop: ["D", "Drop set"], myo: ["M", "Myo-reps"] };

// "Warm-up", "Drop set", "Myo-reps" or "Working set"; short gives the letter that replaces a typed Set's number.
export function setTypeText(type, { short = false } = {}) {
  return SET_TYPE_NAMES[type]?.[short ? 0 : 1] ?? "Working set";
}

// Like Strong, only working sets are numbered: types [warmup, null, drop, null] read "W", "1", "D", "2",
// or "Warm-up", "Set 1", "Drop set", "Set 2" in full.
export function setLabels(types, { short = true } = {}) {
  let number = 0;
  return types.map((type) => type ? setTypeText(type, { short }) : `${short ? "" : "Set "}${++number}`);
}
