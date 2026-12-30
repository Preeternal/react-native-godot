const fs = require('node:fs');
const path = require('node:path');

const packageRoot = path.resolve(__dirname, '..');
const library = require('../package.json');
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

function microphoneValue(config, key, fallback) {
    if (!isObject(config)) throw new Error(`${key} must be an object.`);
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

function readPackageConfig(appRoot) {
    const app = findAppPackage(
        appRoot ||
            process.env.INIT_CWD ||
            process.env.npm_config_local_prefix ||
            process.cwd()
    );
    const config = app?.manifest[configKey] ?? {};
    const microphone = microphoneValue(config, configKey, false);
    const { platforms = {} } = config;
    if (!isObject(platforms))
        throw new Error(`${configKey}.platforms must be an object.`);

    const microphones = { android: microphone, ios: microphone };
    for (const [name, settings] of Object.entries(platforms)) {
        validatePlatform(name);
        microphones[name] = microphoneValue(
            settings,
            `${configKey}.platforms.${name}`,
            microphone
        );
    }
    return { app, microphone, microphones };
}

function resolvePrebuiltConfig(appRoot, platform) {
    if (platform != null) validatePlatform(platform);
    const { app, microphone, microphones } = readPackageConfig(appRoot);
    const prebuiltFiles = [];
    for (const { with_recording, ...entry } of library.prebuiltFiles) {
        const target = validatePlatform(
            entry.destination_base_dir.split('/')[0]
        );
        if (platform && target !== platform) continue;
        prebuiltFiles.push(
            microphones[target] ? { ...entry, ...with_recording } : entry
        );
    }
    return {
        // LibGodot reserves -sim-angle- for the combined EAGL + ANGLE slice.
        simulatorAngle: prebuiltFiles.some(
            (entry) =>
                entry.name === 'libgodot' &&
                entry.filename.includes('-sim-angle-')
        ),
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
        if (arg === '--app-root' && args[index + 1])
            options.appRoot = args[++index];
        else if (arg === '--platform' && args[index + 1])
            options.platform = args[++index];
        else if (arg === '--with-recording') options.microphone = true;
        else if (arg === '--without-recording') options.microphone = false;
        else throw new Error(`Unknown argument: ${arg}`);
    }
    return options;
}

module.exports = { resolvePrebuiltConfig, setMicrophone, parseArguments };

if (require.main === module) {
    try {
        const options = parseArguments(process.argv.slice(2));
        process.stdout.write(
            `${JSON.stringify(resolvePrebuiltConfig(options.appRoot, options.platform))}\n`
        );
    } catch (error) {
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 1;
    }
}
