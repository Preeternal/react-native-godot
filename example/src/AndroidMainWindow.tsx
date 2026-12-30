import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    Button,
    type NativeSyntheticEvent,
    requireNativeComponent,
    type ViewProps,
    StyleSheet,
    Text,
    View,
} from 'react-native';
import {
    RTNGodot,
    RTNGodotView,
    runOnGodotThread,
} from '@preeternal/react-native-godot';

type Scene = 'Cube' | 'Torus';
let nextId = 0;

export async function selectScene(scene: Scene, active: () => boolean) {
    const path = scene === 'Cube' ? 'res://main.tscn' : 'res://subwindow.tscn';
    const result = await runOnGodotThread(() => {
        'worklet';
        if (!RTNGodot.getInstance()) return -1;
        return RTNGodot.API().Engine.get_main_loop().change_scene_to_file(path);
    });
    if (result !== 0) throw new Error(`Cannot open ${path} (${result})`);

    // SceneTree installs the new root at the end of a frame.
    while (active()) {
        const ready = await runOnGodotThread(() => {
            'worklet';
            if (!RTNGodot.getInstance()) return false;
            const tree = RTNGodot.API().Engine.get_main_loop();
            return !!tree.get_current_scene()?.find_child(scene, true, false);
        });
        if (ready) return;
        await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve())
        );
    }
}

type FrameEvent = NativeSyntheticEvent<{ requestId: number }>;
const FrameCover = requireNativeComponent<
    ViewProps & {
        requestId: number;
        onCoverCommitted: (event: FrameEvent) => void;
    }
>('ExampleFrameCover');

type Props = {
    renderWindow: (
        surface: React.ReactNode,
        stop: () => void,
        stopping: boolean
    ) => React.ReactElement;
    destroyGodot: () => Promise<void>;
};

export function AndroidMainWindow({ renderWindow, destroyGodot }: Props) {
    const activeId = useRef<number | null>(0);
    const pending = useRef<(() => void) | null>(null);
    const startedAt = useRef(0);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const held = useRef(false);
    const [host, setHost] = useState(0);
    const [frame, setFrame] = useState(0);
    const [cover, setCover] = useState<number | null>(0);
    const [stopping, setStopping] = useState(false);
    const [status, setStatus] = useState(
        'Start a project, then select a scene'
    );

    useEffect(() => {
        return () => {
            clearTimeout(timer.current);
            activeId.current = null;
            pending.current = null;
        };
    }, []);

    const request = (action: Scene | 'Attach' | 'Stop') => {
        const id = ++nextId;
        activeId.current = id;
        startedAt.current = performance.now();
        const active = () => activeId.current === id;
        const stop = action === 'Stop';
        setStopping(stop);
        setCover(id);
        setStatus(`${id} · ${action}`);
        console.info(`[Main] request ${id} ${action}`);

        const fail = (error: unknown) => {
            if (!active()) return;
            if (!pending.current && !stop) setFrame(-1);
            activeId.current = null;
            pending.current = null;
            clearTimeout(timer.current);
            setStopping(false);
            setStatus(String(error));
        };
        clearTimeout(timer.current);
        timer.current = setTimeout(
            () => fail('Timed out. Start or resume, then retry.'),
            5000
        );

        // Do not detach the visible surface until Android submits the cover.
        pending.current = () => {
            if (stop) {
                clearTimeout(timer.current);
                destroyGodot()
                    .then(() => {
                        if (!active()) return;
                        held.current = false;
                        activeId.current = 0;
                        startedAt.current = 0;
                        setHost(id);
                        setFrame(0);
                        setStopping(false);
                        setStatus('Start a project, then select a scene');
                    })
                    .catch(fail);
                return;
            }
            setFrame(-1);
            if (action === 'Attach' || !held.current) setHost(id);
            held.current = action === 'Attach';
            if (action === 'Attach') {
                clearTimeout(timer.current);
                activeId.current = null;
                setStatus('Waiting for A or B');
                return;
            }
            selectScene(action, active)
                .then(() => {
                    if (!active()) return;
                    console.info(
                        `[Main] scene ${id} ${action} +${Math.round(performance.now() - startedAt.current)}ms`
                    );
                    setFrame(id);
                })
                .catch(fail);
        };
    };

    const onCoverCommitted = useCallback(
        ({ nativeEvent: { requestId } }: FrameEvent) => {
            if (requestId !== activeId.current || !pending.current) return;
            const run = pending.current;
            pending.current = null;
            console.info(`[Main] cover ${requestId}`);
            run();
        },
        []
    );

    const onSurfaceReady = useCallback(
        ({ nativeEvent: { requestId } }: FrameEvent) => {
            if (requestId !== activeId.current) return;
            if (requestId === 0) {
                // Vulkan can still be blank at the first automatic reveal.
                // Request a draw on the running surface before lifting the cover.
                const id = ++nextId;
                activeId.current = id;
                setFrame(id);
                return;
            }
            clearTimeout(timer.current);
            activeId.current = null;
            setCover(null);
            if (!startedAt.current) return;
            const elapsed = Math.round(performance.now() - startedAt.current);
            console.info(`[Main] ready ${requestId} +${elapsed}ms`);
            setStatus(`${requestId} · Surface ready in ${elapsed}ms`);
        },
        []
    );

    return renderWindow(
        <View style={styles.fill}>
            <View style={styles.buttons}>
                <Button
                    disabled={stopping}
                    title="Attach"
                    onPress={() => request('Attach')}
                />
                <Button
                    disabled={stopping}
                    title="A · Cube"
                    onPress={() => request('Cube')}
                />
                <Button
                    disabled={stopping}
                    title="B · Torus"
                    onPress={() => request('Torus')}
                />
            </View>
            <Text numberOfLines={1}>{status}</Text>
            <View style={styles.fill}>
                <RTNGodotView
                    key={host}
                    style={styles.fill}
                    androidFrameRequest={frame}
                    onSurfaceReady={onSurfaceReady}
                />
                {cover !== null && (
                    <FrameCover
                        style={styles.cover}
                        requestId={cover}
                        onCoverCommitted={onCoverCommitted}
                    />
                )}
            </View>
        </View>,
        () => request('Stop'),
        stopping
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    cover: { ...StyleSheet.absoluteFill, backgroundColor: '#D9D9D9' },
    buttons: { flexDirection: 'row', justifyContent: 'center' },
});
