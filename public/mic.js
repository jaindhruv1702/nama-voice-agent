// Runs on the audio thread: turns microphone sound into 16-bit samples, about 10 chunks a second.
class Mic extends AudioWorkletProcessor {
  buffer = new Int16Array(1600);
  used = 0;
  process([[samples]]) {
    for (const s of samples ?? []) {
      this.buffer[this.used++] = Math.max(-1, Math.min(1, s)) * 32767;
      if (this.used === this.buffer.length) {
        this.port.postMessage(this.buffer.slice().buffer);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('mic', Mic);
