# Demo recording

`assets/demo.webp` is recorded by one command, unattended:

```bash
just demo
```

It boots a throwaway GNOME Shell, opens a text editor in it, records a dictation from start to finish and renders the animation the README shows. Nothing to press, nothing to say. It takes about a minute and needs no API key, no network and no microphone.

The shell runs headless, on a screen of its own that is never shown, so nothing has to stay visible, you can keep working, and it runs as well from a terminal with nobody logged in at the desktop.

The animation carries a duration per frame, so a take always plays back over the seconds it really took, however many frames it took to get there.

## What runs

| Piece | Role |
| --- | --- |
| `record.sh` | Starts the mock and the take's microphone, runs the session, renders the animation with `ffmpeg` |
| `grok-mock.ts` | A scripted transcription endpoint, served by Bun, that streams the sentence word by word |
| `voice.ts` | Writes the voice the take's microphone hears: a sound that rises and falls word by word at the pace the mock streams them |
| `../nested-shell.sh` | The throwaway session, shared with `just dev` |
| `session.sh` | Inside the session: opens the editor, then records until the take is done |
| `screencast.js` | Drives GNOME's screencast service over one D-Bus connection |
| `driver@murmur.local` | An extension that performs the take from inside the compositor |

## Settings

| Variable | Default | What it changes |
| --- | --- | --- |
| `DEMO_APP_ID` | first installed candidate | The application to dictate into |
| `DEMO_CROP_TOP` | `32` | Pixels cut from the top, the height of the top bar |
| `DEMO_DELTA_MS` | `320` | How long each word takes, streamed and spoken |
| `DEMO_FPS` | `20` | Frame rate of the animation |
| `DEMO_FRAMERATE` | `30` | Frame rate the capture is asked for |
| `DEMO_PIPELINE` | a near-transparent VP8 | The GStreamer pipeline the capture encodes with |
| `DEMO_SENTENCE` | see `record.sh` | What gets "said" |
| `DEMO_SHORTCUT` | `<Super>space` | The shortcut inside the session |
| `DEMO_WEBP_QUALITY` | `90` | Quality of the animation |
| `DEMO_WEBP_WIDTH` | `1280` | Width of the animation |

The application is the first of `org.gnome.TextEditor`, `org.gnome.gedit`, `org.gnome.Console`, `org.gnome.Ptyxis` or `org.gnome.Terminal` installed system-wide. It has to be system-wide and D-Bus activatable, since the session gets a fresh `XDG_DATA_HOME` and can only reach it by activation.

## What is real and what is scripted

Everything on screen is the extension doing its actual work: the bubble, its waveform, the newest words arriving one by one under it, its spinner, and the insertion into the editor as keystrokes. What is scripted is the **speech**: instead of Grok, `MURMUR_SERVICE_URL` points Murmur at a local endpoint that speaks the same protocol and streams a fixed sentence. That makes the take identical on every machine, free, and reproducible in a checkout with no key.

The **sound** is scripted the same way. Murmur still opens a microphone, and the waveform in the bubble is what it hears, but `MURMUR_MICROPHONE` points it at one the take brings, `pw-loopback` for as long as the take lasts, and the driver plays it the voice `voice.ts` wrote as the dictation starts. So the waveform moves the same whether the room is quiet, someone is talking in it, or nobody is logged in at the desktop, and the take touches neither your microphone nor which device is the default.

## The awkward parts, and why they are there

- **The recorder waits for the driver, and the driver for the recorder.** The screencast is asked for only once the driver has pushed the overview down and the editor has the focus, and the driver performs nothing until the screencast has actually started. The take then always opens on the same frame, the editor on a desktop of its own, no matter how long the shell took to load the driver or the service to agree to record.
- **The take starts and stops through the extension's own entry point**, not by pressing the shortcut. A virtual keyboard inside the compositor cannot reach a compositor keybinding while a client window holds the focus, so a synthetic `Super+Space` would go into the editor as a space. Calling the entry point a second time is what pressing the shortcut again does.
- **The shortcut is the documented one**, `Super+Space` rather than the `Super+J` that `just dev` uses, so the recording it films is the one the README describes. A headless session sees no keys of your own session's, so nothing is borrowed from it.
- **Animations are turned off** in the session. The shell then applies an eased value at once, so every frame shows the bubble settled rather than whichever step of a fade the capture caught.
- **dotool is kept out of reach.** It types through `/dev/uinput` into the machine's own seat, which a headless session does not read, so the sentence would land in whatever the desktop, or its login screen, has focused. `scripts/nested-shell.sh` puts stand-ins that fail first on the session's `PATH`, and Murmur types with the shell's own virtual keyboard, as it does on a system without dotool.
- **The pointer never moves during the take.** The bubble fades out while the pointer moves near it, which is the right thing in a session and the wrong thing in a ten-second animation.
- **The welcome dialog is suppressed.** A fresh profile counts as a first login, and that dialog would take the modal and with it every shortcut.
- **The session is told it has already looked for extension updates.** A fresh profile also counts as the first login after an upgrade, and where GNOME's Extensions app is installed the shell then asks extensions.gnome.org whether any extension has an update before it loads a single one, which holds Murmur and the driver back for as long as the network takes. `scripts/nested-shell.sh` leaves the file the shell writes once it has asked.
- **The overview is pushed back down** whenever it appears. The session opens in it, and a window is only a thumbnail there.
- **No personal data is on screen.** The session has its own data directory, so it opens on a stock GNOME with no files, no history and no notifications.
- **The session is told to forget ibus.** `scripts/nested-shell.sh` unsets `GTK_IM_MODULE`, which the desktop session sets to `ibus` and this one has none of. Without that the editor never announces its text field, and the take ends on the clipboard with an empty editor.
- **One screen of 1280x800.** A headless session gets two unless told otherwise, and the capture would show both side by side, so the demo asks for one.
- **The capture encodes at a quantizer GNOME would never use live.** Its own pipelines are built to keep up with a whole desktop; this one has ten seconds of a mostly still screen, so `DEMO_PIPELINE` asks for near-transparent VP8 and falls back to the default if the service refuses it.
- **The animation is WebP, and it is the only one.** GitHub strips a `<video>` element out of a README entirely, so an MP4 there would show nothing; an `<img>` survives, and an animated WebP plays by itself, loops and shows no controls exactly as a GIF does, at roughly a tenth of the bytes and without a 256 colour palette to dither into. Since nothing in the project displays a video file, none is kept.
- **The top bar is cropped away.** `DEMO_CROP_TOP` cuts the top 32 pixels, the height of GNOME's top bar, out of every artefact: a clock and a set of status icons date the recording and say nothing about Murmur.

Re-record whenever the bubble changes shape: its waveform, its line of words and its spinner are all in frame.
