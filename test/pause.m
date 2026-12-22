// Exercise the exact native parser without opening or controlling any app.
#define main controls_entry
#include "../controls/controls.m"
#undef main
#include <assert.h>

int main(void) {
    @autoreleasepool {
        assert([pauseState(@"Paused · 50% of weekly limit left") isEqual:@"weekly-left-50"]);
        assert([pauseState(@"Paused · 12% of 5‑hour limit left") isEqual:@"hourly-left-12"]);
        assert([pauseState(@"Paused at 86% weekly usage") isEqual:@"weekly-86"]);
        assert([pauseState(@"Paused at 100% 5-hour usage") isEqual:@"hourly-100"]);
        assert(!pauseState(@"Paused · 101% of weekly limit left"));
        assert(!pauseState(@"Paused · 50% of weekly limit left or continue anyway"));
        assert(!pauseState(@"Continue"));
        assert([pauseState(@"Weekly quota remaining: 35 % — Skydive is PAUSED") isEqual:@"weekly-left-35"]);
        assert([pauseState(@"Five hours: 42% consumed. Usage on hold") isEqual:@"hourly-42"]);
        assert([pauseState(@"Paused • weekly usage") isEqual:@"usage-pause"]);
        assert([pauseState(@"Session suspended — quota reached") isEqual:@"usage-pause"]);
        assert([pauseState(@"Paused · 25% of weekly limit") isEqual:@"usage-pause"]);
        assert([pauseState(@"Paused · 3.5% of weekly limit left") isEqual:@"usage-pause"]);
        assert([pauseState(@"Paused: 75% used, 25% left of weekly quota") isEqual:@"usage-pause"]);
        assert([pauseState(@"Paused · weekly usage and 5-hour usage: 10%") isEqual:@"usage-pause"]);
        assert(!pauseState(@"Weekly limit remaining: 35%"));
        assert(!pauseState(@"Paused for permission to share your screen"));
        assert(!pauseState(@"Upgrade to increase your weekly limit while paused"));
        assert(!pauseState(@"Not paused · weekly usage 40%"));
        assert([pauseState(@"Weekly usage limit reached") isEqual:@"usage-pause"]);
        assert(!pauseState(@"Paused: file size limit reached"));
        assert(!pauseState(nil));
    }
}
