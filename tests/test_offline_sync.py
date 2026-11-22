import io
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from gymdex import db
from gymdex.server import GymdexHandler


class OfflineSyncTests(unittest.TestCase):
    """What the phone's outbox relies on: idempotent adds and finish, and full entries in answers."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / 'offline.sqlite3'
        self.connection = db.connect(self.path)
        db.initialize(self.connection)
        self.gym = db.create_gym(self.connection, 'Home')
        catalog = db.catalog_for_gym(self.connection, self.gym['id'])['catalog']
        self.curl = next(v for v in catalog if (v['exercise_name'], v['variation_name']) == ('Biceps Curl', 'Standing'))
        self.workout = db.start_workout(self.connection, self.gym['id'])

    def tearDown(self):
        self.connection.close()
        self.directory.cleanup()

    def request(self, method, path, payload=None):
        handler = object.__new__(GymdexHandler)
        handler.server = SimpleNamespace(db_path=self.path)
        handler.path = path
        body = json.dumps(payload if payload is not None else {}).encode()
        handler.headers = {'Content-Length': str(len(body))}
        handler.rfile = io.BytesIO(body)
        response = []
        handler._json = lambda data, status=200: response.append((int(status), data))
        getattr(handler, f'do_{method}')()
        return response[0]

    def add_curl(self, request_id='outbox-1'):
        return self.request('POST', f"/api/workouts/{self.workout['id']}/exercises", {
            'variation_id': self.curl['id'], 'equipment': 'Dumbbell', 'manufacturer': '', 'label': '', 'request_id': request_id})

    def set_count(self, exercise_id):
        return self.connection.execute(
            'SELECT COUNT(*) FROM workout_sets WHERE workout_exercise_id = ?', (exercise_id,)).fetchone()[0]

    def test_add_exercise_answers_with_the_entry_as_bootstrap_shows_it(self):
        status, added = self.add_curl()
        self.assertEqual(status, 201)
        entry = added['entry']
        self.assertEqual(entry['id'], added['id'])
        self.assertEqual(entry['exercise_name'], 'Biceps Curl')
        for key in ('sets', 'previous_sets', 'record_bests', 'records', 'tracking_type', 'assisted'):
            self.assertIn(key, entry)
        bootstrap = db.bootstrap(self.connection)['workout_exercises']
        self.assertEqual(entry, next(item for item in bootstrap if item['id'] == added['id']))

    def test_add_set_with_a_request_id_adds_once_and_keeps_the_values_the_phone_showed(self):
        _, added = self.add_curl()
        route = f"/api/workout-exercises/{added['id']}/sets"
        payload = {'weight': 12.5, 'result': 10, 'side': 'right', 'set_type': 'warmup', 'request_id': 'outbox-2'}
        first = self.request('POST', route, payload)
        again = self.request('POST', route, payload)
        self.assertEqual(first, again)
        self.assertEqual(first[0], 201)
        self.assertEqual(self.set_count(added['id']), 2)
        saved = first[1]
        self.assertEqual((saved['weight'], saved['result'], saved['side'], saved['set_type'], bool(saved['completed'])),
                         (12.5, 10, 'right', 'warmup', False))

    def test_a_retry_after_a_server_restart_is_still_answered_once(self):
        import importlib
        from gymdex import server
        _, added = self.add_curl()
        route = f"/api/workout-exercises/{added['id']}/sets"
        first = self.request('POST', route, {'request_id': 'before-restart'})
        importlib.reload(server)  # A new server process remembers nothing in memory.
        try:
            handler = object.__new__(server.GymdexHandler)
            handler.server = SimpleNamespace(db_path=self.path)
            handler.path = route
            body = json.dumps({'request_id': 'before-restart'}).encode()
            handler.headers = {'Content-Length': str(len(body))}
            handler.rfile = io.BytesIO(body)
            again = []
            handler._json = lambda data, status=200: again.append((int(status), data))
            handler.do_POST()
        finally:
            importlib.reload(server)
        self.assertEqual(again[0], first)
        self.assertEqual(self.set_count(added['id']), 2)

    def crash_after_remember(self, method, path, payload):
        """A request whose create and remembered answer never committed together."""
        from gymdex import server
        original = server.db.remember_request_result

        def crash(connection, *args):
            original(connection, *args)
            raise sqlite3.OperationalError('disk I/O error')

        server.db.remember_request_result = crash
        try:
            with self.assertRaises(sqlite3.OperationalError):
                self.request(method, path, payload)
        finally:
            server.db.remember_request_result = original

    def test_a_crash_before_the_answer_is_remembered_does_not_duplicate_a_set(self):
        _, added = self.add_curl()
        route = f"/api/workout-exercises/{added['id']}/sets"
        payload = {'request_id': 'lost-answer'}
        self.crash_after_remember('POST', route, payload)
        self.assertEqual(self.set_count(added['id']), 1)
        self.assertIsNone(self.connection.execute(
            "SELECT 1 FROM request_results WHERE request_id = ?", ('lost-answer',)).fetchone())
        status, _ = self.request('POST', route, payload)
        self.assertEqual(status, 201)
        self.assertEqual(self.set_count(added['id']), 2)

    def test_a_crash_before_the_answer_is_remembered_does_not_duplicate_an_exercise(self):
        route = f"/api/workouts/{self.workout['id']}/exercises"
        payload = {
            'variation_id': self.curl['id'], 'equipment': 'Dumbbell',
            'manufacturer': '', 'label': '', 'request_id': 'lost-exercise',
        }
        self.crash_after_remember('POST', route, payload)
        count = self.connection.execute(
            'SELECT COUNT(*) FROM workout_exercises WHERE workout_id = ?', (self.workout['id'],)).fetchone()[0]
        self.assertEqual(count, 0)
        status, added = self.request('POST', route, payload)
        self.assertEqual(status, 201)
        count = self.connection.execute(
            'SELECT COUNT(*) FROM workout_exercises WHERE workout_id = ?', (self.workout['id'],)).fetchone()[0]
        self.assertEqual(count, 1)
        self.assertEqual(added['id'], added['entry']['id'])

    def test_add_set_without_values_still_copies_the_set_above(self):
        _, added = self.add_curl()
        set_id = added['entry']['sets'][0]['id']
        db.update_set(self.connection, set_id, {'weight': 14, 'result': 9, 'completed': True})
        status, copy = self.request('POST', f"/api/workout-exercises/{added['id']}/sets", {})
        self.assertEqual(status, 201)
        self.assertEqual((copy['weight'], copy['result'], bool(copy['completed'])), (14, 9, False))

    def test_add_set_rejects_bad_values_and_adds_nothing(self):
        _, added = self.add_curl()
        route = f"/api/workout-exercises/{added['id']}/sets"
        for payload in ({'side': 'middle'}, {'set_type': 'giant'}, {'result': -1}, {'weight': 'heavy'}):
            status, _ = self.request('POST', route, {**payload, 'request_id': json.dumps(payload)})
            self.assertEqual(status, 400, payload)
        self.assertEqual(self.set_count(added['id']), 1)

    def test_finishing_twice_is_fine_and_unknown_workouts_still_fail(self):
        route = f"/api/workouts/{self.workout['id']}/complete"
        self.assertEqual(self.request('POST', route)[0], 200)
        self.assertEqual(self.request('POST', route)[0], 200)
        self.assertIsNone(db.bootstrap(self.connection)['active_workout'])
        self.assertEqual(self.request('POST', '/api/workouts/999/complete')[0], 404)

    def test_a_queued_finish_keeps_the_time_it_was_finished_on_the_phone(self):
        self.connection.execute(
            "UPDATE workouts SET started_at = '2026-11-01 17:00:00' WHERE id = ?", (self.workout['id'],))
        self.connection.commit()
        route = f"/api/workouts/{self.workout['id']}/complete"
        self.assertEqual(self.request('POST', route, {'finished_at': 'soon'})[0], 400)
        self.assertEqual(self.request('POST', route, {'finished_at': 18})[0], 400)
        self.assertEqual(self.request('POST', route, {'finished_at': '2026-11-01T18:15:00+01:00'})[0], 200)
        completed_at = lambda workout_id: self.connection.execute(
            "SELECT completed_at FROM workouts WHERE id = ?", (workout_id,)).fetchone()[0]
        self.assertEqual(completed_at(self.workout['id']), '2026-11-01 17:15:00')
        # A finish time before the start, or in the future, is kept between the start and now.
        early = db.start_workout(self.connection, self.gym['id'])
        self.request('POST', f"/api/workouts/{early['id']}/complete", {'finished_at': '2000-01-01T00:00:00Z'})
        self.assertEqual(completed_at(early['id']), early['started_at'])
        late = db.start_workout(self.connection, self.gym['id'])
        self.request('POST', f"/api/workouts/{late['id']}/complete", {'finished_at': '2999-01-01T00:00:00Z'})
        self.assertLess(completed_at(late['id']), '2999')

    def test_change_machine_and_replace_answer_with_the_entry(self):
        _, added = self.add_curl()
        base = f"/api/workouts/{self.workout['id']}/exercises/{added['id']}"
        status, changed = self.request('PUT', f'{base}/configuration', {'equipment': 'Cable', 'manufacturer': '', 'label': ''})
        self.assertEqual(status, 200)
        self.assertEqual(changed['entry']['equipment'], 'Cable')
        catalog = db.catalog_for_gym(self.connection, self.gym['id'])['catalog']
        plank = next(v for v in catalog if (v['exercise_name'], v['variation_name']) == ('Plank', 'Front Plank'))
        status, replaced = self.request('PUT', f'{base}/replace', {
            'variation_id': plank['id'], 'equipment': 'Bodyweight', 'manufacturer': '', 'label': ''})
        self.assertEqual(status, 200, replaced)
        self.assertEqual(replaced['entry']['variation_name'], 'Front Plank')
        self.assertEqual(replaced['entry']['tracking_type'], 'duration')


if __name__ == '__main__':
    unittest.main()
