# GP200 Librarian (TEST)

A browser-based patch librarian for the Valeton GP-200 (Web MIDI with SysEx, Chrome or Edge).
This repository holds only the published files of version 0.15.0, built from source commit
`5b52d20`. Licence: GPL-3.0-only (see LICENSE and ATTRIBUTION.md).

**TEST build: not the live release.**

TEST and LIVE share the `asheers.github.io` origin, so they share browser storage (history, templates,
settings, the backup folder) and the MIDI and folder permissions. Connect only one Librarian to the
GP-200 at a time, and close Chocolate Controller before any write.

Supported firmware: hardware-tested with official GP-200 firmware 1.8.0 (extensive acceptance) and 1.8.2 (condensed
compatibility acceptance, 6 December 2026: every patch kept, reads, Copy, Rename and an amp and cabinet template with Undo
verified). Windows 11 is untested. Going back from 1.8.2 to 1.8.0 is unproven: keep the 1.8.0 firmware and a full backup.

**Block templates:** an apply copies one patch's amp, cabinet or MOD settings into one other patch. Tested on one
pedal; templates show the kind and source patch, not model names; SnapTone (NAM) amps and User IR cabinets cannot be
saved; an apply is refused while a control or expression assignment adjusts a setting of an effect whose model changes.

**Backup and Restore (0.15.0):** Back up… makes an exact backup (the pedal switches patches while it reads, about
15 s). Restore to pedal… puts back one patch, a selection, a bank or all 256 slots from an exact backup, writing only
the slots that differ, each verified, with Undo and Stop after this patch. Tested on a real GP-200 with firmware 1.8.2
(restores of 1 to 3 patches, a stop part-way and its recovery); a restore that writes all 256 slots is tested on a
simulated pedal only. Backups made before 0.15.0 can be compared but not restored.

**Known limit:** Copy and Move take up to 16 selected patches. A 16-patch Copy has been tested on a real GP-200.
A 16-patch Move (32 writes) has automated coverage on a simulated pedal only; the Moves tested on real hardware were smaller.
