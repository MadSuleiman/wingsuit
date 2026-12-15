// SPDX-License-Identifier: GPL-3.0-only
// Only report status or request a normal quit for Skydive. Never inspect its UI,
// simulate input, record audio, or request permission to control other apps.
#import <AppKit/AppKit.h>
#import <CoreAudio/CoreAudio.h>

static NSRunningApplication *skydive(void) {
    return [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.openai.sky.dive"].firstObject;
}

// Query device metadata only for the Skydive process. An active audio input
// does not imply that Voice mode is unmuted or that speech was recognized.
static const char *inputStatus(pid_t pid) {
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 140200
    if ([[NSProcessInfo processInfo] isOperatingSystemAtLeastVersion:(NSOperatingSystemVersion){14, 2, 0}]) {
        AudioObjectID process = kAudioObjectUnknown;
        UInt32 size = sizeof(process);
        AudioObjectPropertyAddress key = { kAudioHardwarePropertyTranslatePIDToProcessObject,
            kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
        if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &key, sizeof(pid), &pid,
                                       &size, &process) != noErr || process == kAudioObjectUnknown) return NULL;
        key.mSelector = kAudioProcessPropertyIsRunningInput;
        UInt32 active = 0;
        size = sizeof(active);
        if (AudioObjectGetPropertyData(process, &key, 0, NULL, &size, &active) != noErr || !active)
            return NULL;

        key.mSelector = kAudioProcessPropertyDevices;
        key.mScope = kAudioObjectPropertyScopeInput;
        AudioObjectID devices[32];
        size = sizeof(devices);
        if (AudioObjectGetPropertyData(process, &key, 0, NULL, &size, devices) != noErr ||
            size > sizeof(devices)) return "input";
        key.mSelector = kAudioDevicePropertyDeviceUID;
        key.mScope = kAudioObjectPropertyScopeGlobal;
        for (UInt32 i = 0; i < size / sizeof(*devices); ++i) {
            CFStringRef uid = NULL;
            UInt32 len = sizeof(uid);
            if (AudioObjectGetPropertyData(devices[i], &key, 0, NULL, &len, &uid) != noErr || !uid) continue;
            BOOL matches = CFEqual(uid, CFSTR("BlackHole2ch_UID"));
            CFRelease(uid);
            if (matches) return "blackhole";
        }
        return "input";
    }
#endif
    return NULL;
}

int wingsuit_skydive(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2 || (strcmp(argv[1], "status") && strcmp(argv[1], "close"))) return 2;
        NSRunningApplication *app = skydive();
        if (!app || app.terminated) { puts("closed"); return 0; }
        if (!strcmp(argv[1], "status")) {
            const char *input = inputStatus(app.processIdentifier);
            puts(input ?: (app.active ? "running" : "background"));
            return 0;
        }
        if (![app terminate]) return 3;
        for (int i = 0; i < 30; ++i) {
            if (!skydive()) { puts("closed"); return 0; }
            [NSThread sleepForTimeInterval:0.1];
        }
        puts("closing");
        return 0;
    }
}
