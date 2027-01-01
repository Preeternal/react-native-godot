const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { resolvePrebuiltConfig, setMicrophone } = require('../prebuilt-config');
const spmPlugin = require('../spm-autolinking-plugin');
const library = require('../../package.json');
const root = path.resolve(__dirname, '../..');

function fixture(t) {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'godot-selection-')
    );
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const app = path.join(directory, 'app');
    fs.mkdirSync(path.join(app, 'android'), { recursive: true });
    fs.mkdirSync(path.join(app, 'ios'), { recursive: true });
    const manifestPath = path.join(app, 'package.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ name: 'consumer' }));
    return { directory, app, manifestPath };
}

test('uses platform overrides and falls back to the global microphone flag', (t) => {
    const f = fixture(t);
    const standard = resolvePrebuiltConfig(f.app);
    assert.equal(standard.microphone, false);
    assert.deepEqual(standard.microphones, { android: false, ios: false });
    assert.equal(standard.prebuiltFiles.length, 4);
    assert.ok(
        standard.prebuiltFiles.every(
            (entry) => entry.version === '4.7.2.preeternal.2'
        )
    );
    assert.equal(
        standard.prebuiltFiles.find(
            (entry) => entry.name === 'libgodot-android'
        ).maven_version,
        '4.7.2.preeternal.2'
    );
    setMicrophone(f.app, true);
    const recording = resolvePrebuiltConfig(f.app);
    assert.deepEqual(recording.microphones, { android: true, ios: true });
    assert.ok(
        recording.prebuiltFiles.every(
            (entry) => entry.version === '4.7.2.preeternal.1'
        )
    );
    assert.equal(
        recording.prebuiltFiles.find(
            (entry) => entry.name === 'libgodot-android'
        ).maven_version,
        '4.7.2.preeternal.1-SNAPSHOT'
    );
    assert.ok(
        recording.prebuiltFiles.every(
            (entry) => !entry.filename.includes('no-record')
        )
    );
    setMicrophone(f.app, false, 'android');
    const mixed = resolvePrebuiltConfig(f.app);
    assert.equal(mixed.microphones.android, false);
    assert.equal(mixed.microphones.ios, true);
    assert.ok(
        mixed.prebuiltFiles
            .filter((entry) =>
                entry.destination_base_dir.startsWith('android/')
            )
            .every((entry) => entry.version === '4.7.2.preeternal.2')
    );
    assert.ok(
        mixed.prebuiltFiles
            .filter((entry) => entry.destination_base_dir.startsWith('ios/'))
            .every((entry) => entry.version === '4.7.2.preeternal.1')
    );
    assert.equal(
        resolvePrebuiltConfig(f.app, 'android').prebuiltFiles.length,
        2
    );
    assert.equal(resolvePrebuiltConfig(f.app, 'ios').prebuiltFiles.length, 2);

    const manifest = JSON.parse(fs.readFileSync(f.manifestPath, 'utf8'));
    delete manifest.reactNativeGodot.platforms.android.microphone;
    fs.writeFileSync(f.manifestPath, JSON.stringify(manifest));
    assert.deepEqual(resolvePrebuiltConfig(f.app).microphones, {
        android: true,
        ios: true,
    });
    setMicrophone(f.app, false);
    assert.deepEqual(
        resolvePrebuiltConfig(f.app).prebuiltFiles,
        standard.prebuiltFiles
    );
});

test('rejects a non-boolean microphone setting', (t) => {
    const f = fixture(t);
    fs.writeFileSync(
        f.manifestPath,
        JSON.stringify({ reactNativeGodot: { microphone: 'false' } })
    );
    assert.throws(() => resolvePrebuiltConfig(f.app), /must be a boolean/);
});

test('rejects a non-boolean platform microphone setting', (t) => {
    const f = fixture(t);
    fs.writeFileSync(
        f.manifestPath,
        JSON.stringify({
            reactNativeGodot: { platforms: { ios: { microphone: 1 } } },
        })
    );
    assert.throws(
        () => resolvePrebuiltConfig(f.app),
        /reactNativeGodot\.platforms\.ios\.microphone must be a boolean/
    );
});

test('platform resolver CLI emits only the requested platform', (t) => {
    const f = fixture(t);
    setMicrophone(f.app, true);
    setMicrophone(f.app, false, 'android');
    const output = execFileSync(
        process.execPath,
        [
            path.join(root, 'scripts/prebuilt-config.js'),
            '--app-root',
            path.join(f.app, 'android'),
            '--platform',
            'android',
        ],
        { encoding: 'utf8' }
    );
    const selection = JSON.parse(output);
    assert.deepEqual(selection.microphones, { android: false });
    assert.equal(selection.prebuiltFiles.length, 2);
    assert.ok(
        selection.prebuiltFiles.every(
            (entry) => entry.destination_base_dir === 'android/libs'
        )
    );
    assert.ok(
        selection.prebuiltFiles.every(
            (entry) => entry.version === '4.7.2.preeternal.2'
        )
    );
});

