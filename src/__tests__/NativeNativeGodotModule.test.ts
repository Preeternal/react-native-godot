import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    jest,
} from '@jest/globals';

const mockTurboModuleGet = jest.fn();
const mockCreateWorkletRuntime = jest.fn();
const mockRunOnRuntimeAsync = jest.fn(
    async (_runtime: unknown, worklet: () => unknown) => worklet()
);

jest.mock('react-native', () => ({
    TurboModuleRegistry: {
        get: mockTurboModuleGet,
    },
}));

jest.mock('react-native-worklets', () => ({
    createWorkletRuntime: mockCreateWorkletRuntime,
    runOnRuntimeAsync: mockRunOnRuntimeAsync,
}));

describe('runOnGodotThread', () => {
    beforeEach(() => {
        jest.resetModules();
        mockTurboModuleGet.mockReset().mockReturnValue(null);
        mockCreateWorkletRuntime.mockReset();
        mockRunOnRuntimeAsync.mockClear();
    });

    afterEach(() => {
        jest.restoreAllMocks();
        globalThis.RTNGodot = undefined;
        globalThis.__godotWorkletRuntime = undefined;
    });

    it('rejects when the Godot worklet runtime is not installed', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const { runOnGodotThread } = await import('../NativeNativeGodotModule');

        const worklet = jest.fn();
        await expect(runOnGodotThread(worklet)).rejects.toThrow(
            'NativeGodotModule worklet runtime is not installed'
        );
        expect(worklet).not.toHaveBeenCalled();
        expect(mockRunOnRuntimeAsync).not.toHaveBeenCalled();
    });

    it('passes the callback to the runtime and returns its result', async () => {
        const mockRuntime = { name: 'test-runtime' };
        const mockGodotQueue = { enqueue: jest.fn() };
        const mockGodotModule = {
            createInstance: jest.fn(),
            createGodotQueue: jest.fn(() => mockGodotQueue),
            getInstance: jest.fn(),
            API: jest.fn(),
            updateWindow: jest.fn(),
            pause: jest.fn(),
            resume: jest.fn(),
            is_paused: jest.fn(() => false),
            destroyInstance: jest.fn(),
        };
        const mockInstaller = {
            installTurboModule: jest.fn(() => {
                globalThis.RTNGodot = mockGodotModule;
                return true;
            }),
        };

        mockTurboModuleGet.mockReturnValue(mockInstaller);
        mockCreateWorkletRuntime.mockReturnValue(mockRuntime);

        const { runOnGodotThread } = await import('../NativeNativeGodotModule');
        const worklet = jest.fn(() => 'godot-result');

        await expect(runOnGodotThread(worklet)).resolves.toBe('godot-result');
        expect(mockInstaller.installTurboModule).toHaveBeenCalledTimes(1);
        expect(mockGodotModule.createGodotQueue).toHaveBeenCalledTimes(1);
        expect(mockCreateWorkletRuntime).toHaveBeenCalledWith(
            expect.objectContaining({ queue: mockGodotQueue })
        );
        expect(worklet).toHaveBeenCalledTimes(1);
        expect(mockRunOnRuntimeAsync).toHaveBeenCalledWith(
            mockRuntime,
            worklet
        );
    });
});
