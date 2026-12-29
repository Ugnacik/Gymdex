import io
import json
import math
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from gymdex import db
from gymdex.server import GymdexHandler


class SetTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / 'sets.sqlite3'
        self.connection = db.connect(self.path)
        db.initialize(self.connection)
        self.gym = db.create_gym(self.connection, 'Home')
        self.workout = db.start_workout(self.connection, self.gym['id'])
        catalog = db.catalog_for_gym(self.connection, self.gym['id'])['catalog']
        self.press = next(v for v in catalog if v['exercise_name'] == 'Bench Press' and v['variation_name'] == 'Standard')
        self.plank = next(v for v in catalog if v['tracking_type'] == 'duration')
        self.entry = self.add_exercise(self.press, 'Barbell')

    def tearDown(self):
        self.connection.close()
        self.directory.cleanup()

    def add_exercise(self, variation, equipment, manufacturer='', label=''):
        return db.add_workout_exercise(self.connection, self.workout['id'], variation['id'], equipment, manufacturer, label)

    def first_set(self, entry=None):
        return db.sets_for_exercise(self.connection, (entry or self.entry)['id'])[0]

    def save(self, item, result=8, weight=42.5, completed=True):
        return db.update_set(self.connection, item['id'], dict(result=result, weight=weight, completed=completed))

    def test_repetitions_completion_and_persistence(self):
        initial = self.first_set()
        self.assertEqual(initial['completed'], 0)
        self.save(initial)
        with db.connect(self.path) as reopened:
            entry = db.bootstrap(reopened)['workout_exercises'][0]
        self.assertEqual(entry['tracking_type'], 'repetitions')
        self.assertEqual(entry['sets'][0]['weight'], 42.5)
        self.assertEqual(entry['sets'][0]['result'], 8)
        self.assertEqual(entry['sets'][0]['completed'], 1)
        self.save(initial, completed=False)
        self.assertEqual(self.first_set()['completed'], 0)

    def test_duration_and_optional_or_assisted_weight(self):
        entry = self.add_exercise(self.plank, 'Bodyweight')
        item = self.first_set(entry)
        self.save(item, result=60, weight=None)
        self.assertEqual(self.first_set(entry)['result'], 60)
        self.assertIsNone(self.first_set(entry)['weight'])
        self.save(item, result=45, weight=-12.5)
        self.assertEqual(self.first_set(entry)['weight'], -12.5)
        self.assertEqual(db.bootstrap(self.connection)['workout_exercises'][1]['tracking_type'], 'duration')

    def test_invalid_inputs_do_not_change_saved_set(self):
        item = self.first_set()
        self.save(item)
        for values in [dict(result=None), dict(result=0), dict(result=-1), dict(result=1.5),
                       dict(result=True), dict(result='8'), dict(result=1000001),
                       dict(weight=math.inf), dict(weight=math.nan), dict(weight=True),
                       dict(weight='heavy'), dict(completed=1)]:
            with self.subTest(values=values):
                payload = dict(result=8, weight=42.5, completed=True) | values
                with self.assertRaises(ValueError):
                    db.update_set(self.connection, item['id'], payload)
                self.assertEqual(self.first_set()['result'], 8)
        self.save(item, result=None, weight=None, completed=False)
        self.assertIsNone(self.first_set()['result'])

    def save_effort(self, item, **effort):
        return db.update_set(self.connection, item['id'], dict(result=8, weight=40, completed=True) | effort)

    def test_effort_is_kept_when_absent_cleared_by_null_and_stored_by_value(self):
        item = self.first_set()
        self.assertIsNone(item['effort'])
        self.assertEqual(self.save_effort(item, effort='2')['effort'], '2')
        # Cached clients and queued offline drafts omit effort; their saves keep it.
        self.assertEqual(self.save_effort(item)['effort'], '2')
        self.assertEqual(db.bootstrap(self.connection)['workout_exercises'][0]['sets'][0]['effort'], '2')
        self.assertEqual(self.save_effort(item, effort='failure')['effort'], 'failure')
        self.assertIsNone(self.save_effort(item, effort=None)['effort'])
        self.assertIsNone(self.first_set()['effort'])

    def test_invalid_effort_is_rejected_without_changing_the_set(self):
        item = self.first_set()
        self.save_effort(item, effort='4+')
        for effort in ['Failure', '4', '5', '', 0, 4, True, ['1']]:
            with self.subTest(effort=effort), self.assertRaises(ValueError):
                self.save_effort(item, effort=effort, result=12)
        self.assertEqual((self.first_set()['effort'], self.first_set()['result']), ('4+', 8))
        status, body = self.request('PUT', f'/api/sets/{item["id"]}', dict(result=8, weight=None, completed=True, effort='9'))
        self.assertEqual(status, 400)
        self.assertIn('Effort', body['error'])

    def test_duration_sets_record_only_failure(self):
        plank = self.add_exercise(self.plank, 'Bodyweight')
        item = self.first_set(plank)
        self.assertEqual(self.save_effort(item, effort='failure')['effort'], 'failure')
        for effort in ['0', '1', '4+']:
            with self.subTest(effort=effort), self.assertRaises(ValueError):
                self.save_effort(item, effort=effort, result=99)
        self.assertEqual((self.first_set(plank)['effort'], self.first_set(plank)['result']), ('failure', 8))
        self.assertIsNone(self.save_effort(item, effort=None)['effort'])

    def test_added_set_does_not_copy_effort(self):
        self.save_effort(self.first_set(), effort='failure')
        added = db.add_set(self.connection, self.entry['id'])
        self.assertEqual((added['result'], added['effort']), (8, None))

    def test_last_workout_sets_include_effort(self):
        self.save_effort(self.first_set(), effort='1')
        db.complete_workout(self.connection, self.workout['id'])
        self.workout = db.start_workout(self.connection, self.gym['id'])
        self.add_exercise(self.press, 'Barbell')
        previous = db.bootstrap(self.connection)['workout_exercises'][0]['previous_sets']
        self.assertEqual([(s['result'], s['effort']) for s in previous], [(8, '1')])

    def test_side_is_kept_when_absent_cleared_by_null_and_rejected_when_invalid(self):
        item = self.first_set()
        self.assertIsNone(item['side'])
        self.assertEqual(self.save_effort(item, side='right')['side'], 'right')
        # Cached clients and queued offline drafts omit side; their saves keep it.
        self.assertEqual(self.save_effort(item)['side'], 'right')
        for side in ['R', 'Right', '', 0, True, ['left']]:
            with self.subTest(side=side), self.assertRaises(ValueError):
                self.save_effort(item, side=side, result=12)
        self.assertEqual((self.first_set()['side'], self.first_set()['result']), ('right', 8))
        self.assertIsNone(self.save_effort(item, side=None)['side'])

    def test_added_set_takes_the_other_side_of_the_set_above(self):
        self.save_effort(self.first_set(), side='right')
        added = db.add_set(self.connection, self.entry['id'])
        self.assertEqual(added['side'], 'left')
        self.assertEqual(db.add_set(self.connection, self.entry['id'])['side'], 'right')
        self.save_effort(self.first_set(self.add_exercise(self.plank, 'Bodyweight')), side=None)
        self.assertIsNone(db.add_set(self.connection, db.bootstrap(self.connection)['workout_exercises'][1]['id'])['side'])

    def test_progress_and_previous_sets_separate_both_left_and_right(self):
        self.save_effort(self.first_set(), weight=80)
        db.complete_workout(self.connection, self.workout['id'])
        self.workout = db.start_workout(self.connection, self.gym['id'])
        entry = self.add_exercise(self.press, 'Barbell')
        self.save_effort(self.first_set(entry), side='left', weight=30)
        self.save_effort(db.add_set(self.connection, entry['id']), side='right', weight=35)
        db.complete_workout(self.connection, self.workout['id'])
        points = db.exercise_progress(self.connection, self.press['id'])['points']
        self.assertEqual([(p['side'], p['best_weight'], p['completed_sets']) for p in points],
                         [(None, 80, 1), ('left', 30, 1), ('right', 35, 1)])
        self.workout = db.start_workout(self.connection, self.gym['id'])
        self.add_exercise(self.press, 'Barbell')
        previous = db.bootstrap(self.connection)['workout_exercises'][0]['previous_by_side']
        self.assertEqual({key: [s['weight'] for s in sets] for key, sets in previous.items()},
                         {'both': [80], 'left': [30], 'right': [35]})

    def test_last_completed_occurrence_supplies_slots_but_each_side_keeps_its_own_reference(self):
        left = self.save_effort(self.first_set(), side='left', weight=35)
        self.save_effort(db.add_set(self.connection, self.entry['id']), side='right', weight=40)
        again = self.add_exercise(self.press, 'Barbell')
        warmup = self.save_effort(self.first_set(again), side='right', weight=70, set_type='warmup')
        working = self.save_effort(db.add_set(self.connection, again['id']), side='right', weight=30,
                                   set_type=None, effort='2')
        empty = self.add_exercise(self.press, 'Barbell')
        self.save_effort(self.first_set(empty), side='left', weight=100, completed=False)
        db.complete_workout(self.connection, self.workout['id'])

        self.workout = db.start_workout(self.connection, self.gym['id'])
        self.add_exercise(self.press, 'Barbell')
        entry, = db.bootstrap(self.connection)['workout_exercises']
        self.assertEqual([(s['side'], s['set_type']) for s in entry['sets']],
                         [('right', 'warmup'), ('right', None)])
        self.assertEqual(entry['previous_sets'], [warmup, working])
        self.assertEqual(entry['previous_by_side'], {'both': [], 'left': [left], 'right': [warmup, working]})
        self.assertEqual(entry['record_bests']['right']['weight'], 40)
        self.assertEqual(entry['record_bests']['left']['weight'], 35)

    def test_new_slots_take_sides_from_last_workout_then_alternate(self):
        self.save_effort(self.first_set(), side='left')
        self.save_effort(db.add_set(self.connection, self.entry['id']), side='left')
        db.complete_workout(self.connection, self.workout['id'])
        self.workout = db.start_workout(self.connection, self.gym['id'])
        slots = db.sets_for_exercise(self.connection, self.add_exercise(self.press, 'Barbell')['id'])
        self.assertEqual([s['side'] for s in slots], ['left', 'left'])
        self.assertEqual(db.slot_sides([dict(side='right'), dict(side='left')], 5),
                         ['right', 'left', 'right', 'left', 'right'])
        self.assertEqual(db.slot_sides([dict(side=None), dict(side=None)], 3), [None, None, None])
        self.assertEqual(db.slot_sides([], 1), [None])

    def test_repeated_workout_slots_take_sides_from_last_workout(self):
        self.save_effort(self.first_set(), side='right')
        self.save_effort(db.add_set(self.connection, self.entry['id']))
        db.complete_workout(self.connection, self.workout['id'])
        db.repeat_workout(self.connection, self.workout['id'])
        entry = db.bootstrap(self.connection)['workout_exercises'][0]
        self.assertEqual([s['side'] for s in entry['sets']], ['right', 'left'])

    def test_set_type_is_kept_when_absent_cleared_by_null_and_rejected_when_invalid(self):
        item = self.first_set()
        self.assertIsNone(item['set_type'])
        self.assertEqual(self.save_effort(item, set_type='warmup')['set_type'], 'warmup')
        # Cached clients and queued offline drafts omit set_type; their saves keep it.
        self.assertEqual(self.save_effort(item)['set_type'], 'warmup')
        for set_type in ['W', 'Warm-up', 'working', '', 0, ['drop']]:
            with self.subTest(set_type=set_type), self.assertRaises(ValueError):
                self.save_effort(item, set_type=set_type, result=12)
        self.assertEqual((self.first_set()['set_type'], self.first_set()['result']), ('warmup', 8))
        self.assertIsNone(self.save_effort(item, set_type=None)['set_type'])

    def test_added_sets_copy_the_set_type_above_and_new_slots_take_last_workouts(self):
        self.save_effort(self.first_set(), set_type='warmup')
        working = db.add_set(self.connection, self.entry['id'])
        self.assertEqual(working['set_type'], 'warmup')
        self.save_effort(working, set_type=None)
        self.save_effort(db.add_set(self.connection, self.entry['id']), set_type='drop')
        self.assertEqual(db.add_set(self.connection, self.entry['id'])['set_type'], 'drop')
        db.delete_set(self.connection, db.sets_for_exercise(self.connection, self.entry['id'])[-1]['id'])
        db.complete_workout(self.connection, self.workout['id'])
        self.workout = db.start_workout(self.connection, self.gym['id'])
        slots = db.sets_for_exercise(self.connection, self.add_exercise(self.press, 'Barbell')['id'])
        self.assertEqual([s['set_type'] for s in slots], ['warmup', None, 'drop'])
        first = self.workout['id'] - 1
        db.cancel_workout(self.connection, self.workout['id'])
        db.repeat_workout(self.connection, first)
        repeated = db.bootstrap(self.connection)['workout_exercises'][0]
        self.assertEqual([s['set_type'] for s in repeated['sets']], ['warmup', None, 'drop'])

    def test_progress_leaves_out_warmup_sets(self):
        self.save_effort(self.first_set(), set_type='warmup', weight=20, result=15)
        self.save_effort(db.add_set(self.connection, self.entry['id']), set_type=None, weight=60, result=5)
        self.save_effort(db.add_set(self.connection, self.entry['id']), set_type='drop', weight=40, result=10)
        db.complete_workout(self.connection, self.workout['id'])
        point, = db.exercise_progress(self.connection, self.press['id'], self.gym['id'])['points']
        self.assertEqual((point['best_weight'], point['best_result'], point['completed_sets']), (60, 10, 2))

    def test_removing_a_set_renumbers_the_remaining_sets_and_missing_ids_are_not_found(self):
        first = self.first_set()
        second = db.add_set(self.connection, self.entry['id'])
        third = db.add_set(self.connection, self.entry['id'])
        # Like history, the remaining sets close the gap, and the new positions are returned.
        self.assertEqual(db.delete_set(self.connection, second['id']), {
            'ok': True, 'sets': [{'id': first['id'], 'position': 1}, {'id': third['id'], 'position': 2}],
        })
        fourth = db.add_set(self.connection, self.entry['id'])
        self.assertEqual([(s['id'], s['position']) for s in db.sets_for_exercise(self.connection, self.entry['id'])],
                         [(first['id'], 1), (third['id'], 2), (fourth['id'], 3)])
        self.assertNotEqual(fourth['id'], second['id'])
        for action in [lambda: db.add_set(self.connection, 999), lambda: db.delete_set(self.connection, second['id']), lambda: self.save(second)]:
            with self.assertRaises(LookupError):
                action()

    def test_added_set_copies_the_set_above_without_completing_it(self):
        self.save(self.first_set(), result=8, weight=42.5, completed=True)
        last = db.add_set(self.connection, self.entry['id'])
        self.save(last, result=6, weight=40, completed=False)
        added = db.add_set(self.connection, self.entry['id'])
        self.assertEqual((added['position'], added['weight'], added['result'], added['completed']), (3, 40, 6, 0))
        self.assertEqual(db.sets_for_exercise(self.connection, self.entry['id'])[2], added)
        plank = self.add_exercise(self.plank, 'Bodyweight')
        self.save(self.first_set(plank), result=60, weight=None)
        copied = db.add_set(self.connection, plank['id'])
        self.assertEqual((copied['weight'], copied['result'], copied['completed']), (None, 60, 0))

    def test_added_set_copies_assisted_counterweight_as_negative(self):
        catalog = db.catalog_for_gym(self.connection, self.gym['id'])['catalog']
        pull_up = next(v for v in catalog if v['exercise_name'] == 'Pull-up' and v['variation_name'] == 'Assisted')
        entry = self.add_exercise(pull_up, 'Machine')
        self.save(self.first_set(entry), result=8, weight=25)
        self.assertEqual(db.add_set(self.connection, entry['id'])['weight'], -25)

    def test_added_set_after_removing_every_set_starts_empty(self):
        self.save(self.first_set())
        db.delete_set(self.connection, self.first_set()['id'])
        added = db.add_set(self.connection, self.entry['id'])
        self.assertEqual((added['position'], added['weight'], added['result'], added['completed']), (1, None, None, 0))

    def test_removing_workout_exercise_deletes_its_sets_and_closes_the_gap(self):
        self.save(self.first_set())
        middle = self.add_exercise(self.plank, 'Bodyweight')
        db.add_set(self.connection, middle['id'])
        last = self.add_exercise(self.press, 'Dumbbell')
        self.assertEqual(db.remove_workout_exercise(self.connection, middle['id']), {'ok': True})
        entries = db.bootstrap(self.connection)['workout_exercises']
        self.assertEqual([(e['id'], e['position']) for e in entries], [(self.entry['id'], 1), (last['id'], 2)])
        self.assertEqual(entries[0]['sets'][0]['result'], 8)
        self.assertEqual(db.sets_for_exercise(self.connection, middle['id']), [])
        self.assertEqual(self.add_exercise(self.plank, 'Bodyweight')['position'], 3)

    def test_moving_workout_exercise_shifts_the_others(self):
        middle = self.add_exercise(self.plank, 'Bodyweight')
        last = self.add_exercise(self.press, 'Dumbbell')
        order = lambda: [e['id'] for e in db.bootstrap(self.connection)['workout_exercises']]
        moved = db.move_workout_exercise(self.connection, last['id'], 1)
        self.assertEqual(moved, {'workout_exercises': [
            {'id': last['id'], 'position': 1}, {'id': self.entry['id'], 'position': 2},
            {'id': middle['id'], 'position': 3}]})
        db.move_workout_exercise(self.connection, last['id'], 2)
        self.assertEqual(order(), [self.entry['id'], last['id'], middle['id']])
        db.move_workout_exercise(self.connection, last['id'], 2)
        self.assertEqual(order(), [self.entry['id'], last['id'], middle['id']])
        for position in [0, 4, -1, True, 1.0, '2', None]:
            with self.subTest(position=position), self.assertRaises(ValueError):
                db.move_workout_exercise(self.connection, last['id'], position)
        self.assertEqual(order(), [self.entry['id'], last['id'], middle['id']])

    def test_completed_workout_rejects_exercise_removal_and_reordering(self):
        second = self.add_exercise(self.plank, 'Bodyweight')
        db.complete_workout(self.connection, self.workout['id'])
        for action in [lambda: db.remove_workout_exercise(self.connection, second['id']),
                       lambda: db.move_workout_exercise(self.connection, second['id'], 1),
                       lambda: db.remove_workout_exercise(self.connection, 999)]:
            with self.assertRaises(LookupError):
                action()
        detail = db.completed_workout(self.connection, self.workout['id'])
        self.assertEqual([e['id'] for e in detail['workout_exercises']], [self.entry['id'], second['id']])

    def test_deletion_and_renumbering_helpers_work_on_completed_workouts(self):
        second = self.add_exercise(self.plank, 'Bodyweight')
        third = self.add_exercise(self.press, 'Dumbbell')
        sets = [self.first_set(third)] + [db.add_set(self.connection, third['id']) for _ in range(3)]
        db.complete_workout(self.connection, self.workout['id'])
        with self.connection:
            db.delete_workout_exercise(self.connection, second['id'])
            self.connection.execute('DELETE FROM workout_sets WHERE id = ?', (sets[1]['id'],))
            db.renumber_positions(self.connection, 'workout_sets', third['id'])
        detail = db.completed_workout(self.connection, self.workout['id'])
        self.assertEqual([(e['id'], e['position']) for e in detail['workout_exercises']],
                         [(self.entry['id'], 1), (third['id'], 2)])
        self.assertEqual([(s['id'], s['position']) for s in detail['workout_exercises'][1]['sets']],
                         [(sets[0]['id'], 1), (sets[2]['id'], 2), (sets[3]['id'], 3)])

    def test_completed_workout_rejects_set_mutations(self):
        item = self.first_set()
        self.save(item)
        db.complete_workout(self.connection, self.workout['id'])
        for action in [lambda: db.add_set(self.connection, self.entry['id']), lambda: self.save(item), lambda: db.delete_set(self.connection, item['id'])]:
            with self.assertRaises(LookupError):
                action()
        self.assertEqual(self.first_set()['completed'], 1)

    def test_previous_sets_match_gym_variation_and_equipment_details(self):
        self.save(self.first_set())
        draft = db.add_set(self.connection, self.entry['id'])
        self.save(draft, result=7, completed=False)
        db.complete_workout(self.connection, self.workout['id'])
        self.workout = db.start_workout(self.connection, self.gym['id'])
        self.add_exercise(self.press, 'Barbell')
        self.add_exercise(self.press, 'Dumbbell')
        self.add_exercise(self.press, 'Barbell', 'Different', 'Machine')
        entries = db.bootstrap(self.connection)['workout_exercises']
        self.assertEqual(len(entries[0]['previous_sets']), 1)
        self.assertEqual(entries[0]['previous_sets'][0]['result'], 8)
        self.assertEqual(entries[1]['previous_sets'], [])
        self.assertEqual(entries[2]['previous_sets'], [])
        db.complete_workout(self.connection, self.workout['id'])
        other = db.create_gym(self.connection, 'Other gym')
        self.workout = db.start_workout(self.connection, other['id'])
        self.add_exercise(self.press, 'Barbell')
        self.assertEqual(db.bootstrap(self.connection)['workout_exercises'][0]['previous_sets'], [])

    def finish_with_completed_sets(self, count, entry=None):
        entry = entry or self.entry
        self.save(self.first_set(entry), result=8, weight=40)
        for result in range(7, 8 - count, -1):
            self.save(db.add_set(self.connection, entry['id']), result=result, weight=40)
        db.complete_workout(self.connection, self.workout['id'])
        self.workout = db.start_workout(self.connection, self.gym['id'])

    def test_added_exercise_gets_one_empty_slot_per_set_of_last_matching_workout(self):
        self.finish_with_completed_sets(3)
        entry = self.add_exercise(self.press, 'Barbell')
        slots = db.sets_for_exercise(self.connection, entry['id'])
        self.assertEqual([(s['position'], s['weight'], s['result'], s['completed']) for s in slots],
                         [(1, None, None, 0), (2, None, None, 0), (3, None, None, 0)])

    def test_added_exercise_slots_only_count_the_same_gym_equipment_and_machine(self):
        self.finish_with_completed_sets(3)
        self.assertEqual(len(db.sets_for_exercise(self.connection, self.add_exercise(self.press, 'Dumbbell')['id'])), 1)
        self.assertEqual(len(db.sets_for_exercise(self.connection, self.add_exercise(self.press, 'Barbell', 'Different', 'Machine')['id'])), 1)
        db.cancel_workout(self.connection, self.workout['id'])
        other = db.create_gym(self.connection, 'Other gym')
        self.workout = db.start_workout(self.connection, other['id'])
        self.assertEqual(len(db.sets_for_exercise(self.connection, self.add_exercise(self.press, 'Barbell')['id'])), 1)

    def test_added_exercise_without_completed_history_gets_one_empty_slot(self):
        self.save(db.add_set(self.connection, self.entry['id']), result=5, completed=False)
        db.complete_workout(self.connection, self.workout['id'])
        self.workout = db.start_workout(self.connection, self.gym['id'])
        slots = db.sets_for_exercise(self.connection, self.add_exercise(self.press, 'Barbell')['id'])
        self.assertEqual([(s['weight'], s['result'], s['completed']) for s in slots], [(None, None, 0)])
        self.assertEqual(len(db.sets_for_exercise(self.connection, self.add_exercise(self.plank, 'Bodyweight')['id'])), 1)

    def test_migration_preserves_existing_workout_and_is_repeatable(self):
        self.connection.execute('DROP TABLE workout_sets')
        self.connection.execute('ALTER TABLE workout_exercises DROP COLUMN tracking_type_snapshot')
        self.connection.execute('ALTER TABLE exercise_variations DROP COLUMN assisted')
        self.connection.execute('PRAGMA user_version = 0')
        self.connection.commit()
        db.initialize(self.connection)
        db.initialize(self.connection)
        entry = db.bootstrap(self.connection)['workout_exercises'][0]
        self.assertEqual(entry['id'], self.entry['id'])
        self.assertEqual(entry['tracking_type'], 'repetitions')
        self.assertEqual(entry['sets'], [])
        self.assertEqual(db.add_set(self.connection, entry['id'])['position'], 1)

    def test_version_one_database_gains_assisted_variations_and_keeps_negative_sets(self):
        legacy = self.first_set()
        self.save(legacy, weight=-12.5)
        self.connection.execute('ALTER TABLE exercise_variations DROP COLUMN assisted')
        self.connection.execute("DELETE FROM variation_equipment WHERE variation_id IN (SELECT id FROM exercise_variations WHERE name = 'Assisted')")
        self.connection.execute("DELETE FROM exercise_variations WHERE name = 'Assisted'")
        self.connection.execute('PRAGMA user_version = 1')
        self.connection.commit()
        db.initialize(self.connection)
        db.initialize(self.connection)
        self.assertGreaterEqual(self.connection.execute('PRAGMA user_version').fetchone()[0], 2)
        catalog = db.catalog_for_gym(self.connection, self.gym['id'])['catalog']
        self.assertEqual({(v['exercise_name'], v['variation_name']) for v in catalog if v['assisted']},
                         {('Pull-up', 'Assisted'), ('Dip', 'Assisted')})
        entry = db.bootstrap(self.connection)['workout_exercises'][0]
        self.assertEqual(entry['assisted'], 0)
        self.assertEqual(entry['sets'][0]['weight'], -12.5)

    def test_assisted_variation_stores_counterweight_as_negative_weight(self):
        catalog = db.catalog_for_gym(self.connection, self.gym['id'])['catalog']
        pull_up = next(v for v in catalog if v['exercise_name'] == 'Pull-up' and v['variation_name'] == 'Assisted')
        self.assertEqual(pull_up['assisted'], 1)
        self.assertEqual(self.press['assisted'], 0)
        entry = self.add_exercise(pull_up, 'Machine')
        item = self.first_set(entry)
        self.save(item, weight=20)
        self.assertEqual(self.first_set(entry)['weight'], -20)
        self.save(item, weight=-15.5)
        self.assertEqual(self.first_set(entry)['weight'], -15.5)
        self.save(item, weight=None)
        self.assertIsNone(self.first_set(entry)['weight'])
        self.save(self.first_set(), weight=20)
        self.assertEqual(self.first_set()['weight'], 20)
        entries = db.bootstrap(self.connection)['workout_exercises']
        self.assertEqual([e['assisted'] for e in entries], [0, 1])
        self.save(item, weight=25)
        db.complete_workout(self.connection, self.workout['id'])
        detail = db.completed_workout(self.connection, self.workout['id'])
        self.assertEqual(detail['workout_exercises'][1]['assisted'], 1)
        corrected = db.correct_completed_set(self.connection, self.workout['id'], item['id'],
                                             dict(weight=30, result=8, completed=True))
        self.assertEqual(corrected['weight'], -30)

    def test_custom_exercise_can_be_assisted(self):
        status, created = self.request('POST', '/api/exercises', dict(
            name='Chin-up', variation_name='Assisted', tracking_type='repetitions',
            equipment=['Machine'], assisted=True))
        self.assertEqual(status, 201)
        self.assertEqual(created['assisted'], 1)
        status, plain = self.request('POST', '/api/exercises', dict(
            name='Chin-up', variation_name='', tracking_type='repetitions', equipment=['Bodyweight']))
        self.assertEqual((status, plain['assisted']), (201, 0))
        status, body = self.request('POST', '/api/exercises', dict(
            name='Chin-up', variation_name='Band', tracking_type='repetitions',
            equipment=['Band'], assisted='yes'))
        self.assertEqual(status, 400)
        self.assertIn('Assisted', body['error'])

    def request(self, method, path, payload=None):
        handler = object.__new__(GymdexHandler)
        handler.server = SimpleNamespace(db_path=self.path)
        handler.path = path
        body = json.dumps(payload).encode()
        handler.headers = {'Content-Length': str(len(body))}
        handler.rfile = io.BytesIO(body)
        response = []
        handler._json = lambda data, status=200: response.append((int(status), data))
        getattr(handler, f'do_{method}')()
        return response[0]

    def test_set_routes_and_bad_payloads(self):
        status, item = self.request('POST', f'/api/workout-exercises/{self.entry["id"]}/sets', {})
        self.assertEqual(status, 201)
        status, saved = self.request('PUT', f'/api/sets/{item["id"]}', dict(result=12, weight=None, completed=True))
        self.assertEqual(status, 200)
        self.assertEqual(saved['completed'], 1)
        status, copied = self.request('POST', f'/api/workout-exercises/{self.entry["id"]}/sets', {})
        self.assertEqual((status, copied['result'], copied['completed']), (201, 12, 0))
        for payload in [[], None, dict(result=0, weight=None, completed=True)]:
            self.assertEqual(self.request('PUT', f'/api/sets/{item["id"]}', payload)[0], 400)
        self.assertEqual(self.request('PUT', '/api/sets/invalid', {})[0], 400)
        self.assertEqual(self.request('DELETE', f'/api/sets/{item["id"]}')[0], 200)
        self.assertEqual(self.request('DELETE', f'/api/sets/{item["id"]}')[0], 404)

    def test_workout_exercise_move_and_remove_routes(self):
        second = self.add_exercise(self.plank, 'Bodyweight')
        path = f'/api/workout-exercises/{second["id"]}'
        status, body = self.request('PUT', path, dict(position=1))
        self.assertEqual(status, 200)
        self.assertEqual([item['id'] for item in body['workout_exercises']], [second['id'], self.entry['id']])
        for payload in [dict(position=3), dict(position='1'), dict(), []]:
            with self.subTest(payload=payload):
                self.assertEqual(self.request('PUT', path, payload)[0], 400)
        self.assertEqual(self.request('PUT', '/api/workout-exercises/999', dict(position=1))[0], 404)
        self.assertEqual(self.request('DELETE', path), (200, {'ok': True}))
        self.assertEqual(self.request('DELETE', path)[0], 404)
        self.assertEqual(self.request('DELETE', '/api/workout-exercises/invalid')[0], 400)
        self.assertEqual([e['position'] for e in db.bootstrap(self.connection)['workout_exercises']], [1])

    def test_ids_too_large_for_sqlite_are_not_found(self):
        huge = '99999999999999999999'
        for method, path, payload in [('DELETE', f'/api/workout-exercises/{huge}', None),
                                      ('PUT', f'/api/workout-exercises/{huge}', dict(position=1)),
                                      ('POST', f'/api/workout-exercises/{huge}/sets', {}),
                                      ('PUT', f'/api/sets/{huge}', dict(result=8, weight=None, completed=True)),
                                      ('DELETE', f'/api/sets/{huge}', None)]:
            with self.subTest(method=method, path=path):
                status, body = self.request(method, path, payload)
                self.assertEqual(status, 404)
                self.assertIn('not found', body['error'])

    def test_request_field_types_return_json_client_errors(self):
        for path, payload in [('/api/gyms', {'name': None}),
                              ('/api/workouts', {'gym_id': None})]:
            with self.subTest(path=path):
                status, body = self.request('POST', path, payload)
                self.assertEqual(status, 400)
                self.assertIsInstance(body['error'], str)

    def test_start_workout_route_refuses_a_second_active_workout_and_bad_gyms(self):
        self.assertEqual(self.request('POST', '/api/workouts', {'gym_id': self.gym['id']})[0], 409)
        db.complete_workout(self.connection, self.workout['id'])
        self.assertEqual(self.request('POST', '/api/workouts', {'gym_id': 0})[0], 400)
        self.assertEqual(self.request('POST', '/api/workouts', {'gym_id': 99999})[0], 404)
        status, started = self.request('POST', '/api/workouts', {'gym_id': self.gym['id']})
        self.assertEqual((status, started['gym_id']), (201, self.gym['id']))
        self.assertEqual(self.request('POST', '/api/gyms', {'name': '   '})[0], 400)
        self.assertEqual(self.request('POST', '/api/gyms', {'name': 'x' * 81})[0], 400)

    def test_cancel_discards_active_workout_and_preserves_history_and_profiles(self):
        self.save(self.first_set())
        completed_id = self.workout['id']
        completed_entry_id = self.entry['id']
        db.complete_workout(self.connection, completed_id)
        self.workout = db.start_workout(self.connection, self.gym['id'])
        active_entry = self.add_exercise(self.press, 'Barbell')
        active_set = self.first_set(active_entry)
        self.save(active_set)
        self.add_exercise(self.plank, 'Bodyweight')
        profiles = db.rows(self.connection.execute('SELECT * FROM gym_exercise_profiles'))

        status, body = self.request('DELETE', f'/api/workouts/{self.workout["id"]}')
        self.assertEqual((status, body), (200, {'ok': True}))
        self.assertIsNone(db.bootstrap(self.connection)['active_workout'])
        self.assertEqual(db.bootstrap(self.connection)['workout_exercises'], [])
        self.assertEqual(db.sets_for_exercise(self.connection, active_entry['id']), [])
        self.assertEqual(self.connection.execute('SELECT COUNT(*) FROM workout_exercises').fetchone()[0], 1)
        self.assertEqual(self.connection.execute('SELECT COUNT(*) FROM workout_sets').fetchone()[0], 1)
        self.assertEqual(db.sets_for_exercise(self.connection, completed_entry_id)[0]['result'], 8)
        self.assertEqual(db.rows(self.connection.execute('SELECT * FROM gym_exercise_profiles')), profiles)
        self.assertEqual(self.request('DELETE', f'/api/workouts/{self.workout["id"]}')[0], 404)
        self.assertEqual(self.request('PUT', f'/api/sets/{active_set["id"]}', dict(result=8, weight=None, completed=True))[0], 404)

        self.workout = db.start_workout(self.connection, self.gym['id'])
        self.add_exercise(self.press, 'Barbell')
        self.assertEqual(db.bootstrap(self.connection)['workout_exercises'][0]['previous_sets'][0]['result'], 8)

    def test_cancel_rejects_completed_missing_and_invalid_workouts(self):
        self.save(self.first_set())
        db.complete_workout(self.connection, self.workout['id'])
        active = db.start_workout(self.connection, self.gym['id'])
        for workout_id, expected in [(self.workout['id'], 404), (999, 404), ('invalid', 400)]:
            with self.subTest(workout_id=workout_id):
                self.assertEqual(self.request('DELETE', f'/api/workouts/{workout_id}')[0], expected)
        self.assertEqual(db.bootstrap(self.connection)['active_workout']['id'], active['id'])
        self.assertEqual(self.first_set()['completed'], 1)

    def test_cancel_empty_workout(self):
        db.complete_workout(self.connection, self.workout['id'])
        empty = db.start_workout(self.connection, self.gym['id'])
        self.assertEqual(self.request('DELETE', f'/api/workouts/{empty["id"]}')[0], 200)
        self.assertIsNone(db.bootstrap(self.connection)['active_workout'])


if __name__ == '__main__':
    unittest.main()
