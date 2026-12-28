# Murmur

Push-to-talk dictation for GNOME on Wayland: TypeScript in `src/`, compiled to plain GJS modules in `dist/`. [`CONTRIBUTING.md`](CONTRIBUTING.md) has the setup, the code layout and the everyday commands.

## Gates

| After a change to | Run | What it covers |
| --- | --- | --- |
| anything | `just lint` | Formats every file dprint covers, then checks: `oxlint`, `tsc --noEmit` against the GNOME Shell type definitions, the process boundary between the shell and the preferences, the changelog, and that a changed engine carries a version PyPI does not hold yet |
| anything under `src/`, or `metadata.json` | `just review` | Shexli, the checker extensions.gnome.org prints above every review, on the built extension. It fails on any notice but the ones `scripts/review.ts` expects |
| anything under `src/lib/shell/` | `just test-shell` | The bubble and the pills, built inside a throwaway headless GNOME Shell and moved over and clicked with a real pointer. Takes about half a minute and touches nothing in the session |
| `CHANGELOG.md`, `src/lib/transcript.ts`, `src/lib/context-log.ts`, `src/lib/transcription/engine-files.ts`, `src/lib/transcription/engine-protocol.ts`, or anything under `engine/` or `scripts/` | `just test` | The parser that decides what gets published, over its rules and the repository's own changelog, how a recording's pieces become a transcript, how what was around it is kept and written, what of the engine is left to download, and how the engine's speech, voices and answers become what Murmur reads |
| `flake.nix`, `flake.release.json` or `flake.lock` | `nix build` | The release `flake.release.json` names installs on the locked nixpkgs in the layout GNOME Shell loads, and its engine answers through the store's Python and libraries |

Fix every finding before the work counts as done.

The shell half is only really checked by running it. `tsc` type-checks against definitions that lag the shell, so an API that no longer exists still passes; and a synthetic click that never lands makes a test that cannot fail. When adding a check to `scripts/shell-test/`, break the code on purpose first and watch it fail.

## Formatting

- oxc formats only TypeScript and JavaScript, because it has one indent width for every language and the other files use 2 spaces.
- Markdown tables stay as written, because aligned columns pad every row to the longest cell.
- dprint formats no Python, because a reformatted `engine/` needs a new version that everyone using This computer would have to download.

## What extensions.gnome.org reviews

Every release is uploaded to extensions.gnome.org, where a reviewer reads the built JavaScript by hand, beside Shexli's notices. These hold because a version that breaks one is rejected:

- The comment that opens `disable()` in `src/extension.ts` stays the first thing in its body and names `unlock-dialog`: the review guidelines require the reason there, and the checker looks nowhere else.
- A `gi://` import carries no `?version=`, and GStreamer is initialised only when `Gst.is_initialized()` is false.
- A timer's id belongs to the object that is destroyed with it: cleared on the line before it is set, and in that object's `destroy()`.
- Teardown runs unconditionally. No flag guards a `destroy()` or a `stop()`; a resource's own handle is the only check.
- Teardown is called `destroy()`: the checker does not see cleanup under another name.
- Nothing survives `disable()` in memory. What a recording needs across it is the `interrupted-recording` setting.
- The zip carries no Python: the reviewers do not review it, and `just review` fails on a `.py` in `dist/`. This computer's engine is `engine/`, the `murmur-engine` package on PyPI, Python because GJS cannot call the engine's C library. Its process lives for one job and is ended through the cancellable of whoever started it.
- The engine is downloaded only after someone presses **Download**, in the preferences or on a notification, and only by the extension's own JavaScript, from the URLs and checksums in `engine.json`: the guidelines allow modules from PyPI only on an explicit user action, and with the engine making no connection of its own, the reviewed code is all that touches the network.

## Mistral

The Mistral model is pinned by version, because Mistral's API lists no alias for its newest one; an upgrade checks it too.

## This computer

Murmur has no code for any particular speech model. What a model can do and which settings it takes come from the engine at run time, so a model family the engine learns works without a change here; a branch on a model's name or family undoes that. The speech finder and the speaker model in `engine.json` are Murmur's own tools, pinned with the engine, and are the exception.

Every change under `engine/` raises the version in `engine/pyproject.toml`: a release publishes that version to PyPI, and the zip pins its wheel by checksum. A wheel names the uv that built it, so `engine_uv` in the justfile pins the uv that builds the engine to the one behind the version PyPI holds, and moving that pin raises the engine's version too.

## The flake

The flake installs the release `flake.release.json` names, its zip and the engine files that zip pins, and never builds the tree it sits in, so `nix build` sees a change to `src/` or `engine/` only once it is released. The Release workflow's `flake` job points that file at GitHub's latest release on every run, not only on one that publishes, so a missed update catches up with the next green Check on `main`.

