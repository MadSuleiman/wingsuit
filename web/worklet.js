// Emit 5, 10 or 20 ms of little-endian mono PCM per message. The fractional source
// position carries across render blocks, including 44.1 kHz Safari contexts.
class Capture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const ms = options?.processorOptions?.frameMs
    this.size = 48 * ([5, 10, 20].includes(ms) ? ms : 10)
    this.step = sampleRate / 48000
    this.next = 0
    this.previous = 0
    this.reset()
    this.port.onmessage = event => {
      this.muted = event.data
      this.reset()
      this.previous = 0
      this.next = 0
    }
  }

  reset() {
    this.pcm = new Int16Array(this.size)
    this.index = 0
    this.peak = 0
  }

  process(inputs) {
    const mono = inputs[0]?.[0]
    if (this.muted || !mono?.length) return true
    for (const sample of mono) {
      while (this.next < 1) {
        const x = this.previous + (sample - this.previous) * this.next
        this.pcm[this.index++] = Math.max(-32768, Math.min(32767, Math.round(x * 32768)))
        this.peak = Math.max(this.peak, Math.abs(x))
        if (this.index === this.size) {
          const pcm = this.pcm.buffer
          this.port.postMessage({ pcm, peak: this.peak, at: currentTime }, [pcm])
          this.reset()
        }
        this.next += this.step
      }
      this.next -= 1
      this.previous = sample
    }
    // The connected output is left silent to avoid local feedback.
    return true
  }
}
registerProcessor('capture', Capture)
