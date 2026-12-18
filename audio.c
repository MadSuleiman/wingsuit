// Wingsuit's only output target is the two-channel BlackHole loopback device.
// The stdin thread produces PCM. The real-time callback consumes it without
// blocking, allocating, logging, or talking to Core Audio's property system.
#include <AudioToolbox/AudioToolbox.h>
#include <CoreAudio/CoreAudio.h>
#include <poll.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

enum { tick = 480, capacity = 16 * tick, max_packet = 2 * tick };
// Configured once by the worker before Core Audio starts. Every frame size
// divides the ring evenly. Adaptation uses time, independent of frame size.
static unsigned packet = tick, preroll = 3 * tick;
_Static_assert(ATOMIC_LLONG_LOCK_FREE == 2, "Lock-free audio counters required");
static _Atomic unsigned long long written, played, discard;
static int16_t samples[capacity];
// The callback owns the playout policy. Only snapshots cross threads.
static int buffering = 1;
static unsigned goal = 3 * tick, stable, starving;
static _Atomic unsigned queued, target_ms = 30, underruns, skipped;
static int configure(unsigned ms) {
    if (ms != 5 && ms != 10 && ms != 20) return 0;
    packet = ms * 48;
    preroll = goal = (ms == 5 ? 2 : ms == 10 ? 3 : 6) * tick;
    atomic_store(&target_ms, goal / 48);
    return 1;
}
static void snapshot(void) {
    const uint32_t stats[] = {atomic_load(&queued), atomic_load(&target_ms),
        atomic_load(&underruns), atomic_load(&skipped)};
    if (fwrite(stats, sizeof stats, 1, stdout) == 1) fflush(stdout);
}
static unsigned rate = 48000, phase;
static AudioUnit unit;
static AudioDeviceID target;

static void push(const int16_t *mono) {
    uint64_t end = atomic_load(&written);
    if (end - atomic_load(&played) + packet > capacity) {
        atomic_fetch_add(&skipped, packet);
        return;
    }
    // All writes are packet aligned, and the ring holds whole packets.
    memcpy(samples + end % capacity, mono, packet * sizeof(*mono));
    atomic_store(&written, end + packet);
}

static void fill(float *stereo, unsigned frames) {
    uint64_t start = atomic_load(&played);
    uint64_t floor = atomic_load(&discard);
    uint64_t end = atomic_load(&written);
    if (start < floor) { start = floor; buffering = 1; phase = stable = starving = 0; }
    // Limit accumulated delay after a TCP backlog. Skip only whole packets.
    if (end - start > 13 * tick) {
        unsigned trim = (unsigned)((end - start - goal) / packet) * packet;
        atomic_fetch_add(&skipped, trim);
        start += trim;
        phase = 0;
    }
    // Start playing again once the burst arrives. Build the rest of a
    // large safety margin gradually instead of padding the gap with silence.
    unsigned ceiling = preroll > 5 * tick ? preroll : 5 * tick;
    unsigned refill = goal > ceiling ? ceiling : goal;
    if (end - start >= refill) {
        buffering = 0;
        starving = 0;
    }
    // Give a recovered path 10 seconds before lowering the refill target.
    // Drain excess gradually using the resampler, without chopping words.
    if (!buffering && goal > preroll && (stable += frames) >= 10 * rate) {
        goal = goal > preroll + tick ? goal - tick : preroll;
        stable = 0;
    }
    unsigned step = 48000;
    if (end - start > goal + 2 * tick) step += 240;
    if (goal > preroll && end - start + tick < goal) step -= 480;
    unsigned i = 0;
    while (!buffering && i < frames && start < end) {
        // Match the existing device clock without changing global settings.
        float value = samples[start % capacity];
        if (phase && start + 1 < end) {
            value += (samples[(start + 1) % capacity] - value) * ((float)phase / rate);
        }
        value /= 32768.0f;
        phase += step;
        start += phase / rate;
        phase %= rate;
        if (start > end) start = end;
        stereo[2 * i] = stereo[2 * i + 1] = value;
        ++i;
    }
    if (i < frames) {
        if (!buffering) {
            atomic_fetch_add(&underruns, 1);
            if (goal < 8 * tick) goal += (goal < 7 * tick ? 2 : 1) * tick;
            stable = 0;
        }
        // Long gaps need more protection than a single late callback.
        if (starving || !buffering) {
            starving += frames - i;
            if (starving >= rate / 40) { goal = 9 * tick; starving = 0; }
        }
        memset(stereo + 2 * i, 0, (frames - i) * 2 * sizeof(float));
        buffering = 1;
    }
    atomic_store(&target_ms, goal / 48);
    atomic_store(&queued, (unsigned)(end - start) / 48);
    atomic_store(&played, start);
}