for (const microphone of [false, true]) {
    test(`SPM selects only the ${microphone ? '.1 recording' : '.2 no-record'} binaries`, (t) => {
        const f = fixture(t);
        setMicrophone(f.app, !microphone);
        setMicrophone(f.app, microphone, 'ios');
        const outputDir = path.join(f.app, 'ios/build/generated/autolinking');
        const context = { appRoot: f.app, outputDir };
        const result = spmPlugin(context);
        const manifestRoot = result.packageDependencies[0].path;
        const manifest = fs.readFileSync(
            path.join(manifestRoot, 'Package.swift'),
            'utf8'
        );
        assert.ok(manifest.startsWith('// swift-tools-version: 6.0\n'));
        const selection = resolvePrebuiltConfig(f.app, 'ios');
        for (const entry of selection.prebuiltFiles) {
            assert.ok(
                manifest.includes(
                    `${entry.base_url}${entry.version}/${entry.filename}`
                )
            );
            assert.ok(manifest.includes(entry.shasum));
        }
        assert.equal((manifest.match(/\.binaryTarget\(/g) || []).length, 2);
        assert.ok(
            !manifest.includes(
                microphone ? '4.7.2.preeternal.2' : '4.7.2.preeternal.1'
            )
        );
        assert.match(manifest, /linkedFramework\("AVFAudio"\)/);
        const worklets = /name: "RNWorklets", path: "([^"]+)"/.exec(
            manifest
        )[1];
        assert.equal(
            path.resolve(manifestRoot, worklets),
            path.join(outputDir, 'libs/RNWorklets')
        );
        assert.ok(result.watchPaths.includes(f.manifestPath));
        spmPlugin(context);
        assert.equal(
            fs.readFileSync(path.join(manifestRoot, 'Package.swift'), 'utf8'),
            manifest
        );
    });
}

test('CocoaPods selects the same artifact paths as the downloader', (t) => {
    const f = fixture(t);
    for (const microphone of [false, true]) {
        setMicrophone(f.app, !microphone);
        setMicrophone(f.app, microphone, 'ios');
        const actual = execFileSync(
            'ruby',
            [
                '-r',
                path.join(root, 'prebuilt-utils.rb'),
                '-e',
                'puts prebuilt_path("libgodot")',
            ],
            { cwd: f.app, encoding: 'utf8' }
        ).trim();
        const entry = resolvePrebuiltConfig(f.app, 'ios').prebuiltFiles.find(
            (item) => item.name === 'libgodot'
        );
        assert.equal(
            actual,
            `${entry.destination_base_dir}/${entry.name}/${entry.version}`
        );
    }
});

test('static SwiftPM default matches the no-record release metadata', () => {
    const manifest = fs.readFileSync(path.join(root, 'Package.swift'), 'utf8');
    assert.match(manifest, /libGodotVersion = "4\.7\.2\.preeternal\.2"/);
    for (const entry of library.prebuiltFiles.filter(
        (item) => item.destination_base_dir === 'ios/libs'
    )) {
        assert.ok(manifest.includes(entry.filename));
        assert.ok(manifest.includes(entry.shasum));
    }
});

