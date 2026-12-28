export type Purpose = 'engine' | 'speakers' | 'speech' | 'transcribe';

export type Pin = {
    machine: string | null;
    name: string;
    purpose: Purpose;
    sha256: string;
    size: number;
    url: string;
    version: string | null;
};

export type Installed = {downloaded: Map<string, number>; unpacked: Set<string>};

export type Offer = {engine: string | null; helpers: number; transcribe: string | null};

export type DownloadPlan = {bytes: number; hosts: string[]; offer: Offer};

export type Helpers = {speakers: string; speech: string};

const PURPOSES: Purpose[] = ['engine', 'speakers', 'speech', 'transcribe'];

export function pinsOf(text: string): Pin[] {
    const pins: unknown = JSON.parse(text);
    if (!isRecord(pins) || !Array.isArray(pins.files))
        throw new Error('engine.json lists no files');
    return pins.files.map(pinOf);
}

export function wantedOn(pins: Pin[], machine: string): Pin[] {
    const wanted = pins.filter(pin => (pin.machine ?? machine) === machine);
    if (!wanted.some(pin => pin.machine !== null))
        throw new Error(`The engine isn't made for ${machine} computers`);
    return wanted;
}

export function isWheel(pin: Pin): boolean {
    return pin.name.endsWith('.whl');
}

export function folderOf(pin: Pin): string {
    return pin.name.slice(0, -'.whl'.length);
}

export function keptOf(wanted: Pin[]): Set<string> {
    return new Set(wanted.flatMap(pin => (isWheel(pin) ? [pin.name, folderOf(pin)] : [pin.name])));
}

export function missingOf(wanted: Pin[], installed: Installed): Pin[] {
    return wanted.filter(pin =>
        isWheel(pin) ? !installed.unpacked.has(folderOf(pin)) : !isDownloaded(pin, installed),
    );
}

export function isDownloaded(pin: Pin, installed: Installed): boolean {
    return installed.downloaded.get(pin.name) === pin.size;
}

export function planOf(missing: Pin[], installed: Installed): DownloadPlan {
    const fetched = missing.filter(pin => !isDownloaded(pin, installed));
    return {
        bytes: fetched.reduce((total, pin) => total + pin.size, 0),
        hosts: [...new Set(fetched.map(pin => hostOf(pin.url)))].sort(),
        offer: {
            engine: versionOf(missing, 'engine'),
            helpers: missing.filter(pin => pin.purpose === 'speakers' || pin.purpose === 'speech')
                .length,
            transcribe: versionOf(missing, 'transcribe'),
        },
    };
}

export function helpersOf(pins: Pin[]): Helpers {
    return {speakers: nameOf(pins, 'speakers'), speech: nameOf(pins, 'speech')};
}

export function hostOf(url: string): string {
    return /^[a-z]+:\/\/([^/:?#]+)/i.exec(url)?.[1] ?? url;
}

function versionOf(pins: Pin[], purpose: Purpose): string | null {
    return pins.find(pin => pin.purpose === purpose)?.version ?? null;
}

function nameOf(pins: Pin[], purpose: Purpose): string {
    const pin = pins.find(candidate => candidate.purpose === purpose);
    if (!pin) throw new Error(`engine.json names no ${purpose} model`);
    return pin.name;
}

function pinOf(file: unknown): Pin {
    if (
        !isRecord(file) ||
        typeof file.name !== 'string' ||
        typeof file.sha256 !== 'string' ||
        typeof file.size !== 'number' ||
        typeof file.url !== 'string'
    )
        throw new Error('engine.json lists a file it does not describe');
    const purpose = PURPOSES.find(known => known === file.purpose);
    if (!purpose) throw new Error(`engine.json gives ${file.name} no purpose Murmur knows`);
    return {
        machine: typeof file.machine === 'string' ? file.machine : null,
        name: file.name,
        purpose,
        sha256: file.sha256,
        size: file.size,
        url: file.url,
        version: typeof file.version === 'string' ? file.version : null,
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
