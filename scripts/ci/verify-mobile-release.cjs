// Check the staged 4.8 release against the profiles advertised to RN consumers
// before pinning it in the library. LibGodot audits symbols and provenance.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { profilesFor } = require('../graphics-profiles');

async function verifyMobileRelease(filename) {
    const index = JSON.parse(fs.readFileSync(filename, 'utf8'));
    const expected = {
        android: ['standard', 'gles', 'gles-size'],
        ios: ['standard', 'standard-size'],
    };
    const archives = new Map();
    for (const [target, keys] of Object.entries(expected)) {
        for (const microphone of [false, true]) {
            const options = profilesFor(index, target, microphone);
            if (
                Object.keys(options).length !== keys.length ||
                keys.some((key) => !options[key])
            ) {
                throw new Error(
                    `Expected ${target} profiles with microphone=${microphone}: ${keys.join(', ')}. Found: ${Object.keys(options).join(', ')}.`
                );
            }
            for (const profile of Object.values(options)) {
                if (target === 'ios' && !profile.angle)
                    throw new Error(
                        `Missing Simulator ANGLE for ${profile.id}`
                    );
                archives.set(profile.filename, profile.engineArchive);
                archives.set(profile.bindings, profile.cppArchive);
            }
        }
    }
    for (const [name, archive] of archives) {
        const hash = createHash('sha256');
        const stream = fs.createReadStream(
            path.join(path.dirname(filename), name)
        );
        for await (const chunk of stream) hash.update(chunk);
        if (hash.digest('hex') !== archive.sha256)
            throw new Error(`Checksum mismatch for ${name}`);
    }
    console.log(
        `Verified ${index.tag}: ${archives.size} RN archives for both microphone settings.`
    );
}

if (!process.argv[2]) {
    console.error(
        'Usage: node scripts/ci/verify-mobile-release.cjs <path/to/mobile-release.json>'
    );
    process.exitCode = 1;
} else {
    verifyMobileRelease(process.argv[2]).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