test('downloader persists CLI selection, fetches one set, preserves cached versions and verifies hashes', (t) => {
    const f = fixture(t);
    const installed = path.join(f.directory, 'library');
    fs.mkdirSync(path.join(installed, 'scripts'), { recursive: true });
    for (const filename of [
        'prebuilt-config.js',
        'graphics-profiles.js',
        'download-prebuilt.js',
    ]) {
        fs.copyFileSync(
            path.join(root, 'scripts', filename),
            path.join(installed, 'scripts', filename)
        );
    }
    const metadata = JSON.parse(JSON.stringify(library));
    const archives = { false: {}, true: {} };
    for (const entry of metadata.prebuiltFiles) {
        for (const microphone of [false, true]) {
            const source = path.join(
                f.directory,
                `${entry.name}-${microphone}`
            );
            fs.mkdirSync(source);
            fs.writeFileSync(path.join(source, 'variant'), String(microphone));
            fs.symlinkSync('variant', path.join(source, 'variant-link'));
            const archive = `${source}.zip`;
            execFileSync('zip', ['-q', '-y', '-r', archive, '.'], {
                cwd: source,
            });
            const hash = crypto
                .createHash('sha256')
                .update(fs.readFileSync(archive))
                .digest('hex');
            (microphone ? entry.with_recording : entry).shasum = hash;
            archives[microphone][entry.env] = archive;
        }
    }
    const saveMetadata = () =>
        fs.writeFileSync(
            path.join(installed, 'package.json'),
            JSON.stringify(metadata)
        );
    saveMetadata();
    const run = (microphone, ...args) =>
        spawnSync(
            process.execPath,
            [
                path.join(installed, 'scripts/download-prebuilt.js'),
                '--app-root',
                f.app,
                ...args,
            ],
            {
                cwd: f.app,
                encoding: 'utf8',
                env: {
                    ...process.env,
                    SHASUM_CHECK: 'true',
                    REPLACE_EXISTING: 'false',
                    ...archives[microphone],
                },
            }
        );
    const success = (result) =>
        assert.equal(result.status, 0, result.stdout + result.stderr);
    archives.androidOnly = {
        ...archives.false,
        LIBGODOT_ANDROID_PATH: archives.true.LIBGODOT_ANDROID_PATH,
        LIBGODOT_CPP_ANDROID_PATH: archives.true.LIBGODOT_CPP_ANDROID_PATH,
    };
    const androidOnly = run(
        'androidOnly',
        '--platform',
        'android',
        '--with-recording'
    );
    success(androidOnly);
    assert.match(androidOnly.stdout, /android=enabled, ios=excluded/);
    assert.deepEqual(
        JSON.parse(fs.readFileSync(f.manifestPath)).reactNativeGodot,
        {
            platforms: { android: { microphone: true } },
        }
    );
    success(run(false, '--without-recording'));
    assert.equal(resolvePrebuiltConfig(f.app, 'android').microphone, true);
    success(run(false, '--platform', 'android', '--without-recording'));
    assert.equal(resolvePrebuiltConfig(f.app, 'android').microphone, false);
    assert.ok(
        !fs.existsSync(
            path.join(installed, 'ios/libs/libgodot/4.7.2.preeternal.1')
        )
    );
    const iosOnly = run(true, '--with-recording');
    success(iosOnly);
    assert.match(iosOnly.stdout, /android=excluded, ios=enabled/);
    const app = JSON.parse(fs.readFileSync(f.manifestPath));
    delete app.reactNativeGodot.platforms;
    fs.writeFileSync(f.manifestPath, JSON.stringify(app));
    assert.equal(
        JSON.parse(fs.readFileSync(f.manifestPath)).reactNativeGodot.microphone,
        true
    );
    // Dependency postinstall runs inside the library; INIT_CWD identifies the app.
    const postinstall = spawnSync(
        process.execPath,
        [path.join(installed, 'scripts/download-prebuilt.js')],
        {
            cwd: installed,
            encoding: 'utf8',
            env: {
                ...process.env,
                INIT_CWD: f.app,
                REPLACE_EXISTING: 'false',
            },
        }
    );
    success(postinstall);
    assert.match(postinstall.stdout, /android=enabled, ios=enabled/);
    for (const entry of metadata.prebuiltFiles) {
        for (const microphone of [false, true]) {
            const version = microphone
                ? entry.with_recording.version
                : entry.version;
            assert.equal(
                fs.readFileSync(
                    path.join(
                        installed,
                        entry.destination_base_dir,
                        entry.name,
                        version,
                        'variant'
                    ),
                    'utf8'
                ),
                String(microphone)
            );
            assert.equal(
                fs.readlinkSync(
                    path.join(
                        installed,
                        entry.destination_base_dir,
                        entry.name,
                        version,
                        'variant-link'
                    )
                ),
                'variant'
            );
        }
    }
    success(run(false, '--without-recording'));
    const failure = spawnSync(
        process.execPath,
        [
            path.join(installed, 'scripts/download-prebuilt.js'),
            '--app-root',
            f.app,
        ],
        {
            cwd: f.app,
            encoding: 'utf8',
            env: {
                ...process.env,
                ...archives.true,
                REPLACE_EXISTING: 'true',
                SHASUM_CHECK: 'true',
            },
        }
    );
    assert.notEqual(failure.status, 0);
    assert.match(failure.stderr, /Checksum mismatch/);
    assert.equal(
        fs.readFileSync(
            path.join(
                installed,
                'ios/libs/libgodot/4.7.2.preeternal.2/variant'
            ),
            'utf8'
        ),
        'false'
    );
});

test('only the selected dual-driver archive enables Simulator ANGLE in Pods and SwiftPM', (t) => {
    const f = fixture(t);
    const installed = path.join(f.directory, 'library');
    fs.mkdirSync(path.join(installed, 'scripts'), { recursive: true });
    for (const file of [
        'Package.swift',
        'prebuilt-utils.rb',
        'scripts/prebuilt-config.js',
        'scripts/graphics-profiles.js',
        'scripts/spm-autolinking-plugin.js',
    ]) {
        fs.copyFileSync(path.join(root, file), path.join(installed, file));
    }
    const metadata = JSON.parse(JSON.stringify(library));
    const engine = metadata.prebuiltFiles.find((e) => e.name === 'libgodot');
    engine.filename = 'libgodot-sim-angle-no-record.xcframework.zip';
    fs.writeFileSync(
        path.join(installed, 'package.json'),
        JSON.stringify(metadata)
    );
    const plugin = require(
        path.join(installed, 'scripts/spm-autolinking-plugin')
    );
    for (const microphone of [false, true]) {
        setMicrophone(f.app, microphone, 'ios');
        const pods = execFileSync(
            'ruby',
            [
                '-r',
                path.join(installed, 'prebuilt-utils.rb'),
                '-e',
                'puts ios_prebuilt_selection.fetch("simulatorAngle")',
            ],
            { cwd: f.app, encoding: 'utf8' }
        );
        assert.equal(pods.trim(), String(!microphone));
        const result = plugin({ appRoot: f.app, outputDir: f.app });
        const manifest = fs.readFileSync(
            path.join(result.packageDependencies[0].path, 'Package.swift'),
            'utf8'
        );
        assert.equal(
            manifest.includes('.define("RN_GODOT_SIMULATOR_ANGLE")'),
            !microphone
        );
    }
});

