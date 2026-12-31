/**
 * Sample React Native App
 * https://github.com/facebook/react-native
 *
 * @format
 */

import React, { useEffect } from 'react';
import {
    RTNGodot,
    RTNGodotView,
    runOnGodotThread,
} from '@preeternal/react-native-godot';
import { Alert, Button, StyleSheet, View, Platform } from 'react-native';
import { MainBundlePath } from '@dr.pogodin/react-native-fs';

import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

import { AndroidMainWindow } from './AndroidMainWindow';

type RootStackParamList = {
    MainWindow: undefined;
    SubWindow: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

function initGodot(name: string, driver: 'opengl3' | 'vulkan' = 'opengl3') {
    const args =
        Platform.OS === 'android'
            ? ['--path', '/' + name]
            : ['--main-pack', `${MainBundlePath}/${name}.pck`];
    // Skip verbose logging for all Vulkan runs. Debug names caused a driver crash on the emulator.
    if (driver !== 'vulkan') args.push('--verbose');
    args.push('--display-driver', 'embedded');
    if (Platform.OS === 'android') {
        args.push(
            '--rendering-driver',
            driver,
            '--rendering-method',
            driver === 'vulkan' ? 'mobile' : 'gl_compatibility'
        );
    }
    // The iOS bridge chooses Metal on devices and OpenGL in Simulator before create.

    runOnGodotThread(() => {
        'worklet';

        if (RTNGodot.getInstance() != null) return;
        if (RTNGodot.createInstance(args) == null) {
            throw new Error(
                'Godot initialization failed. See the native engine log for details.'
            );
        }
        const renderer = RTNGodot.API().RenderingServer;
        return `${renderer.get_current_rendering_driver_name()} / ${renderer.get_current_rendering_method()}`;
    })
        .then((renderer) => {
            if (renderer) console.info(`[Main] renderer ${renderer}`);
        })
        .catch((error: unknown) => {
            const message =
                error instanceof Error ? error.message : String(error);
            Alert.alert('Godot failed to start', message, [{ text: 'OK' }]);
        });
}

function pauseGodot() {
    RTNGodot.pause();
}

function resumeGodot() {
    RTNGodot.resume();
}

function destroyGodot() {
    return runOnGodotThread(() => {
        'worklet';
        RTNGodot.destroyInstance();
    });
}

export interface AppController {
    open_window(windowName: string): void;
    close_window(windowName: string): void;
}

const instance = () => {
    'worklet';

    return RTNGodot.getInstance();
};

const appController = () => {
    'worklet';
    if (!instance()) return null;

    const Godot = RTNGodot.API();
    const engine = Godot.Engine;
    const sceneTree = engine.get_main_loop();
    if (!sceneTree) return null;

    const root = sceneTree.get_root();
    if (!root) return null;

    const controller = root.find_child(
        'AppController',
        true,
        false
    ) as AppController;

    if (!controller) return null;

    return controller;
};

function openSubwindow() {
    runOnGodotThread(() => {
        'worklet';
        const controller = appController();
        if (!controller) return;
        controller.open_window('subwindow');
    });
}

function closeSubwindow() {
    runOnGodotThread(() => {
        'worklet';
        const controller = appController();
        if (!controller) return;
        controller.close_window('subwindow');
    });
}

function MainWindow({
    navigation,
}: NativeStackScreenProps<RootStackParamList, 'MainWindow'>) {
    const renderWindow = (
        surface: React.ReactNode,
        stop: () => void,
        stopping: boolean
    ) => (
        <View style={styles.container}>
            <View style={styles.buttonContainer}>
                <Button
                    disabled={stopping}
                    title="Start 1"
                    onPress={() => initGodot('GodotTest')}
                />
                <Button
                    disabled={stopping}
                    title="Start 2"
                    onPress={() => initGodot('GodotTest2')}
                />
                {Platform.OS === 'android' && (
                    <Button
                        disabled={stopping}
                        title="Start 1 Vulkan"
                        onPress={() => initGodot('GodotTest', 'vulkan')}
                    />
                )}
                <Button disabled={stopping} title="Stop" onPress={stop} />
                <Button
                    disabled={stopping}
                    title="Pause"
                    onPress={pauseGodot}
                />
                <Button
                    disabled={stopping}
                    title="Resume"
                    onPress={resumeGodot}
                />
                <Button
                    disabled={stopping}
                    title="Open Window"
                    onPress={() => {
                        navigation.navigate('SubWindow');
                    }}
                />
            </View>
            <View style={styles.godotContainer}>{surface}</View>
        </View>
    );

    if (Platform.OS === 'android') {
        return (
            <AndroidMainWindow
                renderWindow={renderWindow}
                destroyGodot={destroyGodot}
            />
        );
    }
    return renderWindow(
        <RTNGodotView style={styles.godot} />,
        () => destroyGodot().catch(console.error),
        false
    );
}

function SubWindow({
    navigation,
}: NativeStackScreenProps<RootStackParamList, 'SubWindow'>) {
    useEffect(() => {
        openSubwindow();
        return closeSubwindow;
    }, []);

    return (
        <View style={styles.container}>
            <View style={styles.buttonContainer}>
                <Button title="Close" onPress={navigation.goBack} />
            </View>
            <View style={styles.godotContainer}>
                <RTNGodotView style={styles.godot} windowName="subwindow" />
            </View>
        </View>
    );
}

const App = () => {
    return (
        <NavigationContainer>
            <Stack.Navigator initialRouteName="MainWindow">
                <Stack.Screen name="MainWindow" component={MainWindow} />
                <Stack.Screen
                    name="SubWindow"
                    component={SubWindow}
                    options={{
                        headerBackVisible: false,
                    }}
                />
            </Stack.Navigator>
        </NavigationContainer>
    );
};

const styles = StyleSheet.create({
    container: {
        flex: 1,
        padding: 20,
        flexDirection: 'column',
    },
    buttonContainer: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        alignItems: 'center',
    },
    godotContainer: {
        flex: 1,
        padding: 20,
    },
    godot: {
        flex: 1,
        padding: 0,
        margin: 0,
    },
});

export default App;
