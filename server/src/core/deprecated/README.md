# Deprecated: how Drillmaster reads data from older versions

This folder holds all the code that knows the forms that older Drillmaster versions wrote. All
other code sees only the current forms. The stored logs never change.

`ProjectLog` converts each event when it enters memory (`index.ts`). There are three results:

1. The event stays as it is. Most events do.
2. The event gets a current form.
3. The event has no current form. It becomes a `deprecated` event: it changes nothing, but
   `query_logs` finds it, with all that was written in it.

A workflow document never becomes `deprecated`, because work items need it. A part that cannot be
converted is left out, and Owner is told.

## The rule for new features

The upgrade transition handles old data and old plugins. Build for the current form only.

- Old data that has no simple conversion becomes deprecated.
- The current workflow and the open work items must continue to work after the upgrade.
- A trace, token or session event may only get new fields: an older plugin on the same machine can
  still read them.
- Only the conversions compare `drillmaster_version`.

## A release that changes a form

Add one file with one `Conversion`, and put it last in `CONVERSIONS`. `release` is the first version
that writes the new form. The `drillmaster_version` of an event selects its conversions. An event
from 0.28.0 goes through the conversion of 0.29.0, and then through each later one.

- `workflow` converts a workflow document. Report each part that you leave out.
- `event` converts any other event, or gives `undefined` when it has no current form. It gets the
  workflow versions as they were before and after the conversion, not the state, so each machine
  gets the same result. It must also accept an event that is already in the new form.

A staged change of which one part has no current form is dropped as a whole: `LogConverter` also
deprecates what an older version made on that part, its hand-in and Owner's yes included. `since` is
the first version with the conversion, when that is later than `release`.

To stop the support of an old form, delete its conversion. Its events then become `deprecated`.

## The files

- `index.ts`: the conversions in order, the current event types, and the `deprecated` event.
- `before029.ts`: the conversion of 0.29.0, for all data from 0.28 and earlier.
- `before031.ts`: the conversion of 0.31.0, for all data from 0.30 and earlier: numbers become names,
  and lists of rules become references.
- `before037.ts`: the conversion of 0.37.0: a judgement of the measures from 0.36 and earlier read only
  the last 200 events of its work item, and says so.
- `workflow.ts`, `inputs.ts`, `oldConditions.ts`, `conditionLabels.ts`: old workflow documents, with
  the inputs and conditions that labels replaced.
