const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Stop retires native values before deinit and late GC cannot affect a new instance', (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'godot-lifetime-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const binary = path.join(directory, 'lifetime');
    execFileSync(process.env.CXX || 'c++', [
        '-std=c++20',
        '-pthread',
        '-Wall',
        '-Wextra',
        '-Werror',
        '-I',
        path.resolve(__dirname, '../../cpp'),
        path.join(__dirname, 'instance-lifetime.cpp'),
        '-o',
        binary,
    ]);
    execFileSync(binary);
});
