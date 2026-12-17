// 1024 mono samples per message. Keep only a short playback queue in RAM.
class LocalDuplex extends AudioWorkletProcessor {
  constructor() {
    super();
    this.packet = new Float32Array(1024);
    this.idx = 0;
    this.queue = [];
    this.offset = 0;
    this.port.onmessage = ({data}) => {
      if (!(data instanceof Float32Array) || !data.length) return;
      if (this.queue.length >= 6) { this.queue.shift(); this.offset = 0; }
      this.queue.push(data);
    };
  }
  process(inputs, outputs) {
    const input=inputs[0]?.[0], out=outputs[0]?.[0];
    if (input) for (const sample of input) {
      this.packet[this.idx++]=sample;
      if (this.idx===this.packet.length) {
        this.port.postMessage(this.packet);
        this.idx=0;
      }
    }
    if (out) for (let i=0;i<out.length && this.queue.length;i++) {
      out[i]=this.queue[0][this.offset++];
      if (this.offset===this.queue[0].length) { this.offset=0; this.queue.shift(); }
    }
    return true;
  }
}
registerProcessor('shield-local-duplex', LocalDuplex);
