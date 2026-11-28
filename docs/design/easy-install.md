# Easy install without a paid Apple account

28 Nov 2026. Approved by Colin as "free fixes now, decide on the account later".

## Why

The two most used neighbours install with one command (`npx safari-mcp`, a Homebrew cask).
Claufari took four lines, and on a Mac without an Apple certificate setup ended in a dead
end: it said to tick "Claufari" in Safari's Extensions list, where an unsigned extension
does not appear.

## Approaches

1. **A signed, notarized download** (and a Homebrew cask on top of it). Closes the gap
   completely. Needs a paid Apple developer account, which is Colin's decision and not made.
2. **One pasted line that builds locally** (chosen). Free, keeps the secret and the build on
   the person's Mac, and nothing in it is wasted if the account comes later.
3. **A second engine over AppleScript**, as safari-mcp has, so that no extension is needed.
   Rejected: the per-site permission by a real click and the session's own window both live
   in the extension.

## What was built

- `scripts/get.sh`: checks for Apple's command line tools and Node 18 before anything is
  written, clones to `~/.claufari` (or updates it), runs `scripts/install.sh`, then starts
  `claufari setup` on the terminal. No `sudo`.
- `claufari update`: pulls the folder recorded in `<settings>/source` and reinstalls. It
  refuses a folder that is not on `main` or has changes of its own.
- `claufari setup`, step 2: on an ad hoc build it gives Safari's three ticks (Advanced >
  Show features for web developers; Developer > Allow unsigned extensions; Extensions >
  Claufari), waits, and checks. Places measured in Safari 27.2's own settings text.
- `scripts/install.sh`: always writes the `claufari` command and says how to add its folder
  to the path.

## Not solved here

Safari forgets "Allow unsigned extensions" whenever it quits (long-standing behaviour; not
re-measured on Safari 27, because it needs clicks in Safari's settings). Only a certificate
removes that: a free Apple ID one made in Xcode, or the paid account for everyone at once.
