# Contributing

Thanks for helping out. Issues, ideas and pull requests are all welcome.

## Scope

Murmur is push-to-talk dictation and recording for GNOME on Wayland: one shortcut, one bubble, text into the focused field; another shortcut, one pill, everything you hear and say into a file and its transcript. Things that fit are better transcription, better insertion, fewer surprises. Things that do not: other desktops, other session types, a program or a model shipped inside the extension, and anything that needs a background service, since running inside the shell is the point. The one process Murmur starts beside it, This computer's engine, lives exactly as long as the transcription that started it.

That last one is also why the dictation bubble is shell chrome rather than a window: a window would need a second process, and everything a window would give it (alt-tab, minimise, stacking) is worth less than the bubble appearing the instant you press the shortcut.

## Getting set up

The toolchain is pinned with [devbox](https://www.jetify.com/devbox) and [direnv](https://direnv.net/):

```bash
git clone https://github.com/roman-16/murmur.git
cd murmur
direnv allow         # or: devbox shell
cp .env.example .env # a key for one service or a LOCAL_MODEL, and optionally MURMUR_PROVIDER, OPENROUTER_MODEL, DICTATION_SHORTCUT and RECORDING_SHORTCUT
```

Without devbox you need Bun, GJS, GLib's tools, `just`, `librsvg`, Python, `uv` and `zip` on your own, and GStreamer with its base and good plugins and PipeWire's GStreamer plugin, which the shell itself loads.

## Everyday commands

`just --list` is the full set. The ones you will reach for:

```bash
just build      # compile src/ into dist/
just check      # type-check only
just lint       # format everything, then oxlint, type-check, the process boundary and the changelog; run before every commit
just test       # check the changelog parser, how a transcript is put together, the context log, the engine's files and answers, and the engine
just test-shell # drive the bubble and the pills with a real pointer in a throwaway nested shell
just dev        # run in a throwaway, isolated nested GNOME Shell
just install    # symlink dist/ into your extensions dir
just notes      # print the version and the notes CHANGELOG.md would publish
just prefs      # open the preferences dialog
just review     # run the checker extensions.gnome.org shows above a review, on the built extension
just pack       # build the .shell-extension.zip
```

`just lint` formats with [dprint](https://dprint.dev) as `dprint.json` says, and has to pass with no findings. It is the quality gate, and CI runs the same recipe on every push and pull request, where a file it had to format fails the run, alongside `just test`, `just review` and `nix build`.

```bash
nix build # install the latest release through the flake, as a Nix install does
```

`just dev` boots a nested GNOME Shell with its own `XDG_DATA_HOME`, picks up the API keys and the `LOCAL_MODEL` in `.env`, runs This computer's engine as it is in `engine/`, on the transcribe.cpp and helper models already on this computer, from a Nix install or a download, and touches nothing in your real session. It also unsets `GTK_IM_MODULE`, because the desktop session points clients at ibus and the nested one runs none: a GTK client that cannot reach its input method never enables the Wayland text-input protocol, so every field in the nested session would look like no field and every dictation would go to the clipboard. It is the fastest way to try a change; a real session needs a log out and back in for every reload, because Wayland cannot restart the shell in place.

Inside that session the shortcuts are **`Super+J`** to dictate and **`Super+K`** to record, set by `DICTATION_SHORTCUT` and `RECORDING_SHORTCUT` in `.env`, because a key combination belongs to one compositor: your own session matches `Super+Space` first and the nested shell never sees it. When a run in a window does need the real combination, `scripts/nested-shell.sh` borrows it from your session and gives it back on exit; a headless run, like the demo's, takes nothing from your session.

## How the code is arranged

```
src/extension.ts       the shell half: the shortcuts, the lock screen, and the two features it wires up
src/prefs.ts           the preferences half
src/stylesheet.css     geometry for the bubble; its colours come from the shell theme
src/lib/               shared by both, Gio and GLib only: settings, history, the recording files and their context log, the D-Bus contract, and the transcript
src/lib/shell/         shell-only: dictation, recording, audio, what is around a recording, media players, bubble, indicators, insertion, focus, notifications
src/lib/prefs/         preferences-only: rows, shortcut capture, dotool diagnostics, names and terms, history page
src/lib/transcription/ the ways audio becomes text, the table of services, and how This computer's engine is downloaded and run
engine/                This computer's engine, the murmur-engine package on PyPI
```

`audio.ts` is everything Murmur hears, through GStreamer pipelines inside the shell: a `Microphone` for a dictation, whose samples are collected from the main loop because GJS cannot run on GStreamer's threads, a `Recorder` that lays the microphone and the default output's monitor side by side, as the two channels of an Opus file it writes as it goes and tags as Murmur's, and the pieces a recording is cut into for transcription, one channel at a time.

A dictation is `dictation.ts`, the bubble, the indicator's menu and the delivery, around `session.ts`, which meters the microphone, watches for silence, and hands the audio to a `Transcription` - the seam every service's dictation comes through: fed chunks, told when the microphone is released, and finally the words. There are three implementations of it. `stream.ts` holds a WebSocket open for the dictation and drives a `StreamProtocol` - the endpoint, the frames to send, and the events to make of what comes back, which is most of `xai.ts`. `upload-transcription.ts` keeps the audio and hands it, as a WAV, to the service's `DictationSender` when the dictation ends, which is how `mistral.ts` and `openrouter.ts` take a dictation. `local.ts` pipes the audio into This computer's engine as it is heard. While the microphone is open, `media-quieter.ts` does what **Media while dictating** says to the players `media.ts` finds playing on the session bus: it pauses them through MPRIS, or fades their applications' streams half way down through the shell's mixer, and puts them back when the microphone closes.

This computer's engine is `engine/`, the Python package `murmur-engine`, run by `engine.ts` as `python3 -m murmur_engine`, a process of its own for one job - describe a model, try its settings, transcribe a dictation or a piece - which answers one JSON object a line, read by `engine-protocol.ts`. It is Python because the engine, [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp), is a C library that Python's standard library can call and GJS cannot, and a process of its own because a model running in the compositor would stall the desktop. It is a package on PyPI because extensions.gnome.org reviews no Python, so the extension carries none. `engine.ts` downloads it with transcribe.cpp and the two helper models, checks each file against `engine.json`, unpacks each wheel into a folder of its own with Python's `zipfile`, and puts those folders on the engine's `PYTHONPATH`; `engine-files.ts` decides what is missing from what is on disk. The engine itself makes no connection. Murmur knows no model by name: what a model can do and which settings it takes come from the engine, and the preferences show exactly that, so a family the engine learns needs nothing from Murmur.

A recording is `recording.ts`, the pill and the notifications, around `recording-files.ts`, which names the files and remembers which still owe a transcript. A recording goes to the service in pieces of at most the length `recording-piece-minutes` holds, one channel at a time, and its seam is a `RecordingTranscriber`, one channel of one piece in and what was said out, each utterance with its times and the service's speaker label. This computer's runs the engine on the piece as a WAV. Each cloud service's is a few lines over `upload.ts`, which streams the file up as a form or as JSON, sends it again when the service is busy or slow to answer for the piece's length, and hands back the service's answer for the service to read. `transcript.ts` puts the pieces back together: it keeps what each piece heard between its own cuts, matches speaker labels across cuts by the stretch two pieces both heard, and writes the lines. It imports nothing, so `just test` runs it under Bun.

While a recording runs, `context.ts` notes what goes on around it - windows and focus, what plays and what holds the microphone through the shell's own mixer, `media.ts`'s MPRIS players, the camera, screen sharing, time away, the network - and appends each change, once it has held, to a log in the extension's state directory, in the format `context-log.ts` reads and writes. `transcript.ts` turns that log into the header and the bracketed lines among what was said. `context-log.ts` imports only types, so `just test` runs it under Bun too.

A file picked under **Transcribe a file** goes through the same `Recordings`. The preferences cannot run it, since their process ends with the window, so they hand it to the shell over D-Bus: `bus.ts` puts a `Transcribe` method on the shell's own session-bus connection, under the path and interface `murmur-bus.ts` names for both halves.

Adding a service means one module holding both halves, a row in `PROVIDERS`, its keys in the schema, and what it still needs before it can run in `setup.ts`. Nothing else in Murmur knows which one is selected.

`just build` compiles the TypeScript into `dist/`, copies `src/stylesheet.css` and `schemas/` alongside it, writes `metadata.json` with the `version-name` [`CHANGELOG.md`](CHANGELOG.md) declares, and builds `murmur-engine`'s wheel into `engine/dist/` to write `engine.json` with it pinned beside the files `src/lib/transcription/engine.json` pins. That is the layout GNOME Shell loads.

The two halves run in **different processes** that load different libraries. Importing `Clutter`, `Meta`, `Shell` or `St` into the preferences, or `Adw`, `Gdk` or `Gtk` into the shell, fails at load time. `just lint` greps for it and fails the build, so the boundary is checked rather than remembered.

## Conventions

- **TypeScript, strict**, type-checked against the GNOME Shell definitions. `dist/` is plain GJS modules, no bundler.
- **No comments** unless the reason genuinely cannot live in the code, usually an external constraint such as a protocol quirk or a shell API that changed shape between versions.
- **Alphabetical order** for fields, imports, keys and options where the order carries no meaning.
- **Full-length flags** in shell code and recipes: `--recursive`, not `-r`.
- **What Murmur draws is the shell's own surfaces, not lookalikes.** `osd-window` for the bubble, the pill GNOME shows the volume in, with the shell's own `Spinner` in it, and `screen-recording-indicator` for both pills in the top bar, whose menus are the shell's own popup menus. The waveform is drawn in the OSD's text colour, read from the theme node. Build a new element out of the class the shell already uses for that element, and check what it looks like in `data/theme/gnome-shell-sass/` in the shell's own source rather than guessing.
- **Anything that floats over a window wears a class the theme gives an edge.** Popovers and OSD panels get a border and a shadow in every theme because the shell puts them over arbitrary content; a `message` gets neither, because in the shell it only ever sits inside one of those. A card that borrows the wrong one is invisible the moment somebody's theme paints windows the colour it paints cards - which Adwaita hides and a generated theme does not.
- **Nothing on screen during a dictation takes the keyboard or a click.** The bubble is neither focusable nor reactive, so keys and clicks go where they would have anyway; what controls a dictation lives in the indicator's menu.
- **Declare as little as possible in `src/stylesheet.css`.** An extension's declaration outranks the theme's, `!important` included (`ORIGIN_OFFSET_EXTENSION` in `st-theme.c`), so every property set there is one no theme can ever change. Geometry the theme has no opinion about, and nothing else: never a colour, a corner, a border, a shadow or a font. Anything that needs a colour needs a shell class instead, or the colour the theme gives the class it sits in, read from the theme node as the waveform's is.
- **The `@girs` types lag the shell.** They describe an API that may no longer exist, so a shell API change type-checks and then throws at runtime: `addChrome`'s `affectsInputRegion` and `Clutter.get_default_backend()` are both declared for GNOME 51, which has neither. It cuts the other way too - `Clutter.ClickGesture` type-checks and exists only from GNOME 50 on, while `metadata.json` claims 47. Check anything shell-side against the shell's own JavaScript, for the oldest version claimed as well as the newest, and run it.

## Testing a change

`just test` covers the changelog parser, because that one decides what gets published, and `transcript.ts` and `context-log.ts`, because what a transcript says about who spoke, when, and what was going on is decided there and nowhere a service could check it. It also covers what Murmur makes of the engine's answers and what it has left to download, and the parts of `engine/` that need no engine: how speech and voices become timed lines.

`just test-shell` covers the bubble and the pills, by building them inside a throwaway headless GNOME Shell and moving and clicking a real pointer over them. Run it after anything under `src/lib/shell/`; [`scripts/shell-test/README.md`](scripts/shell-test/README.md) explains why it needs a whole compositor, and why a synthetic click that never lands makes for a test that cannot fail. It is not in CI, because a runner has no GNOME Shell.

`just review` runs Shexli, the checker whose notices extensions.gnome.org prints above every review, on what `just build` produced, at the commit of the site's repository the `justfile` pins. It fails on any notice but the ones `scripts/review.ts` expects: the clipboard one stays for as long as Murmur copies to the clipboard, which its description declares. The checker reads names, not behaviour: it finds a teardown only in a method called `destroy`, `dispose`, `cleanup`, `stop` or `disable`, and the reason for `unlock-dialog` only as the first comment inside `disable()`.

Everything past that is the compositor, and the interesting failures are all in the interaction. Before opening a pull request that touches dictation, recording or insertion, try it in `just dev` and then in a real session against, at minimum:

- a GTK application, for an ordinary field,
- a terminal, for a client that reports one big text field,
- a web-based terminal such as the one in VS Code, which only reads key events,
- the desktop with nothing focused, for the clipboard path,
- **Stop**, **Stop and copy** and **Cancel** in the indicator's menu, while listening and while the words are on their way,
- the dictation shortcut held while you speak in a field, letting go of `Space` first and then of `Super` first: each stops on release, and the words are typed only once every key is up,
- **Right Ctrl** as the dictation shortcut: tapped, held while you speak in a field, Right Ctrl + C in an application, which must copy and start nothing, held a second before the C, which must cancel, and held while you move the pointer and click into a field,
- a password field, which must land in the field and **not** in the history page,
- a video playing in a browser and music in a player under each choice of **Media while dictating**, the dictation ended by the shortcut, by **Cancel** and by letting go of a held shortcut: what played comes back each time, and a volume moved meanwhile stays where it was put,
- the pointer moved onto the bubble and away mid-dictation, which must fade it out and back, and a click on it, which must reach the window underneath,
- both **Bubble position** choices, on a second monitor, and with a dock reserving space at the bottom,
- a fullscreen window, which the bubble has to be visible over,
- **all four transcription services**, since each speaks its own protocol and only one of them is exercised by a dictation - and Mistral and OpenRouter are the ones that transcribe nothing until the microphone closes. `MURMUR_PROVIDER=openrouter just dev` switches the throwaway session over,
- **This computer** with a model that streams and one that does not, a dictation and a recording with each, **Words as you speak** off, a family setting the model refuses, **Download** cancelled partway and done again, the engine missing when the shortcut is pressed, a model file moved away, and a file that is not a speech model. `MURMUR_PROVIDER=local LOCAL_MODEL=~/Models/parakeet-tdt-0.6b-v3-Q8_0.gguf just dev` sets the throwaway session up with the engine you already downloaded,
- a **recording** with each service, with something playing and something said, stopped both from the shortcut and from the pill's menu, then **Open** and **Copy path** on its notification, and **Discard…**; one longer than ten minutes, with two voices on the call speaking across a cut, to see them keep their numbers; and one with **Piece length** at 0 and at 1,
- a **recording** through a call in a browser, a video and a few windows brought to the front, then the transcript's header and its bracketed lines; and again with **Note what is on screen and playing** off,
- **Names and terms** with each service, in a dictation and in a recording,
- a recording's failure, with the network off when it stops: **Retry** once it is back, and the offer on the next start for one whose notification was dismissed,
- **Transcribe a file**, with a recording that already has a transcript, an audio file from elsewhere in another format, a file that is not audio, and with Murmur switched off in Extensions,
- **locking the screen** mid-recording and mid-dictation: the recording carries on with its pill and its menu shut, the dictation ends, and neither shortcut answers until you unlock,
- switching **another extension off** in Extensions mid-recording, one that was enabled before Murmur: the pill goes and is back about a second later, and the recording, once stopped, is one audio file and one transcript with an `[interrupted]` line.

`journalctl --user --follow /usr/bin/gnome-shell | grep --ignore-case murmur` shows what the extension reports.

## The demo

The animation in the README records itself, unattended, in about a minute:

```bash
just demo
```

It runs a dictation in an isolated headless shell against a scripted transcription endpoint, with a microphone of its own that hears a scripted voice, so it needs no key, no network, no microphone and no window left visible, and produces the same take on every machine. [`scripts/demo/README.md`](scripts/demo/README.md) explains the pieces and what is real versus scripted.

The card a link to the repository shows is `assets/social.svg`, with the bubble drawn by hand, and `assets/social.png` is what `just social` renders from it, in Adwaita Sans from devbox so every machine renders the same card. GitHub's social preview is a repository setting with no API, so after a change the PNG is uploaded by hand under Settings → Social preview.

## Releasing

[`CHANGELOG.md`](CHANGELOG.md) is the release button. Add a version section to it in [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) form and push it to `main`; that is the whole of it. The version, the tag, the release notes and the `version-name` the extension reports all come from that one section, so shipping is a decision made once, in a diff, rather than a version typed into a form afterwards.

A section may open with `### Highlights` above the categories - the few bullets somebody skims to learn what the release is about, each restating an entry below it rather than adding to it. A release that amounts to bug fixes has none.

The section is written when the release is cut, from the commits since the last tag, so there is no `[Unreleased]` heading accumulating between releases and a push that is not a release leaves the file untouched. `just notes` prints the version and the notes the file would publish.

The engine has a version of its own, in `engine/pyproject.toml`, raised with every change under `engine/`: `just lint` fails when the wheel differs from the one PyPI holds under the same version. A release publishes a version PyPI does not have yet, before it tags, through the trusted publisher PyPI keeps for `release.yml`, and the zip pins that wheel. People who transcribe on their own computer download the engine again only when its version or what it runs on changes.

The **Release** workflow runs when **Check** passes on `main`, reads the newest section, and stops there when a release for it is already published, which is what nearly every push does, in seconds. Otherwise it builds, packs, tags, and publishes the GitHub release with that section as its notes. The tag is pushed last on purpose: it is fetched by users and it names the release, so nothing that outlives a failed run happens until everything that can fail has passed.

The upload to extensions.gnome.org is a job of its own, after the release, because the site has no API tokens and no idea of a repeated version: uploading one version twice becomes two submissions in the review queue. When it is the part that failed, re-run that job alone, or upload the release's zip by hand on the site; re-running the whole workflow sees the release as published and does nothing.

Because the file decides and not the run, a release that failed partway through is finished by re-running it: an existing tag is reused and its own commit released rather than whatever `main` has become. `just lint` holds the file to its format, which is what keeps the button safe: versions move one step at a time, so after 1.3.2 the file may say 1.3.3, 1.4.0 or 2.0.0 and nothing else, and a pre-release is refused outright, since extensions.gnome.org allows only letters, digits, spaces and dots in a version name.

Two things the workflow cannot do, because extensions.gnome.org has no API for them: uploading the listing's icon and screenshot. Both are edited by hand on the extension's page after a release that changes them.
