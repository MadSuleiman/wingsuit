"""Run each 10 s profile at 16 different output callback phases."""
import statistics
import subprocess
import tempfile

with tempfile.TemporaryDirectory() as tmp:
    exe = tmp + '/replay'
    subprocess.run(['clang', '-O2', 'test/replay.c', '-framework', 'AudioToolbox',
                    '-framework', 'CoreAudio', '-framework', 'CoreFoundation', '-o', exe], check=True)
    for ms in [20,10,5]:
        for profile, name in enumerate(['local', 'wifi', 'stalls']):
            runs = [list(map(float, subprocess.check_output([exe, str(profile), str(offset), str(ms)]).split()))
                    for offset in range(0, 512, 32)]
            median, p95, gaps, missing = map(statistics.mean, zip(*runs))
            print(f'{ms} ms {name}: mean median {median:.1f} ms, mean p95 {p95:.1f} ms, '
                  f'{gaps:.2f} gaps, {missing:.2f} missing markers per run')
