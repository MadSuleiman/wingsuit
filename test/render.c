// Test only. Exercise the production ring without opening a device.
#include "../audio.c"
#include <time.h>
static double now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_REALTIME, &t);
    return (double)t.tv_sec * 1000 + t.tv_nsec / 1e6;
}
int main(int argc,char **argv) {
    if (argc != 2 || !configure(atoi(argv[1]))) return 2;
    int16_t pcm[packet];
    float block[1024];
    double next = now_ms();
    int last = 0;
    while (fread(pcm, sizeof pcm, 1, stdin)) {
        double now = now_ms();
        // Advance the device clock to just before each actual arrival.
        while (next <= now) {
            fill(block, 512);
            for (int i=0; i<512; i++) {
                int id=(int)(block[2*i]*32768);
                if (id && id!=last) {
                    printf("%d %.3f\n",id,next+i/48.);
                    last=id;
                }
            }
            next += 512/48.;
        }
        push(pcm);
    }
    return 0;
}
