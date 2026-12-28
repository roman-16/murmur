# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Adding a version section here is what publishes a release, so this file is the one place a version is decided: see [Releasing](CONTRIBUTING.md#releasing). Versions that shipped before this file existed are on the [releases page](https://github.com/roman-16/murmur/releases).

## [2.8.0] - 2026-12-28

### Changed

- Mistral transcribes dictations and recordings with Voxtral Small Transcribe 3.1, at the same price as before. By Mistral's own measure it makes 45% fewer errors than 3, and it understands Cantonese.

## [2.7.0] - 2026-12-17

### Highlights

- **Hold to talk** - hold **Super+Space** while you speak and let go, and a few words take one gesture; a tap still listens until you press it again. The dictation shortcut can also be a key on its own, such as Right Ctrl.
- **A bubble instead of the panel** - a dictation shows a small bubble with a waveform of your voice and the newest words under it. It takes no key or click and fades while the pointer is near, and **Stop**, **Stop and copy** and **Cancel** are in the top-bar indicator's menu.
- **Media steps aside** - whatever is playing as you start dictating fades half way down and comes back once the microphone closes. **Media while dictating** on the Dictation page pauses it instead, or leaves it alone.

### Added

- Holding the dictation shortcut for half a second or more stops the dictation when you let go. A tap still listens until you press it again.
- The dictation shortcut can be a modifier on its own, such as Right Ctrl or AltGr: in the preferences, press and release it with nothing else. It counts only when pressed alone, so it still works as a modifier with other keys.
- **Media while dictating** on the Dictation page: **Play quieter**, the default, fades a browser, music player or other app with media controls half way down while you dictate, **Pause** pauses it, and **Keep playing** leaves it alone. The `media-while-dictating` key holds it.
- **Bubble position** on the Dictation page puts the bubble at the **Bottom** or the **Top**. The `bubble-position` key holds it.

### Changed

- A dictation shows a small bubble with a waveform of your voice in place of the panel, and with Grok or a model on this computer that streams, the newest words under it. It takes no key or click, and fades while the pointer moves near it.
- Clicking the red indicator in the top bar opens **Stop**, **Stop and copy** and **Cancel** instead of bringing the panel back.

### Removed

- `Enter`, `Ctrl+Enter` and `Esc` as dictation keys: they reach the application in front. Stop, copy or cancel from the indicator's menu, or stop with the dictation shortcut.
- **Show the panel when a dictation starts** and its `show-panel-on-start` key: the bubble shows with every dictation and takes nothing over.
- The countdown to **Maximum dictation time**, which still ends a dictation on its own.

## [2.6.2] - 2026-12-14

### Changed

- This computer's engine is rebuilt as `murmur-engine` 1.1.2 and transcribes as before. Outside Nix, **Download** on the **Engine** row, or on the notification at the shortcut, fetches 8 KB once.

## [2.6.1] - 2026-12-11

### Fixed

- A recording transcribed on **This computer** gets its transcript, instead of failing with "The engine failed: invalid argument" when the speaker changes just as someone stops talking. Outside Nix, **Download** on the **Engine** row fetches the fix, 8 KB.

## [2.6.0] - 2026-12-10

### Added

- **Fillers and repeats** under **This computer**, for a model that can leave them out, such as Cohere Transcribe 2: **Leave out** drops um, uh, words said twice and false starts, and **Keep** writes them as said. The `transcript_style` setting in `local-model-settings` holds it, `clean` or `verbatim`.

### Changed

- This computer's engine is transcribe.cpp 0.6.0, which runs Cohere Transcribe 2. Outside Nix, **Download** on the **Engine** row, or on the notification at the shortcut, fetches 23 MB once.
- Installed with Nix, Murmur is the latest release, never unreleased work on `main`.

## [2.5.0] - 2026-12-04

### Changed

- This computer's engine is `murmur-engine` from PyPI, which **Download** installs with transcribe.cpp and the two helper models, and the **Engine** row names each before you press it.
- An update of This computer's engine downloads only what changed, and the **Engine** row says which.
- Outside Nix, an engine downloaded with 2.2.0 to 2.4.0 is downloaded again, 163 MB once. `~/.local/share/murmur@roman-16.github.io/engine/0.5.0` is no longer read and can be deleted.

## [2.4.0] - 2026-11-28

### Highlights

