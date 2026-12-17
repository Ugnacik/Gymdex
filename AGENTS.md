# Gymdex

Prioritize fast, one-handed Workout logging on a phone. Keep changes small. Ask before adding dependencies, frameworks or build steps.

Protect real Workouts. Never write to data/gymdex.sqlite3 or stop or restart port 8080 without permission. For previews use a read-only SQLite VACUUM INTO copy, set GYMDEX_DB_PATH and use ports 9091–9099. Remove only your own previews and Tailscale routes. Stop only known PIDs, never processes matched by pattern.

Work on a feature branch off main. Check and report worktrees, live status and unpublished changes. Leave others’ work alone. Merge with --no-ff and ask before cleanup.

Test affected paths. For visible changes, show phone screenshots and interaction video from copied data in ~/gymdex-screenshots/. Keep work artifacts outside Git.
