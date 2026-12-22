---
name: upgrade
description: Moves this project's Drillmaster pin to the version of the plugin this session runs, so that version serves the project and writes to its Drillmaster repository. Only Owner starts it, by typing /drillmaster:upgrade; never call it on your own, also not when session start says the pin is behind.
---

# Moving the project's pin

The pin (`drillmaster.json` in the project's Drillmaster repository) says which Drillmaster
version runs the project. Drillmaster takes no work while it is not the version of the plugin. This
skill moves it to the version of the plugin this session runs. It does not update the plugin itself:
that is step 1 of the README's "Upgrading", done first in this folder. Other machines update their
plugin after the move, and their work does not have to stop for it. The move needs a network
connection.

1. Call `drillmaster_upgrade({})`. It moves the pin only when Owner's latest message is
   `/drillmaster:upgrade`, so call it straight away, before anything else.
2. Tell Owner what it said, in a line or two:
   - moved: from which version to which, that work can go on without a restart, and that each other
     machine must now update its plugin. Until then Drillmaster takes no work there, and what is
     stored there waits and is published after the update;
   - nothing to move: the pin is already this version;
   - refused, because Owner's latest message wasn't the command: ask Owner to type
     `/drillmaster:upgrade` again;
   - a pin this plugin can't serve (newer, or another major): relay what to do, as it says.
3. Nothing else: run no `claude plugin` command and change no file.