function addArchive(index, sdk, name) {
    const variant = name.includes('with-recording')
        ? 'with-recording'
        : 'no-record';
    const dir = path.join(sdk, variant);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'content'), name);
    execFileSync('zip', ['-q', name, 'content'], { cwd: dir });
    index.archives[name] = {
        path: variant + '/' + name,
        sha256: crypto
            .createHash('sha256')
            .update(fs.readFileSync(path.join(dir, name)))
            .digest('hex'),
    };
}

function fixtureProfile(target, audio, graphics = 'standard') {
    const ios = target === 'ios';
    return {
        id: `${target}-${graphics}-speed_trace${ios ? '-sim-angle' : ''}-${audio ? 'with-recording' : 'no-record'}`,
        graphics,
        lto: ios ? 'full' : 'none',
        rendering_device: graphics !== 'gles',
        audio_input: audio,
        optimize: 'speed_trace',
        drivers:
            graphics === 'gles'
                ? ['opengl3']
                : ios
                  ? ['metal', 'opengl3']
                  : ['opengl3', 'vulkan'],
        ...(ios && { simulator_drivers: ['opengl3', 'opengl3_angle'] }),
    };
}

function releaseFixture(t) {
    const f = fixture(t);
    const checkout = path.join(f.directory, 'library');
    const example = path.join(checkout, 'example');
    fs.mkdirSync(path.join(checkout, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(example, 'android'), { recursive: true });
    fs.copyFileSync(f.manifestPath, path.join(example, 'package.json'));
    for (const file of [
        'package.json',
        'Package.swift',
        'scripts/download-prebuilt.js',
        'scripts/prebuilt-config.js',
        'scripts/graphics-profiles.js',
        'scripts/spm-autolinking-plugin.js',
    ]) {
        fs.copyFileSync(path.join(root, file), path.join(checkout, file));
    }
    const sdk = path.join(f.directory, 'set');
    const index = {
        schema: 'libgodot-mobile-release/v1',
        version: { version_major: 4, version_minor: 8 },
        revisions: { godot: 'test' },
        tag: '4.8.0.test',
        variants: {
            'no-record': {
                maven_version: '4.8.0.test',
                mobile_profiles: {
                    android: fixtureProfile('android', false),
                    ios: fixtureProfile('ios', false),
                },
            },
            'with-recording': {
                maven_version: '4.8.0.test-with-recording',
                mobile_profiles: {
                    android: fixtureProfile('android', true),
                    ios: fixtureProfile('ios', true),
                },
            },
        },
        archives: {},
    };
    for (const name of [
        'libgodot-sim-angle-no-record.xcframework.zip',
        'libgodot-sim-angle-with-recording.xcframework.zip',
        'libgodot-android-no-record.zip',
        'libgodot-android-with-recording.zip',
        'libgodot-android-gles-speed_trace-no-record.zip',
        'libgodot-gles-speed_trace-sim-angle-no-record.xcframework.zip',
        'libgodot-cpp.xcframework.zip',
        'godot-cpp-android.zip',
    ]) {
        addArchive(index, sdk, name);
    }
    const glesProfile = {
        maven_version: index.tag + '-gles-speed_trace',
        mobile_profiles: {
            android: fixtureProfile('android', false, 'gles'),
            ios: fixtureProfile('ios', false, 'gles'),
        },
    };
    return { f, index, checkout, example, sdk, glesProfile };
}

test('a portal app selects its own SDK only for the linked checkout', (t) => {
    const { f, index, checkout, sdk } = releaseFixture(t);
    const { resolvePrebuiltConfig: select } = require(
        path.join(checkout, 'scripts/prebuilt-config')
    );
    const configure = (dependency) =>
        fs.writeFileSync(
            f.manifestPath,
            JSON.stringify({
                name: 'consumer',
                dependencies: { [library.name]: dependency },
                libgodotPrebuiltDir: path.relative(f.app, sdk),
            })
        );
    configure('portal:' + path.relative(f.app, checkout));
    assert.throws(() => select(f.app), /release\.json/);
    fs.writeFileSync(path.join(sdk, 'release.json'), JSON.stringify(index));
    const selected = select(f.app);
    assert.equal(selected.localSet, fs.realpathSync(sdk));
    for (const platform of ['ios', 'android']) {
        assert.deepEqual(
            select(path.join(f.app, platform), platform).prebuiltFiles,
            selected.prebuiltFiles.filter((entry) =>
                entry.destination_base_dir.startsWith(platform + '/')
            )
        );
    }
    configure('portal:../other');
    assert.equal(select(f.app).localSet, undefined);
    configure('^0.2.3');
    assert.equal(select(f.app).localSet, undefined);
});

test('selects a verified local 4.8 set for the example', (t) => {
    const { f, index, checkout, example, sdk, glesProfile } = releaseFixture(t);
    const save = () =>
        fs.writeFileSync(path.join(sdk, 'release.json'), JSON.stringify(index));
    const run = (...args) =>
        spawnSync(process.execPath, ['scripts/download-prebuilt.js', ...args], {
            cwd: checkout,
            encoding: 'utf8',
            env: { ...process.env, SHASUM_CHECK: 'false' },
        });
    const {
        resolvePrebuiltConfig: select,
        setMicrophone: setExampleMicrophone,
    } = require(path.join(checkout, 'scripts/prebuilt-config'));
    const appFile = path.join(example, 'package.json');
    const manifest = {
        name: 'example',
        libgodotPrebuiltDir: path.relative(example, sdk),
    };
    fs.writeFileSync(appFile, JSON.stringify(manifest));
    assert.throws(() => select(example), /release\.json/);
    const android = index.archives['libgodot-android-no-record.zip'];
    const hash = android.sha256;
    android.sha256 = '0'.repeat(64);
    save();
    const failed = run();
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /Checksum mismatch/);
    assert.equal(fs.readFileSync(appFile, 'utf8'), JSON.stringify(manifest));
    android.sha256 = hash;
    save();
    const installed = run();
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(select(example).localSet, fs.realpathSync(sdk));
    fs.writeFileSync(f.manifestPath, JSON.stringify(manifest));
    assert.equal(select(f.app).localSet, undefined);
    assert.deepEqual(
        select(checkout).prebuiltFiles,
        select(example).prebuiltFiles
    );
    const link = path.join(f.directory, 'linked-example');
    fs.symlinkSync(example, link, 'dir');
    assert.equal(select(link).simulatorAngle, true);
    assert.equal(select().simulatorAngle, true);
    const entries = select(
        path.join(example, 'android'),
        'android'
    ).prebuiltFiles;
    assert.equal(
        entries.find((e) => e.name === 'libgodot-android').maven_version,
        '4.8.0.test'
    );
    for (const e of select().prebuiltFiles) {
        const target = path.join(
            checkout,
            e.destination_base_dir,
            e.name,
            e.version
        );
        assert.equal(
            fs.readFileSync(path.join(target, 'content'), 'utf8'),
            e.filename
        );
    }
    const config = {
        platforms: { android: { graphics: 'gles' }, ios: { graphics: 'gles' } },
    };
    const configure = () =>
        fs.writeFileSync(
            appFile,
            JSON.stringify({ ...manifest, reactNativeGodot: config })
        );
    configure();
    assert.throws(
        () => select(example),
        /android.graphics.*Available: standard/
    );
    index.variants.gles = glesProfile;
    save();
    const gles = run();
    assert.equal(gles.status, 0, gles.stderr);
    const selected = select(example);
    assert.deepEqual(selected.graphics, { android: 'gles', ios: 'gles' });
    assert.deepEqual(selected.iosDefines, [
        'RN_GODOT_SIMULATOR_ANGLE',
        'RN_GODOT_GLES_ONLY',
    ]);
    const before = fs.readFileSync(appFile, 'utf8');
    const rejected = run(
        '--app-root',
        example,
        '--platform',
        'ios',
        '--with-recording'
    );
    assert.notEqual(rejected.status, 0);
    assert.match(
        rejected.stderr,
        /ios.graphics.*microphone=true.*Available: standard/
    );
    assert.equal(fs.readFileSync(appFile, 'utf8'), before);
    for (const entry of selected.prebuiltFiles) {
        const original = entries.find((e) => e.name === entry.name);
        if (original && entry.name === 'libgodot-android') {
            assert.notEqual(entry.version, original.version);
            assert.equal(entry.maven_version, '4.8.0.test-gles-speed_trace');
        }
        const dir = path.join(
            checkout,
            entry.destination_base_dir,
            entry.name,
            entry.version
        );
        assert.equal(
            fs.readFileSync(path.join(dir, 'content'), 'utf8'),
            entry.filename
        );
    }
    config.platforms.ios.graphics = 'standard';
    configure();
    setExampleMicrophone(example, true, 'ios');
    assert.equal(select(example).graphics.android, 'gles');
    assert.equal(select(example).microphones.ios, true);
    config.platforms.android.graphics = 'standard';
    configure();
    const restore = run();
    assert.equal(restore.status, 0, restore.stderr);
    assert.match(restore.stdout, /Skipping this entry/);
    assert.deepEqual(select(example, 'android').prebuiltFiles, entries);
    setExampleMicrophone(example, true, 'ios');
    const next = run();
    assert.equal(next.status, 0, next.stderr);
    const ios = select(example, 'ios').prebuiltFiles;
    assert.match(
        ios.find((e) => e.name === 'libgodot').localPath,
        /with-recording/
    );
    assert.match(
        ios.find((e) => e.name === 'libgodot-cpp').localPath,
        /no-record/
    );
    const plugin = require(
        path.join(checkout, 'scripts/spm-autolinking-plugin')
    );
    const result = plugin({ appRoot: example, outputDir: f.directory });
    const swift = fs.readFileSync(
        path.join(result.packageDependencies[0].path, 'Package.swift'),
        'utf8'
    );
    assert.match(swift, /RN_GODOT_SIMULATOR_ANGLE/);
    for (const e of ios) {
        assert.ok(
            swift.includes(
                'root/ios/libs/' +
                    e.name +
                    '/' +
                    e.version +
                    '/' +
                    e.name +
                    '.xcframework'
            )
        );
    }
    index.version.version_minor = 7;
    save();
    assert.throws(() => select(example), /Expected a local LibGodot 4.8/);
});

