const fs = require('node:fs');
const path = require('node:path');

const packageRoot = path.resolve(__dirname, '..');
const library = require('../package.json');
const { selectProfile, releasePrebuilt } = require('./graphics-profiles');
const release = library.prebuiltRelease;
const localSetFile = path.join(packageRoot, '.libgodot-set');
const exampleRoot = path.join(packageRoot, 'example');
const configKey = 'reactNativeGodot';
const validPlatforms = new Set(['android', 'ios']);

function isObject(value) {
    return value != null && typeof value === 'object' && !Array.isArray(value);
}

function findAppPackage(start) {
    let directory = path.resolve(start);
    while (true) {
        const filename = path.join(directory, 'package.json');
        if (fs.existsSync(filename)) {
            const manifest = JSON.parse(fs.readFileSync(filename, 'utf8'));
            if (manifest.name !== library.name) return { filename, manifest };
        }
        const parent = path.dirname(directory);
        if (parent === directory) return null;
        directory = parent;
    }
}

function readSettings(config, key, fallback) {
    if (!isObject(config)) throw new Error(`${key} must be an object.`);
    const allowed = key === configKey ? 'platforms' : 'graphics';
    for (const field of Object.keys(config)) {
        if (field !== 'microphone' && field !== allowed)
            throw new Error(
                `Unknown setting ${key}.${field}. Available: microphone, ${allowed}.`
            );
    }
    if (config.microphone === undefined) return fallback;
    if (typeof config.microphone !== 'boolean') {
        throw new Error(`${key}.microphone must be a boolean.`);
    }
    return config.microphone;
}

function validatePlatform(platform) {
    if (!validPlatforms.has(platform)) {
        throw new Error(
            `Unknown platform '${platform}'; expected 'android' or 'ios'.`
        );
    }
    return platform;
}

function readPackageConfig(appRoot, pendingApp) {
    const app =
        pendingApp ??
        findAppPackage(
            appRoot ||
                process.env.INIT_CWD ||
                process.env.npm_config_local_prefix ||
                process.cwd()
        );
    const config =
        app?.manifest[configKey] === undefined ? {} : app.manifest[configKey];
    const microphone = readSettings(config, configKey, false);
    const { platforms = {} } = config;
    if (!isObject(platforms))
        throw new Error(`${configKey}.platforms must be an object.`);

    const microphones = { android: microphone, ios: microphone };
    for (const [name, settings] of Object.entries(platforms)) {
        validatePlatform(name);
        microphones[name] = readSettings(
            settings,
            `${configKey}.platforms.${name}`,
            microphone
        );
    }
    return { app, microphone, microphones, platforms };
}

function resolvePrebuiltConfig(appRoot, platform, localSet, pendingApp) {
    if (platform != null) validatePlatform(platform);
    const hasLocalSet = fs.existsSync(localSetFile);
    // Yarn runs at the checkout root. Pods and Gradle pass the native app
    // directory, possibly through a symlink such as /var -> /private/var.
    if (
        localSet ||
        (hasLocalSet &&
            (!appRoot ||
                (fs.existsSync(appRoot) &&
                    fs.realpathSync(appRoot) === packageRoot)))
    ) {
        appRoot = exampleRoot;
    }
    const { app, microphone, microphones, platforms } = readPackageConfig(
        appRoot,
        pendingApp
    );
    if (
        !localSet &&
        hasLocalSet &&
        app &&
        path.dirname(fs.realpathSync(app.filename)) === exampleRoot
    ) {
        localSet = path.resolve(
            packageRoot,
            fs.readFileSync(localSetFile, 'utf8').trim()
        );
    }
    const index = localSet
        ? JSON.parse(
              fs.readFileSync(path.join(localSet, 'release.json'), 'utf8')
          )
        : release;
    const profiles = {};
    for (const target of validPlatforms) {
        if (!platform || platform === target) {
            profiles[target] = selectProfile(
                index,
                target,
                microphones[target],
                platforms[target]?.graphics
            );
        }
    }
    const prebuiltFiles = [];
    for (const { with_recording, ...entry } of library.prebuiltFiles) {
        const target = validatePlatform(
            entry.destination_base_dir.split('/')[0]
        );
        if (platform && target !== platform) continue;
        prebuiltFiles.push(
            index
                ? releasePrebuilt(entry, localSet, index, profiles[target])
                : microphones[target]
                  ? { ...entry, ...with_recording }
                  : entry
        );
    }
    const simulatorAngle = index
        ? Boolean(profiles.ios?.angle)
        : prebuiltFiles.some(
              (entry) =>
                  entry.name === 'libgodot' &&
                  entry.filename.includes('-sim-angle-')
          );
    return {
        ...(index && { localSet, revisions: index.revisions }),
        graphics: Object.fromEntries(
            Object.entries(profiles).map(([name, profile]) => [
                name,
                profile.graphics,
            ])
        ),
        simulatorAngle,
        iosDefines: [
            ...(simulatorAngle ? ['RN_GODOT_SIMULATOR_ANGLE'] : []),
            ...(profiles.ios && profiles.ios.graphics !== 'standard'
                ? [`RN_GODOT_${profiles.ios.graphics.toUpperCase()}_ONLY`]
                : []),
        ],
        microphone: platform ? microphones[platform] : microphone,
        microphones: platform
            ? { [platform]: microphones[platform] }
            : microphones,
        appPackagePath: app?.filename ?? null,
        prebuiltFiles,
    };
}

// Explicit CLI changes are saved in the app, so later installs and native
// dependency resolution select the same payload without editing node_modules.
function setMicrophone(appRoot, microphone, platform) {
    if (typeof microphone !== 'boolean')
        throw new Error('microphone must be a boolean.');
    if (platform != null) validatePlatform(platform);

    const { app } = readPackageConfig(appRoot);
    const appPackagePath = app?.filename;
    if (!appPackagePath || path.dirname(appPackagePath) === packageRoot) {
        throw new Error(
            'Run the microphone selector from the consuming app, or pass --app-root <app>.'
        );
    }
    const contents = fs.readFileSync(appPackagePath, 'utf8');
    const { manifest } = app;
    const config = (manifest[configKey] ??= {});
    if (platform) {
        config.platforms ??= {};
        config.platforms[platform] ??= {};
        config.platforms[platform].microphone = microphone;
    } else {
        config.microphone = microphone;
    }

    // Reject an unavailable graphics/audio pair before rewriting the consumer's file.
    resolvePrebuiltConfig(appRoot, undefined, undefined, app);
    const indent = /\n([ \t]+)"/.exec(contents)?.[1] ?? '  ';
    fs.writeFileSync(
        appPackagePath,
        `${JSON.stringify(manifest, null, indent)}\n`
    );
}

function parseArguments(args) {
    const options = {};
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (arg === '--local-set' && args[index + 1])
            options.localSet = path.resolve(args[++index]);
        else if (arg === '--app-root' && args[index + 1])
            options.appRoot = args[++index];
        else if (arg === '--platform' && args[index + 1])
            options.platform = args[++index];
        else if (arg === '--with-recording') options.microphone = true;
        else if (arg === '--without-recording') options.microphone = false;
        else throw new Error(`Unknown argument: ${arg}`);
    }
    return options;
}

module.exports = {
    localSetFile,
    resolvePrebuiltConfig,
    setMicrophone,
    parseArguments,
};

if (require.main === module) {
    try {
        const options = parseArguments(process.argv.slice(2));
        process.stdout.write(
            `${JSON.stringify(resolvePrebuiltConfig(options.appRoot, options.platform, options.localSet))}\n`
        );
    } catch (error) {
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 1;
    }
}
