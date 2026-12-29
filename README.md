# Gymdex

Gymdex is a mobile-first workout tracker designed to run on a Raspberry Pi and
stay private inside a Tailscale network.

Gymdex supports:

- creating, renaming, archiving, and deleting gyms;
- starting and finishing one active workout, with its elapsed time shown and a
  reminder to finish it after 3 hours;
- adding recent gym-specific exercise configurations in one tap;
- searching a starter exercise catalog of common exercises, together with the
  exercise configurations saved at the gym;
- remembering equipment and machine details separately for each gym;
- logging sets with optional weight, repetitions or duration, and completion;
- recording how hard a set was: Failure, or the reps left in reserve;
- removing and reordering exercises in the active workout, and changing the
  machine an exercise was added with;
- adding an optional note to a workout and to each of its exercises;
- showing completed sets from the last matching workout and copying one in a tap;
- prefilling each added set from the set above it;
- browsing completed workouts by gym and date;
- creating exercise variations with custom tracking and equipment choices;
- repeating a completed workout with fresh, empty set slots;
- saving routines, per gym, and starting a workout from one in a tap;
- correcting sets and notes, and adding and deleting sets, in completed workouts,
  and deleting a completed workout;
- viewing exercise progress across completed workouts, with dated charts and selectable points;
- showing a finish summary with duration, completed sets, and routine/history shortcuts;
- using an optional rest timer;
- exporting workout data as CSV and backing up the SQLite database.

## Workout history

Open History from the start screen or during a workout. Completed workouts appear
newest first, with 20 per page. Filter by gym and workout start date. Dates and
times in history, progress, and the active workout use the phone's time zone.
From and To are whole local days: a workout started at 00:30 belongs to that
day, not the previous one. Gymdex stores times in UTC, so changing the phone's
time zone changes how existing times are shown but not the stored workouts.

History shows the routine name saved when the workout started. Repeating a
workout keeps that name, even if the routine was renamed or deleted. For older
workouts, Gymdex uses a routine name only when exactly one routine at that gym
matches the same exercise configurations in the same order during the upgrade.
Workouts without a known routine show the gym name.

The History header keeps Close and Back to history visible while you scroll.

Select a workout to see its saved exercise names, equipment, machine details,
and every recorded set. Unfinished sets are labeled Not completed and do not
count toward the completed-set total. Empty completed workouts also appear.
History requires a connection. Opening it leaves your active
workout and local drafts intact. Close it to return to your workout.
Open a completed workout to correct an existing set's weight, reps or duration,
Effort, and completion state. **Add set** appends a set to that exercise, copying the
weight and reps or duration of the set above, and opens it for correction; it
is Not completed until you mark it completed and save. **Delete set** removes a
set after a confirmation, and the remaining sets are renumbered. **Delete
workout** at the bottom removes the whole completed workout with its exercises
and sets; type DELETE to confirm. History then returns to the list, or to the
newer page if that was the last workout on an older one. An active workout cannot be deleted from
history (use Cancel workout instead). Every correction, added or deleted set,
and deleted workout immediately affects progress and future "Last workout"
reference values. Adding exercises to a completed workout is not supported.

The workout's note appears under its start and finish times, and each
exercise's note above its heading. **Add workout note**, **Edit workout note**,
**Add note** and **Edit note** open a text box; **Save note** saves it, and
saving an empty box removes the note.

