// SPDX-License-Identifier: GPL-3.0-only
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Security/Security.h>
#import <unistd.h>

static NSString *const target = @"com.openai.sky.dive";
// A targeted, nonprompting check. The generic AXIsProcessTrusted() also
// returns true for unrelated grants. Decline an all-app grant even locally.
static BOOL allowed(CFStringRef bundle) {
    NSDictionary *options = @{ (__bridge id)kAXTrustedCheckOptionTargetBundleIdentifier: (__bridge id)bundle,
                               (__bridge id)kAXTrustedCheckOptionPrompt: @NO };
    return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
}
static const char *permission(void) {
    if (!allowed((__bridge CFStringRef)target)) return "permission";
    return allowed(kAXTrustedCheckTargetAllApplications) ? "broad" : "scoped";
}

static BOOL verified(NSRunningApplication *app) {
    if (!app || app.terminated || ![app.bundleIdentifier isEqual:target]) return NO;
    NSDictionary *attr = @{ (__bridge id)kSecGuestAttributePid: @(app.processIdentifier) };
    SecCodeRef code = NULL;
    SecRequirementRef rule = NULL;
    BOOL ok = SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attr, 0, &code) == errSecSuccess &&
        SecRequirementCreateWithString(CFSTR("anchor apple generic and identifier \"com.openai.sky.dive\" and certificate leaf[subject.OU] = \"2DC432GLL2\""), 0, &rule) == errSecSuccess &&
        SecCodeCheckValidity(code, 0, rule) == errSecSuccess;
    if (rule) CFRelease(rule);
    if (code) CFRelease(code);
    return ok;
}
static id get(AXUIElementRef e, CFStringRef key) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(e, key, &value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}
typedef struct {
    int budget;
    BOOL listening;
    BOOL ambiguous;
    BOOL connecting;
    __strong id voice;
    __strong id confirm;
    __strong NSString *pause;
} Panel;

static NSString *text(AXUIElementRef el, CFStringRef key) {
    id value = get(el,key);
    return [value isKindOfClass:NSString.class] ? value : nil;
}

static BOOL matches(NSString *s, NSString *pattern) {
    return [s rangeOfString:pattern options:NSRegularExpressionSearch].location != NSNotFound;
}

// Detect a pause independently of the optional amount. Send only a fixed
// state and (when unambiguous) a period, direction and integer percentage.
static NSString *pauseState(NSString *raw) {
    if (!raw.length || raw.length > 192) return nil;
    NSString *lower = raw.lowercaseString;
    NSString *s = [lower stringByReplacingOccurrencesOfString:@"[‐‑–—]" withString:@"-" options:NSRegularExpressionSearch range:NSMakeRange(0,lower.length)];
    BOOL week = matches(s, @"\\b(weekly|week|weeks)\\b");
    BOOL hours = matches(s, @"\\b(5|five)[\\s-]*(h|hrs?|hours?)\\b");
    BOOL limit = matches(s, @"\\blimits?\\b");
    BOOL usage = matches(s, @"\\b(usage|quota|allowance|credits?)\\b");
    if (!usage && !(limit && (week || hours))) return nil;
    BOOL paused = matches(s, @"\\b(paused|on\\s+hold|suspended)\\b");
    BOOL reached = limit && matches(s, @"\\b(reached|hit|exhausted)\\b");
    if (!paused && !reached) return nil;
    if (matches(s, @"\\b(not|never|unpaused|permissions?|approve|purchase|payment|billing|upgrade|delete|install|continue)\\b")) return nil;

    NSString *generic = @"usage-pause";
    if (week == hours) return generic;
    BOOL left = matches(s, @"\\b(left|remaining|remains|available|unused)\\b");
    BOOL used = matches(s, @"\\b(used|consumed|spent)\\b");
    if ((left && used) || (!left && !used && !matches(s, @"\\busage\\b"))) return generic;

    if ([s componentsSeparatedByString:@"%"].count != 2) return generic;
    NSRange range = [s rangeOfString:@"(?<![\\d.,+\\-])\\b[0-9]+\\s*%" options:NSRegularExpressionSearch];
    if (range.location == NSNotFound) return generic;
    NSInteger amount = [s substringWithRange:range].integerValue;
    if (amount > 100) return nil;
    return [NSString stringWithFormat:@"%@%@-%ld", week ? @"weekly" : @"hourly",
            left ? @"-left" : @"", (long)amount];
}