- **Preferences in four pages** - **Transcription**, **Dictation**, **Recording** and **History** replace one long page, and **Names and terms** opens a list you add to and remove from one by one.
- **A history you control** - **Dictations kept** decides how many are kept, 128 by default: raise it before your next dictation to keep more. Search them and delete one at a time on the History page.

### Added

- **Dictations kept** on the History page sets how many dictations the history keeps, 128 by default and any number from 1 up. The `kept-dictations` key holds it.
- A search field on the History page finds dictations, and the bin beside one deletes it, with **Undo**.
- **Names and terms** opens their list: **Add a name or term** takes one or several separated by commas, and **−** removes one, with **Undo**.
- The dotool row's help button opens the guide to setting dotool up.

### Changed

- The preferences have four pages - **Transcription**, **Dictation**, **Recording** and **History** - in place of **General**, with **Text insertion** on **Dictation**.
- The history keeps the newest 128 dictations unless **Dictations kept** says otherwise, not 500. The first dictation after updating deletes older ones, so raise it first to keep them.
- The magnifier in the window's header searches settings only.
- The History page lists 128 dictations at a time, with **Show older dictations** below them and **Clear history…** above.
- The dotool row reads **Typing with dotool** when Murmur types with it, and **Typing with the virtual keyboard** with the reason when it cannot.

### Fixed

- The dotool row's check mark shows on stock GNOME, where its icon was missing.

## [2.3.1] - 2026-11-28

### Fixed

- After a cancelled or failed **Download**, or an update of This computer's engine, the **Engine** row offers **Download** again and a dictation says the engine needs downloading or updating, instead of both failing with "Not a directory".

## [2.3.0] - 2026-11-26

### Added

- **Piece length** under **Recording** sets how many minutes of a recording or a file go to the service at a time, ten by default, or 0 for all of it at once. The `recording-piece-minutes` key holds it.

### Changed

- With This computer, Parakeet models take your **Names and terms**, and **Model** no longer says they ignore them. One that streams still leaves them out of the words it shows as you speak.
- This computer's engine is transcribe.cpp 0.5.0. Outside Nix, **Download** on the **Engine** row, or on the notification at the shortcut, fetches 23 MB once and keeps the two helper models.

## [2.2.1] - 2026-11-25

### Fixed

- A recording with a Bluetooth headset carries on, instead of stopping with "stream error: target not found" a moment after it starts.
- A recording or a dictation whose microphone or sound output goes away - unplugged, switched off, out of battery - carries on with the next one, or with silence until it is back, instead of stopping there.
- A recording or a dictation that finds no microphone says **No microphone found**, and a recording with no sound output **No sound output found**, instead of "stream error: target not found".

## [2.2.0] - 2026-11-24

### Highlights