test('the package schema follows the release and leaves npm keys alone', () => {
    const { packageSchema } = require('../prebuilt-schema');
    const schema = packageSchema(library.prebuiltRelease);
    assert.deepEqual(schema, require('../package.schema.json'));
    assert.equal(schema.additionalProperties, undefined);
    for (const target of ['android', 'ios']) {
        const { graphics } =
            schema.properties.reactNativeGodot.properties.platforms.properties[
                target
            ].properties;
        assert.equal(graphics.default, 'standard');
        assert.deepEqual(graphics.enum, ['standard']);
    }
});

test('the pinned 4.7.2 resolver rejects unavailable profiles and invalid values', (t) => {
    const f = fixture(t);
    for (const [target, values] of [
        ['android', ['angle', 'gles', 'vulkan', 'metal', 1, null, {}]],
        ['ios', ['angle', 'gles', 'metal', 'vulkan', false, '__proto__']],
    ]) {
        for (const graphics of values) {
            fs.writeFileSync(
                f.manifestPath,
                JSON.stringify({
                    reactNativeGodot: { platforms: { [target]: { graphics } } },
                })
            );
            assert.throws(
                () => resolvePrebuiltConfig(f.app),
                new RegExp(target + '\\.graphics.*Available: standard')
            );
        }
    }
});

