#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

uuid="murmur@roman-16.github.io"
payload=${1:-}
[ -z "$payload" ] || payload=$(realpath "$payload")
dictation_shortcut=${DICTATION_SHORTCUT:-<Super>j}
recording_shortcut=${RECORDING_SHORTCUT:-<Super>k}

# A devbox shell trims XDG_DATA_DIRS to its own profile, which leaves the nested
# session unable to find, or D-Bus activate, any installed application. Take the
# desktop session's own value instead.
session_data_dirs() {
    local pid
    pid=$(pgrep --oldest --uid "$(id --user)" gnome-shell 2>/dev/null) || return 0
    { tr '\0' '\n' <"/proc/$pid/environ"; } 2>/dev/null | sed --quiet 's/^XDG_DATA_DIRS=//p' | head -1 || true
}

inherited=$(session_data_dirs)
export XDG_DATA_DIRS="${inherited:-${XDG_DATA_DIRS:-/usr/local/share:/usr/share}}"

data_dirs() {
    printf '%s\n' "${XDG_DATA_HOME:-$HOME/.local/share}"
    printf '%s' "$XDG_DATA_DIRS" | tr ':' '\n'
}

# Found by looking rather than by parsing `gnome-extensions info`, whose labels
# are translated.
installed_schemas() {
    local dir
    while read -r dir; do
        if [ -d "$dir/gnome-shell/extensions/$uuid/schemas" ]; then
            printf '%s\n' "$dir/gnome-shell/extensions/$uuid/schemas"
            return
        fi
    done < <(data_dirs)
}

settings() {
    local dir=$1
    shift
    if [ -n "$dir" ]; then
        GSETTINGS_SCHEMA_DIR="$dir" gsettings "$@"
    else
        gsettings "$@"
    fi
}

released=()

# A key combination belongs to one compositor, and this session matches it
# before the nested one ever sees the press.
release() {
    local shortcut=$1 schema=$2 key=$3 dir=${4:-} current
    current=$(settings "$dir" get "$schema" "$key" 2>/dev/null) || return 0
    [[ $current == *"'$shortcut'"* ]] || return 0

    released+=("$schema|$key|$dir|$current")
    settings "$dir" set "$schema" "$key" '[]'
    echo "lent $shortcut to the nested session ($schema $key)"
}

restore() {
    local entry schema key dir value
    for entry in "${released[@]:-}"; do
        [ -n "$entry" ] || continue
        IFS='|' read -r schema key dir value <<<"$entry"
        settings "$dir" set "$schema" "$key" "$value"
    done
}

schemas=$(installed_schemas)
if [ -z "${NESTED_HEADLESS:-}" ]; then
    for shortcut in "$dictation_shortcut" "$recording_shortcut"; do
        release "$shortcut" org.gnome.desktop.wm.keybindings switch-input-source
        release "$shortcut" org.gnome.desktop.wm.keybindings switch-input-source-backward
        if [ -n "$schemas" ]; then
            release "$shortcut" org.gnome.shell.extensions.murmur toggle-dictation "$schemas"
            release "$shortcut" org.gnome.shell.extensions.murmur toggle-recording "$schemas"
        fi
    done
fi

# Headless has no window to occlude or to show, and needs no desktop to run in;
# a compositor whose window is covered stops painting, which a recording would
# capture as frozen frames. It gets two screens unless asked for fewer, because
# a rule that places chrome on the screen being worked on and one that always
# answers "the primary" are the same rule on a single monitor.
if [ -n "${NESTED_HEADLESS:-}" ]; then
    size=${NESTED_SIZE:-1280x800}
    nested="gnome-shell --headless"
    for _ in $(seq "${NESTED_SCREENS:-2}"); do
        nested="$nested --virtual-monitor $size"
    done
elif gnome-shell --help-all 2>/dev/null | grep --quiet -- '--devkit'; then
    # The development kit replaced the nested mode in GNOME 49 and sizes its
    # own screen; the nested mode takes the size from the environment.
    nested="gnome-shell --devkit"
else
    nested="gnome-shell --nested"
    export MUTTER_DEBUG_DUMMY_MODE_SPECS=${NESTED_SIZE:-1280x800}
fi

tmp=$(mktemp --directory)
microphone=""
# Tolerant of a failed removal: the session's own services can still be writing
# into the directory as it goes away, and that must not become the exit status.
trap 'restore; [ -z "$microphone" ] || kill "$microphone" 2>/dev/null || true; rm --recursive --force "$tmp" 2>/dev/null || true' EXIT INT TERM

# PipeWire has no microphone, and no output to listen to, unless someone is
# logged in at the desktop, and Murmur opens both whatever it is then asked to
# transcribe. A headless run then brings a silent pair of its own, the sink side
# and the source side of one loopback, which go away with the run.
if [ -n "${NESTED_HEADLESS:-}" ] && command -v pw-loopback wpctl >/dev/null &&
    ! wpctl inspect @DEFAULT_AUDIO_SOURCE@ >/dev/null 2>&1; then
    pw-loopback --name murmur-stand-in --channels 1 --channel-map '[ MONO ]' \
        --capture-props 'media.class=Audio/Sink node.description="Murmur stand-in output"' \
        --playback-props 'media.class=Audio/Source node.description="Murmur stand-in microphone"' &
    microphone=$!
    for _ in $(seq 40); do
        wpctl inspect @DEFAULT_AUDIO_SOURCE@ >/dev/null 2>&1 && break
        sleep 0.25
    done
    echo "no microphone in PipeWire; the session hears a silent stand-in"
fi

