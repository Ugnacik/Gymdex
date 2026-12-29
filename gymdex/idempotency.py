"""One durable answer per route and request id for retried workout additions."""

import json
import sqlite3
from collections.abc import Callable

# A phone's outbox can wait offline for days.
REQUEST_RESULT_DAYS = 30
Create = Callable[[sqlite3.Connection], dict]


def once(route: str, payload: dict, create: Create) -> Create:
    """Wrap a create that uses the supplied transaction without committing it.

    A retry after a lost response must receive the original ids and values,
    even across restarts. Clients without a usable id still add on every tap.
    """
    request_id = payload.get("request_id")

    def run(connection: sqlite3.Connection) -> dict:
        with connection:
            # Acquire the writer before looking up the answer. A concurrent retry
            # then sees the first create's commit, or can proceed after a rollback.
            connection.execute("BEGIN IMMEDIATE")
            if not isinstance(request_id, str) or not 0 < len(request_id) <= 512:
                return create(connection)

            key = (route, request_id)
            saved = connection.execute(
                "SELECT answer FROM request_results WHERE route = ? AND request_id = ?", key,
            ).fetchone()
            if saved is not None:
                return json.loads(saved[0])

            answer = create(connection)
            connection.execute(
                "INSERT INTO request_results (route, request_id, answer) VALUES (?, ?, ?)",
                (*key, json.dumps(answer)),
            )
            connection.execute(
                "DELETE FROM request_results WHERE created_at < datetime('now', ?)",
                (f"-{REQUEST_RESULT_DAYS} days",),
            )
            return answer

    return run
