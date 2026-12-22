---
name: upgrade
description: Gets the newest Drillmaster plugin and moves this project, with every open session of it, to that version, without a restart. Only Owner starts it, by typing /drillmaster:upgrade; never call it on your own, also not when session start says a newer version waits.
---

# Upgrading Drillmaster

The pin (`drillmaster.json` in the project's Drillmaster repository) says which Drillmaster version
runs the project, and every session works on that version. This skill gets the newest plugin, moves
the pin to it, and moves the open sessions along. It needs a network connection.

1. Call `drillmaster_upgrade({})`. It works only when Owner's latest message in this session is
   `/drillmaster:upgrade`, so call it straight away, before anything else. Calls that run in other
   sessions finish first, so the answer can take some minutes: wait for it.
2. Tell Owner what it said, in a line or two:
   - upgraded: from which version to which, that every open session goes on without a restart, and
     that Owner types the same command on each other machine;
   - nothing to move: the project is on the newest version already;
   - refused, because Owner's latest message wasn't the command: ask Owner to type
     `/drillmaster:upgrade` again;
   - anything that stood in the way: relay what it says to do.
3. Nothing else: run no `claude plugin` command and change no file. Then go on with the work you had.