test('4.8 release manifests select matching editor options, downloads and SwiftPM URLs', (t) => {
    const { index, f, checkout, sdk, glesProfile } = releaseFixture(t);
    const { packageSchema } = require('../prebuilt-schema');
    const { profilesFor } = require('../graphics-profiles');
    index.variants.gles = glesProfile;
    for (const target of ['android', 'ios']) {
        for (const recording of [false, true]) {
            for (const profile of Object.values(
                profilesFor(index, target, recording)
            )) {
                const row = Object.values(index.variants).find(
                    (v) => v.mobile_profiles[target].id === profile.id
                );
                Object.assign(row.mobile_profiles[target], {
                    archive: profile.filename,
                    bindings: profile.bindings,
                    ...(target === 'android'
                        ? { abis: ['arm64-v8a', 'armeabi-v7a'] }
                        : {
                              slices: ['ios-arm64', 'ios-arm64-simulator'],
                              xcframework: 'libgodot.xcframework',
                          }),
                });
            }
        }
    }
    const rules = packageSchema(index).properties.reactNativeGodot.allOf;
    for (const [i, target] of ['android', 'ios'].entries()) {
        for (const recording of [false, true]) {
            const branch = rules[i][recording ? 'then' : 'else'];
            const choices =
                branch.properties.platforms.properties[target].properties
                    .graphics;
            assert.equal(choices.default, 'standard');
            assert.deepEqual(
                choices.enum,
                recording ? ['standard'] : ['standard', 'gles']
            );
            assert.deepEqual(
                choices.enum,
                Object.keys(profilesFor(index, target, recording))
            );
        }
    }
    fs.writeFileSync(
        path.join(checkout, 'package.json'),
        JSON.stringify({ ...library, prebuiltRelease: index })
    );
    fs.writeFileSync(
        f.manifestPath,
        JSON.stringify({
            reactNativeGodot: {
                microphone: true,
                platforms: { ios: { microphone: false, graphics: 'gles' } },
            },
        })
    );
    const { resolvePrebuiltConfig: select } = require(
        path.join(checkout, 'scripts/prebuilt-config')
    );
    const selection = select(f.app);
    assert.deepEqual(selection.graphics, { android: 'standard', ios: 'gles' });
    assert.deepEqual(selection.microphones, { android: true, ios: false });
    const env = {
        ...process.env,
        REPLACE_EXISTING: 'false',
        SHASUM_CHECK: 'false',
    };
    for (const entry of selection.prebuiltFiles) {
        assert.equal(entry.releaseTag, index.tag);
        assert.ok(entry.version.includes(entry.shasum.slice(0, 16)));
        env[entry.env] = path.join(sdk, index.archives[entry.filename].path);
    }
    const run = () =>
        spawnSync(
            process.execPath,
            ['scripts/download-prebuilt.js', '--app-root', f.app],
            { cwd: checkout, env, encoding: 'utf8' }
        );
    const installed = run();
    assert.equal(installed.status, 0, installed.stderr);
    assert.match(
        installed.stdout,
        /4\.8\.0\.test\/libgodot-android-with-recording.zip/
    );
    env.LIBGODOT_ANDROID_PATH = path.join(
        sdk,
        index.archives['libgodot-android-no-record.zip'].path
    );
    const invalid = run();
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /Checksum mismatch for libgodot-android/);
    const plugin = require(
        path.join(checkout, 'scripts/spm-autolinking-plugin')
    );
    const generated = plugin({ appRoot: f.app, outputDir: f.app });
    const swift = fs.readFileSync(
        path.join(generated.packageDependencies[0].path, 'Package.swift'),
        'utf8'
    );
    assert.match(swift, /RN_GODOT_GLES_ONLY/);
    for (const entry of select(f.app, 'ios').prebuiltFiles) {
        assert.ok(
            swift.includes(entry.base_url + index.tag + '/' + entry.filename)
        );
        assert.ok(swift.includes(entry.shasum));
    }
    glesProfile.mobile_profiles.ios.slices.pop();
    assert.throws(
        () => profilesFor(index, 'ios', false),
        /Incompatible LibGodot SDK layout/
    );
    glesProfile.mobile_profiles.android.archive =
        'libgodot-android-no-record.zip';
    assert.throws(
        () => profilesFor(index, 'android', false),
        /Archive does not match/
    );
});

