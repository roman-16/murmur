# Getting started

## Pick a service and add its key

Murmur transcribes in the cloud with a key of your own, or on your own computer with a model of your own. Four services are on offer, and you pick one in the preferences:

```bash
gnome-extensions prefs murmur@roman-16.github.io
```

| **Service** | Key from | Good to know |
| --- | --- | --- |
| **Grok** | [console.x.ai](https://console.x.ai) | The only one that shows the words while you speak, and the most accurate at it. About $0.20 an hour dictating and $0.20 an hour recording a call where both sides talk, and the key works once the account holds credit. A dictation runs as long as you set, a recording as long as you like |
| **Mistral Voxtral** | [console.mistral.ai](https://console.mistral.ai) | The default. About $0.24 an hour dictating and $0.50 an hour recording a call where both sides talk, billed from the first minute. A dictation's words arrive when you stop, and it runs ten minutes at most |
| **OpenRouter** | [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys) | One key for every transcription model it serves - Whisper, Nova, Voxtral, Parakeet - which you pick under **Model**. It cannot transcribe while you speak, so the words arrive when you stop. A dictation runs ten minutes at most |
| **This computer** | No key | Free, and nothing you say leaves your computer. It runs a speech model file you choose, fast with a graphics card. Models that stream show the words while you speak; the others give them when you stop. A dictation runs ten minutes at most |

Choose it under **Service**, paste your key into **API key** below it, and that is the whole setup. If the people you talk to have names a model would misspell, list them under **Names and terms**. Each service keeps its own key, so switching back and forth costs nothing.

For **This computer**, press **Download** on the **Engine** row once - 163 MB, which a Nix install already has - then the folder button on the **Model** row to choose a model: a `.gguf` file from [huggingface.co/handy-computer](https://huggingface.co/handy-computer), such as `parakeet-tdt-0.6b-v3-Q8_0.gguf` for 25 European languages, `parakeet-unified-en-0.6b-Q8_0.gguf` for English as you speak, or `Qwen3-ASR-1.7B-Q8_0.gguf` for the fewest mistakes with a graphics card. The settings the model takes appear under it. It needs Python 3.9 or later, which the row asks for when it is missing. See [Configuration](configuration.md#this-computer).

Nothing else has to be configured before the first dictation or the first recording.

## Dictate

1. Put the cursor where the words should land, in any application.
2. Press **Super+Space**. A small bubble appears at the bottom of the screen you are working on, with a waveform that moves as Murmur hears you.
3. Speak. With Grok, and with a model on this computer that streams, the newest words appear under the waveform while you are still talking; with Mistral or OpenRouter they arrive when you stop.
4. Press **Super+Space** again. The bubble turns into a spinner until the words arrive, then goes, and the text is inserted.

For a few words, hold **Super+Space** while you speak and let go: steps 2 to 4 in one.

## Stop, copy or cancel

| Key | What it does |
| --- | --- |
| **Super+Space** | Starts a dictation, and stops it and delivers the transcription. Held while you speak, stops it when you let go. Works whatever is focused |

The red indicator in the top bar opens a menu:

| Item | What it does |
| --- | --- |
| **Stop** | Stops and delivers the transcription, the same as **Super+Space** |
| **Stop and copy** | Stops and copies to the clipboard instead. Offered while a text field is focused |
| **Cancel** | Nothing is inserted, nothing is copied |

Once you have stopped and the words are on their way, the menu holds **Cancel** alone. Like every menu in the top bar, it has the keyboard while it is open, so **Super+Space** waits until it closes.

## The bubble

The bubble takes nothing over. It never has your keyboard, and a click on it goes to whatever is underneath, so while it listens you can click into another window, type, scroll and carry on working; the microphone keeps running.

- **It opens where you are.** With more than one monitor, the bubble appears on the one whose window has focus, and on the pointer's when nothing is focused. Focus a window on another screen and it moves there.
- **It gets out of the way.** Move the pointer near it and it fades out, so you can see and click what is behind it; move away and it is back. If the pointer was already resting there when the dictation started, it stays until you move the pointer.
- **It stays for the whole dictation.** There is nothing to close: it goes when the words are in.
- **It can sit at the top.** **Bubble position** in the preferences puts it just below the top bar instead.

## Where the words go

Murmur asks the question when you stop.

- **A text field is focused.** The transcription is typed into it.
- **Nothing can take text.** It goes to the clipboard, and the bubble says *Copied to the clipboard* before it goes.

Because the answer is read at the end rather than the start, you can press the shortcut anywhere, start talking, and click into the field you actually want while you speak. **Stop and copy** sends the words to the clipboard instead whenever you would rather keep them than place them. [Where the text goes](text-insertion.md) explains how the decision is made and which applications are recognised.

## Look back at what you said

Every dictation is kept, so a transcription that landed in the wrong place is one click away rather than gone. Open the preferences and switch to the **History** page:

- **Click a dictation** to copy it to the clipboard.
- **Search** them in the field above the list.
- **The bin** beside one deletes it, and **Undo** on the toast puts it back.
- **Clear history…** empties the lot, after asking.

The newest 128 are kept unless **Dictations kept** says otherwise, in plain text, in `~/.local/state/murmur@roman-16.github.io/history.jsonl`. **Remember what I dictate**, at the top of the page, turns it off; a password field and a dictation you cancelled are never kept either way. See [Privacy](privacy.md).

## Change the shortcuts

In the preferences, click the shortcut next to **Dictation shortcut** or **Recording shortcut**, press the combination you want, and it takes effect straight away. `Backspace` clears it, which disables the shortcut entirely; `Esc` keeps the old one.

The dictation shortcut can also be a modifier key on its own: press and release Right Ctrl, for example. See [Configuration](configuration.md#dictation-shortcut).

## Hands-free stops

Two settings end a dictation without you pressing anything:

- **Stop after silence** ends it after a number of seconds without speech. Off by default.
- **Maximum dictation time** ends it after ten minutes, so a forgotten dictation cannot run forever. It is a safety net rather than a timer, so it shows no countdown. Mistral and OpenRouter hold this to ten minutes, which is as much as they take in one go; with Grok it goes as high as you like.

Both deliver the transcription exactly as **Super+Space** would. See [Configuration](configuration.md).

A transcription is always one line, so a list the model makes arrives inline, and nothing Murmur types is ever an `Enter`: dictating into a chat box sends nothing until you press it yourself.

## Record everything you hear and say

A dictation is you talking into a field. A recording is everything: whatever your computer plays - the other people in a Teams, Meet or Discord call, a video, a talk - and your microphone, each on a channel of its own in one file, for as long as it takes.

1. Press **Super+Alt+Space**. A pill with a headset and a running time appears in the top bar, and nothing else: the keyboard stays with whatever you were doing.
2. Carry on. Click the pill to see what the **Microphone** and the **Desktop audio** are hearing, which is the quick way to know the call is really being picked up.
3. Press **Super+Alt+Space** again, or **Stop and transcribe** in the pill's menu. The pill says *Transcribing…* while the service works, counting the pieces done of a recording longer than one [piece](configuration.md#piece-length), and a notification says when it is done: **Open** shows the transcript, **Copy path** puts where it is saved on the clipboard. A recording in which no words were heard gets no transcript, and both go to its audio.

**Discard…** in the menu throws the recording away, after asking.

Both files land in the recordings folder, `~/Documents/Murmur` unless you [chose another](configuration.md#recordings-folder), named by the moment the recording started:

| File | What it is |
| --- | --- |
| `2026-03-26T22-02-34.opus` | The audio, Ogg Opus in two channels - you on the left, everything the computer plays on the right - at 48 kbit/s, about 22 MB an hour |
| `2026-03-26T22-02-34.md` | The transcript: where and when it was recorded, then a line for each thing said - the time of day, who said it, and the words - and for what went on around it |

A transcript reads like this:

```markdown
---
computer: roman-laptop
day: Thursday
ended: 2026-03-26T22:41:07
microphone: Jabra Evolve2 65 Mono
network: Home
output: Jabra Evolve2 65 Stereo
started: 2026-03-26T22:02:34
transcribed-by: Mistral Voxtral (voxtral-small-transcribe-3-1)
---

22:02:34 [focused] Discord: "#general | Valheim crew - Discord"
22:02:34 [playing] Discord
22:02:34 [on a call] Discord has the microphone
22:02:41 Roman: Hast du den Link geschickt?
22:02:44 Speaker 1: Ja, schau in den Chat.
22:02:58 [focused] Brave: "Valheim Ashlands guide - Brave"
22:03:10 Speaker 2: I can't hear you guys.
```

The header says which computer it was made on, when, through which microphone and speakers, and which service wrote it down. A line in brackets is something that happened rather than something said: the window in front, what played, an application taking the microphone, the camera, a shared screen, the screen locking, five minutes without input. That is what tells a call from a video and one computer's recordings from another's, for you and for anything you hand the transcript to. It stays in the file and never goes to the service, and [**Note what is on screen and playing**](configuration.md#note-what-is-on-screen-and-playing) turns it off.

Your lines carry your name, because they came in on your microphone. Everyone on the call shares the desktop's channel, so the service tells them apart by their voices and they are numbered in the order they first speak. A recording goes up in pieces, ten minutes by default, and someone who says nothing around a cut comes back with a new number. Over loudspeakers your microphone hears the others too, and their words turn up under your name as well; headphones keep them apart.

The recording carries on while the screen is locked, and the pill stays in the lock screen's top bar so it is plain that it does; its menu opens again once you unlock. A dictation, by contrast, ends when the screen locks.

A recording that cannot be transcribed - no network, a key that was refused - keeps its audio, and the notification offers **Retry**. One that never got that far, because the session ended mid-recording or the notification was dismissed, is offered again the next time you log in, with **Transcribe** or **Leave it**.

Tell the people you are recording. Their voices go to the service as well as yours.

## Transcribe a file, or a recording again

**Transcribe a file** under **Recording** in the preferences opens a file chooser in the recordings folder. Pick any audio - a recording whose transcript came out wrong, a voice memo, a downloaded talk - and the service chosen beside it transcribes it, with the same pill and notification as a recording. The transcript lands beside the audio. A file that is not one of Murmur's two-channel recordings is heard as one track: every voice is numbered, and the times count from `00:00:00`, or from the time in its name when Murmur named it.

The service that got a recording wrong mostly gets it wrong the same way again, so pick another one for a second try. → [Transcribe a file](configuration.md#transcribe-a-file)
