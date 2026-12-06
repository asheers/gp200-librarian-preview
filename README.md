# GP200 Librarian (TEST)

A browser-based patch librarian for the Valeton GP-200 (Web MIDI with SysEx, Chrome or Edge).
This repository holds only the published files of version 0.14.0, built from source commit
`26bca55`. Licence: GPL-3.0-only (see LICENSE and ATTRIBUTION.md).

**TEST build: not the live release.**

TEST and LIVE share the `asheers.github.io` origin, so they share browser storage (history, templates,
settings, the backup folder) and the MIDI and folder permissions. Connect only one Librarian to the
GP-200 at a time, and close Chocolate Controller before any write.

Supported firmware: tested on GP-200 firmware 1.8.0 only.

**Block templates:** an apply copies one patch's amp, cabinet or MOD settings into one other patch. Tested on one
pedal; templates show the kind and source patch, not model names; SnapTone (NAM) amps and User IR cabinets cannot be
saved; an apply is refused while a control or expression assignment adjusts a setting of an effect whose model changes.

**Known limit:** Copy and Move take up to 16 selected patches. A 16-patch Copy has been tested on a real GP-200.
A 16-patch Move (32 writes) has automated coverage on a simulated pedal only; the Moves tested on real hardware were smaller.
