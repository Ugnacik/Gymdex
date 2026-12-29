from __future__ import annotations

import json
import math
import sqlite3
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

from gymdex import records


SCHEMA = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS gyms (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS exercises (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE
);

CREATE TABLE IF NOT EXISTS exercise_variations (
    id INTEGER PRIMARY KEY,
    exercise_id INTEGER NOT NULL REFERENCES exercises(id),
    name TEXT NOT NULL,
    tracking_type TEXT NOT NULL CHECK (tracking_type IN ('repetitions', 'duration')),
    UNIQUE(exercise_id, name)
);

CREATE TABLE IF NOT EXISTS variation_equipment (
    variation_id INTEGER NOT NULL REFERENCES exercise_variations(id),
    equipment TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (variation_id, equipment)
);

CREATE TABLE IF NOT EXISTS gym_exercise_profiles (
    id INTEGER PRIMARY KEY,
    gym_id INTEGER NOT NULL REFERENCES gyms(id),
    variation_id INTEGER NOT NULL REFERENCES exercise_variations(id),
    equipment TEXT NOT NULL,
    manufacturer TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(gym_id, variation_id, equipment, manufacturer, label)
);

CREATE TABLE IF NOT EXISTS workouts (
    id INTEGER PRIMARY KEY,
    gym_id INTEGER NOT NULL REFERENCES gyms(id),
    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS one_active_workout
ON workouts ((1)) WHERE completed_at IS NULL;

CREATE TABLE IF NOT EXISTS workout_exercises (
    id INTEGER PRIMARY KEY,
    workout_id INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
    variation_id INTEGER NOT NULL REFERENCES exercise_variations(id),
    gym_profile_id INTEGER REFERENCES gym_exercise_profiles(id),
    position INTEGER NOT NULL,
    exercise_name_snapshot TEXT NOT NULL,
    variation_name_snapshot TEXT NOT NULL,
    equipment_snapshot TEXT NOT NULL,
    manufacturer_snapshot TEXT NOT NULL DEFAULT '',
    label_snapshot TEXT NOT NULL DEFAULT '',
    added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"""


CATALOG = (
    ("Bench Press", "Standard", "repetitions", ("Barbell", "Dumbbell", "Machine")),
    ("Bench Press", "Incline", "repetitions", ("Barbell", "Dumbbell", "Machine")),
    ("Squat", "Back Squat", "repetitions", ("Barbell", "Machine")),
    ("Deadlift", "Conventional", "repetitions", ("Barbell",)),
    ("Lat Pulldown", "Standard", "repetitions", ("Machine", "Cable")),
    ("Row", "Seated", "repetitions", ("Cable", "Machine")),
    ("Shoulder Press", "Seated", "repetitions", ("Dumbbell", "Machine")),
    ("Biceps Curl", "Standing", "repetitions", ("Dumbbell", "Barbell", "Cable")),
    ("Triceps Pushdown", "Standard", "repetitions", ("Cable", "Rope")),
    ("Plank", "Front Plank", "duration", ("Bodyweight",)),
    # Assisted variations record the machine counterweight as negative weight.
    ("Pull-up", "Assisted", "repetitions", ("Machine",), True),
    ("Dip", "Assisted", "repetitions", ("Machine",), True),
    # Bodyweight variations record optional weight as added load.
    ("Pull-up", "Standard", "repetitions", ("Bodyweight",)),
    ("Dip", "Standard", "repetitions", ("Bodyweight",)),
    ("Push-up", "Standard", "repetitions", ("Bodyweight",)),
    ("Leg Press", "Standard", "repetitions", ("Machine",)),
    ("Leg Curl", "Seated", "repetitions", ("Machine",)),
    ("Leg Curl", "Lying", "repetitions", ("Machine",)),
    ("Leg Extension", "Standard", "repetitions", ("Machine",)),
    ("Lunge", "Standard", "repetitions", ("Dumbbell", "Barbell", "Bodyweight")),
    ("Deadlift", "Romanian", "repetitions", ("Barbell", "Dumbbell")),
    ("Hip Thrust", "Standard", "repetitions", ("Barbell", "Machine")),
    ("Lateral Raise", "Standard", "repetitions", ("Dumbbell", "Cable", "Machine")),
    ("Face Pull", "Standard", "repetitions", ("Cable",)),
    ("Calf Raise", "Standing", "repetitions", ("Machine", "Bodyweight", "Dumbbell")),
    ("Calf Raise", "Seated", "repetitions", ("Machine",)),
    ("Chest Fly", "Standard", "repetitions", ("Machine", "Cable", "Dumbbell")),
    ("Crunch", "Standard", "repetitions", ("Bodyweight", "Cable", "Machine")),
    ("Leg Raise", "Hanging", "repetitions", ("Bodyweight",)),
)


MUSCLE_GROUPS = (
    "Chest", "Back", "Shoulders", "Biceps", "Triceps", "Forearms", "Abs",
    "Glutes", "Quadriceps", "Hamstrings", "Calves",
)

# Intentional training targets, rather than incidental muscle involvement.
STARTER_MUSCLE_GROUPS = {
    ("Bench Press", "Standard"): ("Chest",),
    ("Bench Press", "Incline"): ("Chest",),
    ("Squat", "Back Squat"): ("Glutes", "Quadriceps"),
    ("Deadlift", "Conventional"): ("Glutes", "Hamstrings"),
    ("Lat Pulldown", "Standard"): ("Back",),
    ("Row", "Seated"): ("Back",),
    ("Shoulder Press", "Seated"): ("Shoulders",),
    ("Biceps Curl", "Standing"): ("Biceps",),
    ("Triceps Pushdown", "Standard"): ("Triceps",),
    ("Plank", "Front Plank"): ("Abs",),
    ("Pull-up", "Assisted"): ("Back",),
    ("Dip", "Assisted"): ("Chest", "Triceps"),
    ("Pull-up", "Standard"): ("Back",),
    ("Dip", "Standard"): ("Chest", "Triceps"),
    ("Push-up", "Standard"): ("Chest",),
    ("Leg Press", "Standard"): ("Glutes", "Quadriceps"),
    ("Leg Curl", "Seated"): ("Hamstrings",),
    ("Leg Curl", "Lying"): ("Hamstrings",),
    ("Leg Extension", "Standard"): ("Quadriceps",),
    ("Lunge", "Standard"): ("Glutes", "Quadriceps"),
    ("Deadlift", "Romanian"): ("Glutes", "Hamstrings"),
    ("Hip Thrust", "Standard"): ("Glutes",),
    ("Lateral Raise", "Standard"): ("Shoulders",),
    ("Face Pull", "Standard"): ("Back", "Shoulders"),
    ("Calf Raise", "Standing"): ("Calves",),
    ("Calf Raise", "Seated"): ("Calves",),
    ("Chest Fly", "Standard"): ("Chest",),
    ("Crunch", "Standard"): ("Abs",),
    ("Leg Raise", "Hanging"): ("Abs",),
}


def connect(path: str | Path) -> sqlite3.Connection:
    db_path = Path(path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(db_path, timeout=10, check_same_thread=False)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize(connection: sqlite3.Connection) -> None:
    connection.executescript(SCHEMA)
    migrate(connection)
    for exercise_name, variation_name, tracking_type, equipment_values, *assisted in CATALOG:
        connection.execute(
            "INSERT OR IGNORE INTO exercises(name) VALUES (?)", (exercise_name,)
        )
        exercise_id = connection.execute(
            "SELECT id FROM exercises WHERE name = ?", (exercise_name,)
        ).fetchone()["id"]
        # Seed only missing variations, so existing catalog entries and
        # user-created variations with the same name keep their equipment.
        if connection.execute(
            """SELECT 1 FROM exercise_variations
               WHERE exercise_id = ? AND name = ? COLLATE NOCASE""",
            (exercise_id, variation_name),
        ).fetchone():
            continue
        variation_id = connection.execute(
            """INSERT INTO exercise_variations
               (exercise_id, name, tracking_type, assisted) VALUES (?, ?, ?, ?)""",
            (exercise_id, variation_name, tracking_type, int(any(assisted))),
        ).lastrowid
        connection.executemany(
            "INSERT INTO variation_muscle_groups(variation_id, muscle_group) VALUES (?, ?)",
            [(variation_id, group) for group in STARTER_MUSCLE_GROUPS.get((exercise_name, variation_name), ())],
        )
        for position, equipment in enumerate(equipment_values):
            connection.execute(
                """INSERT INTO variation_equipment
                   (variation_id, equipment, position) VALUES (?, ?, ?)""",
                (variation_id, equipment, position),
            )
    connection.commit()


def migrate(connection: sqlite3.Connection) -> None:
    """Upgrade existing databases without replacing workout records."""
    version = connection.execute("PRAGMA user_version").fetchone()[0]
    if version < 1:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute(
                "ALTER TABLE workout_exercises ADD COLUMN tracking_type_snapshot TEXT"
            )
            connection.execute(
                """UPDATE workout_exercises SET tracking_type_snapshot = (
                   SELECT tracking_type FROM exercise_variations
                   WHERE id = workout_exercises.variation_id)"""
            )
            connection.execute("""CREATE TABLE workout_sets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                workout_exercise_id INTEGER NOT NULL REFERENCES workout_exercises(id) ON DELETE CASCADE,
                position INTEGER NOT NULL CHECK (position > 0),
                weight REAL,
                result INTEGER CHECK (result > 0),
                completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
                CHECK (completed = 0 OR result IS NOT NULL),
                UNIQUE(workout_exercise_id, position)
            )""")
            connection.execute("PRAGMA user_version = 1")
    if version < 2:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(exercise_variations)")}
            if "assisted" not in columns:
                connection.execute(
                    """ALTER TABLE exercise_variations ADD COLUMN
                       assisted INTEGER NOT NULL DEFAULT 0 CHECK (assisted IN (0, 1))"""
                )
            connection.execute("PRAGMA user_version = 2")
    if version < 3:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            for table in ("workouts", "workout_exercises"):
                columns = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})")}
                if "note" not in columns:
                    connection.execute(f"ALTER TABLE {table} ADD COLUMN note TEXT NOT NULL DEFAULT ''")
            connection.execute("PRAGMA user_version = 3")
    if version < 4:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            # archived_at is NULL for items offered for new Workouts.
            for table in ("gyms", "gym_exercise_profiles", "exercise_variations"):
                columns = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})")}
                if "archived_at" not in columns:
                    connection.execute(f"ALTER TABLE {table} ADD COLUMN archived_at TEXT")
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(exercise_variations)")}
            if "custom" not in columns:
                connection.execute(
                    """ALTER TABLE exercise_variations ADD COLUMN
                       custom INTEGER NOT NULL DEFAULT 0 CHECK (custom IN (0, 1))"""
                )
            # Variations outside the starter catalog were created by the user. A created
            # variation that happens to share a starter name counts as catalog.
            starter = {(entry[0].casefold(), entry[1].casefold()) for entry in CATALOG}
            custom_ids = [
                (row["id"],) for row in connection.execute(
                    """SELECT v.id, e.name AS exercise_name, v.name AS variation_name
                       FROM exercise_variations v JOIN exercises e ON e.id = v.exercise_id"""
                )
                if (row["exercise_name"].casefold(), row["variation_name"].casefold()) not in starter
            ]
            connection.executemany("UPDATE exercise_variations SET custom = 1 WHERE id = ?", custom_ids)
            connection.execute("PRAGMA user_version = 4")
    if version < 5:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            # A Routine belongs to one Gym and lists Exercise Configurations
            # with a set count. Deleting a never-used Gym or Configuration removes it from
            # routines; archived ones stay listed and are skipped when a Routine starts.
            connection.execute("""CREATE TABLE IF NOT EXISTS routines (
                id INTEGER PRIMARY KEY,
                gym_id INTEGER NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
                name TEXT NOT NULL COLLATE NOCASE,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(gym_id, name)
            )""")
            connection.execute("""CREATE TABLE IF NOT EXISTS routine_exercises (
                id INTEGER PRIMARY KEY,
                routine_id INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
                position INTEGER NOT NULL CHECK (position > 0),
                profile_id INTEGER NOT NULL REFERENCES gym_exercise_profiles(id) ON DELETE CASCADE,
                set_count INTEGER NOT NULL CHECK (set_count BETWEEN 1 AND 20),
                UNIQUE(routine_id, position)
            )""")
            connection.execute(
                "CREATE INDEX IF NOT EXISTS routine_exercises_profile ON routine_exercises(profile_id)"
            )
            connection.execute("PRAGMA user_version = 5")
    if version < 6:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("""CREATE TABLE IF NOT EXISTS variation_muscle_groups (
                variation_id INTEGER NOT NULL REFERENCES exercise_variations(id) ON DELETE CASCADE,
                muscle_group TEXT NOT NULL,
                PRIMARY KEY (variation_id, muscle_group)
            )""")
            # Match existing starter rows once; custom rows sharing their names keep their own data.
            # Before migration 4, same-name custom rows already counted as starter catalog rows.
            for (exercise_name, variation_name), groups in STARTER_MUSCLE_GROUPS.items():
                variation = connection.execute(
                    """SELECT v.id FROM exercise_variations v JOIN exercises e ON e.id = v.exercise_id
                       WHERE e.name = ? COLLATE NOCASE AND v.name = ? COLLATE NOCASE AND v.custom = 0""",
                    (exercise_name, variation_name),
                ).fetchone()
                if variation:
                    connection.executemany(
                        "INSERT OR IGNORE INTO variation_muscle_groups(variation_id, muscle_group) VALUES (?, ?)",
                        [(variation["id"], group) for group in groups],
                    )
            connection.execute("PRAGMA user_version = 6")
    if version < 7:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            # Effort stays NULL until recorded, so existing sets have none.
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(workout_sets)")}
            if "effort" not in columns:
                connection.execute(
                    """ALTER TABLE workout_sets ADD COLUMN effort TEXT
                       CHECK (effort IN ('failure', '0', '1', '2', '3', '4+'))"""
                )
            connection.execute("PRAGMA user_version = 7")
    if version < 8:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            # A Set's Side stays NULL for sets that worked both sides.
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(workout_sets)")}
            if "side" not in columns:
                connection.execute(
                    "ALTER TABLE workout_sets ADD COLUMN side TEXT CHECK (side IN ('left', 'right'))"
                )
            connection.execute("PRAGMA user_version = 8")
    if version < 9:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            # A Set's Set Type stays NULL for working sets.
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(workout_sets)")}
            if "set_type" not in columns:
                connection.execute(
                    "ALTER TABLE workout_sets ADD COLUMN set_type TEXT CHECK (set_type IN ('warmup', 'drop', 'myo'))"
                )
            connection.execute("PRAGMA user_version = 9")
    if version < 10:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            # Phones that turned on notifications, and the reminders the server sends them
            # (see gymdex/push.py). Additive: no existing table changes.
            connection.execute("""CREATE TABLE IF NOT EXISTS push_subscriptions (
                endpoint TEXT PRIMARY KEY,
                p256dh TEXT NOT NULL,
                auth TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )""")
            connection.execute("""CREATE TABLE IF NOT EXISTS push_reminders (
                kind TEXT PRIMARY KEY CHECK (kind IN ('rest', 'hourly')),
                workout_id INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
                due_at REAL NOT NULL
            )""")
            connection.execute("PRAGMA user_version = 10")
    if version < 11:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            # History counts each Workout's exercises and sets; without these it scans both tables
            # once per listed Workout, which grows with every Workout logged.
            connection.execute(
                "CREATE INDEX IF NOT EXISTS workout_exercises_workout ON workout_exercises(workout_id)"
            )
            connection.execute(
                "CREATE INDEX IF NOT EXISTS workout_sets_exercise ON workout_sets(workout_exercise_id)"
            )
            connection.execute("PRAGMA user_version = 11")
    if version < 12:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            # Answers to create requests by the phone's request id (see once() in server.py).
            connection.execute("""CREATE TABLE IF NOT EXISTS request_results (
                route TEXT NOT NULL,
                request_id TEXT NOT NULL,
                answer TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (route, request_id)
            )""")
            connection.execute("PRAGMA user_version = 12")
    if version < 13:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            # Each Gym's Routines keep the order the user arranged (1..n per Gym; deleting
            # one may leave a gap). Existing ones start in the name order they were shown in.
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(routines)")}
            if "position" not in columns:
                connection.execute("ALTER TABLE routines ADD COLUMN position INTEGER NOT NULL DEFAULT 0")
            connection.execute("""UPDATE routines SET position = (
                SELECT COUNT(*) FROM routines other WHERE other.gym_id = routines.gym_id
                AND (other.name < routines.name OR (other.name = routines.name AND other.id <= routines.id)))""")
            connection.execute("PRAGMA user_version = 13")
    if version < 14:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(workouts)")}
            if "routine_name" not in columns:
                connection.execute("ALTER TABLE workouts ADD COLUMN routine_name TEXT")
                _recover_routine_names(connection)
            connection.execute("PRAGMA user_version = 14")
    if version < 15:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            # A group number belongs to just one plan or workout, independent of order and profile.
            for table in ("routine_exercises", "workout_exercises"):
                columns = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})")}
                if "superset" not in columns:
                    connection.execute(f"ALTER TABLE {table} ADD COLUMN superset INTEGER")
            connection.execute("PRAGMA user_version = 15")


def _recover_routine_names(connection: sqlite3.Connection) -> None:
    """Older workouts saved no source. Only use unique, ordered matches at the same gym."""
    names = {}
    for routine in connection.execute("SELECT id, gym_id, name FROM routines"):
        profiles = tuple(row[0] for row in connection.execute(
            "SELECT profile_id FROM routine_exercises WHERE routine_id = ? ORDER BY position",
            (routine["id"],),
        ))
        key = (routine["gym_id"], profiles)
        if profiles:
            names[key] = None if key in names else routine["name"]
    for workout in connection.execute("SELECT id, gym_id FROM workouts"):
        profiles = tuple(row[0] for row in connection.execute(
            "SELECT gym_profile_id FROM workout_exercises WHERE workout_id = ? ORDER BY position",
            (workout["id"],),
        ))
        name = names.get((workout["gym_id"], profiles))
        if name:
            connection.execute("UPDATE workouts SET routine_name = ? WHERE id = ?", (name, workout["id"]))


# A phone's queue can wait offline for days; answers older than this are no longer retried.
REQUEST_RESULT_DAYS = 30


def request_result(connection: sqlite3.Connection, route: str, request_id: str) -> Any:
    """The answer already given to this request id on this route, or None."""
    row = connection.execute(
        "SELECT answer FROM request_results WHERE route = ? AND request_id = ?", (route, request_id),
    ).fetchone()
    return json.loads(row[0]) if row else None


def remember_request_result(connection: sqlite3.Connection, route: str, request_id: str, answer: Any) -> None:
    """Record the answer in the caller's transaction, so a retry cannot create a second copy."""
    connection.execute(
        "INSERT INTO request_results (route, request_id, answer) VALUES (?, ?, ?)",
        (route, request_id, json.dumps(answer)),
    )
    connection.execute(
        "DELETE FROM request_results WHERE created_at < datetime('now', ?)", (f"-{REQUEST_RESULT_DAYS} days",),
    )


def rows(cursor: sqlite3.Cursor) -> list[dict[str, Any]]:
    return [dict(row) for row in cursor.fetchall()]


def bootstrap(connection: sqlite3.Connection) -> dict[str, Any]:
    gyms = rows(connection.execute("SELECT id, name FROM gyms WHERE archived_at IS NULL ORDER BY name"))
    # Archived gyms stay selectable where recorded workouts are browsed: history and progress.
    archived_gyms = rows(connection.execute(
        "SELECT id, name FROM gyms WHERE archived_at IS NOT NULL ORDER BY name"
    ))
    active = connection.execute(
        """SELECT w.id, w.started_at, w.note, g.id AS gym_id, g.name AS gym_name
           FROM workouts w JOIN gyms g ON g.id = w.gym_id
           WHERE w.completed_at IS NULL"""
    ).fetchone()
    active_workout = dict(active) if active else None
    workout_exercises: list[dict[str, Any]] = []
    if active_workout:
        workout_exercises = _active_entries(connection, "we.workout_id = ?", active_workout["id"])
    # The start screen offers each unarchived Gym's Routines beside plain Start.
    routines = rows(connection.execute(
        """SELECT r.id, r.gym_id, r.name,
                  (SELECT COUNT(*) FROM routine_exercises WHERE routine_id = r.id) AS exercise_count
           FROM routines r JOIN gyms g ON g.id = r.gym_id
           WHERE g.archived_at IS NULL ORDER BY g.name, r.position, r.id"""
    ))
    return {
        "gyms": gyms,
        "archived_gyms": archived_gyms,
        "active_workout": active_workout,
        "workout_exercises": workout_exercises,
        "routines": routines,
    }


def _active_entries(connection: sqlite3.Connection, where: str, value: int) -> list[dict[str, Any]]:
    """Active Workout Exercises as the phone shows them: sets, Last workout and earlier bests."""
    entries = rows(connection.execute(
        f"""SELECT we.id, we.variation_id, we.position, we.superset, we.tracking_type_snapshot AS tracking_type,
                  we.exercise_name_snapshot AS exercise_name,
                  we.variation_name_snapshot AS variation_name,
                  we.equipment_snapshot AS equipment,
                  we.manufacturer_snapshot AS manufacturer,
                  we.label_snapshot AS label, we.note,
                  (SELECT assisted FROM exercise_variations WHERE id = we.variation_id) AS assisted,
                  w.gym_id
           FROM workout_exercises we JOIN workouts w ON w.id = we.workout_id
           WHERE w.completed_at IS NULL AND {where} ORDER BY we.position""",
        (value,),
    ))
    for entry in entries:
        gym_id = entry.pop("gym_id")
        entry["sets"] = sets_for_exercise(connection, entry["id"])
        entry["previous_sets"] = previous_sets(
            connection, gym_id, entry["variation_id"], entry["equipment"],
            entry["manufacturer"], entry["label"], entry["tracking_type"],
        )
        # Keep the latest slot layout above, but compare each side with its own last outing.
        entry["previous_by_side"] = {
            side: previous_sets(connection, gym_id, entry["variation_id"], entry["equipment"],
                                entry["manufacturer"], entry["label"], entry["tracking_type"], side)
            for side in ("both", "left", "right")
        }
        # The phone marks new bests as sets are completed, offline too, against these.
        entry["record_bests"] = record_bests(
            connection, gym_id, entry["variation_id"], entry["equipment"],
            entry["manufacturer"], entry["label"], entry["tracking_type"],
        )
        entry["records"] = records.records(entry["record_bests"], entry["sets"], entry["tracking_type"])
    return entries


def active_entry(connection: sqlite3.Connection, exercise_id: int) -> dict[str, Any] | None:
    """One Active Workout Exercise as bootstrap sends it, for answers to the phone's queued changes."""
    found = _active_entries(connection, "we.id = ?", exercise_id)
    return found[0] if found else None


def record_bests(
    connection: sqlite3.Connection, gym_id: int, variation_id: int, equipment: str,
    manufacturer: str, label: str, tracking_type: str, before: tuple[str, int] | None = None,
) -> dict[str, dict[str, float]]:
    """Bests (see records.py) of the Exercise Configuration's completed, non-warm-up sets in
    completed workouts at the Gym, only those completed before `before` = (completed_at, id)."""
    sets = rows(connection.execute(
        """SELECT s.weight, s.result, s.side, s.set_type, s.completed FROM workout_sets s
           JOIN workout_exercises we ON we.id = s.workout_exercise_id
           JOIN workouts w ON w.id = we.workout_id
           WHERE w.completed_at IS NOT NULL AND w.gym_id = ?
             AND we.variation_id = ? AND we.equipment_snapshot = ?
             AND we.manufacturer_snapshot = ? AND we.label_snapshot = ?
             AND we.tracking_type_snapshot = ?
             AND s.completed = 1 AND s.set_type IS NOT 'warmup'
             AND (? IS NULL OR w.completed_at < ? OR (w.completed_at = ? AND w.id < ?))""",
        (gym_id, variation_id, equipment, manufacturer, label, tracking_type,
         *((None,) * 4 if before is None else (before[0], before[0], before[0], before[1]))),
    ))
    return records.bests(sets, tracking_type)


def previous_sets(
    connection: sqlite3.Connection, gym_id: int, variation_id: int, equipment: str,
    manufacturer: str, label: str, tracking_type: str, side: str | None = None,
) -> list[dict[str, Any]]:
    """Completed sets of the last matching Workout Exercise in a completed workout.

    A matching Workout Exercise without a completed set (added, then left empty) is skipped,
    so it cannot hide the last time the exercise was actually done.
    """
    previous = connection.execute(
        """SELECT we.id FROM workout_exercises we
           JOIN workouts w ON w.id = we.workout_id
           WHERE w.completed_at IS NOT NULL AND w.gym_id = ?
             AND we.variation_id = ? AND we.equipment_snapshot = ?
             AND we.manufacturer_snapshot = ? AND we.label_snapshot = ?
             AND we.tracking_type_snapshot = ?
             AND EXISTS (SELECT 1 FROM workout_sets s
                         WHERE s.workout_exercise_id = we.id AND s.completed = 1
                         AND (? IS NULL OR COALESCE(s.side, 'both') = ?))
           ORDER BY w.completed_at DESC, w.id DESC, we.position DESC LIMIT 1""",
        (gym_id, variation_id, equipment, manufacturer, label, tracking_type, side, side),
    ).fetchone()
    return [
        item for item in sets_for_exercise(connection, previous["id"]) if item["completed"]
        and (side is None or (item["side"] or "both") == side)
    ] if previous else []


OTHER_SIDE = {"left": "right", "right": "left", None: None}


def slot_sides(previous: list[dict[str, Any]], count: int) -> list[str | None]:
    """Sides for count new set slots: Last workout's by index, then alternating."""
    sides = [item["side"] for item in previous[:count]]
    if not any(sides):
        return [None] * count
    while len(sides) < count:
        sides.append(OTHER_SIDE[sides[-1]])
    return sides


def insert_slots(
    connection: sqlite3.Connection, exercise_id: int, previous: list[dict[str, Any]], count: int,
) -> None:
    """Add blank sets 1..count (at least one) that take their Sides and Set Types from Last workout."""
    count = max(count, 1)
    types = [item["set_type"] for item in previous[:count]] + [None] * count
    connection.executemany(
        "INSERT INTO workout_sets(workout_exercise_id, position, side, set_type) VALUES (?, ?, ?, ?)",
        [(exercise_id, slot, side, types[slot - 1])
         for slot, side in enumerate(slot_sides(previous, count), start=1)],
    )


def catalog_for_gym(
    connection: sqlite3.Connection, gym_id: int, include_archived: bool = False,
) -> dict[str, Any]:
    """The picker's Variations, Recent, and every saved Exercise Configuration at the Gym.

    Recent is the eight most recently used configurations; search covers all of Saved.
    Progress includes archived Variations.
    """
    catalog_rows = connection.execute(
        """SELECT v.id, e.name AS exercise_name, v.name AS variation_name,
                  v.tracking_type, v.assisted, v.archived_at IS NOT NULL AS archived,
                  (SELECT GROUP_CONCAT(ordered.equipment, '|')
                   FROM (SELECT equipment FROM variation_equipment
                         WHERE variation_id = v.id ORDER BY position) AS ordered) AS equipment
           FROM exercise_variations v
           JOIN exercises e ON e.id = v.exercise_id
           WHERE ? OR v.archived_at IS NULL
           ORDER BY e.name, v.name""",
        (int(include_archived),),
    ).fetchall()
    catalog = []
    for row in catalog_rows:
        item = dict(row)
        item["equipment"] = item["equipment"].split("|")
        item["archived"] = bool(item["archived"])
        item["muscle_groups"] = muscle_groups_for_variation(connection, item["id"])
        catalog.append(item)

    saved = rows(
        connection.execute(
            """SELECT p.id AS profile_id, p.variation_id, e.name AS exercise_name,
                      v.name AS variation_name, p.equipment, p.manufacturer, p.label,
                      MAX(we.added_at) AS last_used, COUNT(we.id) AS use_count
               FROM gym_exercise_profiles p
               JOIN exercise_variations v ON v.id = p.variation_id
               JOIN exercises e ON e.id = v.exercise_id
               LEFT JOIN workout_exercises we ON we.gym_profile_id = p.id
               WHERE p.gym_id = ? AND p.archived_at IS NULL AND v.archived_at IS NULL
               GROUP BY p.id
               ORDER BY last_used DESC, use_count DESC, e.name""",
            (gym_id,),
        )
    )
    return {"catalog": catalog, "recent": saved[:8], "saved": saved, "muscle_groups": list(MUSCLE_GROUPS),
            "suggestions": exercise_suggestions(connection)}


# Equipment named in the starter Exercise Catalog, offered when creating any Exercise.
STARTER_EQUIPMENT = tuple(sorted({value for _, _, _, equipment, *_ in CATALOG for value in equipment}))


def _distinct(values: Any) -> list[str]:
    """Non-empty values sorted ignoring case; of values differing only in case, the first sorted wins."""
    distinct: dict[str, str] = {}
    for value in sorted((value for value in values if value), key=lambda value: (value.casefold(), value)):
        distinct.setdefault(value.casefold(), value)
    return list(distinct.values())


def exercise_suggestions(connection: sqlite3.Connection) -> dict[str, Any]:
    """Values offered per Exercise by the creation and configuration forms, plus every manufacturer.

    They are derived from the Exercise's unarchived Variations: their names, their Equipment
    plus the starter Equipment, and the manufacturers and machine labels of their unarchived
    Exercise Configurations at every Gym. Archiving or deleting the source row removes a value.
    Variation names and machine labels describe one Exercise, so they are offered only per Exercise.
    """
    exercises: dict[int, dict[str, Any]] = {}
    for row in connection.execute(
        """SELECT e.id, e.name, v.id AS variation_id, v.name AS variation_name
           FROM exercise_variations v JOIN exercises e ON e.id = v.exercise_id
           WHERE v.archived_at IS NULL"""
    ):
        exercise = exercises.setdefault(row["id"], {
            "name": row["name"], "variations": [], "equipment": list(STARTER_EQUIPMENT),
            "manufacturers": [], "labels": [],
        })
        exercise["variations"].append(row["variation_name"])
    for row in connection.execute(
        """SELECT v.exercise_id, ve.equipment FROM variation_equipment ve
           JOIN exercise_variations v ON v.id = ve.variation_id
           WHERE v.archived_at IS NULL"""
    ):
        exercises[row["exercise_id"]]["equipment"].append(row["equipment"])
    for row in connection.execute(
        """SELECT v.exercise_id, p.manufacturer, p.label FROM gym_exercise_profiles p
           JOIN exercise_variations v ON v.id = p.variation_id
           WHERE p.archived_at IS NULL AND v.archived_at IS NULL"""
    ):
        exercises[row["exercise_id"]]["manufacturers"].append(row["manufacturer"])
        exercises[row["exercise_id"]]["labels"].append(row["label"])
    return {
        "equipment": list(STARTER_EQUIPMENT),
        "manufacturers": _distinct(value for exercise in exercises.values() for value in exercise["manufacturers"]),
        "exercises": [
            {**exercise, **{field: _distinct(exercise[field])
                            for field in ("variations", "equipment", "manufacturers", "labels")}}
            for exercise in sorted(exercises.values(), key=lambda exercise: exercise["name"].casefold())
        ],
    }


def _utc_timestamp(value: str) -> str:
    """Convert an ISO 8601 instant to the UTC format SQLite uses for CURRENT_TIMESTAMP."""
    try:
        moment = datetime.fromisoformat(value)
        if moment.tzinfo is None:
            raise ValueError
        moment = moment.astimezone(timezone.utc)
        if moment.microsecond:
            # Stored times have whole seconds; round up so the bound keeps its meaning.
            moment = moment.replace(microsecond=0) + timedelta(seconds=1)
    except (ValueError, OverflowError):
        raise ValueError("Date filters must be times with a time zone, such as 2026-09-21T22:00:00Z.") from None
    return moment.replace(tzinfo=None).isoformat(sep=" ")


def workout_history(connection: sqlite3.Connection, gym_id: str = "", start: str = "",
                    end: str = "", offset: str = "0") -> dict[str, Any]:
    """Page completed workouts started at or after start and before end.

    The bounds are ISO 8601 instants with a time zone, such as the UTC instants of
    the device's local midnights, so date filters follow the user's local days.
    """
    clauses = ["w.completed_at IS NOT NULL"]
    parameters: list[Any] = []
    if gym_id:
        gym = int(gym_id)
        if not 1 <= gym <= 9223372036854775807:
            raise ValueError("A valid gym_id is required.")
        clauses.append("w.gym_id = ?")
        parameters.append(gym)
    start_at, end_at = (_utc_timestamp(value) if value else "" for value in (start, end))
    if start_at and end_at and start_at >= end_at:
        raise ValueError("From date must not be after To date.")
    if start_at:
        clauses.append("w.started_at >= ?")
        parameters.append(start_at)
    if end_at:
        clauses.append("w.started_at < ?")
        parameters.append(end_at)
    page_offset = int(offset)
    if not 0 <= page_offset <= 1000000:
        raise ValueError("Invalid history offset.")
    items = rows(connection.execute(
        f"""SELECT w.id, w.routine_name, w.started_at, w.completed_at, w.gym_id, g.name AS gym_name,
                   (SELECT COUNT(*) FROM workout_exercises e WHERE e.workout_id = w.id) AS exercise_count,
                   (SELECT COUNT(*) FROM workout_sets s JOIN workout_exercises e
                    ON e.id = s.workout_exercise_id WHERE e.workout_id = w.id AND s.completed = 1) AS completed_set_count
            FROM workouts w JOIN gyms g ON g.id = w.gym_id
            WHERE {' AND '.join(clauses)}
            ORDER BY w.started_at DESC, w.id DESC LIMIT 21 OFFSET ?""",
        (*parameters, page_offset),
    ))
    for item in items[:20]:
        item["muscle_groups"] = trained_muscle_groups(connection, item["id"])
    return {"workouts": items[:20], "next_offset": page_offset + 20 if len(items) > 20 else None}


def trained_muscle_groups(connection: sqlite3.Connection, workout_id: int) -> list[str]:
    """Muscle Groups of a Workout's completed Sets, most Sets first, to name it in history."""
    counts = {row["muscle_group"]: row["sets"] for row in connection.execute(
        """SELECT m.muscle_group, COUNT(*) AS sets FROM workout_sets s
           JOIN workout_exercises e ON e.id = s.workout_exercise_id
           JOIN variation_muscle_groups m ON m.variation_id = e.variation_id
           WHERE e.workout_id = ? AND s.completed = 1 GROUP BY m.muscle_group""", (workout_id,),
    )}
    return sorted(counts, key=lambda group: (-counts[group], MUSCLE_GROUPS.index(group)))


def completed_workout(connection: sqlite3.Connection, workout_id: int) -> dict[str, Any]:
    if not 1 <= workout_id <= 9223372036854775807:
        raise LookupError("Completed workout not found.")
    workout = connection.execute(
        """SELECT w.id, w.routine_name, w.started_at, w.completed_at, w.note, w.gym_id, g.name AS gym_name,
                  g.archived_at IS NOT NULL AS gym_archived
           FROM workouts w JOIN gyms g ON g.id = w.gym_id
           WHERE w.id = ? AND w.completed_at IS NOT NULL""", (workout_id,),
    ).fetchone()
    if not workout:
        raise LookupError("Completed workout not found.")
    workout = {**dict(workout), "gym_archived": bool(workout["gym_archived"]),
               "muscle_groups": trained_muscle_groups(connection, workout_id)}
    entries = rows(connection.execute(
        """SELECT id, variation_id, position, superset, exercise_name_snapshot AS exercise_name,
                  variation_name_snapshot AS variation_name, equipment_snapshot AS equipment,
                  manufacturer_snapshot AS manufacturer, label_snapshot AS label,
                  tracking_type_snapshot AS tracking_type, note,
                  (SELECT assisted FROM exercise_variations
                   WHERE id = workout_exercises.variation_id) AS assisted
           FROM workout_exercises WHERE workout_id = ? ORDER BY position""", (workout_id,),
    ))
    before = (workout["completed_at"], workout["id"])
    for entry in entries:
        entry["sets"] = sets_for_exercise(connection, entry["id"])
        entry["records"] = records.records(record_bests(
            connection, workout["gym_id"], entry["variation_id"], entry["equipment"],
            entry["manufacturer"], entry["label"], entry["tracking_type"], before,
        ), entry["sets"], entry["tracking_type"])
    workout["record_count"] = sum(len(entry["records"]) for entry in entries)
    return {"workout": workout, "workout_exercises": entries}


def clean_gym_name(name: object) -> str:
    if not isinstance(name, str):
        raise ValueError("Gym name must be text.")
    clean_name = " ".join(name.split())
    if not clean_name:
        raise ValueError("Gym name is required.")
    if len(clean_name) > 80:
        raise ValueError("Gym name must be 80 characters or fewer.")
    return clean_name


def require_free_gym_name(connection: sqlite3.Connection, name: str, gym_id: int | None = None) -> None:
    """Gym names are unique ignoring case, archived gyms included; a gym may keep its own name."""
    taken = connection.execute(
        "SELECT name, archived_at FROM gyms WHERE name = ? AND id IS NOT ?", (name, gym_id),
    ).fetchone()
    if taken and taken["archived_at"]:
        raise RuntimeError(f"An archived gym is named {taken['name']}. Restore it in Manage.")
    if taken:
        raise RuntimeError(f"A gym named {taken['name']} already exists.")


def create_gym(connection: sqlite3.Connection, name: str) -> dict[str, Any]:
    clean_name = clean_gym_name(name)
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        require_free_gym_name(connection, clean_name)
        cursor = connection.execute("INSERT INTO gyms(name) VALUES (?)", (clean_name,))
    return {"id": cursor.lastrowid, "name": clean_name}


def require_unarchived_gym(name: str, archived_at: str | None) -> None:
    """New workouts, started or repeated, are refused at an archived gym."""
    if archived_at:
        raise RuntimeError(f"{name} is archived. Restore it in Manage to train there.")


def clean_equipment_list(equipment: object) -> list[str]:
    """A Variation's ordered Equipment values: 1 to 20, unique ignoring case."""
    if not isinstance(equipment, list) or not 1 <= len(equipment) <= 20:
        raise ValueError("Choose 1 to 20 equipment options.")
    clean_equipment = []
    for value in equipment:
        if not isinstance(value, str):
            raise ValueError("Equipment names must be strings.")
        clean = " ".join(value.split())
        if not clean or len(clean) > 80 or "|" in clean:
            raise ValueError("Equipment names must be 1 to 80 characters and cannot contain |.")
        clean_equipment.append(clean)
    if len({value.casefold() for value in clean_equipment}) != len(clean_equipment):
        raise ValueError("Equipment options must be unique.")
    return clean_equipment


def create_exercise(
    connection: sqlite3.Connection,
    name: str,
    variation_name: str,
    tracking_type: str,
    equipment: list[str],
    assisted: bool = False,
    muscle_groups: object = (),
) -> dict[str, Any]:
    """Add a variation to a new or existing exercise in one transaction."""
    if not isinstance(name, str) or not isinstance(variation_name, str):
        raise ValueError("Exercise and variation names must be strings.")
    exercise_name = " ".join(name.split())
    variation_name = " ".join(variation_name.split()) or "Standard"
    if not exercise_name or len(exercise_name) > 80:
        raise ValueError("Exercise name must be 1 to 80 characters.")
    if len(variation_name) > 80:
        raise ValueError("Variation name must be 80 characters or fewer.")
    if tracking_type not in ("repetitions", "duration"):
        raise ValueError("Tracking type must be repetitions or duration.")
    if type(assisted) is not bool:
        raise ValueError("Assisted must be true or false.")
    clean_equipment = clean_equipment_list(equipment)
    groups = clean_muscle_groups(muscle_groups)

    with connection:
        connection.execute("BEGIN IMMEDIATE")
        connection.execute("INSERT OR IGNORE INTO exercises(name) VALUES (?)", (exercise_name,))
        exercise = connection.execute(
            "SELECT id, name FROM exercises WHERE name = ? COLLATE NOCASE", (exercise_name,)
        ).fetchone()
        require_free_variation_name(connection, exercise["id"], variation_name)
        cursor = connection.execute(
            """INSERT INTO exercise_variations(exercise_id, name, tracking_type, assisted, custom)
               VALUES (?, ?, ?, ?, 1)""",
            (exercise["id"], variation_name, tracking_type, int(assisted)),
        )
        connection.executemany(
            "INSERT INTO variation_muscle_groups(variation_id, muscle_group) VALUES (?, ?)",
            [(cursor.lastrowid, group) for group in groups],
        )
        for position, option in enumerate(clean_equipment):
            connection.execute(
                """INSERT INTO variation_equipment(variation_id, equipment, position)
                   VALUES (?, ?, ?)""",
                (cursor.lastrowid, option, position),
            )
    return {
        "id": cursor.lastrowid,
        "exercise_name": exercise["name"],
        "variation_name": variation_name,
        "tracking_type": tracking_type,
        "assisted": int(assisted),
        "archived": False,
        "equipment": clean_equipment,
        "muscle_groups": groups,
    }


def start_workout(connection: sqlite3.Connection, gym_id: int) -> dict[str, Any]:
    gym = connection.execute("SELECT id, name, archived_at FROM gyms WHERE id = ?", (gym_id,)).fetchone()
    if not gym:
        raise LookupError("Gym not found.")
    require_unarchived_gym(gym["name"], gym["archived_at"])
    if connection.execute(
        "SELECT 1 FROM workouts WHERE completed_at IS NULL"
    ).fetchone():
        raise RuntimeError("A workout is already active.")
    cursor = connection.execute("INSERT INTO workouts(gym_id) VALUES (?)", (gym_id,))
    connection.commit()
    workout = connection.execute(
        "SELECT id, started_at FROM workouts WHERE id = ?", (cursor.lastrowid,)
    ).fetchone()
    return {
        "id": workout["id"],
        "started_at": workout["started_at"],
        "gym_id": gym["id"],
        "gym_name": gym["name"],
    }


def _open_new_workout(connection: sqlite3.Connection, gym_id: int, gym_name: str,
                      archived_at: str | None, routine_name: str | None) -> int:
    """Insert the Active Workout for Repeat or a Routine; the caller owns the transaction."""
    require_unarchived_gym(gym_name, archived_at)
    if connection.execute(
        "SELECT 1 FROM workouts WHERE completed_at IS NULL"
    ).fetchone():
        raise RuntimeError("A workout is already active.")
    return connection.execute(
        "INSERT INTO workouts(gym_id, routine_name) VALUES (?, ?)", (gym_id, routine_name),
    ).lastrowid


# Selects a planned Workout Exercise from an Exercise Configuration p, its Variation v and
# Exercise e, with the current names, and whether it is Archived.
PLANNED_EXERCISE_COLUMNS = """v.id AS variation_id, e.name AS exercise_name, v.name AS variation_name,
    v.tracking_type, v.archived_at IS NOT NULL OR p.archived_at IS NOT NULL AS archived"""


def _paired_groups(entries) -> set[int]:
    """Dropping an exercise (including an archived one) leaves its partner unpaired."""
    counts = Counter(entry["superset"] for entry in entries if entry["superset"] is not None)
    return {group for group, count in counts.items() if count == 2}


def _add_planned_exercises(
    connection: sqlite3.Connection, workout_id: int, planned: list[sqlite3.Row], slots: list[int],
) -> int:
    """Add planned Workout Exercises with blank set slots to a new workout.

    Archived Variations and Exercise Configurations are not offered for new Workouts, so
    they are skipped and the gaps they leave closed. Names come from the current Exercise
    and Variation (a Rename applies to new workouts). Returns the number skipped.
    """
    kept = [(entry, count) for entry, count in zip(planned, slots) if not entry["archived"]]
    gym_id = connection.execute("SELECT gym_id FROM workouts WHERE id = ?", (workout_id,)).fetchone()[0]
    groups = _paired_groups(entry for entry, _ in kept)
    for position, (entry, count) in enumerate(kept, start=1):
        entry_cursor = connection.execute(
            """INSERT INTO workout_exercises
               (workout_id, variation_id, gym_profile_id, position,
                exercise_name_snapshot, variation_name_snapshot,
                equipment_snapshot, manufacturer_snapshot, label_snapshot,
                tracking_type_snapshot, superset)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (workout_id, entry["variation_id"], entry["gym_profile_id"], position,
             *(entry[key] for key in (
                "exercise_name", "variation_name", "equipment", "manufacturer", "label",
                "tracking_type",
             )), entry["superset"] if entry["superset"] in groups else None),
        )
        previous = previous_sets(
            connection, gym_id, entry["variation_id"], entry["equipment"], entry["manufacturer"],
            entry["label"], entry["tracking_type"],
        )
        insert_slots(connection, entry_cursor.lastrowid, previous, count)
    return len(planned) - len(kept)


def _new_workout_summary(connection: sqlite3.Connection, workout_id: int, gym_id: int,
                         gym_name: str, skipped: int) -> dict[str, Any]:
    workout = connection.execute(
        "SELECT id, started_at FROM workouts WHERE id = ?", (workout_id,)
    ).fetchone()
    return {
        "id": workout["id"],
        "started_at": workout["started_at"],
        "gym_id": gym_id,
        "gym_name": gym_name,
        "skipped": skipped,
    }


def repeat_workout(connection: sqlite3.Connection, workout_id: int) -> dict[str, Any]:
    """Start a new workout with the source configurations and blank set slots.

    Archived Variations and Exercise Configurations are skipped and counted.
    """
    if not 1 <= workout_id <= 9223372036854775807:
        raise LookupError("Completed workout not found.")
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        source = connection.execute(
            """SELECT w.gym_id, w.routine_name, g.name AS gym_name, g.archived_at FROM workouts w
               JOIN gyms g ON g.id = w.gym_id
               WHERE w.id = ? AND w.completed_at IS NOT NULL""",
            (workout_id,),
        ).fetchone()
        if not source:
            raise LookupError("Completed workout not found.")
        new_workout_id = _open_new_workout(
            connection, source["gym_id"], source["gym_name"], source["archived_at"], source["routine_name"],
        )
        # Equipment, manufacturer and label identify the configuration.
        planned = connection.execute(
            f"""SELECT we.gym_profile_id, we.superset, we.equipment_snapshot AS equipment,
                       we.manufacturer_snapshot AS manufacturer, we.label_snapshot AS label,
                       (SELECT COUNT(*) FROM workout_sets WHERE workout_exercise_id = we.id) AS slots,
                       {PLANNED_EXERCISE_COLUMNS}
                FROM workout_exercises we
                JOIN exercise_variations v ON v.id = we.variation_id
                JOIN exercises e ON e.id = v.exercise_id
                LEFT JOIN gym_exercise_profiles p ON p.id = we.gym_profile_id
                WHERE we.workout_id = ? ORDER BY we.position""",
            (workout_id,),
        ).fetchall()
        # Number from 1: older workouts may have gaps left by removed sets.
        skipped = _add_planned_exercises(
            connection, new_workout_id, planned, [entry["slots"] for entry in planned],
        )
        return _new_workout_summary(
            connection, new_workout_id, source["gym_id"], source["gym_name"], skipped,
        )



ROUTINE_MAX_EXERCISES = 50
ROUTINE_MAX_SETS = 20


def clean_routine_name(name: object) -> str:
    if not isinstance(name, str):
        raise ValueError("Routine name must be text.")
    clean_name = " ".join(name.split())
    if not clean_name:
        raise ValueError("Routine name is required.")
    if len(clean_name) > 80:
        raise ValueError("Routine name must be 80 characters or fewer.")
    return clean_name


class RoutineNameTaken(RuntimeError):
    """A Routine name already used at the Gym; routine names the Routine that has it."""

    def __init__(self, message: str, routine: dict[str, Any]):
        super().__init__(message)
        self.routine = routine


def _routine_named(connection: sqlite3.Connection, gym_id: int, name: str,
                   routine_id: int | None = None) -> sqlite3.Row | None:
    """The Gym's Routine with this name ignoring case (the column is COLLATE NOCASE), if any."""
    return connection.execute(
        """SELECT r.id, r.name, g.name AS gym_name FROM routines r JOIN gyms g ON g.id = r.gym_id
           WHERE r.gym_id = ? AND r.name = ? AND r.id IS NOT ?""",
        (gym_id, name, routine_id),
    ).fetchone()


def _require_free_routine_name(connection: sqlite3.Connection, gym_id: int, name: str,
                               routine_id: int | None = None) -> None:
    """Routine names are unique within a Gym ignoring case; a routine may keep its own name."""
    taken = _routine_named(connection, gym_id, name, routine_id)
    if taken:
        raise RoutineNameTaken(f"{taken['gym_name']} already has a routine named {taken['name']}.",
                               {"id": taken["id"], "name": taken["name"]})


def _routine_rows(connection: sqlite3.Connection, gym_id: int,
                  routine_id: int | None = None) -> list[dict[str, Any]]:
    routines = rows(connection.execute(
        """SELECT id, gym_id, name FROM routines
           WHERE gym_id = ? AND (? IS NULL OR id = ?) ORDER BY position, id""",
        (gym_id, routine_id, routine_id),
    ))
    for routine in routines:
        exercises = rows(connection.execute(
            """SELECT re.id, re.position, re.profile_id, re.set_count, re.superset,
                      p.equipment, p.manufacturer, p.label,
                      v.id AS variation_id, e.name AS exercise_name, v.name AS variation_name,
                      v.tracking_type,
                      v.archived_at IS NOT NULL OR p.archived_at IS NOT NULL AS archived
               FROM routine_exercises re
               JOIN gym_exercise_profiles p ON p.id = re.profile_id
               JOIN exercise_variations v ON v.id = p.variation_id
               JOIN exercises e ON e.id = v.exercise_id
               WHERE re.routine_id = ? ORDER BY re.position""",
            (routine["id"],),
        ))
        # Deleting a Configuration in Manage may leave a gap; positions are shown 1..n.
        groups = _paired_groups(exercises)
        routine["exercises"] = [
            {**item, "position": index, "archived": bool(item["archived"]),
             "superset": item["superset"] if item["superset"] in groups else None}
            for index, item in enumerate(exercises, start=1)
        ]
    return routines


def _describe_routine(connection: sqlite3.Connection, routine_id: int) -> dict[str, Any]:
    gym_id = connection.execute("SELECT gym_id FROM routines WHERE id = ?", (routine_id,)).fetchone()["gym_id"]
    return _routine_rows(connection, gym_id, routine_id)[0]


def _require_gym(connection: sqlite3.Connection, gym_id: object) -> sqlite3.Row:
    gym = connection.execute(
        "SELECT id, name, archived_at FROM gyms WHERE id = ?", (gym_id,)
    ).fetchone() if type(gym_id) is int and 1 <= gym_id <= 9223372036854775807 else None
    if not gym:
        raise LookupError("Gym not found.")
    return gym


def _require_routine(connection: sqlite3.Connection, routine_id: int) -> sqlite3.Row:
    routine = connection.execute(
        """SELECT r.id, r.name, r.gym_id, g.name AS gym_name, g.archived_at FROM routines r
           JOIN gyms g ON g.id = r.gym_id WHERE r.id = ?""", (routine_id,),
    ).fetchone() if 1 <= routine_id <= 9223372036854775807 else None
    if not routine:
        raise LookupError("Routine not found.")
    return routine


def _insert_routine(connection: sqlite3.Connection, gym_id: int, name: str) -> int:
    """A new Routine goes after the Gym's others; the caller owns the transaction."""
    return connection.execute(
        """INSERT INTO routines(gym_id, name, position)
           VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM routines WHERE gym_id = ?))""",
        (gym_id, name, gym_id),
    ).lastrowid


def routines_for_gym(connection: sqlite3.Connection, gym_id: int) -> dict[str, Any]:
    """A Gym's Routines. Exercises are added through the picker's catalog_for_gym."""
    _require_gym(connection, gym_id)
    return {"routines": _routine_rows(connection, gym_id)}


def _clean_routine_exercises(connection: sqlite3.Connection, gym_id: int,
                             exercises: object) -> list[tuple[int, int, int | None]]:
    """Validate the ordered exercises and disjoint pairs for this gym."""
    if not isinstance(exercises, list) or len(exercises) > ROUTINE_MAX_EXERCISES:
        raise ValueError(f"A routine lists up to {ROUTINE_MAX_EXERCISES} exercises.")
    clean = []
    for item in exercises:
        profile_id = item.get("profile_id") if isinstance(item, dict) else None
        set_count = item.get("set_count") if isinstance(item, dict) else None
        if type(profile_id) is not int or not 1 <= profile_id <= 9223372036854775807:
            raise ValueError("Each routine exercise needs an exercise configuration.")
        if type(set_count) is not int or not 1 <= set_count <= ROUTINE_MAX_SETS:
            raise ValueError(f"Sets must be a whole number from 1 to {ROUTINE_MAX_SETS}.")
        # Archived Configurations may stay listed; they are skipped when the Routine starts.
        if not connection.execute(
            "SELECT 1 FROM gym_exercise_profiles WHERE id = ? AND gym_id = ?", (profile_id, gym_id),
        ).fetchone():
            raise ValueError("That exercise configuration is not saved for this gym.")
        group = item.get("superset")
        if group is not None and (type(group) is not int or not 1 <= group <= 2147483647):
            raise ValueError("Invalid superset number.")
        clean.append((profile_id, set_count, group))
    if any(n != 2 for n in Counter(group for _, _, group in clean if group is not None).values()):
        raise ValueError("A superset needs exactly two exercises.")
    return clean


def _replace_routine_exercises(connection: sqlite3.Connection, routine_id: int,
                               exercises: list[tuple[int, int, int | None]]) -> None:
    connection.execute("DELETE FROM routine_exercises WHERE routine_id = ?", (routine_id,))
    connection.executemany(
        "INSERT INTO routine_exercises(routine_id, position, profile_id, set_count, superset) VALUES (?, ?, ?, ?, ?)",
        [(routine_id, position, *item) for position, item in enumerate(exercises, start=1)],
    )


def create_routine(connection: sqlite3.Connection, gym_id: int, name: object,
                   exercises: object = None) -> dict[str, Any]:
    clean_name = clean_routine_name(name)
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        _require_gym(connection, gym_id)
        _require_free_routine_name(connection, gym_id, clean_name)
        clean = _clean_routine_exercises(connection, gym_id, [] if exercises is None else exercises)
        routine_id = _insert_routine(connection, gym_id, clean_name)
        _replace_routine_exercises(connection, routine_id, clean)
        return _describe_routine(connection, routine_id)


def save_workout_as_routine(connection: sqlite3.Connection, workout_id: int,
                            name: object, replace: bool = False) -> dict[str, Any]:
    """Save a Completed Workout's Exercise Configurations as a Routine at its Gym.

    Each gets its number of completed sets, at least 1 and at most ROUTINE_MAX_SETS.
    Archived Configurations and Variations are skipped and counted, as in Repeat.
    With replace, a Routine at the Gym already named so (ignoring case) keeps its id and
    name and gets the workout's exercises instead of its own, in one transaction; without
    one, the Routine is created as usual. "replaced" says which happened.
    """
    clean_name = clean_routine_name(name)
    _require_completed_id(workout_id)
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        source = connection.execute(
            """SELECT w.gym_id, g.name AS gym_name, g.archived_at FROM workouts w
               JOIN gyms g ON g.id = w.gym_id
               WHERE w.id = ? AND w.completed_at IS NOT NULL""",
            (workout_id,),
        ).fetchone()
        if not source:
            raise LookupError("Completed workout not found.")
        if source["archived_at"]:
            raise RuntimeError(f"{source['gym_name']} is archived. Restore it in Manage to save routines there.")
        existing = _routine_named(connection, source["gym_id"], clean_name) if replace else None
        if not existing:
            _require_free_routine_name(connection, source["gym_id"], clean_name)
        # Workout Exercises recorded before configurations were remembered have none to save.
        entries = connection.execute(
            """SELECT we.gym_profile_id, we.superset,
                      v.archived_at IS NOT NULL OR p.archived_at IS NOT NULL AS archived,
                      (SELECT COUNT(*) FROM workout_sets
                       WHERE workout_exercise_id = we.id AND completed = 1) AS completed_sets
               FROM workout_exercises we
               JOIN exercise_variations v ON v.id = we.variation_id
               JOIN gym_exercise_profiles p ON p.id = we.gym_profile_id
               WHERE we.workout_id = ? ORDER BY we.position""",
            (workout_id,),
        ).fetchall()
        groups = _paired_groups(entry for entry in entries if not entry["archived"])
        kept = [(entry["gym_profile_id"], min(max(entry["completed_sets"], 1), ROUTINE_MAX_SETS),
                 entry["superset"] if entry["superset"] in groups else None)
                for entry in entries if not entry["archived"]]
        routine_id = existing["id"] if existing else _insert_routine(connection, source["gym_id"], clean_name)
        _replace_routine_exercises(connection, routine_id, kept)
        return {**_describe_routine(connection, routine_id), "skipped": len(entries) - len(kept),
                "replaced": bool(existing)}


def update_routine(connection: sqlite3.Connection, routine_id: int, payload: dict) -> dict[str, Any]:
    """Rename a Routine, replace its ordered exercises and set counts, and/or move it to a
    1-based position among its Gym's Routines."""
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        routine = _require_routine(connection, routine_id)
        if "name" in payload:
            clean_name = clean_routine_name(payload["name"])
            _require_free_routine_name(connection, routine["gym_id"], clean_name, routine_id)
            connection.execute("UPDATE routines SET name = ? WHERE id = ?", (clean_name, routine_id))
        if "exercises" in payload:
            clean = _clean_routine_exercises(connection, routine["gym_id"], payload["exercises"])
            _replace_routine_exercises(connection, routine_id, clean)
        if "position" in payload:
            position = payload["position"]
            ids = [row["id"] for row in connection.execute(
                "SELECT id FROM routines WHERE gym_id = ? ORDER BY position, id", (routine["gym_id"],),
            )]
            if type(position) is not int or not 1 <= position <= len(ids):
                raise ValueError(f"Position must be a whole number from 1 to {len(ids)}.")
            ids.remove(routine_id)
            ids.insert(position - 1, routine_id)
            renumber_positions(connection, "routines", routine["gym_id"], ids)
        return _describe_routine(connection, routine_id)


def add_routine_exercise(connection: sqlite3.Connection, routine_id: int, variation_id: int,
                         equipment: str, manufacturer: str = "", label: str = "",
                         set_count: int = 3) -> dict[str, Any]:
    """Choose a configuration and append it without creating a workout.

    The configuration and routine entry are saved together; failures leave neither behind.
    """
    if type(set_count) is not int or not 1 <= set_count <= ROUTINE_MAX_SETS:
        raise ValueError(f"Sets must be a whole number from 1 to {ROUTINE_MAX_SETS}.")
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        routine = _require_routine(connection, routine_id)
        require_unarchived_gym(routine["gym_name"], routine["archived_at"])
        count = connection.execute(
            "SELECT COUNT(*) FROM routine_exercises WHERE routine_id = ?", (routine_id,),
        ).fetchone()[0]
        if count >= ROUTINE_MAX_EXERCISES:
            raise ValueError(f"A routine lists up to {ROUTINE_MAX_EXERCISES} exercises.")
        variation = connection.execute(
            "SELECT name, archived_at FROM exercise_variations WHERE id = ?", (variation_id,),
        ).fetchone()
        if not variation:
            raise LookupError("Exercise variation not found.")
        _require_unarchived_variation(variation["name"], variation["archived_at"])
        profile = _choose_configuration(connection, routine["gym_id"], variation_id,
                                        equipment, manufacturer, label)
        position = connection.execute(
            "SELECT COALESCE(MAX(position), 0) + 1 FROM routine_exercises WHERE routine_id = ?",
            (routine_id,),
        ).fetchone()[0]
        connection.execute(
            "INSERT INTO routine_exercises(routine_id, position, profile_id, set_count) VALUES (?, ?, ?, ?)",
            (routine_id, position, profile["id"], set_count),
        )
        return _describe_routine(connection, routine_id)


def delete_routine(connection: sqlite3.Connection, routine_id: int) -> dict[str, bool]:
    """Delete a Routine and its exercises. No Workout refers to a Routine."""
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        _require_routine(connection, routine_id)
        connection.execute("DELETE FROM routines WHERE id = ?", (routine_id,))
    return {"ok": True}


def start_routine(connection: sqlite3.Connection, routine_id: int) -> dict[str, Any]:
    """Start a workout at the Routine's Gym with its exercises and blank set slots.

    Like Repeat, it is refused during an Active Workout or at an archived Gym, and
    archived Configurations and Variations are skipped and counted.
    """
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        routine = _require_routine(connection, routine_id)
        new_workout_id = _open_new_workout(
            connection, routine["gym_id"], routine["gym_name"], routine["archived_at"], routine["name"],
        )
        planned = connection.execute(
            f"""SELECT p.id AS gym_profile_id, p.equipment, p.manufacturer, p.label, re.set_count, re.superset,
                       {PLANNED_EXERCISE_COLUMNS}
                FROM routine_exercises re
                JOIN gym_exercise_profiles p ON p.id = re.profile_id
                JOIN exercise_variations v ON v.id = p.variation_id
                JOIN exercises e ON e.id = v.exercise_id
                WHERE re.routine_id = ? ORDER BY re.position""",
            (routine_id,),
        ).fetchall()
        skipped = _add_planned_exercises(
            connection, new_workout_id, planned, [entry["set_count"] for entry in planned],
        )
        return _new_workout_summary(
            connection, new_workout_id, routine["gym_id"], routine["gym_name"], skipped,
        )


def exercise_progress(
    connection: sqlite3.Connection, variation_id: int, gym_id: int | None = None,
    equipment: str | None = None, manufacturer: str | None = None,
    label: str | None = None,
) -> dict[str, Any]:
    if not 1 <= variation_id <= 9223372036854775807:
        raise ValueError("A valid variation_id is required.")
    if gym_id is not None and not 1 <= gym_id <= 9223372036854775807:
        raise ValueError("A valid gym_id is required.")
    variation = connection.execute(
        """SELECT v.id, e.name AS exercise_name, v.name AS variation_name,
                  v.tracking_type
           FROM exercise_variations v JOIN exercises e ON e.id = v.exercise_id
           WHERE v.id = ?""",
        (variation_id,),
    ).fetchone()
    if not variation:
        raise LookupError("Exercise variation not found.")
    points = rows(connection.execute(
        """SELECT w.id AS workout_id, w.started_at, s.side,
                  MAX(s.weight) AS best_weight, MAX(s.result) AS best_result,
                  COUNT(s.id) AS completed_sets
           FROM workouts w
           JOIN workout_exercises e ON e.workout_id = w.id
           JOIN workout_sets s ON s.workout_exercise_id = e.id
           WHERE w.completed_at IS NOT NULL AND e.variation_id = ?
             AND s.completed = 1 AND s.set_type IS NOT 'warmup' AND (? IS NULL OR w.gym_id = ?)
             AND (? IS NULL OR e.equipment_snapshot = ?)
             AND (? IS NULL OR e.manufacturer_snapshot = ?)
             AND (? IS NULL OR e.label_snapshot = ?)
           GROUP BY w.id, s.side ORDER BY w.started_at, w.id, s.side""",
        (variation_id, gym_id, gym_id, equipment, equipment,
         manufacturer, manufacturer, label, label),
    ))
    return {
        "variation_id": variation["id"],
        "exercise_name": variation["exercise_name"],
        "variation_name": variation["variation_name"],
        "tracking_type": variation["tracking_type"],
        "points": points,
    }


def _require_unarchived_variation(name: str, archived_at: str | None, action: str = "add it") -> None:
    # The picker hides archived Variations, but another device may archive one
    # while this picker is open. Recent goes through add_workout_exercise too.
    if archived_at:
        raise RuntimeError(f"{name} is archived. Restore it in Manage to {action}.")


def _choose_configuration(
    connection: sqlite3.Connection, gym_id: int, variation_id: int, equipment: str,
    manufacturer: str, label: str,
) -> dict[str, Any]:
    """The Exercise Configuration for a Gym, Variation, Equipment and machine details,
    created when new and restored when archived. The caller owns the transaction."""
    allowed = connection.execute(
        "SELECT 1 FROM variation_equipment WHERE variation_id = ? AND equipment = ?",
        (variation_id, equipment),
    ).fetchone()
    if not allowed:
        raise ValueError("That equipment is not available for this exercise.")
    manufacturer = " ".join(manufacturer.split())[:80]
    label = " ".join(label.split())[:80]
    # Machine details typed with other capitals mean the saved machine, so its history continues.
    saved = connection.execute(
        """SELECT manufacturer, label FROM gym_exercise_profiles
           WHERE gym_id = ? AND variation_id = ? AND equipment = ?
             AND manufacturer = ? COLLATE NOCASE AND label = ? COLLATE NOCASE
           ORDER BY archived_at IS NOT NULL, id LIMIT 1""",
        (gym_id, variation_id, equipment, manufacturer, label),
    ).fetchone()
    if saved:
        manufacturer, label = saved["manufacturer"], saved["label"]
    connection.execute(
        """INSERT OR IGNORE INTO gym_exercise_profiles
           (gym_id, variation_id, equipment, manufacturer, label)
           VALUES (?, ?, ?, ?, ?)""",
        (gym_id, variation_id, equipment, manufacturer, label),
    )
    profile = connection.execute(
        """SELECT id FROM gym_exercise_profiles
           WHERE gym_id = ? AND variation_id = ? AND equipment = ?
             AND manufacturer = ? AND label = ?""",
        (gym_id, variation_id, equipment, manufacturer, label),
    ).fetchone()
    # Choosing an archived Exercise Configuration's combination again restores it.
    connection.execute(
        "UPDATE gym_exercise_profiles SET archived_at = NULL WHERE id = ?", (profile["id"],)
    )
    return {"id": profile["id"], "manufacturer": manufacturer, "label": label}


def add_workout_exercise(
    connection: sqlite3.Connection,
    workout_id: int,
    variation_id: int,
    equipment: str,
    manufacturer: str = "",
    label: str = "",
) -> dict[str, Any]:
    result = add_workout_exercise_in_txn(
        connection, workout_id, variation_id, equipment, manufacturer, label,
    )
    connection.commit()
    return result


def add_workout_exercise_in_txn(
    connection: sqlite3.Connection,
    workout_id: int,
    variation_id: int,
    equipment: str,
    manufacturer: str = "",
    label: str = "",
) -> dict[str, Any]:
    """Insert the Workout Exercise in the caller's transaction (see once() in server.py)."""
    workout = connection.execute(
        "SELECT id, gym_id FROM workouts WHERE id = ? AND completed_at IS NULL",
        (workout_id,),
    ).fetchone()
    if not workout:
        raise LookupError("Active workout not found.")
    variation = connection.execute(
        """SELECT v.id, v.tracking_type, v.name AS variation_name, e.name AS exercise_name,
                  v.archived_at
           FROM exercise_variations v JOIN exercises e ON e.id = v.exercise_id
           WHERE v.id = ?""",
        (variation_id,),
    ).fetchone()
    if not variation:
        raise LookupError("Exercise variation not found.")
    _require_unarchived_variation(
        f"{variation['exercise_name']} {variation['variation_name']}", variation["archived_at"],
    )
    profile = _choose_configuration(
        connection, workout["gym_id"], variation_id, equipment, manufacturer, label,
    )
    manufacturer, label = profile["manufacturer"], profile["label"]
    position = connection.execute(
        "SELECT COALESCE(MAX(position), 0) + 1 AS next FROM workout_exercises WHERE workout_id = ?",
        (workout_id,),
    ).fetchone()["next"]
    cursor = connection.execute(
        """INSERT INTO workout_exercises
           (workout_id, variation_id, gym_profile_id, position,
            exercise_name_snapshot, variation_name_snapshot, equipment_snapshot,
            manufacturer_snapshot, label_snapshot, tracking_type_snapshot)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            workout_id,
            variation_id,
            profile["id"],
            position,
            variation["exercise_name"],
            variation["variation_name"],
            equipment,
            manufacturer,
            label,
            variation["tracking_type"],
        ),
    )
    previous = previous_sets(
        connection, workout["gym_id"], variation_id, equipment, manufacturer, label,
        variation["tracking_type"],
    )
    insert_slots(connection, cursor.lastrowid, previous, len(previous))
    return {
        "id": cursor.lastrowid,
        "position": position,
        "exercise_name": variation["exercise_name"],
        "variation_name": variation["variation_name"],
        "equipment": equipment,
        "manufacturer": manufacturer,
        "label": label,
    }


def add_recent_profile(
    connection: sqlite3.Connection, workout_id: int, profile_id: int
) -> dict[str, Any]:
    result = add_recent_profile_in_txn(connection, workout_id, profile_id)
    connection.commit()
    return result


def add_recent_profile_in_txn(
    connection: sqlite3.Connection, workout_id: int, profile_id: int
) -> dict[str, Any]:
    """Insert from a recent configuration in the caller's transaction (see once() in server.py)."""
    workout = connection.execute(
        "SELECT gym_id FROM workouts WHERE id = ? AND completed_at IS NULL",
        (workout_id,),
    ).fetchone()
    if not workout:
        raise LookupError("Active workout not found.")
    profile = connection.execute(
        """SELECT variation_id, equipment, manufacturer, label
           FROM gym_exercise_profiles WHERE id = ? AND gym_id = ?""",
        (profile_id, workout["gym_id"]),
    ).fetchone()
    if not profile:
        raise LookupError("Exercise configuration not found.")
    return add_workout_exercise_in_txn(
        connection,
        workout_id,
        profile["variation_id"],
        profile["equipment"],
        profile["manufacturer"],
        profile["label"],
    )


def _drop_replaced_configuration(connection: sqlite3.Connection, previous: int | None, current: int) -> None:
    """After a Workout Exercise moves to another Exercise Configuration, delete the old one when
    no Workout and no Routine names it (unlike Manage, which lets a Routine lose a line)."""
    if (previous is None or previous == current
            or connection.execute(MANAGED_KINDS["configuration"].used_sql, (previous,)).fetchone()
            or connection.execute(
                "SELECT 1 FROM routine_exercises WHERE profile_id = ? LIMIT 1", (previous,)
            ).fetchone()):
        return
    MANAGED_KINDS["configuration"].delete(connection, previous)


def change_workout_exercise_configuration(
    connection: sqlite3.Connection, workout_id: int, exercise_id: int, equipment: str,
    manufacturer: str = "", label: str = "",
) -> dict[str, Any]:
    """Switch an Active Workout's Workout Exercise to another Exercise Configuration of its
    Variation, such as the machine actually used. Its sets and note stay as they are.

    The previous Configuration is deleted once nothing uses it:
    no Workout Exercise and no Routine. A mistaken machine then does not linger in Recent.
    """
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        entry = connection.execute(
            """SELECT we.variation_id, we.gym_profile_id, w.gym_id,
                      we.exercise_name_snapshot || ' ' || we.variation_name_snapshot AS name,
                      v.archived_at
               FROM workout_exercises we
               JOIN workouts w ON w.id = we.workout_id
               JOIN exercise_variations v ON v.id = we.variation_id
               WHERE we.id = ? AND we.workout_id = ? AND w.completed_at IS NULL""",
            (exercise_id, workout_id),
        ).fetchone()
        if not entry:
            raise LookupError("Active workout exercise not found.")
        _require_unarchived_variation(entry["name"], entry["archived_at"], "change its machine")
        profile = _choose_configuration(
            connection, entry["gym_id"], entry["variation_id"], equipment, manufacturer, label,
        )
        connection.execute(
            """UPDATE workout_exercises SET gym_profile_id = ?, equipment_snapshot = ?,
                      manufacturer_snapshot = ?, label_snapshot = ?
               WHERE id = ?""",
            (profile["id"], equipment, profile["manufacturer"], profile["label"], exercise_id),
        )
        _drop_replaced_configuration(connection, entry["gym_profile_id"], profile["id"])
    return {"id": exercise_id, "equipment": equipment,
            "manufacturer": profile["manufacturer"], "label": profile["label"]}


def replace_workout_exercise(
    connection: sqlite3.Connection, workout_id: int, exercise_id: int, variation_id: int,
    equipment: str, manufacturer: str = "", label: str = "",
) -> dict[str, Any]:
    """Replace the Variation of an Active Workout's Workout Exercise.

    The note and set slots stay. When Tracking Type or Assisted changes, weight, result and
    effort are cleared on every set. Completed sets are marked incomplete because the schema
    requires a result when completed; side and set type stay. Finished workouts cannot be
    replaced.
    """
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        entry = connection.execute(
            """SELECT we.gym_profile_id, we.tracking_type_snapshot AS tracking_type,
                      v.assisted AS assisted
               FROM workout_exercises we
               JOIN workouts w ON w.id = we.workout_id
               JOIN exercise_variations v ON v.id = we.variation_id
               WHERE we.id = ? AND we.workout_id = ? AND w.completed_at IS NULL""",
            (exercise_id, workout_id),
        ).fetchone()
        if not entry:
            raise LookupError("Active workout exercise not found.")
        workout = connection.execute(
            "SELECT gym_id FROM workouts WHERE id = ?", (workout_id,),
        ).fetchone()
        variation = connection.execute(
            """SELECT v.id, v.tracking_type, v.assisted, v.name AS variation_name,
                      e.name AS exercise_name, v.archived_at
               FROM exercise_variations v JOIN exercises e ON e.id = v.exercise_id
               WHERE v.id = ?""",
            (variation_id,),
        ).fetchone()
        if not variation:
            raise LookupError("Exercise variation not found.")
        name = f"{variation['exercise_name']} {variation['variation_name']}"
        _require_unarchived_variation(name, variation["archived_at"], "replace with it")
        profile = _choose_configuration(
            connection, workout["gym_id"], variation_id, equipment, manufacturer, label,
        )
        cleared = (
            entry["tracking_type"] != variation["tracking_type"]
            or bool(entry["assisted"]) != bool(variation["assisted"])
        )
        connection.execute(
            """UPDATE workout_exercises SET variation_id = ?, gym_profile_id = ?,
                      exercise_name_snapshot = ?, variation_name_snapshot = ?,
                      equipment_snapshot = ?, manufacturer_snapshot = ?, label_snapshot = ?,
                      tracking_type_snapshot = ?
               WHERE id = ?""",
            (
                variation_id, profile["id"], variation["exercise_name"],
                variation["variation_name"], equipment, profile["manufacturer"],
                profile["label"], variation["tracking_type"], exercise_id,
            ),
        )
        if cleared:
            connection.execute(
                """UPDATE workout_sets
                   SET weight = NULL, result = NULL, effort = NULL, completed = 0
                   WHERE workout_exercise_id = ?""",
                (exercise_id,),
            )
        _drop_replaced_configuration(connection, entry["gym_profile_id"], profile["id"])
    return {
        "id": exercise_id,
        "variation_id": variation_id,
        "exercise_name": variation["exercise_name"],
        "variation_name": variation["variation_name"],
        "equipment": equipment,
        "manufacturer": profile["manufacturer"],
        "label": profile["label"],
        "tracking_type": variation["tracking_type"],
        "assisted": bool(variation["assisted"]),
        "cleared": cleared,
    }


def complete_workout(connection: sqlite3.Connection, workout_id: int, finished_at: str | None = None,
                     supersets: object = None) -> None:
    """Finish a workout at finished_at (ISO 8601 with a time zone), the moment the phone finished it,
    which may be long before a queued Finish reaches the server; without it, now. The time is kept
    between the workout's start and now."""
    try:
        stamp = _utc_timestamp(finished_at) if finished_at is not None else None
    except ValueError:
        raise ValueError("finished_at must be a time with a time zone.") from None
    with connection:
        cursor = connection.execute(
            """UPDATE workouts SET completed_at = MIN(MAX(COALESCE(?, CURRENT_TIMESTAMP), started_at), CURRENT_TIMESTAMP)
               WHERE id = ? AND completed_at IS NULL""",
            (stamp, workout_id),
        )
        if not cursor.rowcount:
            # A phone retrying a Finish whose answer it never got finds the workout already finished.
            if connection.execute(
                "SELECT 1 FROM workouts WHERE id = ? AND completed_at IS NOT NULL", (workout_id,),
            ).fetchone():
                return
            raise LookupError("Active workout not found.")
        # Older clients omit the field. An explicit empty list means the lifter unpaired everything.
        if supersets is not None:
            if not isinstance(supersets, list):
                raise ValueError("Expected a list of supersets.")
            available = {row[0] for row in connection.execute(
                "SELECT id FROM workout_exercises WHERE workout_id = ?", (workout_id,),
            )}
            connection.execute("UPDATE workout_exercises SET superset = NULL WHERE workout_id = ? AND superset IS NOT NULL",
                               (workout_id,))
            for group, pair in enumerate(supersets, 1):
                if (not isinstance(pair, list) or len(pair) != 2 or any(type(i) is not int for i in pair)
                        or pair[0] == pair[1] or not available.issuperset(pair)):
                    raise ValueError("Each superset needs two unpaired exercises from this workout.")
                available.difference_update(pair)
                connection.execute("UPDATE workout_exercises SET superset = ? WHERE workout_id = ? AND id IN (?, ?)",
                                   (group, workout_id, *pair))


def cancel_workout(connection: sqlite3.Connection, workout_id: int) -> dict[str, bool]:
    with connection:
        cursor = connection.execute(
            "DELETE FROM workouts WHERE id = ? AND completed_at IS NULL",
            (workout_id,),
        )
        if not cursor.rowcount:
            raise LookupError("Active workout not found.")
    return {"ok": True}


NOTE_MAX_LENGTH = 1000


def clean_note(note: object) -> str:
    """A Note is optional free text; an empty string means no note."""
    if not isinstance(note, str):
        raise ValueError("Note must be text.")
    clean = note.strip()
    if len(clean) > NOTE_MAX_LENGTH:
        raise ValueError(f"Notes must be {NOTE_MAX_LENGTH} characters or fewer.")
    return clean


def _set_note(connection: sqlite3.Connection, table: str, row_id: int, note: object,
              missing: str) -> dict[str, Any]:
    """Save a note on an active or completed workout record."""
    clean = clean_note(note)
    if not 1 <= row_id <= 9223372036854775807:
        raise LookupError(missing)
    with connection:
        cursor = connection.execute(f"UPDATE {table} SET note = ? WHERE id = ?", (clean, row_id))
        if not cursor.rowcount:
            raise LookupError(missing)
    return {"id": row_id, "note": clean}


def set_workout_note(connection: sqlite3.Connection, workout_id: int, note: object) -> dict[str, Any]:
    return _set_note(connection, "workouts", workout_id, note, "Workout not found.")


def set_workout_exercise_note(
    connection: sqlite3.Connection, exercise_id: int, note: object
) -> dict[str, Any]:
    return _set_note(connection, "workout_exercises", exercise_id, note, "Workout exercise not found.")


# The columns of every Set the API returns.
SET_COLUMNS = "id, position, weight, result, completed, effort, side, set_type"


def sets_for_exercise(connection: sqlite3.Connection, exercise_id: int) -> list[dict[str, Any]]:
    return rows(connection.execute(
        f"SELECT {SET_COLUMNS} FROM workout_sets WHERE workout_exercise_id = ? ORDER BY position",
        (exercise_id,),
    ))


def _set_row(connection: sqlite3.Connection, set_id: int) -> dict[str, Any]:
    return dict(connection.execute(f"SELECT {SET_COLUMNS} FROM workout_sets WHERE id = ?", (set_id,)).fetchone())


def require_active_exercise(connection: sqlite3.Connection, exercise_id: int) -> None:
    if not connection.execute(
        """SELECT 1 FROM workout_exercises e JOIN workouts w ON w.id = e.workout_id
           WHERE e.id = ? AND w.completed_at IS NULL""", (exercise_id,),
    ).fetchone():
        raise LookupError("Active workout exercise not found.")


# Tables whose rows are numbered 1..n by position within a parent row.
POSITIONED_TABLES = {"workout_exercises": "workout_id", "workout_sets": "workout_exercise_id", "routines": "gym_id"}


def renumber_positions(
    connection: sqlite3.Connection, table: str, parent_id: int,
    ordered_ids: list[int] | None = None,
) -> None:
    """Number a parent's rows 1..n in ordered_ids order, or their current order.

    Works for active and completed workouts; the caller owns the transaction.
    """
    parent_column = POSITIONED_TABLES[table]
    current = connection.execute(
        f"SELECT id, position FROM {table} WHERE {parent_column} = ? ORDER BY position, id",
        (parent_id,),
    ).fetchall()
    ids = [row["id"] for row in current] if ordered_ids is None else ordered_ids
    # Move every row above the current maximum first so UNIQUE positions never collide.
    offset = max((row["position"] for row in current), default=0)
    for step in (offset, 0):
        for index, row_id in enumerate(ids, 1):
            connection.execute(f"UPDATE {table} SET position = ? WHERE id = ?", (step + index, row_id))


def delete_workout_exercise(connection: sqlite3.Connection, exercise_id: int) -> None:
    """Delete a Workout Exercise and its sets, then close the position gap.

    Works for active and completed workouts; the caller owns the transaction.
    """
    entry = connection.execute(
        "SELECT workout_id FROM workout_exercises WHERE id = ?", (exercise_id,)
    ).fetchone()
    if not entry:
        raise LookupError("Workout exercise not found.")
    connection.execute("DELETE FROM workout_sets WHERE workout_exercise_id = ?", (exercise_id,))
    connection.execute("DELETE FROM workout_exercises WHERE id = ?", (exercise_id,))
    renumber_positions(connection, "workout_exercises", entry["workout_id"])


def remove_workout_exercise(connection: sqlite3.Connection, exercise_id: int) -> dict[str, bool]:
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        require_active_exercise(connection, exercise_id)
        delete_workout_exercise(connection, exercise_id)
    return {"ok": True}


def move_workout_exercise(
    connection: sqlite3.Connection, exercise_id: int, position: int
) -> dict[str, Any]:
    """Move an active Workout Exercise to a 1-based position, shifting the others."""
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        require_active_exercise(connection, exercise_id)
        workout_id = connection.execute(
            "SELECT workout_id FROM workout_exercises WHERE id = ?", (exercise_id,)
        ).fetchone()["workout_id"]
        ids = [row["id"] for row in connection.execute(
            "SELECT id FROM workout_exercises WHERE workout_id = ? ORDER BY position, id",
            (workout_id,),
        )]
        if type(position) is not int or not 1 <= position <= len(ids):
            raise ValueError(f"Position must be a whole number from 1 to {len(ids)}.")
        ids.remove(exercise_id)
        ids.insert(position - 1, exercise_id)
        renumber_positions(connection, "workout_exercises", workout_id, ids)
    return {"workout_exercises": [
        {"id": row_id, "position": index} for index, row_id in enumerate(ids, 1)
    ]}


def append_set(connection: sqlite3.Connection, exercise_id: int) -> dict[str, Any]:
    """Append a set that copies the weight, result and Set Type of the set above, not
    completed and without its effort, on the other Side when the set above has one.

    Works for active and completed workouts; the caller owns the transaction.
    """
    above = connection.execute(
        """SELECT position, weight, result, side, set_type FROM workout_sets
           WHERE workout_exercise_id = ? ORDER BY position DESC LIMIT 1""",
        (exercise_id,),
    ).fetchone()
    cursor = connection.execute(
        """INSERT INTO workout_sets(workout_exercise_id, position, weight, result, side, set_type)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (exercise_id, above["position"] + 1, above["weight"], above["result"], OTHER_SIDE[above["side"]], above["set_type"])
        if above else (exercise_id, 1, None, None, None, None),
    )
    return _set_row(connection, cursor.lastrowid)


def add_set(connection: sqlite3.Connection, exercise_id: int, values: dict | None = None) -> dict[str, Any]:
    """Append a set to an active Workout Exercise (see append_set).

    A phone that added the set offline sends the values it showed (weight, result, side,
    set_type), since the set above may have changed on the server since; they replace the copy.
    """
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        return add_set_in_txn(connection, exercise_id, values)


def add_set_in_txn(
    connection: sqlite3.Connection, exercise_id: int, values: dict | None = None
) -> dict[str, Any]:
    """Append the set in the caller's transaction (see once() in server.py)."""
    values = {key: values[key] for key in ("weight", "result", "side", "set_type") if key in (values or {})}
    if values:
        weight, result, _ = validate_set_values(
            {"weight": values.get("weight"), "result": values.get("result"), "completed": False})
        values.update({key: value for key, value in (("weight", weight), ("result", result)) if key in values})
        validate_side(values)
        validate_set_type(values)
    require_active_exercise(connection, exercise_id)
    added = append_set(connection, exercise_id)
    if values:
        connection.execute(
            f"UPDATE workout_sets SET {', '.join(f'{key} = ?' for key in values)} WHERE id = ?",
            (*values.values(), added["id"]),
        )
        added = _set_row(connection, added["id"])
    return added


def validate_set_values(payload: dict) -> tuple[int | float | None, int | None, bool]:
    weight, result, completed = (payload.get(key) for key in ("weight", "result", "completed"))
    if weight is not None and (type(weight) not in (int, float) or not math.isfinite(weight) or abs(weight) > 100000):
        raise ValueError("Weight must be a finite number between -100000 and 100000 kg.")
    if result is not None and (type(result) is not int or not 1 <= result <= 1000000):
        raise ValueError("Reps or seconds must be a whole number between 1 and 1000000.")
    if type(completed) is not bool:
        raise ValueError("Completed must be true or false.")
    if completed and result is None:
        raise ValueError("Enter reps or seconds before completing this set.")
    return weight, result, completed


EFFORT_VALUES = ("failure", "0", "1", "2", "3", "4+")


def validate_effort(payload: dict) -> None:
    """An effort key is optional: absent keeps the stored effort and null clears it."""
    effort = payload.get("effort")
    if effort is not None and (type(effort) is not str or effort not in EFFORT_VALUES):
        raise ValueError("Effort must be Failure or 0, 1, 2, 3 or 4+ reps in reserve.")


def validate_side(payload: dict) -> None:
    """A side key is optional like effort: absent keeps the stored Side and null clears it."""
    if payload.get("side") not in (None, "left", "right"):
        raise ValueError("Side must be left, right or null.")


SET_TYPES = ("warmup", "drop", "myo")


def validate_set_type(payload: dict) -> None:
    """A set_type key is optional like side: absent keeps the stored Set Type and null makes a working set."""
    if payload.get("set_type") not in (None, *SET_TYPES):
        raise ValueError("Set type must be warmup, drop, myo or null.")


def _save_set(
    connection: sqlite3.Connection, set_id: int, payload: dict,
    values: tuple[int | float | None, int | None, bool],
) -> dict[str, Any]:
    """Write validated values to a set the caller has located; the caller owns the transaction."""
    weight, result, completed = values
    effort = payload.get("effort")
    if effort not in (None, "failure") and connection.execute(
        """SELECT e.tracking_type_snapshot FROM workout_sets s
           JOIN workout_exercises e ON e.id = s.workout_exercise_id WHERE s.id = ?""", (set_id,),
    ).fetchone()[0] == "duration":
        raise ValueError("Duration sets can record only Failure as effort.")
    weight = assisted_weight(weight, variation_assisted(connection, set_id))
    connection.execute("UPDATE workout_sets SET weight = ?, result = ?, completed = ? WHERE id = ?", (weight, result, completed, set_id))
    if "effort" in payload:
        connection.execute("UPDATE workout_sets SET effort = ? WHERE id = ?", (effort, set_id))
    if "side" in payload:
        connection.execute("UPDATE workout_sets SET side = ? WHERE id = ?", (payload["side"], set_id))
    if "set_type" in payload:
        connection.execute("UPDATE workout_sets SET set_type = ? WHERE id = ?", (payload["set_type"], set_id))
    return _set_row(connection, set_id)


def variation_assisted(connection: sqlite3.Connection, set_id: int) -> bool:
    row = connection.execute(
        """SELECT v.assisted FROM workout_sets s
           JOIN workout_exercises e ON e.id = s.workout_exercise_id
           JOIN exercise_variations v ON v.id = e.variation_id
           WHERE s.id = ?""", (set_id,),
    ).fetchone()
    return bool(row and row["assisted"])


def assisted_weight(weight: int | float | None, assisted: bool) -> int | float | None:
    """Assisted variations always store their counterweight as a negative weight."""
    return -abs(weight) if assisted and weight else weight


def update_set(connection: sqlite3.Connection, set_id: int, payload: dict) -> dict[str, Any]:
    values = validate_set_values(payload)
    validate_effort(payload)
    validate_side(payload)
    validate_set_type(payload)
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        item = connection.execute("SELECT workout_exercise_id FROM workout_sets WHERE id = ?", (set_id,)).fetchone()
        if not item:
            raise LookupError("Set not found.")
        require_active_exercise(connection, item["workout_exercise_id"])
        return _save_set(connection, set_id, payload, values)


def correct_completed_set(
    connection: sqlite3.Connection, workout_id: int, set_id: int, payload: dict
) -> dict[str, Any]:
    """Correct a set only when it belongs to the specified completed workout."""
    if not 1 <= workout_id <= 9223372036854775807 or not 1 <= set_id <= 9223372036854775807:
        raise LookupError("Completed workout set not found.")
    values = validate_set_values(payload)
    validate_effort(payload)
    validate_side(payload)
    validate_set_type(payload)
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        if not connection.execute(
            """SELECT 1 FROM workout_sets s
               JOIN workout_exercises e ON e.id = s.workout_exercise_id
               JOIN workouts w ON w.id = e.workout_id
               WHERE s.id = ? AND w.id = ? AND w.completed_at IS NOT NULL""",
            (set_id, workout_id),
        ).fetchone():
            raise LookupError("Completed workout set not found.")
        return _save_set(connection, set_id, payload, values)


def _require_completed_id(*ids: int) -> None:
    if not all(1 <= value <= 9223372036854775807 for value in ids):
        raise LookupError("Completed workout not found.")


def add_completed_set(
    connection: sqlite3.Connection, workout_id: int, exercise_id: int
) -> dict[str, Any]:
    """Append a set to a Workout Exercise of the specified completed workout.

    Like Add set in the active workout, it copies the set above (see append_set).
    """
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        return add_completed_set_in_txn(connection, workout_id, exercise_id)


def add_completed_set_in_txn(
    connection: sqlite3.Connection, workout_id: int, exercise_id: int
) -> dict[str, Any]:
    """Append the history set in the caller's transaction (see once() in server.py)."""
    _require_completed_id(workout_id, exercise_id)
    if not connection.execute(
        """SELECT 1 FROM workout_exercises e JOIN workouts w ON w.id = e.workout_id
           WHERE e.id = ? AND w.id = ? AND w.completed_at IS NOT NULL""",
        (exercise_id, workout_id),
    ).fetchone():
        raise LookupError("Completed workout exercise not found.")
    return append_set(connection, exercise_id)


def delete_completed_set(
    connection: sqlite3.Connection, workout_id: int, set_id: int
) -> dict[str, bool]:
    """Delete a set of the specified completed workout and renumber the remaining sets."""
    _require_completed_id(workout_id, set_id)
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        item = connection.execute(
            """SELECT s.workout_exercise_id FROM workout_sets s
               JOIN workout_exercises e ON e.id = s.workout_exercise_id
               JOIN workouts w ON w.id = e.workout_id
               WHERE s.id = ? AND w.id = ? AND w.completed_at IS NOT NULL""",
            (set_id, workout_id),
        ).fetchone()
        if not item:
            raise LookupError("Completed workout set not found.")
        connection.execute("DELETE FROM workout_sets WHERE id = ?", (set_id,))
        renumber_positions(connection, "workout_sets", item["workout_exercise_id"])
    return {"ok": True}


def delete_completed_workout(connection: sqlite3.Connection, workout_id: int) -> dict[str, bool]:
    """Delete a completed workout with its exercises and sets. Active workouts are refused."""
    _require_completed_id(workout_id)
    with connection:
        # Workout Exercises and their sets cascade with the workout, as in cancel_workout.
        cursor = connection.execute(
            "DELETE FROM workouts WHERE id = ? AND completed_at IS NOT NULL", (workout_id,),
        )
        if not cursor.rowcount:
            raise LookupError("Completed workout not found.")
    return {"ok": True}


def delete_set(connection: sqlite3.Connection, set_id: int) -> dict[str, Any]:
    """Delete an active workout's set, renumber the remaining sets 1..n like history,
    and return their new positions."""
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        item = connection.execute("SELECT workout_exercise_id FROM workout_sets WHERE id = ?", (set_id,)).fetchone()
        if not item:
            raise LookupError("Set not found.")
        exercise_id = item["workout_exercise_id"]
        require_active_exercise(connection, exercise_id)
        connection.execute("DELETE FROM workout_sets WHERE id = ?", (set_id,))
        renumber_positions(connection, "workout_sets", exercise_id)
        sets = rows(connection.execute(
            "SELECT id, position FROM workout_sets WHERE workout_exercise_id = ? ORDER BY position",
            (exercise_id,),
        ))
    return {"ok": True, "sets": sets}


# Manage: rename, remove and restore the items new Workouts are built from. Removing
# deletes a never-used item and archives a used one. An item is used when a surviving
# Workout, active or completed, refers to it.
# Each kind of item registers its rules in MANAGED_KINDS; rename_item, remove_item and
# restore_item are the only entry points and apply them in one transaction.


@dataclass(frozen=True)
class ManagedKind:
    table: str
    missing: str
    # Selects a row when a surviving Workout uses the item with the given id.
    used_sql: str
    # The item as manage_overview lists it.
    describe: Callable[[sqlite3.Connection, int], dict[str, Any]]
    # Validates and applies a new name. None means the kind cannot be renamed.
    rename: Callable[[sqlite3.Connection, int, object], None] | None = None
    # Deletes a never-used item and its dependents. None means the kind cannot be removed.
    delete: Callable[[sqlite3.Connection, int], None] | None = None
    # Raises to refuse archiving a used item, such as the Active Workout's gym.
    before_archive: Callable[[sqlite3.Connection, int], None] | None = None
    # Raises to refuse any change to the item, such as a starter catalog Variation.
    require_changeable: Callable[[sqlite3.Connection, int], None] | None = None


def _gym_rows(connection: sqlite3.Connection, gym_id: int | None = None) -> list[dict[str, Any]]:
    items = rows(connection.execute(
        """SELECT id, name, archived_at IS NOT NULL AS archived,
                  EXISTS (SELECT 1 FROM workouts WHERE gym_id = gyms.id) AS used
           FROM gyms WHERE ? IS NULL OR id = ? ORDER BY name, id""",
        (gym_id, gym_id),
    ))
    return [{**item, "archived": bool(item["archived"]), "used": bool(item["used"])} for item in items]


def _rename_gym(connection: sqlite3.Connection, gym_id: int, name: object) -> None:
    clean_name = clean_gym_name(name)
    require_free_gym_name(connection, clean_name, gym_id)
    connection.execute("UPDATE gyms SET name = ? WHERE id = ?", (clean_name, gym_id))


def _delete_gym(connection: sqlite3.Connection, gym_id: int) -> None:
    # A never-used gym's Exercise Configurations are never used either.
    connection.execute("DELETE FROM gym_exercise_profiles WHERE gym_id = ?", (gym_id,))
    connection.execute("DELETE FROM gyms WHERE id = ?", (gym_id,))


def _before_gym_archive(connection: sqlite3.Connection, gym_id: int) -> None:
    if connection.execute(
        "SELECT 1 FROM workouts WHERE gym_id = ? AND completed_at IS NULL", (gym_id,)
    ).fetchone():
        raise RuntimeError("Finish or cancel the active workout first.")


MANAGED_KINDS: dict[str, ManagedKind] = {
    "gym": ManagedKind(
        table="gyms",
        missing="Gym not found.",
        used_sql="SELECT 1 FROM workouts WHERE gym_id = ? LIMIT 1",
        describe=lambda connection, gym_id: _gym_rows(connection, gym_id)[0],
        rename=_rename_gym,
        delete=_delete_gym,
        before_archive=_before_gym_archive,
    ),
    # An Exercise Configuration has no name of its own: manufacturer and label are its identity.
    "configuration": ManagedKind(
        table="gym_exercise_profiles",
        missing="Exercise configuration not found.",
        used_sql="SELECT 1 FROM workout_exercises WHERE gym_profile_id = ? LIMIT 1",
        describe=lambda connection, configuration_id: _configuration_rows(connection, configuration_id)[0],
        delete=lambda connection, configuration_id: connection.execute(
            "DELETE FROM gym_exercise_profiles WHERE id = ?", (configuration_id,)
        ),
    ),
}


def _configuration_rows(
    connection: sqlite3.Connection, configuration_id: int | None = None
) -> list[dict[str, Any]]:
    items = rows(connection.execute(
        """SELECT p.id, p.gym_id, g.name AS gym_name, g.archived_at IS NOT NULL AS gym_archived,
                  p.variation_id, e.name AS exercise_name, v.name AS variation_name,
                  v.archived_at IS NOT NULL AS variation_archived,
                  p.equipment, p.manufacturer, p.label,
                  p.archived_at IS NOT NULL AS archived,
                  EXISTS (SELECT 1 FROM workout_exercises WHERE gym_profile_id = p.id) AS used
           FROM gym_exercise_profiles p
           JOIN gyms g ON g.id = p.gym_id
           JOIN exercise_variations v ON v.id = p.variation_id
           JOIN exercises e ON e.id = v.exercise_id
           WHERE ? IS NULL OR p.id = ?
           ORDER BY g.name, g.id, e.name, v.name, p.equipment, p.manufacturer, p.label""",
        (configuration_id, configuration_id),
    ))
    flags = ("gym_archived", "variation_archived", "archived", "used")
    return [{**item, **{flag: bool(item[flag]) for flag in flags}} for item in items]


def _has_starter_variations(connection: sqlite3.Connection, exercise_id: int) -> bool:
    return bool(connection.execute(
        "SELECT 1 FROM exercise_variations WHERE exercise_id = ? AND custom = 0", (exercise_id,)
    ).fetchone())


def _custom_exercise_rows(connection: sqlite3.Connection) -> list[dict[str, Any]]:
    """Exercises that have custom Variations, each listing only those Variations."""
    exercises: dict[int, dict[str, Any]] = {}
    for variation in rows(connection.execute(
        """SELECT v.id, v.exercise_id, e.name AS exercise_name, v.name, v.tracking_type,
                  v.assisted, v.archived_at IS NOT NULL AS archived,
                  EXISTS (SELECT 1 FROM workout_exercises WHERE variation_id = v.id) AS used
           FROM exercise_variations v JOIN exercises e ON e.id = v.exercise_id
           WHERE v.custom = 1 ORDER BY e.name, e.id, v.name, v.id"""
    )):
        exercise_id, exercise_name = variation.pop("exercise_id"), variation.pop("exercise_name")
        exercise = exercises.setdefault(exercise_id, {
            "id": exercise_id, "name": exercise_name, "variations": [],
            # Manage shows the Exercise as archived when all its custom Variations are
            # Archived; it can be renamed only when it has no starter catalog Variations.
            "archived": True, "renamable": not _has_starter_variations(connection, exercise_id),
        })
        # An Equipment value is used when a Workout Exercise recorded it, or a Routine still lists it.
        equipment = [{"name": row["equipment"], "used": bool(row["used"])} for row in connection.execute(
            """SELECT equipment, (
                   EXISTS (
                       SELECT 1 FROM workout_exercises
                       WHERE variation_id = ve.variation_id AND equipment_snapshot = ve.equipment
                   ) OR EXISTS (
                       SELECT 1 FROM gym_exercise_profiles p
                       JOIN routine_exercises re ON re.profile_id = p.id
                       WHERE p.variation_id = ve.variation_id AND p.equipment = ve.equipment
                   )
               ) AS used
               FROM variation_equipment ve WHERE variation_id = ? ORDER BY position""",
            (variation["id"],),
        )]
        exercise["archived"] = exercise["archived"] and bool(variation["archived"])
        exercise["variations"].append({
            **variation, "archived": bool(variation["archived"]), "used": bool(variation["used"]),
            "equipment": equipment,
            "muscle_groups": muscle_groups_for_variation(connection, variation["id"]),
        })
    return list(exercises.values())


STARTER_CATALOG_UNCHANGEABLE = "Starter catalog exercises can't be changed."


def clean_variation_name(name: object) -> str:
    if not isinstance(name, str):
        raise ValueError("Variation name must be text.")
    clean_name = " ".join(name.split())
    if not clean_name:
        raise ValueError("Variation name is required.")
    if len(clean_name) > 80:
        raise ValueError("Variation name must be 80 characters or fewer.")
    return clean_name


def require_free_variation_name(
    connection: sqlite3.Connection, exercise_id: int, name: str, variation_id: int | None = None,
) -> None:
    """Variation names are unique within an Exercise ignoring case, archived Variations included."""
    taken = connection.execute(
        """SELECT e.name AS exercise_name, v.name, v.archived_at
           FROM exercise_variations v JOIN exercises e ON e.id = v.exercise_id
           WHERE v.exercise_id = ? AND v.name = ? COLLATE NOCASE AND v.id IS NOT ?""",
        (exercise_id, name, variation_id),
    ).fetchone()
    if taken and taken["archived_at"]:
        raise RuntimeError(
            f"{taken['exercise_name']} already has an archived variation named {taken['name']}. "
            "Restore it in Manage."
        )
    if taken:
        raise RuntimeError(f"{taken['exercise_name']} already has a variation named {taken['name']}.")


def _require_custom_variation(connection: sqlite3.Connection, variation_id: int) -> None:
    if not connection.execute(
        "SELECT custom FROM exercise_variations WHERE id = ?", (variation_id,)
    ).fetchone()["custom"]:
        raise RuntimeError(STARTER_CATALOG_UNCHANGEABLE)


def _describe_variation(connection: sqlite3.Connection, variation_id: int) -> dict[str, Any]:
    return next(variation for exercise in _custom_exercise_rows(connection)
                for variation in exercise["variations"] if variation["id"] == variation_id)


def _rename_variation(connection: sqlite3.Connection, variation_id: int, name: object) -> None:
    clean_name = clean_variation_name(name)
    exercise_id = connection.execute(
        "SELECT exercise_id FROM exercise_variations WHERE id = ?", (variation_id,)
    ).fetchone()["exercise_id"]
    require_free_variation_name(connection, exercise_id, clean_name, variation_id)
    # Workout Exercises keep the name they were recorded with.
    connection.execute("UPDATE exercise_variations SET name = ? WHERE id = ?", (clean_name, variation_id))


def _delete_variation(connection: sqlite3.Connection, variation_id: int) -> None:
    exercise_id = connection.execute(
        "SELECT exercise_id FROM exercise_variations WHERE id = ?", (variation_id,)
    ).fetchone()["exercise_id"]
    # A never-used Variation's Exercise Configurations are never used either.
    connection.execute("DELETE FROM gym_exercise_profiles WHERE variation_id = ?", (variation_id,))
    connection.execute("DELETE FROM variation_equipment WHERE variation_id = ?", (variation_id,))
    connection.execute("DELETE FROM exercise_variations WHERE id = ?", (variation_id,))
    connection.execute(
        """DELETE FROM exercises WHERE id = ?
           AND NOT EXISTS (SELECT 1 FROM exercise_variations WHERE exercise_id = exercises.id)""",
        (exercise_id,),
    )


MANAGED_KINDS["variation"] = ManagedKind(
    table="exercise_variations",
    missing="Exercise variation not found.",
    used_sql="SELECT 1 FROM workout_exercises WHERE variation_id = ? LIMIT 1",
    describe=_describe_variation,
    rename=_rename_variation,
    delete=_delete_variation,
    require_changeable=_require_custom_variation,
)


def _require_custom_exercise(connection: sqlite3.Connection, exercise_id: int) -> None:
    # Startup seeding would recreate a renamed starter Exercise.
    if _has_starter_variations(connection, exercise_id):
        raise RuntimeError(STARTER_CATALOG_UNCHANGEABLE)


def _rename_exercise(connection: sqlite3.Connection, exercise_id: int, name: object) -> None:
    if not isinstance(name, str):
        raise ValueError("Exercise name must be text.")
    clean_name = " ".join(name.split())
    if not clean_name:
        raise ValueError("Exercise name is required.")
    if len(clean_name) > 80:
        raise ValueError("Exercise name must be 80 characters or fewer.")
    taken = connection.execute(
        "SELECT name FROM exercises WHERE name = ? AND id IS NOT ?", (clean_name, exercise_id),
    ).fetchone()
    if taken:
        raise RuntimeError(f"An exercise named {taken['name']} already exists.")
    # Workout Exercises keep the name they were recorded with.
    connection.execute("UPDATE exercises SET name = ? WHERE id = ?", (clean_name, exercise_id))


# An Exercise is never Archived itself: Manage shows it archived when all its custom Variations are.
MANAGED_KINDS["exercise"] = ManagedKind(
    table="exercises",
    missing="Exercise not found.",
    used_sql="SELECT 1 FROM workout_exercises we JOIN exercise_variations v ON v.id = we.variation_id"
             " WHERE v.exercise_id = ? LIMIT 1",
    describe=lambda connection, exercise_id: next(
        exercise for exercise in _custom_exercise_rows(connection) if exercise["id"] == exercise_id
    ),
    rename=_rename_exercise,
    require_changeable=_require_custom_exercise,
)


def clean_muscle_groups(groups: object) -> list[str]:
    """Validate optional intentional targets and return them in the fixed display order."""
    if not isinstance(groups, (list, tuple)) or any(
        not isinstance(group, str) or group not in MUSCLE_GROUPS for group in groups
    ):
        raise ValueError("Muscle Groups must be a list of the offered choices.")
    if len(set(groups)) != len(groups):
        raise ValueError("Muscle Groups must be unique.")
    return [group for group in MUSCLE_GROUPS if group in groups]


def muscle_groups_for_variation(connection: sqlite3.Connection, variation_id: int) -> list[str]:
    groups = {row["muscle_group"] for row in connection.execute(
        "SELECT muscle_group FROM variation_muscle_groups WHERE variation_id = ?", (variation_id,),
    )}
    return [group for group in MUSCLE_GROUPS if group in groups]


def set_variation_muscle_groups(
    connection: sqlite3.Connection, variation_id: int, muscle_groups: object,
) -> dict[str, Any]:
    """Replace or clear a Custom Exercise Variation's intentional targets; recorded Sets stay."""
    groups = clean_muscle_groups(muscle_groups)
    spec = MANAGED_KINDS["variation"]
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        _require_managed_item(connection, spec, variation_id)
        connection.execute("DELETE FROM variation_muscle_groups WHERE variation_id = ?", (variation_id,))
        connection.executemany(
            "INSERT INTO variation_muscle_groups(variation_id, muscle_group) VALUES (?, ?)",
            [(variation_id, group) for group in groups],
        )
        return spec.describe(connection, variation_id)


def set_variation_equipment(
    connection: sqlite3.Connection, variation_id: int, equipment: object,
) -> dict[str, Any]:
    """Replace a custom Variation's ordered Equipment list. Only unused values can be removed."""
    clean_equipment = clean_equipment_list(equipment)
    spec = MANAGED_KINDS["variation"]
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        _require_managed_item(connection, spec, variation_id)
        current = [row["equipment"] for row in connection.execute(
            "SELECT equipment FROM variation_equipment WHERE variation_id = ? ORDER BY position",
            (variation_id,),
        )]
        removed = [value for value in current if value not in clean_equipment]
        for value in removed:
            if connection.execute(
                """SELECT 1 FROM workout_exercises
                   WHERE variation_id = ? AND equipment_snapshot = ? LIMIT 1""",
                (variation_id, value),
            ).fetchone():
                raise RuntimeError(f"{value} is used in recorded workouts, so it cannot be removed.")
            if connection.execute(
                """SELECT 1 FROM gym_exercise_profiles p
                   JOIN routine_exercises re ON re.profile_id = p.id
                   WHERE p.variation_id = ? AND p.equipment = ? LIMIT 1""",
                (variation_id, value),
            ).fetchone():
                raise RuntimeError(f"{value} is used in a routine, so it cannot be removed.")
            # Configurations of an unused Equipment value are never used either.
            connection.execute(
                "DELETE FROM gym_exercise_profiles WHERE variation_id = ? AND equipment = ?",
                (variation_id, value),
            )
        connection.execute("DELETE FROM variation_equipment WHERE variation_id = ?", (variation_id,))
        connection.executemany(
            "INSERT INTO variation_equipment(variation_id, equipment, position) VALUES (?, ?, ?)",
            [(variation_id, value, position) for position, value in enumerate(clean_equipment)],
        )
        return spec.describe(connection, variation_id)


def manage_overview(connection: sqlite3.Connection) -> dict[str, Any]:
    """Gyms, Exercise Configurations and Custom Exercise Variations (grouped by Exercise),
    each marked archived and used."""
    return {
        "gyms": _gym_rows(connection),
        "configurations": _configuration_rows(connection),
        "exercises": _custom_exercise_rows(connection),
        "muscle_groups": list(MUSCLE_GROUPS),
    }


def _managed_kind(kind: str, action: str) -> ManagedKind:
    spec = MANAGED_KINDS.get(kind)
    if not spec or not (spec.rename if action == "rename" else spec.delete):
        raise LookupError(f"Cannot {action} {kind} items.")
    return spec


def _require_managed_item(connection: sqlite3.Connection, spec: ManagedKind, item_id: int) -> None:
    if type(item_id) is not int or not 1 <= item_id <= 9223372036854775807 or not connection.execute(
        f"SELECT 1 FROM {spec.table} WHERE id = ?", (item_id,)
    ).fetchone():
        raise LookupError(spec.missing)
    if spec.require_changeable:
        spec.require_changeable(connection, item_id)


def rename_item(connection: sqlite3.Connection, kind: str, item_id: int, name: object) -> dict[str, Any]:
    spec = _managed_kind(kind, "rename")
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        _require_managed_item(connection, spec, item_id)
        spec.rename(connection, item_id, name)
        return spec.describe(connection, item_id)


def remove_item(connection: sqlite3.Connection, kind: str, item_id: int) -> dict[str, str]:
    """Delete a never-used item or archive a used one, deciding inside the transaction."""
    spec = _managed_kind(kind, "remove")
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        _require_managed_item(connection, spec, item_id)
        if not connection.execute(spec.used_sql, (item_id,)).fetchone():
            spec.delete(connection, item_id)
            return {"outcome": "deleted"}
        if spec.before_archive:
            spec.before_archive(connection, item_id)
        connection.execute(
            f"UPDATE {spec.table} SET archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP) WHERE id = ?",
            (item_id,),
        )
        return {"outcome": "archived"}


def restore_item(connection: sqlite3.Connection, kind: str, item_id: int) -> dict[str, Any]:
    spec = _managed_kind(kind, "restore")
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        _require_managed_item(connection, spec, item_id)
        connection.execute(f"UPDATE {spec.table} SET archived_at = NULL WHERE id = ?", (item_id,))
        return spec.describe(connection, item_id)
