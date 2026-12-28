import { afterEach, expect, it, jest } from '@jest/globals';
import { selectScene } from '../src/AndroidMainWindow';

const mockChange = jest.fn(() => 0);
const mockFind = jest.fn(() => true);
const mockScene = jest.fn(() => ({ find_child: mockFind }));

jest.mock('@preeternal/react-native-godot', () => ({
    RTNGodot: {
        getInstance: () => ({}),
        API: () => ({
            Engine: {
                get_main_loop: () => ({
                    change_scene_to_file: mockChange,
                    get_current_scene: mockScene,
                }),
            },
        }),
    },
    runOnGodotThread: async (worklet: () => unknown) => worklet(),
}));

afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
});

it('waits for the torus after switching away from the cube', async () => {
    const nextFrame = jest
        .spyOn(global, 'requestAnimationFrame')
        .mockImplementation((callback) => {
            callback(0);
            return 1;
        });
    mockFind.mockReturnValueOnce(false);
    await selectScene('Torus', () => true);
    expect(mockChange).toHaveBeenCalledWith('res://subwindow.tscn');
    expect(mockFind).toHaveBeenCalledWith('Torus', true, false);
    expect(mockFind).toHaveBeenCalledTimes(2);
    expect(nextFrame).toHaveBeenCalledTimes(1);
});

it('stops polling a superseded scene change', async () => {
    await selectScene('Cube', () => false);
    expect(mockScene).not.toHaveBeenCalled();
});

it('reports a load failure without accepting the previous scene', async () => {
    mockChange.mockReturnValueOnce(19);
    await expect(selectScene('Cube', () => true)).rejects.toThrow(
        'res://main.tscn (19)'
    );
    expect(mockScene).not.toHaveBeenCalled();
});