// SwiftUI may expose one notice as several static labels. Stay within the
// Continue button's small group and never read text fields or transcripts.
static NSString *usage(AXUIElementRef button) {
    id parent = get(button,kAXParentAttribute);
    if (!parent) return nil;
    NSArray *siblings = get((__bridge AXUIElementRef)parent,kAXChildrenAttribute);
    if (siblings.count > 5) return nil;
    NSMutableArray *labels = [NSMutableArray array];
    for (id sibling in siblings) {
        AXUIElementRef el = (__bridge AXUIElementRef)sibling;
        if (![text(el,kAXRoleAttribute) isEqual:@"AXStaticText"]) continue;
        for (id key in @[(__bridge id)kAXValueAttribute, (__bridge id)kAXTitleAttribute,
                         (__bridge id)kAXDescriptionAttribute, (__bridge id)kAXHelpAttribute]) {
            NSString *raw = text(el,(__bridge CFStringRef)key);
            if (!raw.length) continue;
            if (raw.length > 192) return nil;
            [labels addObject:raw];
            break;
        }
    }
    return pauseState([labels componentsJoinedByString:@" "]);
}
static void visit(AXUIElementRef e, Panel *p, int depth) {
    if (--p->budget < 0 || depth > 15) { p->ambiguous = YES; return; }
    NSString *role = text(e, kAXRoleAttribute);
    if ([role isEqual:@"AXButton"]) {
        NSString *label = text(e,kAXDescriptionAttribute);
        if (!label.length) label = text(e,kAXTitleAttribute);
        BOOL enabled = [get(e,kAXEnabledAttribute) boolValue];

        if ([label isEqual:@"Cancel voice connection"]) p->connecting = YES;
        if ([label isEqual:@"Continue"]) {
            if (p->confirm || !enabled) p->ambiguous = YES;
            p->confirm = (__bridge id)e;
            p->pause = usage(e);
        }
        if (enabled && ([label isEqual:@"Speak to Skydive"] || [label isEqual:@"Unmute microphone"] || [label isEqual:@"Mute microphone"])) {
            if (p->voice) p->ambiguous = YES;
            p->voice = (__bridge id)e;
            p->listening = [label isEqual:@"Mute microphone"];
        }
    }
    if ([role isEqual:@"AXWindow"] || [role isEqual:@"AXGroup"] || [role isEqual:@"AXSplitGroup"]) {
        for (id child in get(e,kAXChildrenAttribute)) visit((__bridge AXUIElementRef)child,p,depth+1);
    }
}
static const char *run(NSRunningApplication *app, NSString *cmd) {
    if (!app || app.terminated) return "closed";
    if (!verified(app)) return "unverified";
    AXUIElementRef root = AXUIElementCreateApplication(app.processIdentifier);
    AXUIElementSetMessagingTimeout(root,0.35);
    NSArray *windows = get(root,kAXWindowsAttribute);
    CFRelease(root);
    Panel panel = {.budget=160};
    for (id w in windows) {
        AXUIElementRef win = (__bridge AXUIElementRef)w;
        BOOL launcher = [get(win,kAXTitleAttribute) isEqual:@"Skydive Launcher"] ||
                        [get(win,kAXDescriptionAttribute) isEqual:@"Skydive Launcher"];
        if (launcher) visit(win,&panel,0);
    }
    if (panel.ambiguous) return "unknown";
    BOOL paused = panel.pause && panel.confirm;
    if ([cmd isEqual:@"status"]) {
        if (paused) { puts(panel.pause.UTF8String); return NULL; }
        if (panel.connecting) return "connecting";
        if (panel.confirm || panel.pause || !panel.voice) return "unknown";
        return panel.listening ? "listening" : "idle";
    }
    BOOL resume = [cmd isEqual:@"resume"];
    BOOL confirm = [cmd isEqual:@"continue"];
    if (panel.connecting) return "connecting";
    if ((resume || confirm) && !paused) return "unconfirmed";
    if (!resume && !confirm && (panel.pause || panel.confirm)) return paused ? "paused" : "unknown";
    id button = confirm ? panel.confirm : panel.voice;
    if (!button) return "unknown";
    if (!confirm && [cmd isEqual:@"mute"] && !panel.listening) return "idle";
    if (!confirm && ![cmd isEqual:@"mute"] && panel.listening) return "listening";
    pid_t pid = 0;
    AXUIElementRef el = (__bridge AXUIElementRef)button;
    if (strcmp(permission(),"scoped") || !verified(app) || AXUIElementGetPid(el,&pid) || pid != app.processIdentifier) return "unknown";
    if (AXUIElementPerformAction(el,kAXPressAction) != kAXErrorSuccess) return "unknown";
    return "pressed";
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        NSString *cmd = @(argv[1]);
        if (![@[@"access",@"status",@"continue",@"resume",@"voice",@"mute"] containsObject:cmd]) return 2;
        alarm(4);
        const char *state = permission();
        if ([cmd isEqual:@"access"] || strcmp(state,"scoped")) { puts(state); return 0; }
        NSArray *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:target];
        const char *result = apps.count > 1 ? "unknown" : run(apps.firstObject,cmd);
        if (result) puts(result);
        return 0;
    }
}
