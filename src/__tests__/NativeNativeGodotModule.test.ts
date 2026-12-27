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
const mockRunOnRuntimeAsync = jest.fn();

jest.mock('react-native', () => ({
  TurboModuleRegistry: {
    get: mockTurboModuleGet,
  },
}));

jest.mock('react-native-worklets', () => ({
  createWorkletRuntime: mockCreateWorkletRuntime,
  runOnRuntimeAsync: mockRunOnRuntimeAsync,
}));

type TestGlobals = typeof globalThis & {
  RTNGodot?: unknown;
  __godotWorkletRuntime?: unknown;
};

const testGlobals = globalThis as TestGlobals;

describe('runOnGodotThread', () => {
  beforeEach(() => {
    jest.resetModules();
    mockTurboModuleGet.mockReset().mockReturnValue(null);
    mockCreateWorkletRuntime.mockReset();
    mockRunOnRuntimeAsync.mockReset();
    delete testGlobals.RTNGodot;
    delete testGlobals.__godotWorkletRuntime;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete testGlobals.RTNGodot;
    delete testGlobals.__godotWorkletRuntime;
  });

  it('rejects when the Godot worklet runtime is not installed', async () => {
    const { runOnGodotThread } = await import('../NativeNativeGodotModule');

    await expect(runOnGodotThread(() => 'unused')).rejects.toThrow(
      'NativeGodotModule worklet runtime is not installed'
    );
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
        testGlobals.RTNGodot = mockGodotModule;
        return true;
      }),
    };

    mockTurboModuleGet.mockReturnValue(mockInstaller);
    mockCreateWorkletRuntime.mockReturnValue(mockRuntime);
    mockRunOnRuntimeAsync.mockImplementation((...args: unknown[]) => {
      const worklet = args[1] as () => unknown;
      return Promise.resolve(worklet());
    });

    const { runOnGodotThread } = await import('../NativeNativeGodotModule');
    const worklet = jest.fn(() => 'godot-result');

    await expect(runOnGodotThread(worklet)).resolves.toBe('godot-result');
    expect(mockInstaller.installTurboModule).toHaveBeenCalledTimes(1);
    expect(mockGodotModule.createGodotQueue).toHaveBeenCalledTimes(1);
    expect(mockRunOnRuntimeAsync).toHaveBeenCalledWith(mockRuntime, worklet);
  });
});
