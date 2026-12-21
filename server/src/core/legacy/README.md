# Legacy: how Drillmaster reads data from older versions

This folder holds all the code that reads events and documents in the forms that older Drillmaster
versions wrote. The rest of the code reads only the current forms. The stored events never change:
this code reads each old form where it is read.

What it contains:

- `fold.ts`: the old fold rules, for events written before 0.29.0 (round 33). `legacyEvent` tells
  an old event by its `drillmaster_version`. `legacyStepGuid` finds the step GUID that an old event
  names by numbers only. `legacyQuestionKey` maps an old question key with step numbers to the key
  with the step GUID. `legacyUpdated` folds an old `work_item_updated`. `legacyVerdictNext` folds an
  old verdict, which could send the work back to an earlier step. `legacyWithdrawsHandIn` withdraws
  an old hand-in that waits for a Drillmaster gate where the step now has an Owner gate.
- `workflowSettings.ts`: the step setting `update` and the change setting `open_items`, which
  0.29.0 removed. Old workflow documents and staged changes lose them where they are read, and a
  new call that names them is refused.
- `events.ts`: `legacyMigrateEvent`, which reads old event forms (`metric_recorded`, text post
  mortems) in the current form.
- `oldConditions.ts` and `conditionLabels.ts`: the old conditions on inputs, converted to the
  conditions on labels.

Each name that code outside this folder imports starts with `legacy`.

This folder is made to be removed. To remove the backward compatibility, delete the folder and the
imports that start with `legacy`, then fix what no longer compiles. After that, Drillmaster reads
only logs that a version of 0.29.0 or later wrote from the start.
