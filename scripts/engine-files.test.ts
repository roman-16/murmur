import {expect, test} from 'bun:test';

import {
    helpersOf,
    type Installed,
    keptOf,
    missingOf,
    type Pin,
    pinsOf,
    planOf,
    wantedOn,
} from '../src/lib/transcription/engine-files.ts';

const PINS: Pin[] = [
    pin({
        name: 'murmur_engine-1.0.1-py3-none-any.whl',
        purpose: 'engine',
        size: 9_100,
        version: '1.0.1',
    }),
    pin({
        name: 'silero.gguf',
        purpose: 'speech',
        size: 1_000,
        url: 'https://huggingface.co/silero.gguf',
    }),
    pin({
        name: 'sortformer.gguf',
        purpose: 'speakers',
        size: 2_000,
        url: 'https://huggingface.co/sortformer.gguf',
    }),
    pin({
        name: 'transcribe_cpp-0.5.0-py3-none-any.whl',
        purpose: 'transcribe',
        size: 50,
        version: '0.5.0',
    }),
    pin({
        machine: 'x86_64',
        name: 'transcribe_cpp_native-0.5.0-x86_64.whl',
        purpose: 'transcribe',
        size: 20_000,
        version: '0.5.0',
    }),
    pin({
        machine: 'aarch64',
        name: 'transcribe_cpp_native-0.5.0-aarch64.whl',
        purpose: 'transcribe',
        size: 18_000,
        version: '0.5.0',
    }),
];

const WANTED = wantedOn(PINS, 'x86_64');

function pin(fields: Partial<Pin> & Pick<Pin, 'name' | 'purpose' | 'size'>): Pin {
    return {
        machine: null,
        sha256: '',
        url: `https://files.pythonhosted.org/packages/py3/${fields.name}`,
        version: null,
        ...fields,
    };
}

function installed(downloaded: Record<string, number>, unpacked: string[]): Installed {
    return {downloaded: new Map(Object.entries(downloaded)), unpacked: new Set(unpacked)};
}

test('a computer gets the files made for it and the ones made for every computer', () => {
    expect(WANTED.map(wanted => wanted.name)).toEqual([
        'murmur_engine-1.0.1-py3-none-any.whl',
        'silero.gguf',
        'sortformer.gguf',
        'transcribe_cpp-0.5.0-py3-none-any.whl',
        'transcribe_cpp_native-0.5.0-x86_64.whl',
    ]);
});

test('a computer the engine is not made for is told so', () => {
    expect(() => wantedOn(PINS, 'riscv64')).toThrow("The engine isn't made for riscv64 computers");
});

test('everything is downloaded the first time', () => {
    const nothing = installed({}, []);
    expect(planOf(missingOf(WANTED, nothing), nothing)).toEqual({
        bytes: 32_150,
        hosts: ['files.pythonhosted.org', 'huggingface.co'],
        offer: {engine: '1.0.1', helpers: 2, transcribe: '0.5.0'},
    });
});

test('an update of the engine alone fetches the engine alone', () => {
    const previous = installed({'silero.gguf': 1_000, 'sortformer.gguf': 2_000}, [
        'murmur_engine-1.0.0-py3-none-any',
        'transcribe_cpp-0.5.0-py3-none-any',
        'transcribe_cpp_native-0.5.0-x86_64',
    ]);
    expect(planOf(missingOf(WANTED, previous), previous)).toEqual({
        bytes: 9_100,
        hosts: ['files.pythonhosted.org'],
        offer: {engine: '1.0.1', helpers: 0, transcribe: null},
    });
});

test('a model of the wrong size is downloaded again', () => {
    const cut = installed({'silero.gguf': 999, 'sortformer.gguf': 2_000}, [
        'murmur_engine-1.0.1-py3-none-any',
        'transcribe_cpp-0.5.0-py3-none-any',
        'transcribe_cpp_native-0.5.0-x86_64',
    ]);
    expect(missingOf(WANTED, cut).map(missing => missing.name)).toEqual(['silero.gguf']);
});

test('a wheel downloaded but never unpacked is unpacked without being fetched again', () => {
    const halfway = installed(
        {
            'murmur_engine-1.0.1-py3-none-any.whl': 9_100,
            'silero.gguf': 1_000,
            'sortformer.gguf': 2_000,
        },
        ['transcribe_cpp-0.5.0-py3-none-any', 'transcribe_cpp_native-0.5.0-x86_64'],
    );
    const plan = planOf(missingOf(WANTED, halfway), halfway);
    expect(plan.bytes).toBe(0);
    expect(plan.offer.engine).toBe('1.0.1');
});

test('an engine with everything in place misses nothing', () => {
    const ready = installed({'silero.gguf': 1_000, 'sortformer.gguf': 2_000}, [
        'murmur_engine-1.0.1-py3-none-any',
        'transcribe_cpp-0.5.0-py3-none-any',
        'transcribe_cpp_native-0.5.0-x86_64',
    ]);
    expect(missingOf(WANTED, ready)).toEqual([]);
});

test('what is kept is every pinned model, wheel and wheel folder, and nothing older', () => {
    const kept = keptOf(WANTED);
    expect(kept.has('murmur_engine-1.0.1-py3-none-any')).toBe(true);
    expect(kept.has('murmur_engine-1.0.1-py3-none-any.whl')).toBe(true);
    expect(kept.has('silero.gguf')).toBe(true);
    expect(kept.has('murmur_engine-1.0.0-py3-none-any')).toBe(false);
    expect(kept.has('silero.gguf.part')).toBe(false);
});

test('the helper models are named by what they do', () => {
    expect(helpersOf(PINS)).toEqual({speakers: 'sortformer.gguf', speech: 'silero.gguf'});
});

test('the pins Murmur ships name transcribe.cpp at the version murmur-engine depends on', async () => {
    const pins = pinsOf(
        await Bun.file(new URL('../src/lib/transcription/engine.json', import.meta.url)).text(),
    );
    const pyproject = Bun.TOML.parse(
        await Bun.file(new URL('../engine/pyproject.toml', import.meta.url)).text(),
    ) as {project: {dependencies: string[]}};
    const versions = new Set(
        pins.filter(pinned => pinned.purpose === 'transcribe').map(pinned => pinned.version),
    );
    expect([...versions].map(version => `transcribe-cpp==${version}`)).toEqual(
        pyproject.project.dependencies,
    );
});