test('rejects unknown graphics settings before downloading', (t) => {
    const f = fixture(t);
    for (const reactNativeGodot of [
        { graphics: 'gles' },
        { platforms: { ios: { simulatorGraphics: 'angle' } } },
        { platforms: { android: { optimization: 'size' } } },
    ]) {
        fs.writeFileSync(f.manifestPath, JSON.stringify({ reactNativeGodot }));
        assert.throws(() => resolvePrebuiltConfig(f.app), /Unknown setting/);
    }
});

function rcProfile(
    target,
    audio,
    graphics = 'standard',
    optimize = 'speed_trace'
) {
    const ios = target === 'ios';
    const suffix =
        (graphics === 'standard' && optimize === 'speed_trace'
            ? ''
            : '-' + graphics + '-' + optimize) +
        (ios ? '-sim-angle' : '') +
        (audio ? '-with-recording' : '-no-record');
    return {
        ...fixtureProfile(target, audio, graphics),
        ...(ios
            ? {
                  archive: `libgodot${suffix}.xcframework.zip`,
                  bindings: 'libgodot-cpp.xcframework.zip',
                  slices: ['ios-arm64', 'ios-arm64-simulator'],
                  xcframework: 'libgodot.xcframework',
              }
            : {
                  archive: `libgodot-android${suffix}.zip`,
                  bindings: 'godot-cpp-android.zip',
                  abis: ['arm64-v8a', 'armeabi-v7a'],
              }),
        id: `${target}-${graphics}-${optimize}${ios ? '-sim-angle' : ''}-${audio ? 'with-recording' : 'no-record'}`,
        optimize,
    };
}

function fullReleaseFixture(t) {
    const result = releaseFixture(t);
    const { checkout, sdk, index } = result;
    fs.copyFileSync(
        path.join(root, 'prebuilt-utils.rb'),
        path.join(checkout, 'prebuilt-utils.rb')
    );
    // Pin the release metadata explicitly even when testing an older local SDK.
    for (const recording of [false, true]) {
        const audio = recording ? 'with-recording' : 'no-record';
        for (const target of ['android', 'ios']) {
            index.variants[audio].mobile_profiles[target] = rcProfile(
                target,
                recording
            );
        }
        const extra = [
            rcProfile('android', recording, 'gles'),
            rcProfile('android', recording, 'gles', 'size'),
            rcProfile('ios', recording, 'standard', 'size'),
        ];
        // The two audio modes need not list their profiles in the same order.
        for (const profile of recording ? extra.reverse() : extra) {
            const android = profile.abis !== undefined;
            index.variants[profile.id] = {
                ...(android && {
                    maven_version:
                        index.tag +
                        '-gles-' +
                        profile.optimize +
                        (recording ? '-with-recording' : ''),
                }),
                mobile_profiles: { [android ? 'android' : 'ios']: profile },
            };
            if (!index.archives[profile.archive])
                addArchive(index, sdk, profile.archive);
        }
    }
    return result;
}

