"""Last workout and earlier bests for one recorded Workout Exercise."""

from __future__ import annotations

import sqlite3
from typing import Any

from gymdex import records


# Use the saved snapshots, even if a configuration has since been edited.
# Active exercises see all completed workouts. History stops before the
# workout being viewed, with the workout id breaking ties in completion time.
# CROSS JOIN keeps SQLite looking up sets by matching exercise, avoiding a
# scan of every completed set for each candidate exercise.
_MATCHING = """
    WITH matching AS (
        SELECT past.id, w.completed_at, w.id AS workout_id, past.position
        FROM workout_exercises target
        JOIN workouts current ON current.id = target.workout_id
        CROSS JOIN workout_exercises past ON past.variation_id = target.variation_id
          AND past.equipment_snapshot = target.equipment_snapshot
          AND past.manufacturer_snapshot = target.manufacturer_snapshot
          AND past.label_snapshot = target.label_snapshot
          AND past.tracking_type_snapshot = target.tracking_type_snapshot
        JOIN workouts w ON w.id = past.workout_id AND w.gym_id = current.gym_id
        WHERE target.id = ? AND w.completed_at IS NOT NULL
          AND (current.completed_at IS NULL OR (w.completed_at, w.id) < (current.completed_at, current.id))
    )
"""
_NEWEST_FIRST = "ORDER BY m.completed_at DESC, m.workout_id DESC, m.position DESC"


def slot_layout(connection: sqlite3.Connection, exercise_id: int) -> list[dict[str, Any]]:
    """Only the last matching exercise with completed sets supplies the new slots."""
    rows = connection.execute(
        f"""{_MATCHING}
            SELECT side, set_type FROM workout_sets
            WHERE workout_exercise_id = (
                SELECT m.id FROM matching m
                WHERE EXISTS (SELECT 1 FROM workout_sets WHERE workout_exercise_id = m.id AND completed = 1)
                {_NEWEST_FIRST} LIMIT 1
            ) AND completed = 1 ORDER BY position""",
        (exercise_id,),
    )
    return [dict(row) for row in rows]


def active_references(connection: sqlite3.Connection, entry: dict) -> dict[str, Any]:
    """The latest exercise overall, the latest one per side, and bests across all of them."""
    rows = connection.execute(
        f"""{_MATCHING}
            SELECT m.id AS entry_id, s.id, s.position, s.weight, s.result,
                   s.completed, s.effort, s.side, s.set_type
            FROM matching m CROSS JOIN workout_sets s ON s.workout_exercise_id = m.id
            WHERE s.completed = 1 {_NEWEST_FIRST}, s.position""",
        (entry["id"],),
    )
    # Rows arrive newest exercise first, then in set order. An older exercise
    # can still be the latest for a side that hasn't been trained since.
    previous = []
    by_side = {"both": [], "left": [], "right": []}
    latest = {}
    sets = []
    for row in rows:
        item = dict(row)
        exercise_id = item.pop("entry_id")
        side = item["side"] or "both"
        if latest.setdefault("all", exercise_id) == exercise_id:
            previous.append(item)
        if latest.setdefault(side, exercise_id) == exercise_id:
            by_side[side].append(item)
        sets.append(item)
    return {
        "previous_sets": previous,
        "previous_by_side": by_side,
        "record_bests": records.bests(sets, entry["tracking_type"]),
    }


def earlier_bests(connection: sqlite3.Connection, entry: dict) -> dict[str, dict[str, float]]:
    """History needs the earlier bests alone, without sorting the sets by recency."""
    rows = connection.execute(
        f"""{_MATCHING}
            SELECT weight, result, side, set_type, completed FROM workout_sets
            WHERE workout_exercise_id IN (SELECT id FROM matching)
              AND completed = 1 AND set_type IS NOT 'warmup'""",
        (entry["id"],),
    )
    return records.bests((dict(row) for row in rows), entry["tracking_type"])
