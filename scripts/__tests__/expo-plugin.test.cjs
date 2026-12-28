const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');

function loadPlugin() {
    const configPlugins = {
        withGradleProperties: (config, action) => ({
            ...config,
            properties: action,
        }),
        withAppBuildGradle: (config, action) => ({ ...config, gradle: action }),
    };
    const localRequire = (id) =>
        id === 'expo/config-plugins'
            ? configPlugins
            : id.startsWith('./')
              ? require(path.join(root, id))
              : require(id);
    localRequire.resolve = (id) => id;
    const context = {
        require: localRequire,
        module: { exports: {} },
        __dirname: root,
        process,
    };
    vm.runInNewContext(
        fs.readFileSync(path.join(root, 'app.plugin.js'), 'utf8'),
        context
    );
    return context.module.exports;
}

for (const language of ['groovy', 'kt']) {
    test(`${language}: adds Godot asset configuration on a clean prebuild`, () => {
        const config = loadPlugin()({});
        const original = 'android {\n    namespace = "test.app"\n}\n';
        const run = (contents) =>
            config.gradle({ modResults: { language, contents } }).modResults
                .contents;
        const output = run(original);
        assert.ok(output.startsWith(original.trimEnd()));
        assert.match(output, /ignoreAssetsPattern = \(ignoreAssetsPattern \?:/);
        assert.match(output, /it != "\.\*" && it != "<dir>\.\*"/);
        assert.ok(
            output.includes(language === 'groovy' ? '.findAll' : '.filter')
        );
        assert.equal(run(output), output);
        // Recreating the native project must regenerate the same configuration.
        assert.equal(run(original), output);
    });
}

test('keeps custom asset exclusions and places the fix after app configuration', () => {
    const original = `android {
    androidResources { ignoreAssetsPattern = "custom:.*:<dir>.*:!CVS" }
}
`;
    const config = loadPlugin()({});
    const output = config.gradle({
        modResults: { language: 'groovy', contents: original },
    }).modResults.contents;
    assert.ok(output.startsWith(original.trimEnd()));
    assert.ok(
        output.indexOf('begin react-native-godot-assets') > original.length
    );
});

test('rejects an unsupported Gradle language', () => {
    const config = loadPlugin()({});
    assert.throws(
        () =>
            config.gradle({
                modResults: { language: 'unknown', contents: '' },
            }),
        /Unsupported app Gradle language/
    );
});

test('Expo replaces the Maven path when Android overrides change', (t) => {
    const app = fs.mkdtempSync(path.join(os.tmpdir(), 'godot-expo-'));
    t.after(() => fs.rmSync(app, { recursive: true, force: true }));
    const config = loadPlugin()({});
    const modResults = [];
    const modRequest = { platformProjectRoot: path.join(app, 'android') };
    for (const [android, version] of [
        [true, '1'],
        [false, '2'],
        [undefined, '1'],
    ]) {
        const reactNativeGodot = {
            microphone: true,
            platforms: {
                android: { microphone: android },
                ios: { microphone: false },
            },
        };
        fs.writeFileSync(
            path.join(app, 'package.json'),
            JSON.stringify({ reactNativeGodot })
        );
        config.properties({ modResults, modRequest });
        const repos = JSON.parse(
            modResults.find((p) => p.key === 'android.extraMavenRepos').value
        );
        assert.equal(repos.length, 1);
        assert.ok(
            repos[0].url.endsWith(
                '/libgodot-android/4.7.2.preeternal.' + version
            )
        );
    }
});
