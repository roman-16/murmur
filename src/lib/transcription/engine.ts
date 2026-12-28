import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

import {deferred, fromAsync, wait, whenCancelled} from '../async.js';
import {cancellation, isCancelled} from '../errors.js';
import {
    deleteFile,
    deleteTree,
    exists,
    filesIn,
    makeDirectory,
    moveOver,
    readText,
    sizeOf,
} from '../files.js';
import {
    type DownloadPlan,
    folderOf,
    helpersOf,
    hostOf,
    type Installed,
    isDownloaded,
    isWheel,
    keptOf,
    missingOf,
    type Pin,
    pinsOf,
    planOf,
    wantedOn,
} from './engine-files.js';
import {
    type Answer,
    descriptionOf,
    type EngineStatus,
    lineOf,
    type ModelDescription,
    type ModelSettings,
    statusOf,
} from './engine-protocol.js';

const CHUNK_BYTES = 1 << 20;
const DOWNLOAD_TIMEOUT_SECONDS = 30;
const LOCK_CHECK_SECONDS = 1;
const OLDEST_PYTHON = {major: 3, minor: 9};
const PROGRESS_MICROSECONDS = 250_000;
const SIGTERM = 15;

export type EngineState =
    | {kind: 'missing'}
    | {kind: 'no-python'}
    | {kind: 'outdated'}
    | {kind: 'ready'; packaged: boolean};

export type Progress = {done: number; total: number};

export type RunOptions = {
    input?: boolean;
    onPartial?: (text: string) => void;
};

type Place = {directory: Gio.File; packaged: boolean; python: string | null};

export type ModelRequest = {model: string; settings: ModelSettings; terms: string[]};

// The engine runs in a process of its own, started for one job and gone with
// it: a model loaded into the compositor would stall the desktop while it
// thinks, and GJS cannot call into the engine's C library at all.
export class Engine {
    readonly #extension: string;
    readonly #installed = new Set<() => void>();
    readonly #uuid: string;

    #machine: string | null = null;

    constructor(extension: {path: string; uuid: string}) {
        this.#extension = extension.path;
        this.#uuid = extension.uuid;
    }

