import io
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from gymdex import db
from gymdex.server import GymdexHandler


class RoutineTests(unittest.TestCase):
    """A Routine is a saved plan of Exercise Configurations and set counts for one Gym."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / 'routines.sqlite3'
        self.connection = db.connect(self.path)
        db.initialize(self.connection)
        self.home = db.create_gym(self.connection, 'Home')
        self.other = db.create_gym(self.connection, 'Other')
        catalog = db.catalog_for_gym(self.connection, self.home['id'])['catalog']
        self.press = next(v for v in catalog if (v['exercise_name'], v['variation_name']) == ('Bench Press', 'Standard'))
        self.plank = next(v for v in catalog if v['exercise_name'] == 'Plank')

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

    def completed_workout(self, gym=None, sets=((60, 5, True), (60, 5, True), (60, 4, False))):
        """A completed workout with Bench Press (Rack 1) and Plank at the gym."""
        workout = db.start_workout(self.connection, (gym or self.home)['id'])
        press = db.add_workout_exercise(self.connection, workout['id'], self.press['id'], 'Barbell', '', 'Rack 1')
        plank = db.add_workout_exercise(self.connection, workout['id'], self.plank['id'], 'Bodyweight')
        slot = db.sets_for_exercise(self.connection, press['id'])[0]
        for index, (weight, result, completed) in enumerate(sets):
            if index:
                slot = db.add_set(self.connection, press['id'])
            db.update_set(self.connection, slot['id'], {'weight': weight, 'result': result, 'completed': completed})
        db.complete_workout(self.connection, workout['id'])
        return workout, press, plank

    def profile_id(self, label='Rack 1', variation=None, gym=None):
        return self.connection.execute(
            'SELECT id FROM gym_exercise_profiles WHERE gym_id = ? AND variation_id = ? AND label = ?',
            ((gym or self.home)['id'], (variation or self.press)['id'], label),
        ).fetchone()['id']

    def summary(self, routine):
        return [(item['exercise_name'], item['label'], item['set_count']) for item in routine['exercises']]

    # Migration 5

    def test_catalog_exercise_can_be_planned_before_the_first_workout(self):
        routine = db.create_routine(self.connection, self.home['id'], 'First plan')
        status, saved = self.request('POST', f"/api/routines/{routine['id']}/exercises", {
            'variation_id': self.press['id'], 'equipment': 'Dumbbell',
            'manufacturer': '  Acme  ', 'label': ' Rack   2 ', 'set_count': 4,
        })
        self.assertEqual(status, 201)
        self.assertEqual(self.summary(saved), [('Bench Press', 'Rack 2', 4)])
        self.assertEqual(saved['exercises'][0]['manufacturer'], 'Acme')
        self.assertEqual(self.connection.execute('SELECT COUNT(*) FROM workouts').fetchone()[0], 0)
        started = db.start_routine(self.connection, routine['id'])
        self.assertEqual(len(db.bootstrap(self.connection)['workout_exercises'][0]['sets']), 4)
        self.assertEqual(started['gym_id'], self.home['id'])

    def test_catalog_append_reuses_the_configuration_and_keeps_existing_plan(self):
        routine = db.create_routine(self.connection, self.home['id'], 'Plan')
        db.add_routine_exercise(self.connection, routine['id'], self.press['id'], 'Barbell')
        saved = db.add_routine_exercise(self.connection, routine['id'], self.press['id'], 'Barbell', set_count=1)
        self.assertEqual([e['set_count'] for e in saved['exercises']], [3, 1])
        self.assertEqual(len({e['profile_id'] for e in saved['exercises']}), 1)

    def test_invalid_catalog_appends_leave_the_plan_and_configurations_unchanged(self):
        routine = db.create_routine(self.connection, self.home['id'], 'Plan')
        for change in ({'equipment': 'Rope'}, {'variation_id': 999999},
                       {'set_count': True}, {'set_count': 0}, {'set_count': 21}):
            payload = dict(variation_id=self.press['id'], equipment='Barbell')
            payload.update(change)
            with self.subTest(change=change):
                status, _ = self.request('POST', f"/api/routines/{routine['id']}/exercises", payload)
                self.assertIn(status, (400, 404))
                self.assertEqual(db.routines_for_gym(self.connection, self.home['id'])['routines'][0]['exercises'], [])
                self.assertEqual(self.connection.execute('SELECT COUNT(*) FROM gym_exercise_profiles').fetchone()[0], 0)

    def test_archived_gym_or_variation_cannot_be_added_from_the_catalog(self):
        routine = db.create_routine(self.connection, self.home['id'], 'Plan')
        self.connection.execute("UPDATE gyms SET archived_at = CURRENT_TIMESTAMP WHERE id = ?", (self.home['id'],))
        self.connection.commit()
        with self.assertRaises(RuntimeError):
            db.add_routine_exercise(self.connection, routine['id'], self.press['id'], 'Barbell')
        db.restore_item(self.connection, 'gym', self.home['id'])
        self.connection.execute("UPDATE exercise_variations SET archived_at = CURRENT_TIMESTAMP WHERE id = ?", (self.press['id'],))
        self.connection.commit()
        with self.assertRaises(RuntimeError):
            db.add_routine_exercise(self.connection, routine['id'], self.press['id'], 'Barbell')
        self.assertEqual(self.connection.execute('SELECT COUNT(*) FROM gym_exercise_profiles').fetchone()[0], 0)

    def test_append_handles_positions_left_by_deleted_configurations(self):
        routine = db.create_routine(self.connection, self.home['id'], 'Plan')
        first = db.add_routine_exercise(self.connection, routine['id'], self.press['id'], 'Barbell')
        db.add_routine_exercise(self.connection, routine['id'], self.plank['id'], 'Bodyweight')
        db.remove_item(self.connection, 'configuration', first['exercises'][0]['profile_id'])
        saved = db.add_routine_exercise(self.connection, routine['id'], self.press['id'], 'Dumbbell')
        self.assertEqual([e['position'] for e in saved['exercises']], [1, 2])
        self.assertEqual([e['equipment'] for e in saved['exercises']], ['Bodyweight', 'Dumbbell'])

    def test_full_routine_refuses_a_new_configuration(self):
        routine = db.create_routine(self.connection, self.home['id'], 'Plan')
        saved = db.add_routine_exercise(self.connection, routine['id'], self.press['id'], 'Barbell')
        db.update_routine(self.connection, routine['id'], {'exercises': [
            {'profile_id': saved['exercises'][0]['profile_id'], 'set_count': 1}] * 50})
        with self.assertRaises(ValueError):
            db.add_routine_exercise(self.connection, routine['id'], self.plank['id'], 'Bodyweight')
        self.assertEqual(self.connection.execute('SELECT COUNT(*) FROM gym_exercise_profiles').fetchone()[0], 1)

    def test_version_four_database_gains_empty_routine_tables_and_keeps_its_workouts(self):
        workout, _, _ = self.completed_workout()
        self.connection.execute('DROP TABLE routine_exercises')
        self.connection.execute('DROP TABLE routines')
        self.connection.execute('PRAGMA user_version = 4')
        self.connection.commit()

        db.initialize(self.connection)
        db.initialize(self.connection)

        self.assertEqual(self.connection.execute('PRAGMA user_version').fetchone()[0], 15)
        self.assertEqual(db.routines_for_gym(self.connection, self.home['id'])['routines'], [])
        self.assertEqual(db.workout_history(self.connection)['workouts'][0]['id'], workout['id'])

    def test_routine_rows_refuse_invalid_set_counts_and_unknown_parents(self):
        routine = db.create_routine(self.connection, self.home['id'], 'Push')
        self.completed_workout()
        profile = self.profile_id()
        for set_count in (0, 21):
            with self.subTest(set_count=set_count), self.assertRaises(sqlite3.IntegrityError):
                self.connection.execute(
                    'INSERT INTO routine_exercises(routine_id, position, profile_id, set_count) VALUES (?, 1, ?, ?)',
                    (routine['id'], profile, set_count))
        self.connection.rollback()
        with self.assertRaises(sqlite3.IntegrityError):
            self.connection.execute('INSERT INTO routines(gym_id, name) VALUES (9999, ?)', ('Ghost',))
        self.connection.rollback()

    # Creating and editing

    def test_a_routine_is_created_empty_for_a_gym_and_listed_after_the_others(self):
        db.create_routine(self.connection, self.home['id'], '  Pull   day ')
        created = db.create_routine(self.connection, self.home['id'], 'Legs')
        db.create_routine(self.connection, self.other['id'], 'Elsewhere')
        self.assertEqual((created['gym_id'], created['name'], created['exercises']), (self.home['id'], 'Legs', []))
        routines = db.routines_for_gym(self.connection, self.home['id'])['routines']
        self.assertEqual([routine['name'] for routine in routines], ['Pull day', 'Legs'])

    # Order

    def names(self, gym=None):
        return [item['name'] for item in db.routines_for_gym(self.connection, (gym or self.home)['id'])['routines']]

    def test_version_twelve_routines_keep_their_name_order_per_gym(self):
        for gym, name in ((self.home, 'Push'), (self.other, 'Zed'), (self.home, 'arms'), (self.other, 'Alpha'), (self.home, 'Legs')):
            db.create_routine(self.connection, gym['id'], name)
        self.connection.execute('ALTER TABLE routines DROP COLUMN position')
        self.connection.execute('PRAGMA user_version = 12')
        self.connection.commit()

        db.initialize(self.connection)
        db.initialize(self.connection)

        self.assertEqual(self.names(), ['arms', 'Legs', 'Push'])
        self.assertEqual(self.names(self.other), ['Alpha', 'Zed'])
        # A routine created afterwards goes last, not in name order.
        db.create_routine(self.connection, self.home['id'], 'Back')
        self.assertEqual(self.names(), ['arms', 'Legs', 'Push', 'Back'])

    def test_moving_a_routine_reorders_only_its_gym_and_persists(self):
        push, pull, legs = (db.create_routine(self.connection, self.home['id'], name) for name in ('Push', 'Pull', 'Legs'))
        db.create_routine(self.connection, self.other['id'], 'Elsewhere')
        db.create_routine(self.connection, self.other['id'], 'Later')
        moved = db.update_routine(self.connection, legs['id'], {'position': 1})
        self.assertEqual((moved['id'], moved['name']), (legs['id'], 'Legs'))
        self.assertEqual(self.names(), ['Legs', 'Push', 'Pull'])
        db.update_routine(self.connection, legs['id'], {'position': 3})
        self.assertEqual(self.names(), ['Push', 'Pull', 'Legs'])
        self.assertEqual(self.names(self.other), ['Elsewhere', 'Later'])
        # A gap left by a delete does not matter, and the start screen follows the same order.
        db.delete_routine(self.connection, push['id'])
        db.update_routine(self.connection, legs['id'], {'position': 1})
        self.assertEqual(self.names(), ['Legs', 'Pull'])
        self.assertEqual([item['name'] for item in db.bootstrap(self.connection)['routines']],
                         ['Legs', 'Pull', 'Elsewhere', 'Later'])
        db.create_routine(self.connection, self.home['id'], 'New')
        self.assertEqual(self.names(), ['Legs', 'Pull', 'New'])

    def test_a_move_outside_the_gyms_routines_is_refused_and_changes_nothing(self):
        first = db.create_routine(self.connection, self.home['id'], 'First')
        db.create_routine(self.connection, self.home['id'], 'Second')
        for position in (0, 3, '1', 1.0, None, True):
            with self.subTest(position=position), self.assertRaises(ValueError):
                db.update_routine(self.connection, first['id'], {'position': position, 'name': 'Renamed'})
        self.assertEqual(self.names(), ['First', 'Second'])

    def test_routine_names_are_required_short_and_unique_per_gym_ignoring_case(self):
        db.create_routine(self.connection, self.home['id'], 'Push')
        for name, error in (('  ', ValueError), ('x' * 81, ValueError), (7, ValueError), ('push', RuntimeError)):
            with self.subTest(name=name), self.assertRaises(error):
                db.create_routine(self.connection, self.home['id'], name)
        self.assertEqual(db.create_routine(self.connection, self.other['id'], 'Push')['name'], 'Push')
        with self.assertRaises(LookupError):
            db.create_routine(self.connection, 9999, 'Push')

    def test_an_empty_completed_workout_saves_as_an_empty_routine_and_an_empty_routine_starts_empty(self):
        empty = db.start_workout(self.connection, self.home['id'])
        db.complete_workout(self.connection, empty['id'])
        saved = db.save_workout_as_routine(self.connection, empty['id'], 'Rest day')
        self.assertEqual((saved['exercises'], saved['skipped']), ([], 0))
        started = db.start_routine(self.connection, saved['id'])
        self.assertEqual(started['gym_id'], self.home['id'])
        self.assertEqual(db.bootstrap(self.connection)['workout_exercises'], [])
        db.cancel_workout(self.connection, started['id'])
        created = db.create_routine(self.connection, self.other['id'], 'Blank')
        from_blank = db.start_routine(self.connection, created['id'])
        self.assertEqual(from_blank['gym_id'], self.other['id'])
        self.assertEqual(db.bootstrap(self.connection)['workout_exercises'], [])

    def test_saving_a_workout_as_a_routine_keeps_configurations_in_order_with_completed_set_counts(self):
        workout, _, _ = self.completed_workout()
        routine = db.save_workout_as_routine(self.connection, workout['id'], 'Monday')
        self.assertEqual(routine['skipped'], 0)
        self.assertEqual(routine['gym_id'], self.home['id'])
        # Two of three press sets were completed; the plank had none, so it keeps one slot.
        self.assertEqual(self.summary(routine), [('Bench Press', 'Rack 1', 2), ('Plank', '', 1)])
        self.assertEqual([item['position'] for item in routine['exercises']], [1, 2])
        self.assertEqual(routine['exercises'][0]['profile_id'], self.profile_id())
        # The source workout stays as it was.
        self.assertEqual(len(db.completed_workout(self.connection, workout['id'])['workout_exercises']), 2)

    def test_saving_as_a_routine_skips_archived_configurations_and_refuses_archived_gyms_and_active_workouts(self):
        workout, _, _ = self.completed_workout()
        db.remove_item(self.connection, 'configuration', self.profile_id())
        routine = db.save_workout_as_routine(self.connection, workout['id'], 'Core')
        self.assertEqual((routine['skipped'], self.summary(routine)), (1, [('Plank', '', 1)]))
        active = db.start_workout(self.connection, self.other['id'])
        with self.assertRaises(LookupError):
            db.save_workout_as_routine(self.connection, active['id'], 'Active')
        db.cancel_workout(self.connection, active['id'])
        db.remove_item(self.connection, 'gym', self.home['id'])
        with self.assertRaisesRegex(RuntimeError, 'Home is archived'):
            db.save_workout_as_routine(self.connection, workout['id'], 'Later')

    def test_saving_under_a_taken_name_says_which_routine_has_it(self):
        workout, _, _ = self.completed_workout()
        taken = db.create_routine(self.connection, self.home['id'], 'Back & Biceps')
        with self.assertRaises(db.RoutineNameTaken) as caught:
            db.save_workout_as_routine(self.connection, workout['id'], 'back & BICEPS')
        self.assertEqual(str(caught.exception), 'Home already has a routine named Back & Biceps.')
        self.assertEqual(caught.exception.routine, {'id': taken['id'], 'name': 'Back & Biceps'})
        status, body = self.request('POST', f"/api/history/{workout['id']}/routine", {'name': 'back & biceps'})
        self.assertEqual((status, body), (409, {'error': 'Home already has a routine named Back & Biceps.',
                                                'existing_routine': {'id': taken['id'], 'name': 'Back & Biceps'}}))

    def test_replacing_a_routine_keeps_its_id_name_and_place_and_swaps_its_exercises(self):
        workout, _, _ = self.completed_workout()
        db.create_routine(self.connection, self.home['id'], 'Arms')
        old = db.create_routine(self.connection, self.home['id'], 'Back & Biceps', [
            {'profile_id': self.profile_id('', self.plank), 'set_count': 5}])
        db.create_routine(self.connection, self.home['id'], 'Legs')
        db.create_routine(self.connection, self.other['id'], 'Back & Biceps')
        # A workout started from the old routine keeps what it had.
        started = db.start_routine(self.connection, old['id'])
        db.complete_workout(self.connection, started['id'])
        before = db.completed_workout(self.connection, started['id'])['workout_exercises']
        status, replaced = self.request('POST', f"/api/history/{workout['id']}/routine",
                                        {'name': 'back & biceps', 'replace': True})
        self.assertEqual(status, 200)
        self.assertTrue(replaced['replaced'])
        self.assertEqual((replaced['id'], replaced['name'], replaced['skipped']), (old['id'], 'Back & Biceps', 0))
        self.assertEqual(self.summary(replaced), [('Bench Press', 'Rack 1', 2), ('Plank', '', 1)])
        routines = db.routines_for_gym(self.connection, self.home['id'])['routines']
        self.assertEqual([(item['id'], item['name']) for item in routines][1], (old['id'], 'Back & Biceps'))
        self.assertEqual([item['name'] for item in routines], ['Arms', 'Back & Biceps', 'Legs'])
        elsewhere = db.routines_for_gym(self.connection, self.other['id'])['routines']
        self.assertEqual([len(item['exercises']) for item in elsewhere], [0])
        self.assertEqual(db.completed_workout(self.connection, started['id'])['workout_exercises'], before)
        # Replacing again gives the same routine, not a second one.
        again = db.save_workout_as_routine(self.connection, workout['id'], 'Back & Biceps', replace=True)
        self.assertEqual((again['id'], self.summary(again)), (old['id'], self.summary(replaced)))
        self.assertEqual(len(db.routines_for_gym(self.connection, self.home['id'])['routines']), 3)

    def test_replace_without_a_routine_of_that_name_creates_one_and_only_true_replaces(self):
        workout, _, _ = self.completed_workout()
        created = db.save_workout_as_routine(self.connection, workout['id'], 'Fresh', replace=True)
        self.assertFalse(created['replaced'])
        self.assertEqual(created['name'], 'Fresh')
        status, _ = self.request('POST', f"/api/history/{workout['id']}/routine", {'name': 'fresh', 'replace': 'yes'})
        self.assertEqual(status, 409)

    def test_a_replace_that_fails_midway_leaves_the_routine_as_it_was(self):
        workout, _, _ = self.completed_workout()
        old = db.create_routine(self.connection, self.home['id'], 'Monday', [
            {'profile_id': self.profile_id('', self.plank), 'set_count': 5}])
        original = db._replace_routine_exercises

        def fail_after_delete(connection, routine_id, exercises):
            connection.execute('DELETE FROM routine_exercises WHERE routine_id = ?', (routine_id,))
            raise sqlite3.OperationalError('disk I/O error')

        db._replace_routine_exercises = fail_after_delete
        try:
            with self.assertRaises(sqlite3.OperationalError):
                db.save_workout_as_routine(self.connection, workout['id'], 'Monday', replace=True)
        finally:
            db._replace_routine_exercises = original
        kept = db.routines_for_gym(self.connection, self.home['id'])['routines']
        self.assertEqual([(item['id'], self.summary(item)) for item in kept], [(old['id'], [('Plank', '', 5)])])

    def test_updating_a_routine_renames_it_and_replaces_its_exercises_and_set_counts(self):
        self.completed_workout()
        routine = db.create_routine(self.connection, self.home['id'], 'Push')
        press, plank = self.profile_id(), self.profile_id('', self.plank)
        updated = db.update_routine(self.connection, routine['id'], {'name': 'Push A', 'exercises': [
            {'profile_id': plank, 'set_count': 3}, {'profile_id': press, 'set_count': 5},
        ]})
        self.assertEqual(updated['name'], 'Push A')
        self.assertEqual(self.summary(updated), [('Plank', '', 3), ('Bench Press', 'Rack 1', 5)])
        reordered = db.update_routine(self.connection, routine['id'], {'exercises': [
            {'profile_id': press, 'set_count': 4}, {'profile_id': plank, 'set_count': 3}, {'profile_id': press, 'set_count': 1},
        ]})
        self.assertEqual(reordered['name'], 'Push A')
        self.assertEqual(self.summary(reordered), [('Bench Press', 'Rack 1', 4), ('Plank', '', 3), ('Bench Press', 'Rack 1', 1)])
        self.assertEqual([item['position'] for item in reordered['exercises']], [1, 2, 3])
        self.assertEqual(self.summary(db.update_routine(self.connection, routine['id'], {'exercises': []})), [])

    def test_routine_exercises_are_validated_and_must_belong_to_the_routines_gym(self):
        self.completed_workout()
        self.completed_workout(gym=self.other)
        routine = db.create_routine(self.connection, self.home['id'], 'Push')
        db.create_routine(self.connection, self.home['id'], 'Pull')
        press = self.profile_id()
        for exercises in ('x', [{'profile_id': press}], [{'profile_id': press, 'set_count': 0}],
                          [{'profile_id': press, 'set_count': 21}], [{'profile_id': press, 'set_count': True}],
                          [{'profile_id': '1', 'set_count': 1}], [{'profile_id': press, 'set_count': 1}] * 51,
                          [{'profile_id': self.profile_id(gym=self.other), 'set_count': 1}],
                          [{'profile_id': 9999, 'set_count': 1}]):
            with self.subTest(exercises=exercises), self.assertRaises(ValueError):
                db.update_routine(self.connection, routine['id'], {'exercises': exercises})
        with self.assertRaises(RuntimeError):
            db.update_routine(self.connection, routine['id'], {'name': 'PULL'})
        with self.assertRaises(LookupError):
            db.update_routine(self.connection, 9999, {'name': 'Nope'})
        self.assertEqual(db.update_routine(self.connection, routine['id'], {'name': 'push'})['name'], 'push')

    def test_deleting_a_routine_removes_it_and_its_exercises(self):
        workout, _, _ = self.completed_workout()
        routine = db.save_workout_as_routine(self.connection, workout['id'], 'Monday')
        self.assertEqual(db.delete_routine(self.connection, routine['id']), {'ok': True})
        self.assertEqual(db.routines_for_gym(self.connection, self.home['id'])['routines'], [])
        self.assertEqual(self.connection.execute('SELECT COUNT(*) FROM routine_exercises').fetchone()[0], 0)
        with self.assertRaises(LookupError):
            db.delete_routine(self.connection, routine['id'])

    def test_history_keeps_the_routine_name_after_rename_deletion_and_repeat(self):
        workout, _, _ = self.completed_workout()
        routine = db.save_workout_as_routine(self.connection, workout['id'], 'Upper 1')
        started = db.start_routine(self.connection, routine['id'])
        db.update_routine(self.connection, routine['id'], {'name': 'Monday'})
        db.delete_routine(self.connection, routine['id'])
        db.complete_workout(self.connection, started['id'])
        self.assertEqual(db.workout_history(self.connection)['workouts'][0]['routine_name'], 'Upper 1')
        self.assertEqual(db.completed_workout(self.connection, started['id'])['workout']['routine_name'], 'Upper 1')
        repeated = db.repeat_workout(self.connection, started['id'])
        db.complete_workout(self.connection, repeated['id'])
        self.assertEqual(db.workout_history(self.connection)['workouts'][0]['routine_name'], 'Upper 1')

    def test_old_workouts_only_get_unique_routine_matches(self):
        workout, _, _ = self.completed_workout()
        db.save_workout_as_routine(self.connection, workout['id'], 'Upper 1')
        other, _, _ = self.completed_workout(self.other)
        db.save_workout_as_routine(self.connection, other['id'], 'A')
        db.save_workout_as_routine(self.connection, other['id'], 'B')
        self.connection.execute('ALTER TABLE workouts DROP COLUMN routine_name')
        self.connection.execute('PRAGMA user_version = 13')
        self.connection.commit()
        db.initialize(self.connection)
        self.assertEqual(db.completed_workout(self.connection, workout['id'])['workout']['routine_name'], 'Upper 1')
        self.assertIsNone(db.completed_workout(self.connection, other['id'])['workout']['routine_name'])

    def test_supersets_follow_occurrences_and_finish_saves_the_actual_pairs_once(self):
        self.completed_workout()
        press = {'profile_id': self.profile_id(), 'set_count': 3}
        plank = {'profile_id': self.profile_id('', self.plank), 'set_count': 1}
        routine = db.create_routine(self.connection, self.home['id'], 'Pairs', [
            {**press, 'superset': 7}, {**press, 'superset': 2},
            {**plank, 'superset': 7}, {**plank, 'superset': 2},
        ])
        order = [routine['exercises'][index] for index in (1, 0, 2, 3)]
        db.update_routine(self.connection, routine['id'], {'exercises': order})
        workout = db.start_routine(self.connection, routine['id'])
        entries = db.bootstrap(self.connection)['workout_exercises']
        self.assertEqual([item['superset'] for item in entries], [2, 7, 7, 2])
        ids = [item['id'] for item in entries]
        route = f"/api/workouts/{workout['id']}/complete"
        self.assertEqual(self.request('POST', route, {'supersets': [ids[:2]]})[0], 200)
        self.assertEqual(self.request('POST', route, {'supersets': []})[0], 200)
        original = db.routines_for_gym(self.connection, self.home['id'])['routines'][0]
        self.assertEqual([item['superset'] for item in original['exercises']], [2, 7, 7, 2])
        saved = db.save_workout_as_routine(self.connection, workout['id'], 'Pairs', replace=True)
        self.assertEqual([item['superset'] for item in saved['exercises']], [1, 1, None, None])
        repeated = db.repeat_workout(self.connection, workout['id'])
        self.assertEqual([item['superset'] for item in db.bootstrap(self.connection)['workout_exercises']],
                         [1, 1, None, None])
        db.complete_workout(self.connection, repeated['id'], supersets=[])
        unpaired = db.save_workout_as_routine(self.connection, repeated['id'], 'Unpaired')
        self.assertFalse(any(item['superset'] for item in unpaired['exercises']))

    def test_incomplete_pairs_are_dropped_when_skipping_archived_exercises(self):
        workout, _, _ = self.completed_workout()
        routine = db.save_workout_as_routine(self.connection, workout['id'], 'Paired')
        db.update_routine(self.connection, routine['id'], {
            'exercises': [{**entry, 'superset': 1} for entry in routine['exercises']],
        })
        first = db.start_routine(self.connection, routine['id'])
        db.complete_workout(self.connection, first['id'])
        db.remove_item(self.connection, 'configuration', self.profile_id())
        saved = db.save_workout_as_routine(self.connection, first['id'], 'One left')
        self.assertEqual([item['superset'] for item in saved['exercises']], [None])
        db.start_routine(self.connection, routine['id'])
        self.assertEqual([item['superset'] for item in db.bootstrap(self.connection)['workout_exercises']], [None])

    def test_invalid_supersets_do_not_replace_plans_or_finish_workouts(self):
        workout, old_press, _ = self.completed_workout()
        routine = db.save_workout_as_routine(self.connection, workout['id'], 'Plan')
        item = routine['exercises'][0]
        for group, count in [(0, 2), (True, 2), ('x', 2), (1, 1), (1, 3)]:
            with self.assertRaises(ValueError):
                db.update_routine(self.connection, routine['id'], {
                    'exercises': [{**item, 'superset': group}] * count,
                })
        started = db.start_routine(self.connection, routine['id'])
        a, b = [entry['id'] for entry in db.bootstrap(self.connection)['workout_exercises']]
        for invalid in ([[a, a]], [[a, b], [b, a]], [[a, old_press['id']]], [[a]], 'bad'):
            status, _ = self.request('POST', f"/api/workouts/{started['id']}/complete", {'supersets': invalid})
            self.assertEqual(status, 400)
            self.assertEqual(db.bootstrap(self.connection)['active_workout']['id'], started['id'])

    def test_version_14_upgrade_preserves_unpaired_workouts_and_routines(self):
        workout, _, _ = self.completed_workout()
        routine = db.save_workout_as_routine(self.connection, workout['id'], 'Before')
        before = db.completed_workout(self.connection, workout['id'])
        for table in ('workout_exercises', 'routine_exercises'):
            self.connection.execute(f'ALTER TABLE {table} DROP COLUMN superset')
        self.connection.execute('PRAGMA user_version = 14')
        self.connection.commit()
        db.initialize(self.connection)
        self.assertEqual(db.completed_workout(self.connection, workout['id']), before)
        self.assertEqual(db.routines_for_gym(self.connection, self.home['id'])['routines'][0]['exercises'],
                         routine['exercises'])

    # Starting

    def test_starting_a_routine_starts_a_workout_with_its_set_count_of_empty_slots(self):
        workout, _, _ = self.completed_workout()
        routine = db.save_workout_as_routine(self.connection, workout['id'], 'Monday')
        db.update_routine(self.connection, routine['id'], {'exercises': [
            {'profile_id': self.profile_id('', self.plank), 'set_count': 1},
            {'profile_id': self.profile_id(), 'set_count': 3},
        ]})
        started = db.start_routine(self.connection, routine['id'])
        self.assertEqual((started['gym_id'], started['gym_name'], started['skipped']), (self.home['id'], 'Home', 0))
        state = db.bootstrap(self.connection)
        self.assertEqual(state['active_workout']['id'], started['id'])
        entries = state['workout_exercises']
        self.assertEqual([(entry['exercise_name'], entry['label'], entry['position']) for entry in entries],
                         [('Plank', '', 1), ('Bench Press', 'Rack 1', 2)])
        press = entries[1]
        self.assertEqual([(s['position'], s['weight'], s['result'], s['completed']) for s in press['sets']],
                         [(1, None, None, 0), (2, None, None, 0), (3, None, None, 0)])
        # Last workout references come from the last matching workout, as for any added exercise.
        self.assertEqual([(s['weight'], s['result']) for s in press['previous_sets']], [(60, 5), (60, 5)])
        self.assertEqual(self.connection.execute(
            'SELECT gym_profile_id FROM workout_exercises WHERE id = ?', (press['id'],)).fetchone()[0], self.profile_id())

    def test_starting_a_routine_uses_current_names_and_skips_archived_configurations_and_variations(self):
        sled = db.create_exercise(self.connection, 'Sled Push', 'Heavy', 'duration', ['Sled'])
        workout = db.start_workout(self.connection, self.home['id'])
        db.add_workout_exercise(self.connection, workout['id'], sled['id'], 'Sled')
        db.complete_workout(self.connection, workout['id'])
        workout, _, _ = self.completed_workout()
        routine = db.create_routine(self.connection, self.home['id'], 'Mixed')
        sled_profile = self.profile_id('', sled)
        db.update_routine(self.connection, routine['id'], {'exercises': [
            {'profile_id': sled_profile, 'set_count': 2}, {'profile_id': self.profile_id(), 'set_count': 2},
            {'profile_id': self.profile_id('', self.plank), 'set_count': 1},
        ]})
        db.remove_item(self.connection, 'variation', sled['id'])
        db.remove_item(self.connection, 'configuration', self.profile_id('', self.plank))
        listed = db.routines_for_gym(self.connection, self.home['id'])['routines'][0]
        self.assertEqual([item['archived'] for item in listed['exercises']], [True, False, True])

        started = db.start_routine(self.connection, routine['id'])

        self.assertEqual(started['skipped'], 2)
        entries = db.bootstrap(self.connection)['workout_exercises']
        self.assertEqual([(entry['exercise_name'], entry['position'], len(entry['sets'])) for entry in entries],
                         [('Bench Press', 1, 2)])

    def test_a_routine_cannot_start_during_an_active_workout_or_at_an_archived_gym(self):
        workout, _, _ = self.completed_workout()
        routine = db.save_workout_as_routine(self.connection, workout['id'], 'Monday')
        active = db.start_workout(self.connection, self.other['id'])
        with self.assertRaisesRegex(RuntimeError, 'already active'):
            db.start_routine(self.connection, routine['id'])
        db.cancel_workout(self.connection, active['id'])
        db.remove_item(self.connection, 'gym', self.home['id'])
        with self.assertRaisesRegex(RuntimeError, 'Home is archived'):
            db.start_routine(self.connection, routine['id'])
        with self.assertRaises(LookupError):
            db.start_routine(self.connection, 9999)
        self.assertIsNone(db.bootstrap(self.connection)['active_workout'])

    # Start screen and Manage

    def test_bootstrap_lists_routines_of_unarchived_gyms_for_the_start_screen(self):
        workout, _, _ = self.completed_workout()
        db.save_workout_as_routine(self.connection, workout['id'], 'Monday')
        db.create_routine(self.connection, self.other['id'], 'Empty')
        listed = db.bootstrap(self.connection)['routines']
        self.assertEqual([(item['gym_id'], item['name'], item['exercise_count']) for item in listed],
                         [(self.home['id'], 'Monday', 2), (self.other['id'], 'Empty', 0)])
        db.remove_item(self.connection, 'gym', self.home['id'])
        self.assertEqual([item['name'] for item in db.bootstrap(self.connection)['routines']], ['Empty'])

    def test_deleting_a_gym_or_configuration_in_manage_removes_it_from_routines(self):
        workout = db.start_workout(self.connection, self.other['id'])
        db.add_workout_exercise(self.connection, workout['id'], self.press['id'], 'Barbell', '', 'Rack 1')
        db.add_workout_exercise(self.connection, workout['id'], self.plank['id'], 'Bodyweight')
        db.cancel_workout(self.connection, workout['id'])
        routine = db.create_routine(self.connection, self.other['id'], 'Unused')
        db.update_routine(self.connection, routine['id'], {'exercises': [
            {'profile_id': self.profile_id(gym=self.other), 'set_count': 2},
            {'profile_id': self.profile_id('', self.plank, self.other), 'set_count': 1},
        ]})
        self.assertEqual(db.remove_item(self.connection, 'configuration', self.profile_id(gym=self.other)), {'outcome': 'deleted'})
        remaining = db.routines_for_gym(self.connection, self.other['id'])['routines'][0]
        self.assertEqual([(item['exercise_name'], item['position']) for item in remaining['exercises']], [('Plank', 1)])
        self.assertEqual(db.remove_item(self.connection, 'gym', self.other['id']), {'outcome': 'deleted'})
        self.assertEqual(self.connection.execute('SELECT COUNT(*) FROM routines').fetchone()[0], 0)

    # HTTP routes

    def test_routine_routes_create_edit_start_and_delete(self):
        workout, _, _ = self.completed_workout()
        status, saved = self.request('POST', f'/api/history/{workout["id"]}/routine', {'name': 'Monday'})
        self.assertEqual((status, saved['name'], saved['skipped']), (201, 'Monday', 0))
        self.assertEqual(self.request('POST', f'/api/history/{workout["id"]}/routine', {'name': 'monday'})[0], 409)
        self.assertEqual(self.request('POST', '/api/history/9999/routine', {'name': 'X'})[0], 404)

        status, listing = self.request('GET', f'/api/routines?gym_id={self.home["id"]}')
        self.assertEqual((status, [item['name'] for item in listing['routines']]), (200, ['Monday']))
        self.assertNotIn('configurations', listing)
        self.assertEqual(self.request('GET', '/api/routines?gym_id=x')[0], 400)
        self.assertEqual(self.request('GET', '/api/routines?gym_id=9999')[0], 404)

        status, created = self.request('POST', '/api/routines', {'gym_id': self.home['id'], 'name': 'Core'})
        self.assertEqual((status, created['exercises']), (201, []))
        self.assertEqual(self.request('POST', '/api/routines', {'gym_id': 'x', 'name': 'Core'})[0], 400)
        path = f'/api/routines/{created["id"]}'
        status, updated = self.request('PUT', path, {'name': 'Core A', 'exercises': [
            {'profile_id': self.profile_id('', self.plank), 'set_count': 3}]})
        self.assertEqual((status, updated['name'], self.summary(updated)), (200, 'Core A', [('Plank', '', 3)]))
        self.assertEqual(self.request('PUT', path, {'exercises': [{'profile_id': 1, 'set_count': 0}]})[0], 400)
        self.assertEqual(self.request('PUT', '/api/routines/9999', {'name': 'X'})[0], 404)
        self.assertEqual(self.request('PUT', path, {'position': 1})[0], 200)
        self.assertEqual(self.request('PUT', path, {'position': 3})[0], 400)
        self.assertEqual(self.names(), ['Core A', 'Monday'])

        status, started = self.request('POST', f'{path}/start')
        self.assertEqual((status, started['gym_id'], started['skipped']), (201, self.home['id'], 0))
        self.assertEqual(self.request('POST', f'{path}/start')[0], 409)
        self.request('DELETE', f'/api/workouts/{started["id"]}')

        self.assertEqual(self.request('DELETE', path), (200, {'ok': True}))
        self.assertEqual(self.request('DELETE', path)[0], 404)
        self.assertEqual(self.request('POST', '/api/routines/9999/start')[0], 404)


if __name__ == '__main__':
    unittest.main()
