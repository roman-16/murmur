const root = new URL('..', import.meta.url).pathname;

type Project = {project: {name: string; version: string}};

type Release = {urls: {digests: {sha256: string}; filename: string}[]};

function fail(message: string): never {
    console.error(`error: ${message}`);
    process.exit(1);
}

const {project} = Bun.TOML.parse(await Bun.file(`${root}engine/pyproject.toml`).text()) as Project;
const wheelName = `${project.name.replaceAll('-', '_')}-${project.version}-py3-none-any.whl`;
const wheel = Bun.file(`${root}engine/dist/${wheelName}`);
if (!(await wheel.exists()))
    fail(`engine/dist holds no ${wheelName}: build it with \`uv build --wheel engine\``);
const bytes = new Uint8Array(await wheel.arrayBuffer());
const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

if (Bun.argv.includes('--check')) {
    const response = await fetch(
        `https://pypi.org/pypi/${project.name}/${project.version}/json`,
    ).catch(() => fail("Couldn't reach pypi.org"));
    if (response.status === 404) {
        console.log('unpublished');
        process.exit(0);
    }
    if (!response.ok) fail(`pypi.org answered ${response.status}`);
    const release = (await response.json()) as Release;
    const published = release.urls.find(file => file.filename === wheelName);
    if (published?.digests.sha256 !== sha256)
        fail(
            `engine/ differs from ${project.name} ${project.version} on PyPI: raise its version in engine/pyproject.toml`,
        );
    console.log('published');
} else {
    const pins = (await Bun.file(`${root}src/lib/transcription/engine.json`).json()) as {
        files: {name: string}[];
    };
    const engine = {
        name: wheelName,
        purpose: 'engine',
        sha256,
        size: bytes.length,
        url: `https://files.pythonhosted.org/packages/py3/${project.name[0]}/${project.name}/${wheelName}`,
        version: project.version,
    };
    const files = [...pins.files, engine].sort((first, second) =>
        first.name.localeCompare(second.name),
    );
    console.log(JSON.stringify({files}, null, 2));
}