static OSStatus render(void *ctx, AudioUnitRenderActionFlags *flags,
                       const AudioTimeStamp *when, UInt32 bus, UInt32 count, AudioBufferList *out) {
    (void)ctx; (void)flags; (void)when; (void)bus;
    if (!out || out->mNumberBuffers != 1 || !out->mBuffers[0].mData ||
        out->mBuffers[0].mNumberChannels != 2 ||
        out->mBuffers[0].mDataByteSize < count * 2 * sizeof(float)) return kAudio_ParamError;
    fill(out->mBuffers[0].mData, count);
    return noErr;
}

static AudioDeviceID blackhole(void) {
    CFStringRef uid = CFSTR("BlackHole2ch_UID");
    AudioObjectPropertyAddress key = { kAudioHardwarePropertyTranslateUIDToDevice,
        kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
    AudioDeviceID device = kAudioObjectUnknown;
    UInt32 size = sizeof(device);
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &key, sizeof(uid), &uid,
                                   &size, &device) != noErr) return kAudioObjectUnknown;
    return device;
}

static unsigned deviceRate(void) {
    AudioObjectPropertyAddress key = { kAudioDevicePropertyNominalSampleRate,
        kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
    Float64 value = 0;
    UInt32 size = sizeof(value);
    if (AudioObjectGetPropertyData(target, &key, 0, NULL, &size, &value) != noErr ||
        !(value >= 8000 && value <= 768000)) return 0;
    return (unsigned)(value + 0.5);
}

static int routed(void) {
    AudioDeviceID current = kAudioObjectUnknown;
    UInt32 size = sizeof(current);
    return blackhole() == target && deviceRate() == rate &&
        AudioUnitGetProperty(unit, kAudioOutputUnitProperty_CurrentDevice,
            kAudioUnitScope_Global, 0, &current, &size) == noErr && current == target;
}

#define CHECK(call) do { OSStatus err = (call); if (err != noErr) { \
    fprintf(stderr, "Core Audio error %d at line %d\n", (int)err, __LINE__); return 1; \
} } while (0)

static int setup(void) {
    target = blackhole();
    if (target == kAudioObjectUnknown) {
        fputs("BlackHole 2ch not found. Install it and restart your Mac.\n", stderr);
        return 1;
    }
    rate = deviceRate();
    if (!rate) {
        fputs("Cannot read BlackHole sample rate. Check Audio MIDI Setup.\n", stderr);
        return 1;
    }
    AudioComponentDescription desc = { kAudioUnitType_Output, kAudioUnitSubType_HALOutput,
        kAudioUnitManufacturer_Apple, 0, 0 };
    AudioComponent component = AudioComponentFindNext(NULL, &desc);
    if (!component) return 1;
    CHECK(AudioComponentInstanceNew(component, &unit));
    CHECK(AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice,
        kAudioUnitScope_Global, 0, &target, sizeof(target)));
    AudioStreamBasicDescription format = {
        .mSampleRate = rate,
        .mFormatID = kAudioFormatLinearPCM,
        .mFormatFlags = kAudioFormatFlagsNativeFloatPacked,
        .mBytesPerPacket = 8, .mFramesPerPacket = 1, .mBytesPerFrame = 8,
        .mChannelsPerFrame = 2, .mBitsPerChannel = 32
    };
    CHECK(AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat,
        kAudioUnitScope_Input, 0, &format, sizeof(format)));
    AURenderCallbackStruct callback = { render, NULL };
    CHECK(AudioUnitSetProperty(unit, kAudioUnitProperty_SetRenderCallback,
        kAudioUnitScope_Input, 0, &callback, sizeof(callback)));
    CHECK(AudioUnitInitialize(unit));
    if (!routed()) return 1;
    return 0;
}

