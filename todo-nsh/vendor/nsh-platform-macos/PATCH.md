# nsh-platform-macos 0.11.1 local patch

This directory is a vendored copy of the crates.io package
`nsh-platform-macos` 0.11.1 (upstream: <https://github.com/longbridge/nsh>).
Its tests are not included because they are NSH's internal host tests, not
this app's behavior suite.

## Why

On macOS, upstream NSH shows a normal `AlertDialog` as an `NSAlert` sheet.
`NSAlert.beginSheetModalForWindow` spends 250-400 ms inside AppKit's
`NSSheetMoveHelper`/`NSMoveHelper` opening animation before the first frame
is visible. In an NSH app that produces a visible pause before the system
confirmation appears.

## Change

Only `src/system.rs` differs from upstream:

- a regular `AlertDialog` (`dialog.sheet == false`) is shown on its own with
  `NSAlert.runModal()`, instead of as a window sheet;
- its `NSWindow` gets `NSWindowAnimationBehavior::None` before `runModal()`;
- an action sheet (`dialog.sheet == true`) still uses
  `beginSheetModalForWindow`.

The dialog is still the native AppKit `NSAlert` created by `nsh/base`'s
`AlertDialog`; only the presentation path and its animation are changed.

## Removal

When upstream NSH fixes the macOS alert presentation, remove this directory
and the `[patch.crates-io]` entry from `todo-nsh/Cargo.toml`, then rerun the
real-host timing check.
