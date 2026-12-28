import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    Button,
    type NativeSyntheticEvent,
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

export function AndroidMainWindow() {
    const activeId = useRef(0);
    const startedAt = useRef(0);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const [host, setHost] = useState(0);
    const [frame, setFrame] = useState(0);
    const [held, setHeld] = useState(false);
    const [status, setStatus] = useState(
        'Start a project, then select a scene'
    );

    useEffect(() => {
        return () => {
            clearTimeout(timer.current);
            activeId.current = 0;
        };
    }, []);

    const attach = () => {
        clearTimeout(timer.current);
        activeId.current = 0;
        setHost(++nextId);
        setFrame(-1);
        setHeld(true);
        setStatus('Waiting for A or B');
    };

    const select = (scene: Scene) => {
        const id = ++nextId;
        activeId.current = id;
        startedAt.current = performance.now();
        const active = () => activeId.current === id;
        clearTimeout(timer.current);
        setStatus(`${id} · Loading ${scene}`);
        setFrame(-1);
        if (!held) setHost(id);
        setHeld(false);
        console.info(`[Main] request ${id} ${scene}`);

        const fail = (error: unknown) => {
            if (!active()) return;
            activeId.current = 0;
            clearTimeout(timer.current);
            setFrame(-1);
            setStatus(String(error));
        };
        timer.current = setTimeout(
            () => fail('Timed out. Start or resume, then retry.'),
            5000
        );
        selectScene(scene, active)
            .then(() => {
                if (!active()) return;
                console.info(
                    `[Main] scene ${id} ${scene} +${Math.round(performance.now() - startedAt.current)}ms`
                );
                setFrame(id);
            })
            .catch(fail);
    };

    const onSurfaceReady = useCallback(
        ({
            nativeEvent: { requestId },
        }: NativeSyntheticEvent<{ requestId: number }>) => {
            if (!requestId || requestId !== activeId.current) return;
            clearTimeout(timer.current);
            activeId.current = 0;
            const elapsed = Math.round(performance.now() - startedAt.current);
            console.info(`[Main] ready ${requestId} +${elapsed}ms`);
            setStatus(`${requestId} · Surface ready in ${elapsed}ms`);
        },
        []
    );

    return (
        <View style={styles.fill}>
            <View style={styles.buttons}>
                <Button title="Attach" onPress={attach} />
                <Button title="A · Cube" onPress={() => select('Cube')} />
                <Button title="B · Torus" onPress={() => select('Torus')} />
            </View>
            <Text numberOfLines={1}>{status}</Text>
            <RTNGodotView
                key={host}
                style={styles.fill}
                androidFrameRequest={frame}
                onSurfaceReady={onSurfaceReady}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    buttons: { flexDirection: 'row', justifyContent: 'center' },
});
