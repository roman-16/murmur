# How it works

Murmur is a GNOME Shell extension, which means it runs inside the compositor itself. There is no daemon, no tray process and no companion service: the shortcuts, the panel, the microphone, the network connection and the insertion are all the same process. Audio is captured and encoded by GStreamer, which the shell already carries, on threads of its own, so none of it runs on the thread that draws the screen. The one thing that ever runs beside it is This computer's engine, a process started for one dictation or one piece of a recording and gone again with it.

## One dictation, start to finish

1. **The shortcut fires.** `Super+Space` is a shell keybinding, active in the normal session and in the overview. It ignores key repeat and reports its release: a dictation started by a press held half a second or more stops when the shortcut's key, or a modifier in it, comes up.
2. **The panel opens** at the bottom of the monitor holding the focused window - the pointer's monitor when nothing is focused - clear of anything docked there, showing the status, the level of your voice, a countdown, the destination, and the transcription as it arrives, alongside an indicator in the top bar. Nothing is grabbed: the panel is drawn as shell chrome and, unless it holds the keyboard, every click and keystroke goes where it would have anyway.
3. **The microphone opens.** A GStreamer pipeline captures the default PipeWire source and converts it to 16 kHz, mono, signed 16-bit little-endian. GJS cannot run JavaScript on GStreamer's own threads, so what it has heard is collected from the main loop every 100 ms; until the service is ready it waits in the pipeline, so nothing said meanwhile is lost. While it opens, the media players on the session bus that are playing are paused through their MPRIS interface, or, with **Play quieter**, each stream the shell's own PulseAudio connection sees from an application of the same name fades half way down its volume, as **Media while dictating** says.
4. **The service is opened**, authenticated with your API key in a request header. Grok gets a WebSocket whose address carries the audio format and your names and terms. Mistral and OpenRouter are opened by being sent the dictation, so nothing happens here at all. This computer starts its engine, which loads the model while you speak.
5. **The audio goes up.** To Grok each chunk goes as it is heard, raw in a binary frame, from the moment it says it is ready, so no words are lost to the handshake. This computer's engine is handed each chunk as it is heard too, through a pipe. With Mistral and OpenRouter the chunks are collected in memory instead. Nothing is buffered to disk either way.
6. **Text comes down** and appears in the panel immediately - from Grok, or from a model on this computer that streams, the only ones that have anything to say before you stop.
7. **You stop**, or let go of a held shortcut, or silence or the time limit stops it for you. The microphone is released at once, once what it had already heard has been handed over, and what was paused or quieted comes back. Grok's connection stays open just long enough to collect the tail of the transcription; Mistral and OpenRouter are sent the whole dictation as a WAV and answer with the whole transcription; This computer's engine is told the audio is over and answers with the whole transcription, then exits.
8. **The destination is read**, now rather than at the start: whichever client holds a focused text field at this moment. See [Where the text goes](text-insertion.md).
9. **The panel releases the keyboard and closes**, and the text is delivered: typed into the focused field once no modifier key is held, or copied to the clipboard when there is no field, which the panel says before it goes.
10. **The transcription is appended to the history**, `history.jsonl` in the extension's directory under `$XDG_STATE_HOME`, unless **Remember what I dictate** is off or the field was one the client reported as a password.

`Esc` cancels at any point. The microphone is closed, the socket is closed, and nothing is inserted or copied.

Locking the screen ends a dictation the same way, because on the lock screen the focused field is the password field.

## One recording, start to finish