static int receive(void *dst, size_t length) {
    unsigned char *p = dst;
    while (length) {
        struct pollfd fd = { .fd = STDIN_FILENO, .events = POLLIN };
        int result = poll(&fd, 1, 1000);
        if (result < 0) return 0;
        if (!result) {
            if (!routed()) return 0;
            continue;
        }
        ssize_t n = read(STDIN_FILENO, p, length);
        if (n <= 0) return 0;
        p += n;
        length -= (size_t)n;
    }
    return 1;
}

static int selftest(void) {
    int16_t input[max_packet];
    float output[max_packet * 2];
    for (unsigned i = 0; i < packet; ++i) input[i] = i % 2 ? 16384 : -32768;
    push(input);
    fill(output, packet);
    if (output[1] != 0 || atomic_load(&played) != 0) return 1;
    push(input); push(input);
    for (int j = 0; j < 30; ++j) {
        fill(output, packet);
        for (unsigned i = 0; i < packet; ++i)
            if (output[2*i] != input[i] / 32768.0f || output[2*i+1] != output[2*i]) return 1;
        push(input);
    }
    atomic_store(&discard, atomic_load(&written));
    fill(output, packet);
    for (unsigned i = 0; i < packet * 2; ++i) if (output[i] != 0) return 1;
    rate = 44100;
    push(input); push(input); push(input);
    uint64_t before = atomic_load(&played);
    fill(output, 441);
    if (atomic_load(&played) - before != packet || phase != 0) return 1;
    rate = 96000;
    fill(output, 480);
    if (atomic_load(&played) - before != packet + 240 || phase != 0) return 1;
    // Exercise starvation, rebuffering, gradual recovery, overflow and mute.
    rate = 48000;
    atomic_store(&discard, atomic_load(&written));
    fill(output, packet);
    if (atomic_load(&underruns) != 0) return 1;
    for (int i=0; i<3; i++) push(input);
    for (int i=0; i<6; i++) fill(output, packet);
    if (atomic_load(&underruns) != 1 || atomic_load(&target_ms) != 90) return 1;
    for (int i=0; i<5; i++) push(input);
    for (int i=0; i<6100; i++) {
        fill(output, packet);
        push(input);
    }
    if (atomic_load(&target_ms) != 30 || atomic_load(&underruns) != 1) return 1;
    for (int i=0; i<17; i++) push(input);
    fill(output, packet);
    if (!atomic_load(&skipped) || atomic_load(&queued) > 30) return 1;
    atomic_store(&discard, atomic_load(&written));
    fill(output, packet);
    if (atomic_load(&queued) || atomic_load(&underruns) != 1) return 1;
    puts("Offline PCM, resampling, adaptive buffering, overload and mute checks passed.");
    return 0;
}

int wingsuit_audio(int argc, const char *argv[]) {
    if (argc == 2 && strcmp(argv[1], "--self-test") == 0) return selftest();
    if (argc == 2 && !strcmp(argv[1],"--eco")) configure(20);
    if (argc == 2 && !strcmp(argv[1],"--low")) configure(5);
    if (setup()) return 1;
    if (argc == 2 && strcmp(argv[1], "--check") == 0) {
        AudioObjectPropertyAddress key = { kAudioHardwarePropertyDefaultInputDevice,
            kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
        AudioDeviceID input = kAudioObjectUnknown;
        UInt32 size = sizeof(input);
        OSStatus result = AudioObjectGetPropertyData(kAudioObjectSystemObject, &key, 0, NULL, &size, &input);
        if (result == noErr && input == target) puts("BlackHole 2ch is the default input.");
        else puts("BlackHole 2ch is available. Select it in Sound → Input or in your receiving app.");
        return 0;
    }
    CHECK(AudioOutputUnitStart(unit));
    puts("READY");
    fflush(stdout);
    int16_t mono[max_packet];
    unsigned char type;
    unsigned messages = 0;
    while (receive(&type, 1)) {
        if (++messages % (48000 / packet) == 0 && !routed()) break;
        if (type == 2) snapshot();
        else if (type == 0) atomic_store(&discard, atomic_load(&written));
        else if (type == 1 && receive(mono, packet * sizeof(*mono))) push(mono);
        else break;
    }
    AudioOutputUnitStop(unit);
    AudioUnitUninitialize(unit);
    AudioComponentInstanceDispose(unit);
    return 0;
}