test('all 24 profile and audio combinations preserve native flags, hashes and cache paths', (t) => {
    const { f, checkout, sdk, index } = fullReleaseFixture(t);
    const { packageSchema } = require('../prebuilt-schema');
    const schema = packageSchema(index).properties.reactNativeGodot;
    assert.equal(schema.allOf, undefined);
    const platforms = schema.properties.platforms.properties;
    const android = platforms.android.properties.graphics;
    const ios = platforms.ios.properties.graphics;
    assert.deepEqual(android.enum, ['standard', 'gles', 'gles-size']);
    assert.deepEqual(ios.enum, ['standard', 'standard-size']);
    assert.match(android.enumDescriptions[2], /OpenGL ES only.*-Os/);
    assert.match(ios.enumDescriptions[1], /Metal.*-Os/);
    fs.writeFileSync(
        path.join(checkout, 'package.json'),
        JSON.stringify({ ...library, prebuiltRelease: index })
    );
    const { resolvePrebuiltConfig: select } = require(
        path.join(checkout, 'scripts/prebuilt-config')
    );
    const plugin = require(
        path.join(checkout, 'scripts/spm-autolinking-plugin')
    );
    const versions = new Map();
    const coordinates = new Set();
    const swiftVersions = new Set();
    const expectedEnv = {
        ...process.env,
        REPLACE_EXISTING: 'false',
        SHASUM_CHECK: 'false',
    };
    const use = (a, i, ma, mi) => {
        const config = {
            microphone: ma,
            platforms: {
                android: { graphics: a },
                ios: { graphics: i, microphone: mi },
            },
        };
        fs.writeFileSync(
            f.manifestPath,
            JSON.stringify({ name: 'consumer', reactNativeGodot: config })
        );
        const selection = select(f.app);
        assert.deepEqual(selection.graphics, { android: a, ios: i });
        assert.deepEqual(selection.microphones, { android: ma, ios: mi });
        assert.deepEqual(selection.iosDefines, ['RN_GODOT_SIMULATOR_ANGLE']);
        assert.equal(selection.prebuiltFiles.length, 4);
        const env = { ...expectedEnv };
        for (const entry of selection.prebuiltFiles) {
            const [target] = entry.destination_base_dir.split('/');
            const key = target === 'android' ? a : i;
            const mic = target === 'android' ? ma : mi;
            const cpp = entry.name.includes('cpp');
            const profile = rcProfile(
                target,
                mic,
                key.split('-')[0],
                key.endsWith('-size') ? 'size' : 'speed_trace'
            );
            const name = cpp ? profile.bindings : profile.archive;
            assert.equal(entry.filename, name);
            assert.equal(entry.shasum, index.archives[name].sha256);
            assert.equal(entry.releaseTag, index.tag);
            if (!cpp) {
                assert.equal(entry.graphics, profile.graphics);
                assert.ok(entry.version.includes(profile.id));
            }
            if (entry.name === 'libgodot-android') {
                const suffix = {
                    'standard': '',
                    'gles': '-gles-speed_trace',
                    'gles-size': '-gles-size',
                }[a];
                assert.equal(
                    entry.maven_version,
                    index.tag + suffix + (ma ? '-with-recording' : '')
                );
                coordinates.add(entry.maven_version);
            }
            const dir = path.join(
                checkout,
                entry.destination_base_dir,
                entry.name,
                entry.version
            );
            if (versions.has(name)) assert.equal(versions.get(name), dir);
            versions.set(name, dir);
            env[entry.env] = path.join(sdk, index.archives[name].path);
        }
        const log = execFileSync(
            process.execPath,
            ['scripts/download-prebuilt.js', '--app-root', f.app],
            { cwd: checkout, env, encoding: 'utf8' }
        );
        assert.ok(log.includes(`LibGodot graphics: android=${a}, ios=${i}`));
        for (const entry of selection.prebuiltFiles) {
            assert.equal(
                fs.readFileSync(
                    path.join(versions.get(entry.filename), 'content'),
                    'utf8'
                ),
                entry.filename
            );
        }
        const apple = selection.prebuiltFiles.find(
            (e) => e.name === 'libgodot'
        );
        if (!swiftVersions.has(apple.version)) {
            const output = plugin({ appRoot: f.app, outputDir: f.directory });
            const swift = fs.readFileSync(
                path.join(output.packageDependencies[0].path, 'Package.swift'),
                'utf8'
            );
            assert.ok(
                swift.includes(
                    apple.base_url + index.tag + '/' + apple.filename
                )
            );
            assert.ok(swift.includes(apple.shasum));
            assert.match(swift, /RN_GODOT_SIMULATOR_ANGLE/);
            assert.doesNotMatch(swift, /RN_GODOT_\w+_ONLY/);
            const pod = execFileSync(
                'ruby',
                [
                    '-r',
                    path.join(checkout, 'prebuilt-utils.rb'),
                    '-e',
                    'puts prebuilt_path("libgodot")',
                ],
                { cwd: f.app, encoding: 'utf8' }
            ).trim();
            assert.equal(pod, 'ios/libs/libgodot/' + apple.version);
            swiftVersions.add(apple.version);
        }
        return log;
    };
    for (const a of android.enum)
        for (const i of ios.enum)
            for (const ma of [false, true])
                for (const mi of [false, true]) use(a, i, ma, mi);
    assert.equal(coordinates.size, 6);
    assert.equal(swiftVersions.size, 4);
    assert.equal(new Set(versions.values()).size, 12);
    const restored = use('standard', 'standard', false, false);
    assert.equal(restored.match(/Skipping this entry/g)?.length, 4);
});

test('staged release verification rejects incomplete profiles and mismatched ZIPs before pinning', (t) => {
    const { index, sdk } = fullReleaseFixture(t);
    const filename = path.join(sdk, 'mobile-release.json');
    for (const [name, archive] of Object.entries(index.archives)) {
        fs.copyFileSync(path.join(sdk, archive.path), path.join(sdk, name));
    }
    const verify = () => {
        fs.writeFileSync(filename, JSON.stringify(index));
        return spawnSync(
            process.execPath,
            [path.join(root, 'scripts/ci/verify-mobile-release.cjs'), filename],
            { encoding: 'utf8' }
        );
    };
    const ok = verify();
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /12 RN archives/);
    const id = 'android-gles-size-with-recording';
    const variant = index.variants[id];
    delete index.variants[id];
    const missing = verify();
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /android.*microphone=true.*gles-size/);
    index.variants[id] = variant;
    const name = variant.mobile_profiles.android.archive;
    fs.appendFileSync(path.join(sdk, name), 'changed');
    const invalid = verify();
    assert.notEqual(invalid.status, 0);
    assert.ok(invalid.stderr.includes('Checksum mismatch for ' + name));
});
