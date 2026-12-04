# Privacy

Murmur transcribes in the cloud, or on your own computer with **This computer**. The cloud is a real trade-off, and this page states exactly what it means rather than burying it.

## What leaves your machine

**With a cloud service: your voice, while you dictate, everything your computer plays while you record, and any audio file you choose to transcribe.** Audio goes over an encrypted connection to the service you chose, along with your API key in a request header and the **Names and terms** you listed. Your own name, which a transcript gives your lines, is added on your machine and never sent. That is the only network connection Murmur makes.

**With This computer: nothing.** The audio goes to an engine process on your own computer, through a pipe, and the words come back the same way. The only connections are the engine's one-time download, after you press **Download**: Murmur's engine `murmur-engine` and transcribe.cpp from `files.pythonhosted.org`, PyPI's file host, and two helper models from `huggingface.co`, each checked against the checksum Murmur carries for it. The model file you choose is yours; Murmur fetches none.

| Service | Host | Key travels as | A dictation is sent | A recording or a file is sent |
| --- | --- | --- | --- | --- |
| Grok | `api.x.ai` | `Authorization: Bearer` | Streamed over a WebSocket while you speak | In pieces of at most the **Piece length**, one request each, when you stop |
| Mistral Voxtral (default) | `api.mistral.ai` | `Authorization: Bearer` | Whole, in one request, when you stop | In pieces of at most the **Piece length**, one request each, when you stop |
| OpenRouter | `openrouter.ai` | `Authorization: Bearer` | Whole, in one request, when you stop | In pieces of at most the **Piece length**, one request each, when you stop |
| This computer | None | There is no key | Nowhere | Nowhere |

That is also everything. No usage statistics, no crash reports, no analytics, no update checks, and nothing that identifies Murmur as the client. Murmur contacts the host of the service you chose, or of the one you pick for a file, and only over a dictation, a recording or a file transcription you started.

The preferences window makes one further request, and only while OpenRouter is selected: it asks `openrouter.ai` which models transcribe, so the **Model** list is current. It carries no key and nothing about you.

Any program running as you can ask Murmur to transcribe a file, through the same D-Bus call **Transcribe a file** uses, just as it could read your key from dconf and send the file itself. An app sandboxed by Flatpak reaches it only when it has been granted access to `org.gnome.Shell`.

What happens to that audio afterwards is the service's business, governed by their terms and privacy policy for the account the key belongs to. Three things are worth reading before you pick:

