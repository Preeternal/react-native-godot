const path = require('node:path');

// A device profile and a Simulator provider are independent choices.
const drivers = {
    android: {
        standard: ['opengl3', 'vulkan'],
        gles: ['opengl3'],
        vulkan: ['vulkan'],
    },
    ios: {
        standard: ['metal', 'opengl3'],
        gles: ['opengl3'],
        metal: ['metal'],
    },
};

function sameValues(actual, expected) {
    return (
        Array.isArray(actual) &&
        actual.length === expected.length &&
        expected.every((value) => actual.includes(value))
    );
}

function archiveInfo(index, filename, audio) {
    const archive = index.archives?.[filename];
    if (
        archive?.path !== `${audio}/${filename}` ||
        !/^[a-f0-9]{64}$/.test(archive.sha256)
    ) {
        throw new Error(`Missing or invalid LibGodot archive: ${filename}`);
    }
    return archive;
}

function profilesFor(index, target, microphone) {
    // The pinned 4.7.2 archives predate release.json.
    if (index === undefined)
        return { standard: { key: 'standard', graphics: 'standard' } };
    if (
        index?.schema !== 'libgodot-mobile-release/v1' ||
        index.version?.version_major !== 4 ||
        index.version?.version_minor !== 8 ||
        !index.revisions?.godot ||
        !index.variants ||
        !/^4\.8\.0\.[a-zA-Z0-9][\w.-]*$/.test(index.tag)
    )
        throw new Error(
            'Expected a local LibGodot 4.8 release set or matching published manifest.'
        );

    const audio = microphone ? 'with-recording' : 'no-record';
    const options = {};
    for (const variant of Object.values(index.variants)) {
        const profile = variant.mobile_profiles?.[target];
        if (!profile || profile.audio_input !== microphone) continue;
        const { graphics, optimize, id } = profile;
        const expected = drivers[target][graphics];
        const angle =
            target === 'ios' &&
            Array.isArray(profile.simulator_drivers) &&
            profile.simulator_drivers.includes('opengl3_angle');
        const sim = angle ? '-sim-angle' : '';
        if (
            !Array.isArray(expected) ||
            !sameValues(profile.drivers, expected) ||
            profile.lto !== (target === 'android' ? 'none' : 'full') ||
            profile.rendering_device !== (graphics !== 'gles') ||
            !['speed_trace', 'size'].includes(optimize) ||
            id !== `${target}-${graphics}-${optimize}${sim}-${audio}` ||
            (target === 'ios' &&
                !sameValues(
                    profile.simulator_drivers,
                    angle ? ['opengl3', 'opengl3_angle'] : ['opengl3']
                ))
        )
            throw new Error(`Invalid LibGodot ${target} profile: ${id}`);
        const suffix =
            graphics === 'standard' && optimize === 'speed_trace'
                ? ''
                : `-${graphics}-${optimize}`;
        const filename =
            target === 'ios'
                ? `libgodot${suffix}${sim}-${audio}.xcframework.zip`
                : `libgodot-android${suffix}-${audio}.zip`;
        if (
            target === 'android' &&
            variant.maven_version !==
                index.tag + suffix + (microphone ? '-with-recording' : '')
        ) {
            throw new Error(`Invalid Maven version for ${id}`);
        }
        // Early local v1 sets omit archive/bindings. Check explicit release metadata
        // against the same naming rules before accepting a hash for this profile.
        const bindings =
            target === 'android'
                ? 'godot-cpp-android.zip'
                : 'libgodot-cpp.xcframework.zip';
        const legacy =
            profile.archive === undefined && profile.bindings === undefined;
        if (
            !legacy &&
            (profile.archive !== filename || profile.bindings !== bindings)
        ) {
            throw new Error(`Archive does not match LibGodot profile: ${id}`);
        }
        if (
            !legacy &&
            (target === 'android'
                ? !sameValues(profile.abis, ['arm64-v8a', 'armeabi-v7a'])
                : !sameValues(profile.slices, [
                      'ios-arm64',
                      'ios-arm64-simulator',
                  ]) || profile.xcframework !== 'libgodot.xcframework')
        ) {
            throw new Error(`Incompatible LibGodot SDK layout for ${id}`);
        }
        const key = optimize === 'speed_trace' ? graphics : graphics + '-size';
        if (options[key]) throw new Error(`Duplicate LibGodot profile: ${id}`);
        options[key] = {
            // RN identifies the binary by key. Native renderer flags use the driver set.
            key,
            graphics,
            id,
            filename,
            bindings,
            angle,
            engineArchive: archiveInfo(index, filename, audio),
            cppArchive: archiveInfo(index, bindings, 'no-record'),
            legacy,
            maven: variant.maven_version,
        };
    }
    return options;
}

function selectProfile(index, target, microphone, requested) {
    const options = profilesFor(index, target, microphone);
    const key = requested === undefined ? 'standard' : requested;
    if (typeof key !== 'string' || !Object.hasOwn(options, key)) {
        throw new Error(
            `reactNativeGodot.platforms.${target}.graphics: unsupported value ${JSON.stringify(key)} with microphone=${microphone}. Available: ${Object.keys(options).join(', ') || 'none'}.`
        );
    }
    return options[key];
}

function releasePrebuilt(entry, directory, index, profile) {
    const cpp = entry.name.includes('-cpp');
    const filename = cpp ? profile.bindings : profile.filename;
    const archive = cpp ? profile.cppArchive : profile.engineArchive;
    return {
        ...entry,
        filename,
        ...(directory && { localPath: path.join(directory, archive.path) }),
        shasum: archive.sha256,
        releaseTag: index.tag,
        // Two profiles may have the same tag, and an RC can be rebuilt in place.
        version:
            directory && profile.legacy
                ? `local-4.8-${archive.sha256.slice(0, 16)}`
                : `${index.tag}-${cpp ? 'cpp' : profile.id}-${archive.sha256.slice(0, 16)}`,
        ...(!cpp && { graphics: profile.graphics }),
        ...(entry.name === 'libgodot-android' && {
            maven_version: profile.maven,
        }),
    };
}

module.exports = { profilesFor, selectProfile, releasePrebuilt };