- **Transcribe on your own computer** - pick **This computer** under **Service**, download its engine once and choose a speech model file: nothing you say leaves your computer and nothing is billed, and a model that streams shows the words as you speak. See [Configuration](docs/configuration.md#this-computer).

### Added

- **This computer** joins **Service**: it transcribes dictations, recordings and files on your own computer with a speech model file you choose under **Model** - any the engine runs, Whisper, Parakeet, Qwen3-ASR, Voxtral, Canary and more - on your graphics card, or on the processor without one.
- **Download** on This computer's **Engine** row fetches the engine once, 163 MB from PyPI and Hugging Face. It needs Python 3.9 or later.
- When the engine is missing, or an update of Murmur needs a newer one, the notification at the shortcut offers **Download**.
- With This computer, a model that streams shows the words in the panel as you speak, and any other gives them when you stop.
- The settings the chosen model takes appear under **Model**, kept for each model file: **Language**, **Words as you speak**, **Wait for settled words**, **Punctuation** and **Numbers as digits** where the model has them, and its family's own under **Model settings**.
- A recording transcribed on This computer times every line and numbers the voices on the call, up to four in each ten-minute piece.
- `local` selects This computer in the `transcription-provider` key and in the D-Bus `Transcribe` method, and `local-model` and `local-model-settings` hold the model file and its settings.

### Changed

- The Nix package brings This computer's engine along - Python, transcribe.cpp and its two helper models - so there is nothing to download, and its closure is about 400 MB larger.

## [2.1.2] - 2026-11-13

### Fixed

- A recording carries on when GNOME switches Murmur off and on again under it, as the first screen lock after Murmur is switched on does, instead of ending there. It stays one audio file and one transcript, with an `[interrupted]` line where a second or two went unrecorded.
- A crash or a power cut mid-recording keeps the audio up to its last second, instead of losing the newest ten seconds, or all of a shorter recording.

## [2.1.1] - 2026-11-11

### Fixed

- A recording in which no words were heard leaves no transcript, instead of an empty file or one with only its header and the notes in brackets. **Open** and **Copy path** on its notification go to the audio.
- Transcribing a file again with a service that hears no words keeps the transcript already beside it, instead of emptying it.
- Holding the **Dictation shortcut** or the **Recording shortcut** down counts as one press, instead of stopping and starting again for as long as it is held.

## [2.1.0] - 2026-11-10

### Added

- GNOME Shell 51 is supported, alongside 47 to 50.

### Fixed

- With Blur my Shell's popup blur on, the dictation panel is one translucent surface like GNOME's menus, instead of a darker card inside a lighter frame.

## [2.0.0] - 2026-11-03

### Highlights

- **Record anything you hear and say** - `Super+Alt+Space` records a call, a video or whatever else your computer plays, together with your microphone, and leaves the audio and its transcript side by side in `~/Documents/Murmur`, with a line for each thing said: when, who, and what, and a note of the window in front and what was playing.
- **Mistral by default, Gemini gone** - Murmur starts with Mistral Voxtral, which transcribes a dictation when you stop, and Grok joins it as the service that transcribes as you speak. A setup that used Gemini needs a key from console.mistral.ai, or another service, after updating.
- **Names spelled your way** - list the names and terms you use under **Names and terms** in the preferences, and every service is asked to spell them that way.
- **A panel that looks like your desktop** - the dictation panel wears your light or dark style, accent colour, high contrast or User Theme, at about half the size it was, with where the words will land as its headline.

### Added

- **Grok** joins **Service**, with xAI's newest transcription model: the words appear as you speak, it costs about $0.20 an hour of audio, and xAI ends no dictation of its own.
- **OpenRouter** joins **Service**: one key for every transcription model it serves - Whisper, Nova, Voxtral, Parakeet and whatever it adds next - chosen from the **Model** list beside it. It cannot transcribe while you speak, so the panel shows only the level and the countdown and the whole dictation arrives when you stop. A dictation runs ten minutes at most.
- `Super+Alt+Space`, or whatever you set as **Recording shortcut**, records everything your computer plays and your microphone hears - a call in Teams, Meet or Discord, a video, anything - until you press it again, however long that is, then transcribes it. The audio and the transcript are saved side by side in `~/Documents/Murmur`, or the **Recordings folder** you choose in the preferences, named by when the recording started, and the transcript has a line for each thing said, with the time of day and who said it: your name for what your microphone heard, and a number for each voice on the call.
- A pill in the top bar shows how long a recording has run. Its menu shows what the microphone and the desktop audio are hearing, **Stop and transcribe** and **Discard…**. A recording carries on while the screen is locked.
- A notification says when a recording is transcribed, with **Open** and **Copy path**. One that could not be transcribed keeps its audio and offers **Retry**, and one that never got that far is offered again the next time you log in.
- **Transcribe a file** in the preferences transcribes any audio file, or a recording again, with the service you pick, and saves the transcript beside it. Scripts can ask for the same over D-Bus.
- **Names and terms** in the preferences lists the names and words the people you dictate and record use, and every service is asked to spell them that way, in dictations, recordings and files alike.
- A recording's transcript opens with the computer it was made on, the day, the times, the microphone and output, the network and the service, and notes in brackets among what was said the window in front, what played, which application had the microphone, the camera, a shared screen, the screen locking and time away. None of it goes to the service.
- **Note what is on screen and playing** in the preferences, on by default; off, transcripts leave out window titles, what played and the network.

### Changed

- **Mistral Voxtral is the service Murmur transcribes with.** An installation that never picked a service, or picked Gemini, switches over on update and needs a key from console.mistral.ai.
- **Recording shortcut** is now **Dictation shortcut**, and **Maximum recording time** is **Maximum dictation time**, with `toggle-dictation` and `max-dictation-seconds` as their gsettings keys. A dictation shortcut you had changed becomes the recording shortcut and dictation is back on `Super+Space`, and a maximum you had changed is back at ten minutes: set both again in the preferences.
- Murmur listens through GStreamer rather than `pw-record`, and needs GStreamer's base and good plugins and PipeWire's GStreamer plugin, which GNOME's own screen recorder already uses.
- **Typing speed** offers 10, 20, 50, 100, 200, 500, 1000, 2000 and 5000 characters a second, and starts at 2000 rather than as fast as dotool goes. Each is the speed the text really goes in at. A speed you had set stays as it was.
- With Mistral, a dictation is transcribed when you stop, by the model Mistral uses for recordings: the words arrive together instead of as you speak, and it costs about $0.24 an hour instead of $0.36. Grok is the service that shows them as you speak.
- With Mistral selected, a dictation ends after ten minutes at most, as with OpenRouter.
- The dictation panel is built out of GNOME's own surfaces - the frame a menu wears, the contents a notification wears - so its colour, corners, border, shadow, text and buttons are the ones your desktop already uses: the light style as readily as the dark one, your accent colour, high contrast, and a User Theme if you have one. It is also about half the size it was, and it grows with what you say instead of holding open an empty box.
- The keyboard starts on **Stop**, so the highlight marks the button `Enter` presses rather than outlining the whole panel. `Tab` moves it along the buttons, and `Enter` or `Space` presses the one it is on.
- A level moves with your voice while Murmur listens, in place of the red dot, so a microphone nobody is hearing shows itself before you have finished the sentence.
- Where the transcription will land is the panel's headline now - **Types into Text Editor**, or **Copies to the clipboard** - above the words rather than below them.
- The panel's buttons are **Cancel**, **Copy** and **Stop**. **Copy** appears only when there is a field to type into; with nothing focused it did exactly what **Stop** does.

### Removed

- **Gemini 3.5 Transcribe Live**, and **Tidy up what I say** with it: pick another service under **Service** and add its key.
- **Transcription delay** and its `transcription-delay-ms` key: a Mistral dictation is transcribed when you stop, so there is nothing left to delay.
- The row of key hints along the bottom of the panel. `Enter`, `Ctrl+Enter`, `Esc` and the dictation shortcut all still do what they did.
- The panel's collapse button. Clicking anywhere else still puts the panel away, and the top-bar indicator still brings it back.
- Scrolling back through a long transcription with `Page Up`, `Home` and the arrow keys. The panel keeps the last four lines in view, and everything you said is delivered in full when you stop.

### Fixed

- With Mistral or Grok, a dictation the service sends nothing back for ends with a notification saying so, instead of the panel closing with nothing typed.
- A dictation the service fails partway through leaves what it had already transcribed on the clipboard and in your **History**, instead of losing it.
- A dictation that fails says why in its notification - a rate limit, the service being busy or crashing on its side - instead of showing an internal error.
- The dictation indicator in the top bar answers a tap on a touchscreen and `Enter` when you reach it with the keyboard, not only a click.

## [1.7.1] - 2026-08-31

### Changed

- Writing a dictation to your history no longer holds up the desktop. The pause was a few milliseconds on a fast disk and longer on a slow one, and it landed just as the transcription was being typed.

### Security

- Your dictation history is created readable by you alone. Every write made it world-readable and narrowed it a moment later, so each dictation left an instant in which another account on the machine could read what you had said, and a crash in that instant left it that way.

## [1.7.0] - 2026-08-31

### Added

- A **History** page in the preferences holds what you dictated, newest first, up to the last 500: click one to copy it, search them from the window's header, or clear the lot.

### Changed

- A transcription no longer disappears when the panel closes. Its text is kept on your machine, in `~/.local/state/murmur@roman-16.github.io/history.jsonl`, in plain text and readable by anything running as you. A field the application reports as a password is never kept, a cancelled dictation is never kept, and **Remember what I dictate** turns the whole thing off.
- **Maximum recording time** now follows the service: ten minutes at most while Gemini is selected, because that is where Google ends a session, and as long as you like with Mistral, which imposes no limit of its own. The number you set is the number the countdown starts at.
- The countdown in the panel and the top bar shows hours once a recording runs past one.

## [1.6.2] - 2026-08-28

### Changed

- Nothing about dictating changes: this release brings Murmur's code in line with the GNOME extensions review guidelines, which is what the submission on extensions.gnome.org is reviewed against.

## [1.6.1] - 2026-08-28

### Changed

- A transcription arrives as one line whatever the service sends: a tidied list keeps its bullets inline rather than spread across several lines, and no key, `Ctrl+Enter` included, gets the line breaks back.

### Fixed

- A dictation no longer submits itself partway through: a line break in the transcription was typed as `Enter`, which sent the chat message, ran the shell command or started the search before the rest of the sentence arrived.

## [1.6.0] - 2026-08-27

### Added

- A choice of transcription service: Gemini 3.5 Transcribe Live alongside Mistral Voxtral Realtime, chosen in the preferences, each with its own API key. Gemini's free tier costs nothing and, by Google's own pricing page, uses what you dictate to improve their products.
- **Tidy up what I say**, on by default with Gemini: filler words dropped, a spoken correction resolved rather than transcribed, and a spoken list formatted as one. Turn it off to have what you said transcribed word for word.

### Changed

- **Gemini is the service Murmur transcribes with.** An installation that never picked one switches over on update and needs a key from aistudio.google.com/apikey; setting **Service** back to Mistral finds your Mistral key exactly where it was.
- The panel is laid out at the scale GNOME uses for its own dialogs rather than its menus: more room around everything, larger transcription text, taller Copy and Stop buttons, and a transcription that grows from three lines to eight while you speak.
- A recording lasts ten minutes at most while Gemini is the service, because that is where Google ends a live transcription, so the countdown starts there however high **Maximum recording time** goes.

### Fixed

- A recording whose connection drops, or whose API key the service turns down, says so in the service's own words instead of ending as an empty transcription that inserts nothing.
- A transcription whose last words never arrive no longer leaves the panel on **Finishing…**: after five seconds Murmur delivers what it has.

## [1.5.0] - 2026-08-26

### Changed

- The panel opens on the screen you are working on - the one whose window has focus, or the pointer's when nothing is focused - rather than always the primary monitor.
- The panel keeps clear of a dock or panel along the bottom of the screen, sitting above the space they reserve instead of against the screen edge.
- The panel's controls moved: collapse and cancel are the two buttons in its header, and Copy and Stop sit side by side along the bottom, with Stop, the one Enter presses, on the right.
- The panel is roomier - a wider card, more space around everything in it and about four lines of transcription in view - and its spacing follows your text size rather than staying at fixed pixels.

## [1.4.0] - 2026-08-25

### Added

- A recording indicator in the top bar shows the countdown while Murmur listens, and opens or closes the panel when you click it.
- **Show the panel when recording starts**, on by default. Turn it off and a recording begins with nothing over your work, just the top-bar indicator.

### Changed

- Recording no longer takes over the screen. Click into another window, scroll a page and keep typing while Murmur listens; the panel collapses to the top-bar indicator whenever you look elsewhere, and `Super+Space` still stops from anywhere.
- The transcription goes wherever a text field is focused when you stop, rather than where one was when you started, so you can begin talking and then click into the field the words belong in. The panel names the destination the whole time.
- `Enter`, `Ctrl+Enter` and `Esc` control the panel only while it is on screen, which is exactly while it holds the keyboard. Click anywhere else and the keyboard is your application's again.
- The panel looks like one of GNOME's own popovers, taking its colours, corners and shadow from your theme, accent colour and contrast setting, including a custom shell theme.

## [1.3.3] - 2026-08-23

### Changed

- A recording runs for up to ten minutes by default, rather than two, so a long dictation is no longer cut off mid-sentence.
- Transcription runs at the **Accurate** delay of 2.4 seconds by default: text trails your voice further in the overlay, and the finished result is steadier.
- Text is typed at 2500 characters a second by default, so a sentence lands almost as one piece. Lower **Typing speed** if an application drops or reorders characters.

## [1.3.2] - 2026-08-17

### Changed

- Murmur's own description states that a transcription goes to the clipboard when no text field is focused, which extensions.gnome.org requires of anything that touches it.

## [1.3.1] - 2026-08-17

### Added

- **Typing speed** reaches 2500 characters a second, which holds no key at all and types as fast as dotool can push the characters through.

### Fixed

- A dictation into a web-based terminal, such as the one in VS Code, no longer disappears. The transcription is typed as keystrokes into every application instead of being handed to the client through the compositor's input method, which a client may accept and do nothing with.

## [1.3.0] - 2026-08-16

### Added

- When nothing on screen can receive text, Murmur copies the transcription to the clipboard and says so, rather than firing a sentence worth of keystrokes at whatever is in front. The overlay names the destination before you speak, and `Ctrl+Enter` copies whatever it says.