- **xAI says it neither keeps nor trains on your voice**, by its own documentation: audio sent to its voice APIs is processed in real time and never stored or used for training. Whether that covers a recording uploaded as a file, rather than streamed, is for xAI's terms to say. It bills from the first minute, against credit the account holds.
- **Mistral bills from the first minute**, and its terms for your account govern the audio either way.
- **OpenRouter hands your audio to whichever provider serves the model you picked**, so two sets of terms apply: OpenRouter's and that provider's. Which provider serves a model is on its page at [openrouter.ai](https://openrouter.ai/models?output_modalities=transcription).

A recording holds other people: everyone in the call, and whatever else was playing. Their voices go to the service as yours do. Tell them you are recording, and what your jurisdiction and your employer require of a recording is yours to know before you make one.

If what you say must not reach a third party, pick **This computer**, and keep the recordings folder somewhere that is not synced to a cloud of its own.

## What is stored on your machine

| What | Where | Notes |
| --- | --- | --- |
| Your API keys | dconf, under `/org/gnome/shell/extensions/murmur/` | **Unencrypted**, like every GSettings value. Any process running as you can read it. Each service keeps its own, and the one you are not using stays there until you clear it |
| Your other settings | The same place | Shortcuts, limits, your names and terms, the model file's path and its settings |
| This computer's engine | `~/.local/share/murmur@roman-16.github.io/engine/` | transcribe.cpp and its two helper models, about 200 MB, kept until you delete them. A Nix install keeps them in the store instead |
| A dictation's transcription | `~/.local/state/murmur@roman-16.github.io/history.jsonl` | **Unencrypted**, one line per dictation, oldest first, the newest 128 kept unless **Dictations kept** says otherwise |
| A dictation's audio | Nowhere | It goes from the microphone to the network, or to the engine, and is never written to disk. With Mistral, OpenRouter or a model on this computer that does not stream, it is held in memory until you stop, and released once it has been transcribed |
| A recording's audio | The [recordings folder](configuration.md#recordings-folder), `~/Documents/Murmur/` unless you chose another, as `2026-03-26T22-02-34.opus` | Written as it is recorded, readable by you alone, and kept until you delete it |
| A recording's transcript | Beside its audio, as `2026-03-26T22-02-34.md` | The service's words, with the times and the speakers Murmur puts to them, and what was around the recording: the computer's name, the devices, and with **Note what is on screen and playing** on, window titles, what played, which applications had the microphone, the camera, screen sharing, time away and the network. Readable by you alone, kept until you delete it |
| What was around a recording | `~/.local/state/murmur@roman-16.github.io/context/2026-03-26T22-02-34.jsonl` | Written as the recording runs, so transcribing it again keeps it. Removed the next time Murmur starts after the recording's audio is gone |
| A file's transcript | Beside the file, as `interview.md` for `interview.m4a` | Readable by you alone. One already there is replaced, after asking |
| Which recordings still owe a transcript | `~/.local/state/murmur@roman-16.github.io/untranscribed` | The paths of recordings whose transcription has not come back yet, so they can be offered again; a path leaves once its transcript is written |

The folder is the Documents folder your desktop names, `~/Documents` unless it is called something else in your language, and Murmur creates `Murmur` inside it readable by you alone. While a recording is being transcribed, each piece is cut into a temporary file of the same privacy for each channel, and deleted once it has been transcribed.

## Your dictation history

**Remember what I dictate** is on, so the text of every finished dictation is written to that file and listed on the **History** page of the preferences, where a click copies one, the bin beside it deletes it and **Clear history…** deletes the file. Turn the switch off and nothing further is written; what was written stays until you clear it.

Three things are worth knowing about it:

- **It is plain text with no encryption**, readable by anything running as you, exactly like your API key. That is the same platform limit: extensions have no keyring.
- **A password field is never kept**, when the application says it is one. Wayland applications announce it and are honoured; XWayland applications announce nothing at all, so a password dictated into one would be kept.
- **A cancelled dictation is never kept.** `Esc` stores nothing, and neither does a dictation that transcribed nothing.

A recording is not part of the history. Its files are its record, and deleting them is the whole of forgetting it: the note of what was around it goes with its audio.

## What a recording notes about your screen

With **Note what is on screen and playing** on, which it is unless you turn it off, a transcript holds the title of every window open as the recording starts and of each one you bring to the front, the names of the applications that play or take the microphone and the titles of what they play, and the name of the network. A title is whatever the application puts there, which can be an email's subject, a chat's name or a page you would rather not name; a private browser window's title is noted like any other, since the desktop cannot tell it apart. Nothing of it goes to the service. It is in the transcript, so it goes wherever you put the transcript.

An API key in dconf is the same protection GNOME gives every other setting, which is to say it protects you from other users on the machine and not from software running as you. GNOME extensions have no access to the system keyring, so this is the honest limit rather than a choice.

## The clipboard

When there is no text field to insert into, the transcription is placed on the clipboard, which replaces whatever was there. The panel names that destination while you speak and confirms it before closing. If you use a clipboard manager, the transcription lands in its history like anything else you copy. A recording's transcript never reaches the clipboard: **Copy path** on its notification copies where it is saved, not what it says.

Passwords dictated into a password field are typed, never copied. See [Where the text goes](text-insertion.md).

## The microphone

The microphone is opened when a dictation or a recording starts and released the moment it ends, including when you cancel or discard. Nothing listens in the background, so there is no wake word, no voice activity detection running all day, and an indicator in the top bar is on exactly as long as Murmur is listening.

A recording carries on while the screen is locked, and its pill stays in the top bar of the lock screen, so anyone looking at the machine can see that it is recording.

## What it costs

With This computer, transcription costs nothing but the power your computer draws. With a cloud service, it is billed to the account the key belongs to, by the audio you send. Murmur sends only what it hears between pressing a shortcut and stopping. **Maximum dictation time**, ten minutes by default, caps what a forgotten dictation can spend, and **Stop after silence** ends a dictation you walked away from. A recording runs until you stop it, and the pill in the top bar is the reminder that it is running.

| Service | An hour of dictation | An hour of recording |
| --- | --- | --- |
| Grok | About $0.20 | About $0.10 for each channel with something on it, so about $0.20 for a call where both sides talk |
| Mistral Voxtral | About $0.24 | About $0.24 for each channel with something on it, so about $0.50 for a call where both sides talk |
| OpenRouter | The selected model's own price, from about $0.18. Each model's page at [openrouter.ai](https://openrouter.ai/models?output_modalities=transcription) states it, and every request answers with what it cost | The same |