# The desktop session runs ibus and tells its clients so; this one does not run
# anything. A GTK client that cannot reach the input method it was pointed at
# never enables the Wayland text-input protocol, so the compositor sees no text
# field anywhere and Murmur believes there is nowhere to type. Unset, GTK speaks
# text-input to the nested compositor directly.
unset GTK_IM_MODULE QT_IM_MODULE QT_IM_MODULES XMODIFIERS

# This computer runs the engine as it is in engine/, on the transcribe.cpp and
# the helper models already on this computer, from a package or a download. The
# extension takes dist/engine for an engine that came with it.
dev_engine() {
    local dir python='' files='' path="$PWD/engine/src" folder
    local downloaded="${XDG_DATA_HOME:-$HOME/.local/share}/$uuid/engine"
    while read -r dir; do
        if [ -x "$dir/gnome-shell/extensions/$uuid/engine/python" ]; then
            python="$dir/gnome-shell/extensions/$uuid/engine/python"
            files="$dir/gnome-shell/extensions/$uuid/engine/files"
            break
        fi
    done < <(data_dirs)
    if [ -z "$python" ] && [ -d "$downloaded/site" ]; then
        python=$(command -v python3)
        files="$downloaded/files"
        for folder in "$downloaded"/site/transcribe_cpp*; do
            path="$path:$folder"
        done
    fi
    [ -n "$python" ] || return 0
    mkdir --parents dist/engine
    ln --symbolic --force --no-dereference --no-target-directory "$files" dist/engine/files
    printf '#!/bin/sh\nPYTHONDONTWRITEBYTECODE=1 PYTHONPATH=%q exec %q "$@"\n' "$path" "$python" >dist/engine/python
    chmod +x dist/engine/python
}

dev_engine

export XDG_CACHE_HOME="$tmp/cache" XDG_CONFIG_HOME="$tmp/config" XDG_DATA_HOME="$tmp/data" \
    XDG_STATE_HOME="$tmp/state"

# dotool types through /dev/uinput into the machine's own seat, which a headless
# session does not read: the keys would land in whatever the desktop, or its
# login screen, has focused. Stand-ins that fail before typing anything send
# Murmur to the shell's own virtual keyboard, which types into this session.
if [ -n "${NESTED_HEADLESS:-}" ]; then
    mkdir --parents "$tmp/bin"
    for program in dotool dotoolc; do
        printf '#!/bin/sh\nexit 1\n' >"$tmp/bin/$program"
        chmod +x "$tmp/bin/$program"
    done
    export PATH="$tmp/bin:$PATH"
fi

extensions="$XDG_DATA_HOME/gnome-shell/extensions"
mkdir --parents "$extensions"

# A fresh profile reads to the shell as the first login after an upgrade, and
# before it loads a single extension it then asks extensions.gnome.org whether
# any of them has an update, which holds Murmur back for as long as the network
# takes. This is the file it leaves behind once it has asked.
shell_major=$(gnome-shell --version | sed --quiet 's/[^0-9]*\([0-9]*\).*/\1/p')
touch "$XDG_DATA_HOME/gnome-shell/update-check-$shell_major"
ln --symbolic --force --no-dereference --no-target-directory "$PWD/dist" "$extensions/$uuid"
export GSETTINGS_SCHEMA_DIR="$extensions/$uuid/schemas"

uuid_of() {
    sed --quiet 's/.*"uuid"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1/metadata.json" | head -1
}

enabled="'$uuid'"
for extra in ${NESTED_EXTENSIONS:-}; do
    extra=$(realpath "$extra")
    extra_uuid=$(uuid_of "$extra")
    ln --symbolic --force --no-dereference --no-target-directory "$extra" "$extensions/$extra_uuid"
    enabled="$enabled, '$extra_uuid'"
done

cat >"$tmp/session.sh" <<EOF
set -euo pipefail

gsettings set org.gnome.shell enabled-extensions "[$enabled]"
gsettings set org.gnome.shell disable-user-extensions false
# A fresh profile is a first login, whose welcome dialog would take the modal
# and with it every shortcut.
gsettings set org.gnome.shell welcome-dialog-last-shown-version '99.0'
gsettings set org.gnome.shell.extensions.murmur toggle-dictation "['$dictation_shortcut']"
gsettings set org.gnome.shell.extensions.murmur toggle-recording "['$recording_shortcut']"
if [ -n "\${LOCAL_MODEL:-}" ]; then
    gsettings set org.gnome.shell.extensions.murmur local-model "\$LOCAL_MODEL"
fi
if [ -n "\${MISTRAL_API_KEY:-}" ]; then
    gsettings set org.gnome.shell.extensions.murmur mistral-api-key "\$MISTRAL_API_KEY"
fi
if [ -n "\${OPENROUTER_API_KEY:-}" ]; then
    gsettings set org.gnome.shell.extensions.murmur openrouter-api-key "\$OPENROUTER_API_KEY"
fi
if [ -n "\${OPENROUTER_MODEL:-}" ]; then
    gsettings set org.gnome.shell.extensions.murmur openrouter-model "\$OPENROUTER_MODEL"
fi
if [ -n "\${XAI_API_KEY:-}" ]; then
    gsettings set org.gnome.shell.extensions.murmur xai-api-key "\$XAI_API_KEY"
fi
if [ -n "\${MURMUR_PROVIDER:-}" ]; then
    gsettings set org.gnome.shell.extensions.murmur transcription-provider "\$MURMUR_PROVIDER"
fi

if [ -z '$payload' ]; then
    exec $nested
fi

$nested &
shell=\$!
trap 'kill \$shell 2>/dev/null || true' EXIT
gdbus wait --session --timeout 60 org.gnome.Shell
bash '$payload'
EOF

echo "nested session: $nested, dictation on $dictation_shortcut, recording on $recording_shortcut"
dbus-run-session -- bash "$tmp/session.sh"
