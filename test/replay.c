// Deterministic simulation. Timings in 48 kHz samples. Include the actual
// producer and render callback logic, with no audio device or network access.
#include "../audio.c"
#include <math.h>
#define COUNT 1000
static int delays[COUNT];
static int cmp(const void *a,const void *b) { return *(const int *)a-*(const int *)b; }
int main(int argc,char **argv) {
    if (argc != 4 || !configure(atoi(argv[3]))) return 2;
    int profile=atoi(argv[1]), tick=atoi(argv[2]), last=0, missing=0, gaps=0, count=0;
    int16_t in[packet];
    float out[1024];
    for (int n=0;n<48*10300;n+=packet) {
        int t=(n+packet)/48;
        // Worklet emits complete packets on the next 128-sample render quantum.
        int arrival=((n+packet+127)/128)*128;
        if (profile) arrival+=840+(int)(144*sin(t/41.));
        if (profile==2 && t>100 && t%2500<70) arrival+=(70-t%2500)*48;
        if (arrival<last) arrival=last;
        last=arrival;
        while (tick<=arrival) {
            fill(out,512);
            for(int i=0;i<512;i++) {
                int marker=(int)(out[2*i]*32768);
                if(marker<=0 || marker>COUNT || delays[marker-1]) continue;
                int dt=tick+i-(marker-1)*480;
                if(marker>1 && delays[marker-2] && dt-delays[marker-2]>48) gaps++;
                delays[marker-1]=dt;
            }
            tick+=512;
        }
        for(int i=0;i<packet;i++) in[i]=(n+i)/480+1;
        push(in);
    }
    for(int i=0;i<COUNT;i++) if(!delays[i]) missing++; else count++;
    if(!count) return 1;
    qsort(delays,COUNT,sizeof(int),cmp);
    printf("%.2f %.2f %d %d\n",delays[missing+count/2]/48.,delays[missing+count*95/100]/48.,gaps,missing);
}
