const { profilesFor } = require('./graphics-profiles');
const { prebuiltRelease } = require('../package.json');

const descriptions = {
    android: {
        standard: 'OpenGL ES + Vulkan',
        gles: 'OpenGL ES only',
        vulkan: 'Vulkan only',
    },
    ios: {
        standard: 'Metal + OpenGL ES',
        gles: 'OpenGL ES only',
        metal: 'Metal only',
    },
};

function graphicsSchema(index, target, recording) {
    const profiles = profilesFor(index, target, recording);
    return {
        type: 'string',
        default: 'standard',
        enum: Object.keys(profiles),
        enumDescriptions: Object.entries(profiles).map(
            ([name, profile]) =>
                descriptions[target][profile.graphics] +
                (name.endsWith('-size') ? ' (optimized for size)' : '')
        ),
    };
}

// Attach only the extension to package.json so the editor can retain npm completions.
function packageSchema(index) {
    const platforms = {};
    const conditions = [];
    for (const target of ['android', 'ios']) {
        const off = graphicsSchema(index, target, false);
        const on = graphicsSchema(index, target, true);
        const same = JSON.stringify(off) === JSON.stringify(on);
        platforms[target] = {
            type: 'object',
            additionalProperties: false,
            properties: {
                microphone: {
                    type: 'boolean',
                    description: 'Override the shared microphone setting.',
                },
                graphics: same ? off : { type: 'string' },
            },
        };
        if (same) continue;
        const atTarget = (schema) => ({
            properties: { platforms: { properties: { [target]: schema } } },
        });
        const override = {
            required: ['platforms'],
            properties: {
                platforms: {
                    required: [target],
                    properties: { [target]: { required: ['microphone'] } },
                },
            },
        };
        conditions.push({
            if: {
                if: override,
                then: atTarget({ properties: { microphone: { const: true } } }),
                else: {
                    required: ['microphone'],
                    properties: { microphone: { const: true } },
                },
            },
            then: atTarget({ properties: { graphics: on } }),
            else: atTarget({ properties: { graphics: off } }),
        });
    }
    return {
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: {
            reactNativeGodot: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    microphone: {
                        type: 'boolean',
                        default: false,
                        description:
                            'Include microphone capture in the native SDK.',
                    },
                    platforms: {
                        type: 'object',
                        additionalProperties: false,
                        properties: platforms,
                    },
                },
                ...(conditions.length && { allOf: conditions }),
            },
        },
    };
}

module.exports = { packageSchema };
if (require.main === module) {
    const index = process.argv[2]
        ? JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'))
        : prebuiltRelease;
    process.stdout.write(JSON.stringify(packageSchema(index), null, 2) + '\n');
}
