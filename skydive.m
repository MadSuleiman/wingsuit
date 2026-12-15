// SPDX-License-Identifier: GPL-3.0-only
// Wingsuit Controls. Only inspect the Skydive launcher, never text field values.
// There are no unrestricted keyboard, mouse, scripting or URL commands.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

static NSString *const bundleID = @"com.openai.sky.dive";
static NSRunningApplication *skydive(void) {
    return [NSRunningApplication runningApplicationsWithBundleIdentifier:bundleID].firstObject;
}

static id attribute(AXUIElementRef element, CFStringRef key) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(element, key, &value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}

// An exact English label identifies the direction of the action. A changed
// or localized UI is left alone. Never guess by position or send a toggle.
static id voiceButton(AXUIElementRef element, int depth, BOOL *listening) {
    if (depth > 14) return nil;
    NSString *role = attribute(element, kAXRoleAttribute);
    if ([role isEqual:@"AXButton"]) {
        NSString *label = attribute(element, kAXDescriptionAttribute) ?: attribute(element, kAXTitleAttribute);
        if ([label isEqual:@"Mute microphone"]) {
            *listening = YES;
            return (__bridge id)element;
        }
        if ([label isEqual:@"Speak to Skydive"] || [label isEqual:@"Unmute microphone"]) {
            *listening = NO;
            return (__bridge id)element;
        }
        return nil;
    }
    if (![role isEqual:@"AXWindow"] && ![role isEqual:@"AXGroup"]) return nil;
    for (id child in attribute(element, kAXChildrenAttribute)) {
        id button = voiceButton((__bridge AXUIElementRef)child, depth + 1, listening);
        if (button) return button;
    }
    return nil;
}

typedef NS_ENUM(NSInteger, VoiceRequest) { Check, Listen, Mute };
static const char *inspect(NSRunningApplication *app, VoiceRequest request) {
    if (!app || app.terminated) return "closed";
    if (!AXIsProcessTrusted()) return "permission";
    AXUIElementRef root = AXUIElementCreateApplication(app.processIdentifier);
    AXUIElementSetMessagingTimeout(root, 0.45);
    NSArray *windows = attribute(root, kAXWindowsAttribute);
    CFRelease(root);
    for (id window in windows) {
        AXUIElementRef win = (__bridge AXUIElementRef)window;
        if (![attribute(win, kAXTitleAttribute) isEqual:@"Skydive Launcher"] &&
            ![attribute(win, kAXDescriptionAttribute) isEqual:@"Skydive Launcher"]) continue;
        BOOL listening = NO;
        id button = voiceButton(win, 0, &listening);
        if (!button) continue;
        if (request == Check || listening == (request == Listen)) return listening ? "listening" : "idle";
        if (AXUIElementPerformAction((__bridge AXUIElementRef)button, kAXPressAction) != kAXErrorSuccess)
            return "unknown";
        // Never press twice. Wait for the app to confirm the new state.
        for (int i = 0; i < 14; i++) {
            [NSThread sleepForTimeInterval:0.15];
            const char *state = inspect(app, Check);
            if (strcmp(state, listening ? "idle" : "listening") == 0) return state;
        }
        return "unknown";
    }
    return app.active ? "unknown" : "background";
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        if (!strcmp(argv[1], "authorize")) {
            NSDictionary *options = @{ (__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES };
            puts(AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options) ? "authorized" : "permission");
            return 0;
        }
        if (!strcmp(argv[1], "access")) {
            puts(AXIsProcessTrusted() ? "authorized" : "permission");
            return 0;
        }
        NSRunningApplication *app = skydive();
        if (!strcmp(argv[1], "close")) {
            if (!app) { puts("closed"); return 0; }
            if (![app terminate]) return 3;
            for (int i = 0; i < 30; i++) {
                if (!skydive()) { puts("closed"); return 0; }
                [NSThread sleepForTimeInterval:0.1];
            }
            puts("closing");
            return 0;
        }
        VoiceRequest request = Check;
        if (!strcmp(argv[1], "listen")) request = Listen;
        else if (!strcmp(argv[1], "voice-off")) request = Mute;
        else if (strcmp(argv[1], "status")) return 2;
        const char *state = inspect(app, request);
        puts(state);
        return 0;
    }
}