    async state(): Promise<EngineState> {
        const place = await this.#place();
        if (place.packaged) return {kind: 'ready', packaged: true};
        if (!place.python) return {kind: 'no-python'};
        const installed = await installedIn(place.directory);
        if (missingOf(await this.#wanted(), installed).length === 0)
            return {kind: 'ready', packaged: false};
        if (!(await runsEngine(place.python))) return {kind: 'no-python'};
        return {kind: installed.unpacked.size > 0 ? 'outdated' : 'missing'};
    }

    async plan(): Promise<DownloadPlan> {
        const place = await this.#place();
        const installed = await installedIn(place.directory);
        return planOf(missingOf(await this.#wanted(), installed), installed);
    }

    async install(
        onProgress: (progress: Progress) => void,
        cancellable: Gio.Cancellable,
    ): Promise<void> {
        const place = await this.#place();
        if (!place.python) throw new Error('Install Python 3 to transcribe on this computer');
        const wanted = await this.#wanted();
        const unlock = await lock(place.directory, cancellable);
        try {
            await installInto(place.directory, place.python, wanted, onProgress, cancellable);
        } finally {
            await unlock();
        }
        for (const listener of this.#installed) listener();
    }

    onInstalled(listener: () => void): () => void {
        this.#installed.add(listener);
        return () => {
            this.#installed.delete(listener);
        };
    }

    async describe(request: ModelRequest, cancellable: Gio.Cancellable): Promise<ModelDescription> {
        return descriptionOf(await this.#answer('describe', request, cancellable));
    }

    async probe(request: ModelRequest, cancellable: Gio.Cancellable): Promise<void> {
        await this.#answer('probe', request, cancellable);
    }

    async status(cancellable: Gio.Cancellable): Promise<EngineStatus> {
        return statusOf(await this.#answer('status', {}, cancellable));
    }

    async start(
        command: string,
        request: Record<string, unknown>,
        options: RunOptions,
        cancellable: Gio.Cancellable,
    ): Promise<EngineRun> {
        const place = await this.#place();
        if (!place.python) throw new Error('Install Python 3 to transcribe on this computer');
        const pins = await this.#pins();
        const files = place.directory.get_child('files');
        const helpers = helpersOf(pins);
        const launcher = new Gio.SubprocessLauncher({
            flags:
                (options.input ? Gio.SubprocessFlags.STDIN_PIPE : Gio.SubprocessFlags.NONE) |
                Gio.SubprocessFlags.STDOUT_PIPE |
                Gio.SubprocessFlags.STDERR_SILENCE,
        });
        launcher.set_cwd(place.directory.get_path() ?? '');
        if (!place.packaged) {
            const site = place.directory.get_child('site');
            const wheels = (await this.#wanted()).filter(isWheel);
            launcher.setenv(
                'PYTHONPATH',
                wheels.map(pin => site.get_child(folderOf(pin)).get_path() ?? '').join(':'),
                true,
            );
        }
        const argv = [
            place.python,
            '-m',
            'murmur_engine',
            command,
            JSON.stringify({
                ...request,
                helpers: {
                    speakers: files.get_child(helpers.speakers).get_path(),
                    speech: files.get_child(helpers.speech).get_path(),
                },
            }),
        ];
        return new EngineRun(launcher, argv, options, cancellable);
    }

    async #answer(
        command: string,
        request: Record<string, unknown>,
        cancellable: Gio.Cancellable,
    ): Promise<Answer> {
        const run = await this.start(command, request, {}, cancellable);
        return run.result;
    }

    async #place(): Promise<Place> {
        const packaged = this.#file('engine');
        const python = packaged.get_child('python');
        if (await exists(python))
            return {directory: packaged, packaged: true, python: python.get_path()};
        return {
            directory: Gio.File.new_for_path(
                GLib.build_filenamev([GLib.get_user_data_dir(), this.#uuid, 'engine']),
            ),
            packaged: false,
            python: GLib.find_program_in_path('python3'),
        };
    }

    async #pins(): Promise<Pin[]> {
        return pinsOf(await readText(this.#file('lib', 'transcription', 'engine.json')));
    }

    async #wanted(): Promise<Pin[]> {
        this.#machine ??= (await outputOf(['uname', '--machine']))?.trim() ?? '';
        return wantedOn(await this.#pins(), this.#machine);
    }

    #file(...names: string[]): Gio.File {
        return Gio.File.new_for_path(GLib.build_filenamev([this.#extension, ...names]));
    }
}

// Standard error carries the native library's own chatter, which no one reads.
export class EngineRun {
    readonly #options: RunOptions;
    readonly #process: Gio.Subprocess;
    readonly #release: () => void;
    readonly #result = deferred<Answer>();

    #settled = false;
    #stdin: Gio.OutputStream | null;
    #writing: Promise<void> = Promise.resolve();

    constructor(
        launcher: Gio.SubprocessLauncher,
        argv: string[],
        options: RunOptions,
        cancellable: Gio.Cancellable,
    ) {
        this.#options = options;
        this.#process = launcher.spawnv(argv);
        this.#stdin = options.input ? this.#process.get_stdin_pipe() : null;
        this.#result.promise.catch(() => {});
        this.#release = whenCancelled(cancellable, () => this.#cancel());
        if (cancellable.is_cancelled()) this.#cancel();
        void this.#read();
    }

    get result(): Promise<Answer> {
        return this.#result.promise;
    }

    write(chunk: Uint8Array): void {
        const stdin = this.#stdin;
        if (!stdin || chunk.length === 0) return;
        this.#writing = this.#writing.then(() => writeAll(stdin, chunk)).catch(() => {});
    }

    end(): void {
        const stdin = this.#stdin;
        if (!stdin) return;
        this.#stdin = null;
        this.#writing = this.#writing
            .then(() =>
                fromAsync(
                    callback => stdin.close_async(GLib.PRIORITY_DEFAULT, null, callback),
                    result => stdin.close_finish(result),
                ),
            )
            .then(
                () => {},
                () => {},
            );
    }

    async #read(): Promise<void> {
        try {
            const stdout = new Gio.DataInputStream({
                base_stream: this.#process.get_stdout_pipe() ?? undefined,
                close_base_stream: true,
            });
            for (;;) {
                const [text] = await fromAsync(
                    callback => stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, callback),
                    result => stdout.read_line_finish_utf8(result),
                );
                if (text === null) break;
                this.#take(text);
            }
            await fromAsync(
                callback => this.#process.wait_async(null, callback),
                result => this.#process.wait_finish(result),
            );
            this.#fail(new Error(this.#ending()));
        } catch (error) {
            this.#fail(error);
        } finally {
            this.#release();
        }
    }

    #take(text: string): void {
        const line = lineOf(text);
        switch (line?.kind) {
            case 'error':
                this.#fail(new Error(line.message));
                break;
            case 'partial':
                if (!this.#settled) this.#options.onPartial?.(line.text);
                break;
            case 'result':
                if (this.#settle()) this.#result.resolve(line.result);
                break;
            case undefined:
                break;
        }
    }

    #fail(error: unknown): void {
        if (this.#settle()) this.#result.reject(error);
    }

    #settle(): boolean {
        if (this.#settled) return false;
        this.#settled = true;
        this.#stdin = null;
        return true;
    }

    #cancel(): void {
        if (this.#settled) return;
        this.#process.send_signal(SIGTERM);
        this.#fail(cancellation());
    }

    #ending(): string {
        if (this.#process.get_if_signaled())
            return `the engine stopped (signal ${this.#process.get_term_sig()})`;
        return `the engine stopped (exit status ${this.#process.get_exit_status()})`;
    }
}

class Meter {
    readonly #report: (progress: Progress) => void;
    readonly #total: number;

    #done = 0;
    #shown = 0;

    constructor(total: number, report: (progress: Progress) => void) {
        this.#report = report;
        this.#total = total;
    }

    add(count: number): void {
        this.#done += count;
        const now = GLib.get_monotonic_time();
        if (now - this.#shown < PROGRESS_MICROSECONDS && this.#done < this.#total) return;
        this.#shown = now;
        this.#report({done: this.#done, total: this.#total});
    }
}

async function installInto(
    directory: Gio.File,
    python: string,
    wanted: Pin[],
    onProgress: (progress: Progress) => void,
    cancellable: Gio.Cancellable,
): Promise<void> {
    const files = directory.get_child('files');
    const site = directory.get_child('site');
    await makeDirectory(files);
    await makeDirectory(site);
    const kept = keptOf(wanted);
    for (const entry of [...(await filesIn(files)), ...(await filesIn(site))]) {
        if (!kept.has(entry.get_basename() ?? '')) await deleteTree(entry);
    }
    const installed = await installedIn(directory);
    const missing = missingOf(wanted, installed);
    const fetched = missing.filter(pin => !isDownloaded(pin, installed));
    const meter = new Meter(
        fetched.reduce((total, pin) => total + pin.size, 0),
        onProgress,
    );
    const session = new Soup.Session({timeout: DOWNLOAD_TIMEOUT_SECONDS, user_agent: 'Murmur'});
    for (const pin of fetched)
        await download(session, pin, files.get_child(pin.name), meter, cancellable);
    for (const pin of missing.filter(isWheel))
        await unpack(python, files.get_child(pin.name), site.get_child(folderOf(pin)), cancellable);
}

async function download(
    session: Soup.Session,
    pin: Pin,
    target: Gio.File,
    meter: Meter,
    cancellable: Gio.Cancellable,
): Promise<void> {
    const host = hostOf(pin.url);
    const message = Soup.Message.new('GET', pin.url);
    const input = await fromAsync(
        callback => session.send_async(message, GLib.PRIORITY_DEFAULT, cancellable, callback),
        result => session.send_finish(result),
    ).catch((error: unknown) => {
        throw unreachable(error, host);
    });
    const part = target.get_parent()?.get_child(`${pin.name}.part`) ?? target;
    let whole = false;
    try {
        const status = message.get_status();
        if (status !== Soup.Status.OK) throw new Error(`${host} answered ${status}`);
        const checksum = new GLib.Checksum(GLib.ChecksumType.SHA256);
        const output = await fromAsync(
            callback =>
                part.replace_async(
                    null,
                    false,
                    Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
                    GLib.PRIORITY_DEFAULT,
                    cancellable,
                    callback,
                ),
            result => part.replace_finish(result),
        ).catch(unsaved);
        try {
            for (;;) {
                const chunk = await fromAsync(
                    callback =>
                        input.read_bytes_async(
                            CHUNK_BYTES,
                            GLib.PRIORITY_DEFAULT,
                            cancellable,
                            callback,
                        ),
                    result => input.read_bytes_finish(result).toArray(),
                ).catch((error: unknown) => {
                    throw unreachable(error, host);
                });
                if (chunk.length === 0) break;
                checksum.update(chunk);
                await writeAll(output, chunk).catch(unsaved);
                meter.add(chunk.length);
            }
        } finally {
            await fromAsync(
                callback => output.close_async(GLib.PRIORITY_DEFAULT, null, callback),
                result => output.close_finish(result),
            ).catch(unsaved);
        }
        if (checksum.get_string() !== pin.sha256)
            throw new Error(`The download from ${host} was damaged`);
        await moveOver(part, target);
        whole = true;
    } finally {
        await fromAsync(
            callback => input.close_async(GLib.PRIORITY_DEFAULT, null, callback),
            result => input.close_finish(result),
        ).catch(() => {});
        if (!whole) await deleteFile(part);
    }
}

async function unpack(
    python: string,
    wheel: Gio.File,
    folder: Gio.File,
    cancellable: Gio.Cancellable,
): Promise<void> {
    const partial = folder.get_parent()?.get_child(`${folder.get_basename()}.partial`) ?? folder;
    await deleteTree(partial);
    const unpacked = await succeeds(
        [python, '-m', 'zipfile', '--extract', wheel.get_path() ?? '', partial.get_path() ?? ''],
        cancellable,
    );
    if (!unpacked) {
        await deleteTree(partial);
        throw new Error(`Couldn't unpack ${wheel.get_basename()}`);
    }
    await moveOver(partial, folder);
    await deleteFile(wheel);
}

async function installedIn(directory: Gio.File): Promise<Installed> {
    const downloaded = new Map<string, number>();
    for (const file of await filesIn(directory.get_child('files')))
        downloaded.set(file.get_basename() ?? '', await sizeOf(file));
    const unpacked = await filesIn(directory.get_child('site'));
    return {downloaded, unpacked: new Set(unpacked.map(folder => folder.get_basename() ?? ''))};
}

// The lock is a symbolic link to the process that holds it: making one is a
// single step that fails when it exists, and a holder that died without
// removing it is seen to be gone.
async function lock(
    directory: Gio.File,
    cancellable: Gio.Cancellable,
): Promise<() => Promise<void>> {
    await makeDirectory(directory);
    const file = directory.get_child('install.lock');
    const pid: number = new Gio.Credentials().get_unix_pid();
    for (;;) {
        try {
            await fromAsync(
                callback =>
                    file.make_symbolic_link_async(
                        `${pid}`,
                        GLib.PRIORITY_DEFAULT,
                        cancellable,
                        callback,
                    ),
                result => file.make_symbolic_link_finish(result),
            );
            return () => deleteFile(file);
        } catch (error) {
            if (!(
                error instanceof GLib.Error &&
                error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)
            ))
                throw error;
        }
        const holder = await holderOf(file);
        if (holder !== null && (await exists(Gio.File.new_for_path(`/proc/${holder}`))))
            await wait(LOCK_CHECK_SECONDS, cancellable);
        else await deleteFile(file);
    }
}

async function holderOf(file: Gio.File): Promise<string | null> {
    try {
        const info = await fromAsync(
            callback =>
                file.query_info_async(
                    Gio.FILE_ATTRIBUTE_STANDARD_SYMLINK_TARGET,
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                    GLib.PRIORITY_DEFAULT,
                    null,
                    callback,
                ),
            result => file.query_info_finish(result),
        );
        const target = info.get_symlink_target();
        return target && /^\d+$/.test(target) ? target : null;
    } catch {
        return null;
    }
}

async function runsEngine(python: string): Promise<boolean> {
    const match = /Python (\d+)\.(\d+)/.exec((await outputOf([python, '--version'])) ?? '');
    const major = Number(match?.[1] ?? 0);
    const minor = Number(match?.[2] ?? 0);
    return (
        major > OLDEST_PYTHON.major ||
        (major === OLDEST_PYTHON.major && minor >= OLDEST_PYTHON.minor)
    );
}

async function outputOf(argv: string[]): Promise<string | null> {
    try {
        const process = Gio.Subprocess.new(
            argv,
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
        );
        const [, stdout] = await fromAsync(
            callback => process.communicate_utf8_async(null, null, callback),
            result => process.communicate_utf8_finish(result),
        );
        return process.get_successful() ? stdout : null;
    } catch {
        return null;
    }
}

async function succeeds(argv: string[], cancellable: Gio.Cancellable): Promise<boolean> {
    const process = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
    );
    const release = whenCancelled(cancellable, () => process.send_signal(SIGTERM));
    try {
        await fromAsync(
            callback => process.wait_async(null, callback),
            result => process.wait_finish(result),
        );
    } finally {
        release();
    }
    if (cancellable.is_cancelled()) throw cancellation();
    return process.get_successful();
}

function unreachable(error: unknown, host: string): unknown {
    return isCancelled(error) ? error : new Error(`Couldn't reach ${host}`);
}

function unsaved(error: unknown): never {
    if (error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NO_SPACE))
        throw new Error("Couldn't save: the disk is full");
    throw error;
}

async function writeAll(stream: Gio.OutputStream, chunk: Uint8Array): Promise<void> {
    let rest = chunk;
    while (rest.length > 0) {
        const bytes = new GLib.Bytes(rest);
        const written = await fromAsync(
            callback => stream.write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, null, callback),
            result => stream.write_bytes_finish(result),
        );
        rest = rest.subarray(written);
    }
}