## The shortcuts

The dictation shortcut tells a tap, which listens until stopped, from a hold of half a second or more, which stops on release, and has no setting for it: one shortcut serves both ways of dictating. The recording shortcut stays a toggle, since nobody holds a key through a call.

The dictation shortcut may be a modifier on its own, such as Right Ctrl, and then counts only when pressed alone, because applications still get it as a modifier: mutter hands the keys pressed with it to the window, so Murmur sees through the idle time that input came but not which key, and input with the pointer at rest counts as one. The recording shortcut takes combinations only, since a toggle on a lone modifier would fire on its every use as a modifier.

## The bubble

- It takes neither the keyboard nor a click, so a dictation never swallows input meant for a window; what controls a dictation lives in the indicator's menu.
- It hides on pointer movement near it, never on where the pointer rests, so a dictation started with the pointer on that spot still shows it is listening.
- It is the shell's OSD and as opaque as the theme draws it: translucency would be a colour Murmur declares.
- It shows no countdown: **Maximum dictation time** is a safety net that ends a dictation silently.
- A recording gets none: it runs through calls, often with the screen shared, and its pill in the top bar says it is running.

## Media while dictating

- It acts on dictations only: a recording exists to capture what plays.
- Players come back when the microphone closes, not once the words are typed: quieting them is for the microphone.
- **Play quieter** lowers the player's application in the shell's mixer, matched to the player by name, because Chromium and every Electron app ignore MPRIS's `Volume`.
- Its choices stop at pausing and volume. An effect on the sound, such as muffling it, means rerouting another application's audio through a filter the shell runs, which the mixer cannot do and a crash could leave silent.

## Recordings

**Piece length** has no ceiling for any service, unlike **Maximum dictation time**: the user decides how long a piece to try, a service that refuses one says why in the failure notification, and **Retry** cuts the recording again at the length set by then.

## The history

- Dictations on the History page sit in a list of their own rather than in a preferences group: the window's search goes through every group's rows, with no way to leave one out, and it is for settings.
- Lowering **Dictations kept** hides older dictations at once, and the shell deletes them when it saves the next one, so no click on **−** deletes anything.
- The shell trims `history.jsonl` by its lines and never parses it: any number of dictations may be kept, and the shell process draws the screen.

## The demo

`just demo` films a headless GNOME Shell and rewrites `assets/demo.webp`. Nothing has to stay visible and nobody has to be at the desktop, so run it when a change alters what a dictation looks like. Then check what came back: around 60 frames or more, the bubble with a moving waveform and the newest words under it, and a last frame with the sentence typed into the editor.

`assets/social.svg`, the card a link to the repository shows, draws the bubble by hand, so a change to what the bubble looks like redraws it and `just social` renders `assets/social.png` again. GitHub has no API for the social preview: tell the user the PNG needs uploading under Settings → Social preview.

## The changelog is the release button

[`CHANGELOG.md`](CHANGELOG.md) is not documentation about releases, it is what causes them. A version section reaching `main` is a release request: Check passes, the Release workflow reads the newest section, and that version's tag, release notes and the `version-name` the extension reports all follow from it. Nearly every push adds no section and releases nothing.

- **There is no `[Unreleased]` section here, and adding one is not how to record a change.** The parser rejects it. The file gains a section only when a release is cut, written then from the commits since the last tag.
- **Never add a version section unless the user asked for a release.** There is nowhere to park an entry: a section is a release.
- Write the commit message so the entry can be written from it later: what moved on the surface someone dictating into a text field touches, and what that means for them.
- An entry follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/): the six categories in the specification's order, one line per change, written for the person using Murmur. Internal work gets no entry.
- A release may open with `### Highlights`, above the categories: the few bullets somebody skims to learn what it is about, each `- **Theme** - what they can now do, and where`. Nothing appears there that is not already an entry below, so it is written last, from the ledger. A release whose answer is "bug fixes" has none, and then the section is absent rather than thin.
- Versions are `X.Y.Z` and move one step at a time. `just notes` prints what the release page would say.

## After a push

- On `main`, **Release** starts only once **Check** has completed, so its run does not exist yet right after the push: watch Check, then find the Release run that follows it and watch that too.
- When the push carries a version section, that Release run is the release. Confirm the tag, the GitHub release, the `extensions-website` job, which is the upload to extensions.gnome.org, and the `flake` job's commit to `main`, which leaves the local `main` one commit behind.
- Never re-run a failed run without approval. When `extensions-website` alone failed, re-running that one job is the fix: re-running the whole workflow finds the release published and does nothing.