With no active workout, **Repeat this workout** starts a new workout at the same
gym. It copies exercise configurations, supersets and set counts, but clears
all results, weights, and completion marks, and it does not copy notes. Exercise
and variation names are the current ones, so a renamed exercise appears under
its new name. The
source stays in history. A workout at an archived gym cannot be repeated until
the gym is restored in [Manage](#manage-gyms-and-exercises). Exercises whose
exercise configuration or custom variation is archived are left out, and the
confirmation says how many, for example "1 archived exercise skipped".

**Save as routine**, below Repeat this workout, saves the workout's exercise
configurations and supersets as a [routine](#routines) at its gym. It works while another
workout is active, but not for a workout at an archived gym. Name the routine
in the sheet that opens; it suggests the trained muscle groups or the gym. Each exercise gets as
many sets as it had completed sets, at least 1 and at most 20. Exercises whose
configuration or custom variation is archived are left out, and the message
says how many. The **Workout complete** summary offers the same Save as routine.

If the gym already has a routine with that name (ignoring capitalization), the
sheet says so and offers **Replace routine** beside the message. It asks
"Replace <name>? Its exercises will be replaced by this workout's." first; **Keep**
changes nothing. Replacing updates that routine in place in one step on the
server: it keeps its id, name and place in the list and gets this workout's
exercises, supersets and set counts instead of its own. Past workouts are not affected.
While it saves the button says "Replacing…" and further taps do nothing; if it
fails the routine stays as it was and Replace routine can be tried again.
Changing the name withdraws the offer. The API takes `"replace": true` on
`POST /api/history/<id>/routine`; without it a taken name is refused with 409
and the existing routine's id and name.

## Routines

A routine is a saved plan for one gym: an ordered list of exercise
configurations with set counts and optional supersets. It does not store weights, reps or
notes. When a gym is selected on the start screen, its routines appear under
**Routines** in the order arranged on the Routines screen. One tap on a routine starts a workout at that gym with
the routine's exercises, each with that many empty, not completed sets. Last
workout values appear and can be copied in a tap, exactly as for added
exercises. **Start workout** still starts an empty workout in one tap. Starting
a routine needs a connection and no active workout. Exercises whose
configuration or custom variation is archived are left out, and the message
says how many. The routines of an archived gym are not offered; restoring the
gym brings them back.

**Edit** beside Routines opens the Routines screen for the selected gym:

- **New routine** asks for a name, then opens the empty routine. New routines
  go at the end of the gym's list.
- To change the order of the gym's routines, hold a routine and drag, or use
  **Reorder routines**. Each drop saves. Routines that existed before ordering
  was added start in name order.
- Select a routine to change it. **Add exercise** opens the same picker as a
  workout: Recent at this gym, the exercise catalog, and custom-exercise
  creation. Searching lists matching configurations saved at this gym (one tap
  adds one) above matching catalog exercises, so there is one search for both.
  Choosing a catalog exercise asks for equipment and machine details; **Add to
  routine** saves the configuration and adds it to the plan together, so you can
  build a routine before your first workout. Added exercises start with 3 sets.
- **Sets** chooses 1 to 20 sets for an exercise. To change the order, hold an
  exercise name and drag (see [Reorder exercises](#reorder-exercises)), or use
  **Reorder exercises**. Each drop saves the routine. The × removes the exercise
  after a confirmation.
- Tap **Superset with…** beside Sets and choose a partner. Both exercises show
  the pairing. Tap **Unpair** on either one to separate them. Pairs survive
  reordering and set count changes. If you remove one exercise or it gets
  skipped at the start, its partner can still be logged on its own.
- **Rename** changes the name. Routine names are unique within a gym,
  regardless of capitalization.
- **Delete** removes the routine after a confirmation. Workouts started from it
  stay in history; they do not refer to the routine.

Every change saves right away and needs a connection. An archived exercise stays
listed with a note, so restoring it in Manage puts it back into the routine.
Repeat this workout is unchanged: it copies one completed workout, and set slots
follow that workout's sets.

Use **Progress** to choose an exercise and optional gym. The Exercise field
shows the chosen exercise; tap it to open a search box over every exercise in
alphabetical order (ignoring case). Type any part of the exercise or variation
name, such as "curl" or "incline bench", to narrow the list (case and accents
do not matter), then tap a match to show its progress. From the keyboard, the
arrow keys move between the search box and the matches, Enter picks the first
match, and Escape closes the list. The chart and table
show the best completed result and best weight for each workout. From a workout
exercise or history detail, **View progress** starts with its exact gym,
equipment, manufacturer, and machine label, so different machines are not
mixed. These two best values can come from different sets in the same workout. The
chart includes dates; tap a point or focus it and press Enter/Space to see the
actual completed sets, with their paired weights and reps or duration. Machine
filters also apply to these details.

## Exercise catalog

The starter Exercise Catalog covers common gym exercises: presses, squats,
deadlifts including Romanian Deadlift, rows and pulldowns, leg press, leg
curls and extensions, lunges, hip thrusts, raises, flies, curls, pushdowns,
face pulls, core work such as Crunch and Hanging Leg Raise, and bodyweight
Pull-up, Dip, and Push-up alongside their Assisted variations. Each variation
offers only its relevant equipment. For bodyweight variations, weight is
optional and records added load, such as a dip belt.

When Gymdex starts, it adds any starter variations missing from an existing
database. It does not change existing catalog entries, custom variations with
the same name, or recorded workouts. So a later catalog change that adds
equipment to an existing starter variation reaches only new databases.

## Find exercises by Muscle Group

In Add exercise, choose a Muscle Group to narrow both the Exercise Catalog and
saved Exercise Configurations. Search also matches each Variation's Muscle
Groups, alongside exercise names and saved machine details. Search and the
Muscle Group choice work together; **Clear filter** keeps your search text.
The same picker is used when adding to a Routine.

Adding an exercise happens once per choice, even on a slow connection or
offline: the exercise appears in the workout at once and the picker closes, so
further taps on the closed picker do nothing. The add is queued and sent in the
background (see [Offline-first logging](#offline-first-logging)). Each add
carries a request id, and the server answers a repeated id with the exercise the
first request added (it keeps answers for 30 days, across restarts), so a
retried request never adds a second copy. **Start workout** says "Starting…" and **Create custom
exercise** says "Creating…" while they wait for the server; Repeat, Start
routine, Save as routine (and Replace routine), and adding to a Routine ignore
taps while they save.

## Custom exercises

During a workout, open Add exercise and choose **Create custom exercise**.
Enter an exercise name, a variation name, and choose Repetitions or Duration
in seconds under Track by. Add equipment choices one at a time: pick one from
the list under the field's arrow, or type a new one and tap Add (or press
Enter). Each choice appears as a chip you can remove with its ×,
and an added choice leaves the list. An empty variation name becomes Standard.
Check Assisted when the variation's weight is a machine counterweight.
Optionally choose Muscle Groups this Variation is intentionally selected to
train. Several groups can apply; incidental involvement does not count.
Using an existing exercise name with a new variation name adds another variation.
Choosing a variation that Exercise already has uses it with its existing tracking,
equipment, Muscle Groups and Assisted settings. The resulting catalog
entry is available at every gym; machine details are still recorded for the
gym when you add it to a workout. Rename, edit the equipment of, or remove
created variations in [Manage](#manage-gyms-and-exercises). Muscle Groups can
also be assigned, changed or cleared there, including for existing Custom
Exercise Variations.

### Suggested values

Manufacturers can be reused across Exercises and Gyms. Variation names and
Machine labels are offered only for the Exercise they belong to, at any Gym.
Type a value, or tap the field's arrow to pick one entered before; typing also
narrows that list. Values you type are offered next time. Variation defaults to
Standard; choosing an existing Variation for the same Exercise uses it instead
of creating another one. Manufacturer and Machine label are optional and start
empty.

Equipment options offers the starter catalog's equipment plus equipment of the
named Exercise's Variations, including values you entered.

Suggestions come from what is recorded, so there is nothing separate to manage:
archiving or deleting a variation or exercise configuration in
[Manage](#manage-gyms-and-exercises) removes the values only it provided, and
values differing only in capitalization are offered once. Values are sorted
alphabetically.
New values appear the next time you open Add exercise.

## Manage gyms and exercises

On the start screen, **Manage** beside Your gyms opens three sections: Gyms,
Exercise Configurations, and Custom Exercise Variations. Manage is not
available during a workout, so nothing in the workout you are recording changes
underneath you.

**Rename** changes a gym's name everywhere, including completed workouts in
history and progress. Gym names must be unique regardless of capitalization,
archived gyms included, and cannot be blank.

The remove button says what it will do, and asks before doing it:

- **Delete** appears for a gym that has never had a workout. It removes the gym,
  its saved exercise configurations and its routines permanently.
- **Archive** appears for a gym with workouts. An archived gym disappears from
  the start screen, and new workouts cannot be started or repeated there. Its
  workouts stay in history, progress, and the CSV export, and the gym filters in
  history and progress still offer it, marked "(archived)". The active workout's
  gym cannot be archived: finish or cancel the workout first.

Archived gyms are listed under **Archived** at the end of the Gyms section, and
**Restore** brings one back everywhere. A new gym cannot reuse an archived gym's
name; restore the archived gym instead.

Exercise Configurations lists the equipment and machine details saved for each
gym, grouped by gym. **Delete** removes a saved choice without deleting its
recorded Sets or history. A configuration used in a workout stays under
**Archived** but disappears from Recent; Repeat this workout and starting a
routine leave it out. History, progress, "Last workout", and the CSV export
keep it. A configuration that no workout uses is removed permanently, also
from any routine that lists it.

Archived configurations are listed under **Archived** with their gym, and
**Restore** offers one under Recent again. Choosing the same exercise,
equipment, manufacturer, and label in the picker also restores it. A
configuration whose custom variation is archived stays listed but says that
Recent hides it until the variation is restored.

Custom Exercise Variations lists the variations you created, grouped by exercise. Starter
catalog exercises are not listed and cannot be changed, because Gymdex adds
missing starter variations back when it starts.

- **Rename** on an exercise or variation changes the name in the exercise
  picker, Recent, progress, and new workouts, including repeated ones. Completed
  workouts keep the name they were recorded with. Exercise names must be unique, and a variation name must be
  unique within its exercise, archived variations included, regardless of
  capitalization. An exercise that also has starter variations, such as Bench
  Press with your own Close Grip variation, cannot be renamed; its variations
  can.
- **Equipment** opens the variation's equipment chips. Add any new choice one at
  a time. The × appears only on choices no workout has recorded, and never on
  the last one. Removing a choice also removes saved exercise configurations
  that use it, which no workout uses either. Tracking type and Assisted stay as
  created.
- **Delete** appears for a variation no workout uses. It removes the variation,
  its equipment and saved configurations, any routine lines that list it, and
  the exercise too once it has no variations left.
- **Archive** appears for a variation used in a workout. It disappears from the
  exercise picker and Recent, but history, progress, and the CSV export keep
  it, and Progress still offers it, marked "(archived)". If another phone still
  has the picker open, adding the archived variation there is refused with
  "… is archived. Restore it in Manage to add it."

Archived variations are listed under **Archived** at the end of the Custom
Exercise Variations section, and **Restore** offers one in the picker again. Creating a
custom exercise with an archived variation's name is refused; restore the
archived variation instead.

## Settings

Open **Settings** from the header to choose whether the rest timer starts after
each completed set and how long it runs. The initial interval is 2 minutes;
your existing saved interval and enabled choice take precedence. Preferences
stay in this browser. Returning to your workout keeps unfinished Sets, Notes,
and the current countdown.

## Rest timer

Turn on Rest timer during an active workout and choose a rest interval. Marking
a valid set complete starts the countdown, including when the phone is offline.
For [supersets](#supersets), the countdown starts after a round.
The timer can be started, paused, resumed, or reset manually; before it starts
and after a reset, it shows the chosen interval. Its enabled state
and interval are kept in this browser; a running countdown is not restored after
the page closes. To hear about the end of a rest while the app is closed or the
phone is locked, turn on [Notifications](#notifications).

When the countdown finishes, Gymdex plays a short double beep and vibrates the
phone where the browser supports it. Phones only allow the sound after a tap, so
the beep is enabled by checking Done or tapping Start or Resume; a silent switch
or muted media volume can still mute it. iPhones and iPads do not vibrate
because Safari has no vibration support. If the countdown ends while the app is
in the background or the screen is locked, the cue can be late or wait until
you return to the app. When you return more than 30 seconds after the countdown
ended, the timer shows it finished without the cue.

## Notifications

Turn on **Notifications** in Settings to get two reminders from the server, even
when Gymdex is closed or the phone is locked:

- **Rest over** when a rest countdown ends. Starting, pausing, resuming or
  resetting the rest timer tells the server the new end time. The notification
  can also show while Gymdex is open, next to the in-app beep.
- **Still working out?** every full hour since the Active Workout started, with
  how long it has been going. Tapping it opens the workout with the Still
  training? question (Finish it or Keep going). Finishing or canceling the
  workout ends the reminders.

On iPhone this needs iOS 16.4 or newer and Gymdex added to the Home Screen from
Safari's Share menu; the switch only works in the Home Screen app, and iOS asks
for permission when you turn it on. If you denied it, allow it again in iPhone
Settings, Notifications, Gymdex. **Send a test notification** checks the whole
path. Each phone turns notifications on for itself; reminders go to every phone
that did.

The phone has to reach the server for the rest end time to arrive, so a rest
started without signal sends no notification. The server sends reminders
through Apple's or Google's push service, so the Pi needs internet access.
Reminders the server could not send on time (it was down) are skipped rather
than sent late.

Notifications need the `cryptography` Python package (`python3-cryptography`
on Debian and Raspberry Pi OS). Without it Gymdex runs as before and Settings
says the server cannot send notifications. On first start the server creates
its VAPID key at `vapid-private-key.pem` beside the database (readable only by
its owner, never in git); set `GYMDEX_VAPID_PATH` to keep it elsewhere. The
VAPID subject defaults to the project's GitHub URL; override with
`GYMDEX_VAPID_SUBJECT` (a `mailto:` or `https:` URL). Keep the key file: a new
key ends every phone's subscription, and each phone then has to turn
notifications off and on again.

## Log sets

Each newly added exercise starts with one empty, not completed set for every
set in its Last workout reference (see below), or one empty set when there is
none. The rows already exist on the server, so they can be filled in by typing
or by tapping "Last workout" even if the gym signal drops. Enter kilograms and
reps, or seconds for duration exercises. Weight is optional and takes a decimal
point or comma (62.5 or 62,5). Assisted variations,
such as Assisted Pull-up, label the weight Assist kg: enter the machine's
counterweight as a positive amount and Gymdex stores it as a negative value.
Checking Done beside the inputs saves the set as completed right away.
Valid edits, including unfinished sets, save automatically after a short typing
pause, and pressing Enter in a field saves immediately. Add set creates another
row that copies the weight and reps or seconds of the set above it, saved but
not completed; Gymdex saves any edit to the set above first. The × in a set's
corner deletes it after confirmation, and the remaining sets are renumbered, as
in history. Sets can be edited while the workout is active.

Tap **−1** or **+1** under Reps to adjust just the rep count. On a blank set,
the buttons use the matching Last workout reps as the starting point. With no
reference, **+1** starts at one. Reps never step below one. These buttons also
work when correcting reps in History.

To adjust weight without typing, open an exercise’s **⋯** menu and choose an
increment under **Weight buttons**. This browser remembers it for that Exercise
Configuration until you choose **Off**. On a blank weight, the buttons start
from the Last workout weight when available, otherwise zero. They change only
the weight. For Assisted variations, **+** increases the counterweight. The
same buttons appear when correcting a set in History.

Each exercise's **⋯** button, beside its done count, opens a sheet with the
tracking hint, **Record sides**, **Weight buttons**, **View progress**,
**Change variation**, **Replace exercise**, **Superset with…**, **Reorder exercises**, **Add note** (while the exercise has none) and, last,
**Remove exercise**. **Remove exercise** deletes the exercise with all its sets
after confirmation, and also discards any unsaved drafts for its sets and note
on this phone.

Tapping an exercise's equipment and machine line, under its name, opens
**Edit manufacturer / machine**, which fixes
them without adding the exercise again, for example when you picked the wrong
manufacturer. It opens the same equipment, Manufacturer and Machine label
choices as adding an exercise, starting from the current ones; **Save** switches
the exercise to that configuration at this gym, and **Cancel** leaves it as it
was. The exercise keeps its sets and note, and its "Last workout" values then
come from the last workout with the new configuration. Choosing an archived
configuration's details restores it. The previous configuration is deleted when
no workout and no routine uses it any more, so a mistaken machine does not stay
under Recent. Edit manufacturer / machine is only on the active workout, not in history.

**Change variation**, in the ⋯ sheet, switches the exercise to another variation of
the same exercise, or to a new one you name there, such as Archer for Pull Up. A
new variation gets the current one's tracking, equipment, Muscle Groups and
Assisted setting, and creating it needs a connection. The exercise keeps its note,
sets and machine; equipment is asked for only when the chosen variation does not
offer the current one. Values are cleared only as for **Replace exercise**.

**Replace exercise**, in the ⋯ sheet, swaps the exercise for another one, chosen
from Recent, the catalog, or a new custom exercise, and keeps its note and set
slots. It is only on the active workout: a finished workout's exercises cannot be
replaced, from history or anywhere else. When the new exercise records sets
differently (Repetitions versus Duration, or assisted versus not), its sets'
weight, reps or seconds, and effort are cleared and done sets are marked not done;
Gymdex asks first when any set has values to lose.

Notes are optional free text, up to 1,000 characters, for anything the numbers
don't capture. They stay collapsed so they never get in the way of logging sets:
choose **Add note** in an exercise's ⋯ sheet, or tap **Add workout note** under the
workout's gym and start time, to open a text box. An exercise note shows above
the exercise's name once it has text. A collapsed note shows its first words. Notes save
like sets: automatically after a short typing pause or when you leave the box,
with a draft kept on this phone until the server has it, so a note typed without
signal is not lost. A note still waiting to save opens when the page reloads.

### Supersets

Add both exercises to the workout. In either exercise’s **⋯** menu, choose
**Superset with…** and tap the other exercise. Tap **Done** to jump to the
partner’s next unfinished set, or tap the partner’s name to switch manually.
When the two exercises have the same number of completed sets, the rest timer
starts if enabled. Once one exercise is finished, any remaining sets on the
other get their own rests.

Choose **Unpair superset** in either menu to separate them. You can have
multiple pairs. Starting a routine restores its supersets. Pairing changes
during a workout survive offline reloads on this phone and leave the saved
routine alone. Finish syncs the final pairs along with the workout. History
shows matching superset numbers, and **Repeat this workout** and **Save as
routine** carry the pairs forward. To update the original routine, save under
its name and confirm **Replace routine**. Older workouts without stored
pairings stay unpaired.

### Reorder exercises

Modelled on Strong, where holding an exercise name collapses the workout to a
list of names that you drag:

- **Hold an exercise name** (about half a second) on the workout or a routine.
  A compact list of names opens with that exercise already lifted under your
  finger; keep your finger down and drag. You can also open the list with
  **Reorder exercises** in the **⋯** sheet (or on a routine) and drag a row's
  **≡** handle (right away) or hold the row itself.
- While you drag, the lifted row follows your finger, the others slide apart to
  show where it will land, and the list scrolls by itself while you hold near
  its top or bottom edge. The page underneath does not scroll. On Android a
  short vibration marks the lift; iPhone browsers do not allow vibration.
- Let go and the row settles into the gap. Each drop saves once, however far
  the row travelled: in a workout it is one queued change on the phone (see
  [Offline-first logging](#offline-first-logging)), so reordering works offline;
  a routine is saved to the server and needs a connection. If a save fails,
  the list goes back to the saved order and says why.
- Swipe a row left to remove that exercise (you are asked first).
- Keyboards and screen readers: each row has **Move up** and **Move down**
  buttons (hidden until focused) and a **Remove** button, and Arrow Up / Arrow
  Down on a focused **≡** handle move the exercise. **Escape** during a drag
  puts the row back. The list announces the position while you drag.
- Each row moves independently. Moving an exercise keeps its superset pairing.
- With *Reduce motion* turned on, rows move without animation.

Routines no longer have **Move up** / **Move down** buttons on each exercise;
the order list replaces them, with the same buttons for keyboards and screen
readers.

## Offline-first logging

Logging a workout never waits for the server. Adding an exercise, adding and
removing sets, editing weight, reps or seconds, effort, side and set type,
notes, reordering, replacing an exercise, changing its machine, completing sets
and finishing the workout all happen on the phone first and sync in the
background. A line under the header says where things stand:

- **Synced**: the server has everything.
- **Saved on phone, syncing…**: changes are on the phone and on their way.
- **Offline. Saved on phone; syncs when you are back online.**
- **Not synced: … was refused.** The server said no (for example the workout was
  finished on another device). The change stays on the phone with **Retry** and
  **Discard change**; Discard asks first. Nothing is dropped silently.

How it works:

- Set and note edits are drafts on the phone, as before. Structural changes
  (add or remove an exercise or set, reorder, replace, change machine, finish)
  go into an ordered outbox in the browser's storage (`gymdex:outbox:v1`). It
  survives closing the app and reloading offline; on reload the queue is applied
  again on top of the last loaded workout, so the screen shows what you logged.
- The outbox sends one change at a time, in order. Things created offline get a
  temporary negative id; when the server answers, the phone swaps in the
  server's id everywhere (screen, drafts and later queued changes). Set and note
  drafts for something new are sent once the server knows it.
- Adds carry a request id, so a retry after a lost answer gets the first answer
  instead of a copy. Deletes treat "not found" as done, finishing an already
  finished workout succeeds, and the other changes set values, so repeating them
  is harmless.
- Lost connections, timeouts and server errors (5xx, 408, 429) retry with
  backoff (1, 2, 5, 10, 20, then every 30 seconds, plus a little jitter), and at
  once when the connection comes back or you return to the page. Any other
  refusal stops the queue and is shown as above.
- The server stays authoritative: every change is checked there as before, and
  the phone takes the server's answer (its ids, Last workout, set slots and
  bests for an exercise added offline). The API gained only additive fields: Add set accepts optional `weight`, `result`, `side` and
  `set_type` (the values the phone showed) and a `request_id`, and Add exercise,
  Replace and Edit machine also answer with the exercise as `entry`.
- The exercise list for Add exercise is kept per gym on the phone after it loads
  once, so you can add from it offline (or after 3 seconds on a very slow
  connection).

Finishing offline validates your sets on the phone, queues the finish after
everything else, and returns to the start screen. The workout appears in
History once it syncs, ending when you tapped Finish. Starting another workout waits until the queue has
synced, so two workouts never overlap.

Limits: canceling a workout, starting one, creating a custom exercise, History
and Progress, and editing finished workouts still need the server. An exercise
added offline shows Last workout and bests after it syncs. The queue belongs to this
browser and site address, does not sync while the app is closed, and is lost if
browser site data is cleared. Use one device at a time when editing a workout.

If a set has an invalid value (for example Done without reps), it stays on the
phone highlighted until you fix it; finishing scrolls to it and says why.
Server-rejected sets show a Retry button for a manual retry after review.

After one online visit over HTTPS, the app caches its files and last loaded
workout so it can reopen offline. Localhost also supports this for development;
a plain HTTP LAN address does not support offline reopening.

If browser storage is unavailable, the page warns you to keep it open until
changes reach the server. Local drafts are a recovery aid, not a database backup.

Exercise names include the variation throughout the catalog, recent choices,
and workout, for example Bench Press and Incline Bench Press.
The workout header shows the start time and how long the workout has been
running; the elapsed time updates every 30 seconds while the page is open.
Finish workout is below the exercise list. Cancel workout
asks for confirmation, then discards the active workout and all its exercises
and sets, including unsaved edits. Saved gym equipment configurations and
completed workouts are kept.

Every confirmation (finishing or canceling a workout, removing a set or
exercise, deleting a set from history, deleting or archiving in Manage, and
removing an exercise from or deleting a routine) appears
in Gymdex's own sheet rather than the browser's confirmation box, so it also
works in in-app browsers that suppress that box. The action button names the
action, for example **Remove** or **Finish**, and is red when it deletes,
archives or discards something. **Keep** or **Back**, Escape, or a tap outside
the sheet leaves everything as it was.
Naming a routine uses the same kind of sheet with a text box instead of the
browser's prompt. A name the server refuses, such as a duplicate, shows its
reason in the sheet so it can be corrected.

If the active workout started more than 3 hours ago, a "Still training?" banner
appears when the workout opens. **Finish it** uses the normal Finish workout
flow. **Keep going** hides the banner for that workout; this browser remembers
the choice, so reopening the app does not ask again.

Last workout values come from the most recent completed workout with the same
gym, exercise variation, equipment, manufacturer, and machine label in which
that exercise has at least one completed set. A later workout where the exercise
was added but no set was completed is skipped, so it never hides the last time
you actually did it. If that combination occurred more than once, its last
occurrence with a completed set supplies the reference. Adding an exercise,
repeating a workout, and starting a routine take the starting sets' sides and
set types from the same reference.
Only completed sets are shown, in order, as one quiet line at the top of each
set; a set with nothing from last time shows no line. Tap a set's "Last workout" line to
copy those values into the set and save them like any other edit; this does not
mark the set completed. It fills only empty fields, so values you typed are never
overwritten; the exception is a set that Add set copied from the set above and
that you have not typed into or completed yet, which it fills completely.

## Effort

Each set can record how hard it was: **Failure**, or **0, 1, 2, 3 or 4+**
reps left in reserve (RIR). Tap **RIR** beside a set's Reps label to choose; the
choice saves at once, also on a completed set, and the button then shows it in
orange, for example **RIR 2** or **Failure**. Tap the selected value again to
clear it. Failure means you tried another rep and missed it; 0 means you stopped
with nothing left but did not try. Duration sets have only Failure: tap
**Failure** beside Seconds to turn it on or off.

If you tap **Done** first, a shortcut at the bottom of the screen lets you
add **RIR** or **Failure** to the set you just finished, even after switching
exercises. It goes away when you choose an effort, tap **×**, or finish
another set.

Effort is optional and never needed to mark a set Done. It appears in the
"Last workout" line, completed workouts (where **Edit set** can correct it),
the sets shown for a tapped progress point, and the CSV export. Tapping "Last
workout" copies only the weight and result, and charts and best values ignore
Effort.

## Sides for single-limb exercises

For one-arm or one-leg work, open the exercise's **⋯** sheet and turn
on **Record sides**. Each set's number gets a small **R** (red) or **L** (purple),
using last workout’s sides when available, otherwise alternating from R. The current side is shown above the inputs. Tap the number to switch the side, and **Add set** takes the
other side of the set above. The next workout with that Exercise Configuration starts its
sets with last time's sides, so "Last workout" compares right with right and
left with left. Both sides has its own previous sets too. Progress charts,
set counts and personal records are separate for each side and for both sides.
Turning the switch off returns all sets of this exercise in the active workout
to both sides. Past workouts keep their original side tags. In
completed workouts, **Edit set** can change a set's side.

## Set types

Tap a set's number, at the start of its row, to mark it as a **Warm-up**,
**Drop set** or **Myo-reps**, or back to a **Working set**. A marked set shows
**W**, **D** or **M** in place of its number, and only working sets are numbered,
so a warm-up then two working sets read W, 1, 2. **Add set** copies the type of the set above, and the next workout
with that Exercise Configuration starts its sets with last time's types. Warm-ups
are left out of Progress; drop sets and myo-reps count like any other set. In
completed workouts, **Edit set** can change a set's type.

## Compact workout view and finish summary

Checking **Done** on the last unfinished set collapses the exercise when all
its sets are valid. Tap the heading to reopen it, edit a set or add another.
In Pop and Pop Dark, **Done** also advances to the next unfinished set.
Completion counts stay
visible, and collapsing keeps input values and drafts. The **⋯** sheet holds
the less frequent actions, and the machine line opens the manufacturer and
machine editor. A set's "Saved to server" shows for a moment after each save
and then fades; waiting, failed and blocked saves keep their message. A pending
note opens after an offline reload, and a draft blocking Finish expands so it
can be corrected.

The rest timer keeps its clock and Start/Pause controls compact. Open **Timer
settings** to change the interval or reset it. The timer still starts after a
completed set when enabled. Exercise picker sheets support Escape, keep Tab
focus inside the sheet, and return focus to the opening control.

Finishing shows a summary with elapsed time, exercises with completed sets,
and completed-set count. **Save as routine** saves that workout as a plan;
**View workout** opens its history detail. **Done** dismisses the summary.
The summary is shown for the current page session, while the workout itself
remains in History.

## New bests

Gymdex marks personal records the way the Strong app does. When a completed
set beats your earlier bests, it gets a gold **New best** pill naming what it
beat. The finish summary and the workout's history detail list every new best
with the previous value, for example "Weight 105 kg (was 100 kg)".

| Record | Counts for | Meaning |
| --- | --- | --- |
| Weight | loaded sets | heaviest weight |
| Est. 1RM | loaded sets of 1–12 reps | Brzycki estimate, weight × 36 / (37 − reps), as Strong uses |
| Set volume | loaded sets | weight × reps of one set |
| Least assistance | assisted sets | less assistance than ever (assistance is stored as negative weight, so this is the highest weight, as in Progress) |
| Most reps | sets without weight | most reps in one set |
| Longest time | duration exercises | longest set |

- Only completed sets that are not warm-ups and have a result count. That
  matches Strong, which leaves warm-ups out of its records, and matches
  Progress and "Last workout".
- Bests are kept per Exercise Configuration at the Gym, which is the same key
  "Last workout" uses. A machine at another gym or with other equipment has its
  own bests.
- Each Side has its own bests, so a left-side set is compared only with
  earlier left-side sets.
- A set is a new best only when it is strictly better than every earlier
  completed workout. Ties do not count.
- The first time you do an exercise there is nothing to beat, so nothing is
  marked.
- In one workout, only the best set of each kind carries the record. On a tie,
  the earlier set carries it.
- The pill appears as soon as a set is completed, offline too. The server sends
  the earlier bests (`record_bests`) with the active workout, and
  `static/records.mjs` applies the same rules as `gymdex/records.py`. The pill
  follows the set as typed, including edits not yet synced, and disappears
  when the set is uncompleted or is no longer the best.
- History detail records (`records` per exercise and `record_count` per
  workout from `/api/history/<id>`) are computed from the data on every
  request. They compare only with workouts finished earlier, so editing or
  deleting an old workout updates them, and no schema change was needed.

## Run locally

Gymdex needs Python 3.11 or newer and no third-party packages, except the
optional `cryptography` package for [Notifications](#notifications).

```bash
./run.sh
```

Open <http://127.0.0.1:8080>. The SQLite database is created at
`data/gymdex.sqlite3` by default. Override it with `GYMDEX_DB_PATH`.
Keep the terminal open while using the app. Press Ctrl+C in that terminal to
stop the server.

Restart a running server after updating the Python code. Database migrations
run automatically at startup and preserve existing workouts. Exercises recorded
before set logging was added start with no sets; use Add set to begin logging.

Run the tests with:

```bash
python3 -m unittest discover -s tests -v
```

The browser behavior, workout editing, and cache regression tests use Node.js
18 or newer, with no additional packages. Node.js is only needed for these tests:

```bash
node tests/app.test.mjs
node tests/mobile.test.mjs
node tests/workout-editor.test.mjs
node tests/outbox.test.mjs
node tests/rest-timer.test.mjs
node tests/notifications.test.mjs
node tests/keyboard.test.mjs
node tests/confirm-sheet.test.mjs
node tests/choice-field.test.mjs
node tests/exercise-search.test.mjs
node tests/records.test.mjs
node tests/exercise-reorder.test.mjs
```

The optional browser regression test uses Playwright, a separate headless
Chromium browser, a temporary database, and an OS-assigned loopback port. It
stops its own server/browser afterward. Install the test dependency outside
the repository and run:

```bash
npm install --prefix /tmp/gymdex-browser playwright
/tmp/gymdex-browser/node_modules/.bin/playwright install chromium
GYMDEX_PLAYWRIGHT_PATH=/tmp/gymdex-browser/node_modules/playwright node tests/browser-smoke.mjs
```

The test prints the directory containing its results, server log and disposable
database. On failure it also saves a screenshot when the page is available.
For a full set of screenshots, set `GYMDEX_BROWSER_ARTIFACTS` to a new directory
before running the test. This does not add runtime dependencies to Gymdex.

For a phone smoke test, open Gymdex online, add an exercise and a few sets, then
disconnect the phone. Edit an existing set and reload. Confirm the values are
restored, reconnect, and wait for the saved-to-server status. Check Assist kg
on an assisted variation, editing the middle of an exercise search, and
scrolling with the keyboard open. Sheets and dialogs shrink to the part of the
screen above the keyboard and keep the field you are typing in visible; check
Equipment options in Create custom exercise, a rename in Manage, and naming a
routine.

Without a phone, use the Android emulator (it needs the Android SDK in
`~/Android/Sdk` with an AVD named `gymdex_pixel`; override with `ANDROID_HOME`
and `AVD`):

```bash
scripts/android-emulator.sh
```

It boots the emulator, starts Gymdex on `data/emulator.sqlite3` if nothing is
listening on port 8080, and opens it in the emulator's Chrome at
`http://localhost:8080` through `adb reverse`, so the service worker registers
as it does over HTTPS. The emulator's own network toggle does not cut this
connection; for the offline check run `adb reverse --remove tcp:8080`, and
`adb reverse tcp:8080 tcp:8080` to reconnect. Inspect the page from desktop Chrome at
`chrome://inspect`.

When changing cached app assets, also bump the cache version in `static/sw.js`
so a newly installed worker refreshes the offline copy. Close existing app tabs
and reopen to activate a waiting worker update.

## Raspberry Pi and Tailscale

Copy this repository to the Pi, run the service on localhost, then expose it
only to your tailnet:

```bash
python3 -m gymdex.server --host 127.0.0.1 --port 8080
sudo tailscale serve --bg 8080
```

Tailscale prints the private HTTPS address. Open that address on a phone that is
connected to the same tailnet. Once it loads over HTTPS, use **Add to Home Screen**
(Safari's Share menu on iPhone, or the browser menu on Android) for app-like
access: Gymdex then opens full screen with its own dumbbell icon. Use the HTTPS
address, not plain `http://`, because the offline app shell only works over HTTPS.

The icons are PNGs in `static/`. To change them, edit and run
`python3 scripts/make_icons.py`, which regenerates them with the standard
library only.

For a persistent installation at `~/apps/gymdex`, copy
[deploy/gymdex.service](deploy/gymdex.service) to
`~/.config/systemd/user/gymdex.service`, then enable it as a systemd user service.
To keep daily backups on the Pi and on a second machine, see
[Daily backups](#daily-backups).

## Export and database backup

Use **Export CSV** in Workout history to download workout, exercise, and set rows.
The CSV includes empty workouts and unfinished sets. The `effort` column holds
each set's Effort (`failure`, `0` to `3`, or `4+`; empty when not recorded), and `side`
holds `right` or `left` (empty for both sides). `set_type` holds `warmup`,
`drop` or `myo` (empty for a working set). The `workout_note` and
`exercise_note` columns hold the notes; a note repeats on every row of its
workout or exercise. It is for spreadsheets and
analysis; it does not contain the full catalog or gym configurations. Unlike the
app, the export keeps timestamps in UTC, as its `started_at_utc` and
`completed_at_utc` column names say. Text fields that could be interpreted as
spreadsheet formulas are prefixed with an apostrophe.

For a complete, restorable copy, use SQLite's online backup API through the
included command. It can safely snapshot a running Gymdex database:

```bash
python3 -m gymdex.backup backup ~/gymdex-backup.sqlite3
```

Copy the backup somewhere other than the Pi and verify you can restore it.
[Daily backups](#daily-backups) makes the off-device copy automatically; verify
a restore by hand now and then (see
[Verify a restore from a received backup](#verify-a-restore-from-a-received-backup)).
To restore, stop the Gymdex service first and keep a copy of the current
database. Then run:

```bash
systemctl --user stop gymdex
python3 -m gymdex.backup backup ~/gymdex-before-restore.sqlite3
python3 -m gymdex.backup restore ~/gymdex-backup.sqlite3 --replace
systemctl --user start gymdex
```

The command uses `data/gymdex.sqlite3` by default, or `GYMDEX_DB_PATH` when set.
Pass `--db PATH` to choose a different database. Backup refuses to replace an
existing output unless you pass `--replace`. Restore checks that the source is a
readable Gymdex database and requires `--replace` for the destination. A restore
also refuses to write beside leftover SQLite journal files; stop the service
and let SQLite close or checkpoint the database before retrying.

### Daily backups

Two sets of systemd user units in [deploy/](deploy/) keep 14 days of backups on
the Pi and send a copy to a second machine on your tailnet with Taildrop
(`tailscale file cp`):

- On the Pi, `gymdex-backup.timer` runs `gymdex-backup.service` every night at
  about 03:30, or at the next boot if the Pi was off. It writes
  `~/gymdex-backups/gymdex-YYYY-MM-DD.sqlite3`, deletes dated backups older than
  the newest 14 days, and sends the new file to the device named in
  `~/.config/gymdex/backup.env`. Without that file the backup stays on the Pi.
- On the backup machine, `gymdex-backup-receive.service` moves arriving files
  into `~/gymdex-backups`, and `gymdex-backup-prune.timer` keeps the newest
  14 days there.

Each backup is a full copy of the database, so the newest one is enough to
restore. If the backup machine is off or asleep, the send fails. The local
backup is kept, the service is marked failed, and systemd retries the whole
backup every hour until a send works. Only the newest backup is sent; days
missed while the backup machine was away are not sent later. If the same day is
sent twice, the backup machine keeps both, and the copy with the highest number
in `gymdex-YYYY-MM-DD (N).sqlite3` is the latest.

The same commands work by hand:

```bash
python3 -m gymdex.backup daily ~/gymdex-backups --keep 14 --send-to rhel-thinkpad
python3 -m gymdex.backup prune ~/gymdex-backups --keep 14
```

`daily` reads the target from `GYMDEX_BACKUP_TARGET` when `--send-to` is not
given. Running it again on the same day replaces that day's backup. `prune`
only deletes files named `gymdex-YYYY-MM-DD.sqlite3` or
`gymdex-YYYY-MM-DD (N).sqlite3`.

#### One-time setup on both machines

Taildrop only sends between devices signed in to the same Tailscale account.
Let your user run `tailscale file` without `sudo`, and make sure user services
run while you are logged out:

```bash
sudo tailscale set --operator=$USER
loginctl show-user $USER --property=Linger   # needs Linger=yes
sudo loginctl enable-linger $USER             # only if it said Linger=no
```

#### Backup machine (for example `rhel-thinkpad`)

Set this up first so the Pi's first send has somewhere to go. The prune step
needs a copy of this repository at `~/apps/gymdex`, as on the Pi. The backup
commands work with Python 3.9, the default `python3` on RHEL 9.

```bash
git clone <this repository> ~/apps/gymdex    # or copy it, as on the Pi
mkdir -p ~/.config/systemd/user
cp ~/apps/gymdex/deploy/gymdex-backup-receive.service \
   ~/apps/gymdex/deploy/gymdex-backup-prune.service \
   ~/apps/gymdex/deploy/gymdex-backup-prune.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now gymdex-backup-receive.service gymdex-backup-prune.timer
systemctl --user status gymdex-backup-receive.service   # should be active (running)
```

The receiver moves every file sent to this machine with Taildrop into
`~/gymdex-backups`, not only Gymdex backups. Pruning leaves other files alone.

#### Raspberry Pi

Update `~/apps/gymdex` to this version, then install the timer and name the
backup machine as it appears in `tailscale status`:

```bash
tailscale file cp --targets                  # the backup machine must be listed
mkdir -p ~/.config/systemd/user ~/.config/gymdex
cp ~/apps/gymdex/deploy/gymdex-backup.service \
   ~/apps/gymdex/deploy/gymdex-backup.timer ~/.config/systemd/user/
printf 'GYMDEX_BACKUP_TARGET=rhel-thinkpad\n' > ~/.config/gymdex/backup.env
systemctl --user daemon-reload
systemctl --user enable --now gymdex-backup.timer
systemctl --user start gymdex-backup.service  # first backup now
```

The backup uses the same database as the app, `data/gymdex.sqlite3` inside
`~/apps/gymdex`. If you set `GYMDEX_DB_PATH` for the app, add the same line to
`~/.config/gymdex/backup.env`.

#### Check that the timer ran

On the Pi:

```bash
systemctl --user list-timers gymdex-backup.timer   # LAST and NEXT run times
systemctl --user status gymdex-backup.service      # result and the last log lines
journalctl --user -u gymdex-backup.service -n 20
ls -l ~/gymdex-backups
```

A successful run logs `Backed up …` and `Sent gymdex-YYYY-MM-DD.sqlite3 to …`
and the service is `inactive (dead)`. After a failed send it shows
`activating (auto-restart)` and `Could not send …` until the hourly retry
works. On the backup machine, `ls -l ~/gymdex-backups` shows the received
files, and `systemctl --user list-timers gymdex-backup-prune.timer` shows the
prune runs.

#### Verify a restore from a received backup

On the backup machine, restore the newest backup into a scratch database. The
restore checks that the file is an intact Gymdex database; a damaged or wrong
file fails with an error:

```bash
cd ~/apps/gymdex
ls ~/gymdex-backups
python3 -m gymdex.backup restore ~/gymdex-backups/gymdex-YYYY-MM-DD.sqlite3 \
  --db /tmp/gymdex-restore-check.sqlite3 --replace
python3 -c "import sqlite3; print(sqlite3.connect('/tmp/gymdex-restore-check.sqlite3').execute('SELECT count(*), max(completed_at) FROM workouts').fetchone())"
```

The last command prints the number of workouts and when the latest one was
completed, in UTC. To look through the restored data in the app, start a
second server on the copy (Gymdex needs Python 3.11 or newer; on RHEL 9 install
`python3.11` and use it here), open <http://127.0.0.1:8099>, and check Workout
history. Press Ctrl+C when done and delete the scratch file:

```bash
GYMDEX_DB_PATH=/tmp/gymdex-restore-check.sqlite3 python3.11 -m gymdex.server --port 8099
rm /tmp/gymdex-restore-check.sqlite3
```

To restore the Pi from a received backup, send it back
(`tailscale file cp ~/gymdex-backups/gymdex-YYYY-MM-DD.sqlite3 <pi>:`), fetch
it on the Pi with `tailscale file get ~/`, and follow the restore steps above.

## Data model

Exercise configurations belong to a gym. A configuration can record equipment,
a manufacturer, and a machine label. When it is added to a workout, Gymdex
copies those details into the workout record so old workouts do not change when
the gym configuration is edited later. Edit manufacturer / machine on the active workout
updates that copy and the configuration it refers to. A routine refers to a gym's configurations
and stores their order, set counts and superset pairings.