1. **The shortcut fires.** `Super+Alt+Space`, a shell keybinding like the dictation's.
2. **Two files are named** in the recordings folder, read at this moment, after the local time: `2026-03-26T22-02-34.opus` is created, readable by you alone, and its name is noted in `untranscribed` in the extension's directory under `$XDG_STATE_HOME`.
3. **A pipeline starts** with two sources: the default PipeWire source, which is your microphone, and a capture stream that asks WirePlumber for the default sink, which links it to the monitor of whatever your computer plays through and follows the default when it changes. Each is converted to 48 kHz mono, placed on a side of its own - the microphone left, the desktop right - and measured by a `level` element, and `audiointerleave` lays the two side by side as stereo, keeping them aligned and carrying on with silence where one goes quiet. `taginject` writes `MURMUR_CHANNELS=microphone,desktop` into the file's tags, which is how Murmur later tells its own recordings from any other stereo file. The pipeline keeps time by the system's monotonic clock, the one PipeWire stamps every captured buffer with, and each source asks PipeWire for as many buffers as it allows, so nothing captured is dropped while a source waits its turn. `opusenc` encodes the two channels at 48 kbit/s and `oggmux` writes them to the file as it goes, so hours of audio never pass through the shell's memory.
4. **A pill appears in the top bar**, with the running time. Its menu shows the two levels, **Stop and transcribe**, and **Discard…**. The keyboard is never taken.
5. **What goes on around it is noted** in `context/2026-03-26T22-02-34.jsonl` in the extension's directory under `$XDG_STATE_HOME`: first the computer's name and the default microphone, output and network, then one line for each change, stamped with how far into the recording it began. Everything comes from what the shell already has open: the windows and their titles from the window manager, what plays and what holds the microphone from the shell's own PulseAudio connection, where Murmur's own streams are named `Murmur` so it never counts itself, what a player plays from the MPRIS players on the session bus, the camera from the shell's camera monitor, a shared screen from the top bar's sharing indicator, time without input from Mutter's idle monitor, and the network from NetworkManager. A change is written once it has held for five seconds. With **Note what is on screen and playing** off, only the devices and the screen locking are followed.
6. **You stop.** The end of the stream is sent through the pipeline so the muxer writes the last page, and the file is closed; a source that went quiet gets three seconds to pass the end on before the pipeline closes without it.
7. **The recording goes up** in pieces of at most the **Piece length**, ten minutes by default, or whole when it is 0. A longer recording is cut where it is quietest in the minute before each mark, so no word is split, and each piece also takes fifteen seconds of its neighbours. Every piece, a short recording's only one included, is decoded and each channel encoded again into a temporary mono file of its own - Ogg Opus for a cloud service, a 16 kHz WAV for This computer; a channel with nothing on it is left out. For a cloud service each is one `POST` to its file endpoint, the microphone's and the desktop's side by side, three pieces at a time; This computer hands each to an engine process of its own, one piece at a time. A piece that has had no answer after a minute and a half, or after 15% of its length for a piece longer than ten minutes, is sent a second time beside the first, and whichever answer comes back first is kept. A piece the service turns away as busy or rate-limited, that never reaches it, or whose connection dies before the answer comes back, is sent again after 30, 60 and 120 seconds, or sooner when the service says when. The pill says *Transcribing…* meanwhile, *Transcribing… 2 of 6 done* for a recording in pieces, and a new recording can start beside it.
8. **The transcript is written** to `2026-03-26T22-02-34.md`: a header with where and when it was recorded, then a line for each thing said, with its time of day and who said it, among the lines for what went on around it, and the name leaves `untranscribed`. [From pieces to a transcript](#from-pieces-to-a-transcript) has how. A notification offers **Open** and **Copy path**. A recording in which no words were heard gets no transcript: its name leaves `untranscribed` all the same, and the notification's buttons go to the audio.

A recording carries on while the screen is locked, which is why Murmur declares the `unlock-dialog` session mode: without it GNOME disables every extension when the screen locks. On the lock screen both shortcuts are unbound, a dictation cannot run, and the pill's menu does not open.

The session mode does not stop GNOME from disabling Murmur and enabling it again in one pass, which it does to every extension enabled after one it switches off: the first lock after Murmur is switched on in a running session does it, and so does switching another extension off. Disabling closes the pipeline, as it must, and leaves which recording it was, how much of it is recorded and when it was cut in the `interrupted-recording` key. Enabled again within ten seconds, Murmur waits for one second in which it is not disabled once more, then records on into `2026-03-26T22-02-34.2.opus` beside the first file, and the note of what goes on around it gains an `[interrupted]` line with how long nothing was recorded. Before a recording with such parts is transcribed, they are decoded into one encoder and the result takes the first file's place, so what is left is one audio file and one transcript. One Ogg file cannot simply be recorded on into: a second stream in it is not read past the first.

When the upload fails, the audio stays and the notification offers **Retry**. When the shell stops mid-recording - a logout, a crash, the extension switched off - the pipeline is closed where it stands, the file, written page by page as it is recorded, is still a playable Ogg file up to that point, and its name is still in `untranscribed`, so the next time Murmur starts it offers **Transcribe** or **Leave it**. A transcript you delete later is never asked for again.

## A file you choose

**Transcribe a file** in the preferences picks the file, and the shell does the rest: the preferences are a separate process that ends with its window, and an hour of audio takes minutes to transcribe. The file is handed over through D-Bus. Murmur adds an object at `/org/gnome/Shell/Extensions/Murmur` to the shell's own session-bus connection, so it is reached at `org.gnome.Shell` with no bus name of its own, and its one method, `Transcribe`, takes the file's path and the service.

The shell checks the file before it answers: that it is there, that GStreamer can decode it, and that it is neither the recording still running nor a file already being transcribed. Then it is transcribed like a recording from step 7, with `decodebin` reading whatever format it is in. A file without Murmur's channel tag is one track, its channels mixed down, and every voice in it is told apart by the service. The transcript beside it is replaced only once the new one is complete, and stays as it is when no words are heard this time. A file transcribed this way is not added to `untranscribed`, so one the session ends partway through is simply asked for again.

## Why keys reach the panel, and when they do not

On Wayland the compositor sends key events to the focused window's surface. It makes one exception, which GNOME uses for keyboard navigation in its own top bar: when an actor inside the shell holds the stage's key focus, key events are not forwarded to the client and reach that actor instead.

Murmur's panel uses exactly that, so no grab is involved and three things follow for free:

- **Compositor keybindings still fire**, because they are processed before that check. `Super+Space` works whatever holds the keyboard.
- **Focusing any window clears the stage's key focus**, which mutter does itself, as does anything in the shell that takes the keyboard, the overview included. Murmur watches that one signal and collapses the panel whenever it is no longer the focus, which is how the panel comes to be on screen exactly while it holds your keyboard.
- **The client keeps its text-input focus throughout**, because the stage's key focus does not change which window the compositor considers focused. That is what lets the destination be read at the end instead of frozen at the start.

Synthesized keystrokes are routed by the same rule, so the panel releases the keyboard before the transcription is typed; otherwise the text would be typed into the panel.

## What the panel is made of

The panel is a popover with the shell's own notification card inside it, which is what your notification list is when it holds a single message. The frame is the class GNOME's menus and Quick Settings wear, and it is a popover for one reason: a surface that floats over a window has to carry its own edge, and that is the class every theme gives one. The card inside it brings the header, the timestamp slot, the title, the body and the action buttons. Murmur's stylesheet sets five things - how wide the panel is, where it sits above the screen edge, how wide the level is, how tall the transcription may grow, and the header padding the shell reserves for a close button this card does not have. Everything else - colour, corner, border, shadow, font, and every button state - comes from the installed theme, so the panel follows the light and dark styles, the accent colour, high contrast, and a User Theme, without knowing any of them exist.

That division is not a preference. A declaration in an extension's stylesheet outranks the theme's, `!important` included, so any colour Murmur set would be a colour no theme could ever change.

The card inside the frame has no surface of its own, so the panel is one surface, the colour a menu is. That holds under an extension that restyles the shell as well. Blur my Shell's popup blur treats the frame as the menu it is and paints every notification translucent; the one inside the panel stays bare, and the panel is one blurred surface, as the calendar and Quick Settings are. Murmur adds no blur and no translucency of its own: without such an extension the panel is as opaque as the theme's menus.

The keyboard sits on **Stop** rather than on the panel itself, so the theme's focus ring marks the action `Enter` takes instead of outlining the whole surface for as long as it is open. `Esc` and `Ctrl+Enter` are taken before the focused button sees them, because a button in the shell activates on `Return` whatever modifier is held.

## Silence detection

When **Stop after silence** is on, every chunk of audio is measured before it is sent: the root mean square of its samples, as a fraction of full scale. Anything under 1% counts as silence, and silence is accumulated in *audio* time rather than wall-clock time, so a slow network or a backlog of buffered chunks can never look like a pause.

The same measurement drives the level in the panel, spread across the 50 decibels below full scale so that it moves the way loudness is heard rather than the way it is computed.

## Two processes, two halves of the code

A GNOME extension runs in two places, and they share nothing but files on disk:

| Process | Loads | In this repository |
| --- | --- | --- |
| GNOME Shell | Clutter, Meta, Shell, St | `src/extension.ts`, `src/lib/shell/` |
| The preferences window | Adw, Gdk, Gtk | `src/prefs.ts`, `src/lib/prefs/` |
| Both | Gio, GLib only | `src/lib/` |

Importing a shell type into the preferences, or a GTK type into the shell, crashes at load. `just lint` greps for exactly that and fails the build, so the boundary is enforced rather than remembered.

This computer's engine is a process of its own, started by either half: `murmur-engine`, a Python package Murmur publishes on PyPI from `engine/`, run as `python3 -m murmur_engine`. It is Python because the engine is a C library, which GJS cannot call into and Python's standard library can, and because a model loaded into the compositor would stall the desktop while it thinks. extensions.gnome.org reviews no Python, so the extension carries none: its own JavaScript downloads the engine with transcribe.cpp and two helper models, each checked against the checksum Murmur carries for it, and the engine connects to nothing.

## How a dictation becomes words

Everything about a dictation that you can see - the microphone, the level, the silence, the panel, the destination, the insertion - is the same whichever service transcribes it. What differs is only how the audio travels, and there are three ways:

| | Streaming | One request | On this computer |
| --- | --- | --- | --- |
| Services | Grok | Mistral, OpenRouter | This computer |
| Carried by | A WebSocket held open for the dictation | One `POST` when the dictation ends | A pipe into an engine process started with the dictation |
| Audio sent as | PCM chunks as heard, raw | One 16 kHz mono WAV, built in memory | PCM chunks as heard, raw |
| Panel during the dictation | The words so far | The level and the countdown | The words so far with a model that streams, otherwise the level and the countdown |
| Bounded by | Ten seconds to open a session, five for the tail | A minute for the model to answer | The engine's own exit |

### One request

The samples the microphone delivers are already what the models want, so the conversion is a 44-byte RIFF header in front of them, and the WAV is sent in one `POST` the moment the microphone is released. The request is the whole protocol, which is also why nothing can appear in the panel until you stop.

| Service | Request | Answered with |
| --- | --- | --- |
| Mistral | `api.mistral.ai/v1/audio/transcriptions` as `multipart/form-data`: `model=voxtral-small-transcribe-3`, a `context_bias` per name or term, and the WAV | `{"text": …}` |
| OpenRouter | `openrouter.ai/api/v1/audio/transcriptions` as JSON: the chosen model's slug, `keyterms`, and the WAV in base64 | `{"text": …}` |

A model OpenRouter serves that takes no `keyterms` answers `400`, and the dictation is sent again without them.

### The realtime protocol

Grok, with whichever model xAI serves by default, is a WebSocket that eats raw audio and streams locked pieces placed by where they start in the audio, and guesses in between:

| Direction | Message | Meaning |
| --- | --- | --- |
| Up | The address | 16 kHz PCM, that guesses are wanted, and a `keyterm` for each name or term: `?sample_rate=16000&encoding=pcm&interim_results=true&keyterm=…` |
| Up | A binary frame | One chunk of PCM, raw |
| Up | `audio.done` | The microphone is done |
| Down | `transcript.created` | Audio may start |
| Down | `transcript.partial` with `is_final` false | A guess at the piece being said, revised as you carry on |
| Down | `transcript.partial` with `is_final` true | A locked piece, which supersedes the guess and whatever it starts at or before |
| Down | `transcript.done` | The final transcription; the socket closes after it |
| Down | `error` | Reported to you as a notification |

- **The audio is not JSON.** Every chunk goes up as the bytes the microphone wrote, in a binary frame, and the only text Murmur sends is `audio.done`.
- **A key it does not know never opens the socket.** The upgrade is answered with `400` and a reason in a body the WebSocket library does not hand over, so it reaches you as *the service refused the connection (400 Bad Request)*.

Both ends of a streamed dictation are bounded, so neither the panel nor the microphone can wait on Grok forever: the audio waits ten seconds for a session to be opened for it, and the transcription's tail five seconds after the microphone closes. A dictation that ends before its session is open still reaches the service whole: the chunks held back go up first, and the end of the audio after them.

### On this computer

This computer's engine is `python3 -m murmur_engine transcribe` with the request - the model file, its settings, your names and terms, and where the helper models are - as one JSON argument. It reads the dictation from its standard input and answers on its standard output, one JSON object a line:

| Line | Meaning |
| --- | --- |
| `{"partial": …}` | The words so far, from a model that streams with **Words as you speak** on |
| `{"result": {"text": …}}` | The whole transcription, once standard input has closed |
| `{"error": …}` | Why it could not, reported to you as a notification |

The engine is [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp), and Murmur knows no model by name. It asks the engine what the chosen file is: which languages it speaks, whether it streams, whether it takes names and terms, and which settings it accepts, the engine's own and those of the model's family. The preferences show exactly those, and the engine hands the saved values on. A setting is tried on the model before it is kept, because the engine names a setting but not what it allows.

The process loads the model as it starts, on the graphics card when Vulkan finds one and on the processor otherwise, while the microphone is already filling the pipe. A model that streams is fed every chunk as it arrives; any other one gets all of it once the pipe closes, cut where speech pauses if it is longer than the model takes at once. When the graphics card runs out of memory, the engine loads the model again on the processor and carries on with what it has heard. Then it exits, and the model leaves memory with it.

## How a recording becomes words

A recording is sent in pieces of at most the **Piece length**, ten minutes by default, each in one request to the service's endpoint for files rather than its realtime one. A piece is one channel: a recording of Murmur's is two requests a piece, the microphone's and the desktop's, sent side by side, and any other file is one, heard as a single track. Three pieces go at a time, and the rest follow as they finish. A channel with nothing louder than an empty room on it for the whole piece is not sent.

Grok and Mistral take a `multipart/form-data` form with the fields first and the audio last, which is where xAI requires it; the audio part is named `audio.ogg`, the name Ogg is known by to the uploads that follow OpenAI's. OpenRouter takes JSON with the audio in base64, the one form in which it accepts names and terms. Either way the body is built in memory: one channel of a piece is a few megabytes.

| Service | Endpoint | Fields | Answered with | Limit |
| --- | --- | --- | --- | --- |
| Grok | `api.x.ai/v1/stt` | `diarize=true` for all but the microphone, and a `keyterm` per name or term | Words, each with its time and, but from the microphone, a speaker | 500 MB a file |
| Mistral | `api.mistral.ai/v1/audio/transcriptions` | `model=voxtral-small-transcribe-3`, `timestamp_granularities=segment`, `diarize=true` for all but the microphone, and a `context_bias` per name or term | Segments, each with its time and, but from the microphone, a speaker | Turns away a file whose audio and names and terms together outrun the model's context |
| OpenRouter | `openrouter.ai/api/v1/audio/transcriptions` | `model`, `response_format=verbose_json`, word and segment timestamps, `diarize` for all but the microphone, and `keyterms` | Words or segments where the model gives them, the text alone where it does not | 25 MB an upload, the model's own length, 23 minutes for OpenAI's newer ones, and about a minute for the provider behind it |

Ten minutes stays well under the shortest of those limits; a longer **Piece length** is for the service to take or turn away. A request may go ten minutes without a byte moving either way before it counts as hung, or as long as its piece lasts for a longer one, which leaves a slow model room to transcribe a piece before it answers. The connection under it is held to a minute instead. After half a minute without a byte, Murmur asks the other end every ten seconds whether it is still there, which the service's servers answer while its model works; a connection that goes a minute without any answer, or with what was sent still unacknowledged, has died, as one does when the network changes under it, and the piece is sent again.

OpenRouter does not say which models label speakers, time what they heard or take terms, and answers `400` to a request for something the model cannot do. Murmur then gives up the speakers, then the terms, then the times, one at a time, and remembers what the model turned away until the shell restarts. A piece without times is one line, at the moment the piece starts.

This computer cuts each piece into 16 kHz WAV and runs `murmur_engine transcribe` on it, one piece at a time. The engine finds where speech is with a small model of its own, so every stretch has a time whether or not the chosen model gives any, and, on all but the microphone, a second small model tells the voices apart, up to four in a piece. Each stretch of one voice, at most thirty seconds, goes to the chosen model, and the engine answers with every word or stretch, its time and its voice.

### From pieces to a transcript

Each piece is cut where it is quietest in the minute before its mark, so no word is split, and is sent with fifteen seconds of the pieces either side of it. A piece keeps only what was said between its own cuts; what both pieces heard is written once.

A speaker label means something only inside the request that produced it, so the half minute both pieces heard is what ties them together. For each pair of labels, one from each piece, Murmur adds up the seconds their words overlap in that stretch, and pairs them off from the most overlap down, half a second at least. A label that pairs with nobody is a new person.

```mermaid
flowchart LR
    A[Recording<br/>microphone + desktop] --> B[Pieces, cut where it is quiet,<br/>15 s either side]
    B --> C[One request per channel per piece]
    C --> D[Times shifted to the recording,<br/>speakers matched across cuts]
    D --> E[Lines in time order]
```

The lines of both channels are merged in order of when they started, and each is written as the time of day - the time in the file's name plus how far into the recording it was said - then who said it and what. The microphone's lines carry the account's real name, the desktop's numbered speakers are numbered in the order they first speak, and desktop speech without a label reads `Others`.

A recording of Murmur's made on this computer has its note from step 5, found by the recording's name and checked against its path. The note's first line becomes the header, between `---` lines as YAML, with the end time worked out from the audio's length and the service and model that transcribed it added; the changes are written in brackets among the lines said, by the same clock, ahead of anything said in the same second. A file with no note gets neither.

## Built from TypeScript

`src/` is TypeScript, type-checked against the [GNOME Shell type definitions](https://github.com/gjsify/ts-for-gir), and compiled to plain GJS modules in `dist/`, which is what the shell loads. There is no bundler and no runtime dependency: the output is the same ES modules the shell would have loaded had they been written by hand.
