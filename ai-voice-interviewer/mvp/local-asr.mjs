import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));
const python = join(root, '.asr', 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const unavailable = '演示电脑的语音识别暂不可用，请稍后点“点击说话”重试。';
const buffers = new Map();
const jobs = new Map();
let worker, ready = false, active, startTimer;

export function asrReady() { return ready; }
export function startAsr() {
  if (worker || !existsSync(python) || process.env.MINDHIRE_DISABLE_ASR === '1') return;
  const proc = worker = spawn(python, ['-B', '-u', join(root, 'asr_worker.py')], {
    cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    env: {SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, PYTHONUTF8: '1'},
  });
  function failed() {
    if (worker !== proc) return;
    ready = false;
    worker = null;
    clearTimeout(startTimer);
    if (active) clearTimeout(active.timer);
    active = null;
    for (const job of jobs.values()) job.resolve({status:503, error:unavailable});
    jobs.clear();
    for (const key of buffers.keys()) discardAudio(key);
    if (proc.pid && proc.exitCode === null) proc.kill();
    console.warn('电脑语音识别未就绪，请运行 setup_asr.py 检查配置。');
  }
  startTimer = setTimeout(failed, 25000);
  proc.on('error', failed);
  proc.on('exit', failed);
  proc.stdin.on('error', failed);
  createInterface({input:proc.stdout}).on('line', line => {
    if (worker !== proc) return;
    let result;
    try { result = JSON.parse(line); } catch { return failed(); }
    if (result.ready) {
      clearTimeout(startTimer);
      ready = true;
      console.log('中文语音识别已就绪 · 演示电脑本地转写');
      return;
    }
    if (!active) return failed();
    clearTimeout(active.timer);
    jobs.delete(active.key);
    const text = String(result.text || '').trim();
    active.resolve(result.error ? {status:503,error:unavailable} :
      /[\p{L}\p{N}]/u.test(text) ? {status:200,text} : {status:422,error:'没听清这句话，请靠近麦克风再说一次。'});
    active = null;
    pump();
  });
  function pump() {
    if (active || !jobs.size || !ready) return;
    active = jobs.values().next().value;
    active.timer = setTimeout(failed, 14000);
    proc.stdin.write(active.payload + '\n');
    delete active.payload;
  }
  proc.pump = pump;
}

export function discardAudio(key) {
  const buf = buffers.get(key);
  if (buf) clearTimeout(buf.timer);
  buffers.delete(key);
  for (const id of [key, 'preview:'+key]) {
    const job = jobs.get(id);
    if (!job) continue;
    job.resolve({status:409,error:'本次收音已取消。'});
    if (active !== job) jobs.delete(id);
  }
}

function recognize(key, audio) {
  if (audio.length < 4800) return {status:422,error:'声音太短，请说一句完整的话。'};
  return new Promise(resolve => {
    jobs.set(key, {key, payload:audio.toString('base64'), resolve});
    worker.pump();
  });
}

// Single channel, signed little-endian PCM at 16 kHz. Every JSON request fits
// the relay's 64 KiB memory buffer. Nothing is added to the invitation file.
export async function audioChunk(key, {batch, seq, pcm, final, preview = false}) {
  if (typeof batch !== 'string' || !/^[a-f0-9]{24}$/.test(batch) ||
      !Number.isInteger(seq) || seq < 0 || seq > 80 || typeof final !== 'boolean' ||
      typeof pcm !== 'string' || !pcm.length || pcm.length > 56000 || pcm.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(pcm)) return {status:400, error:'语音片段格式无效。'};
  const bytes = Buffer.from(pcm, 'base64');
  if (bytes.length % 2 || !bytes.length || (!final && preview !== true && bytes.length !== 40000)) {
    return {status:400, error:'语音片段长度无效。'};
  }
  if (!ready) { startAsr(); return {status:503, error:unavailable}; }
  // A preview is a read-only snapshot of the acknowledged prefix and an unsent
  // tail. Don't advance seq, consume the batch, or queue previews behind real work.
  if (preview === true) {
    if (final || bytes.length > 40000) return {status:400,error:'预览片段无效。'};
    const buf = buffers.get(key);
    if (seq && (!buf || batch !== buf.batch || buf.parts.length !== seq)) {
      return {status:409,error:'预览已过期。'};
    }
    if (active || jobs.size) return {status:200,preview:true};
    // At most ten seconds of acknowledged speech plus this tail. Long answers
    // keep their full ordered buffer for the final decode, even on a slow CPU.
    const windowParts = 8;
    const audio = seq ? Buffer.concat([...buf.parts.slice(-windowParts),bytes]) : bytes;
    const result = await recognize('preview:'+key, audio);
    return {status:200,preview:true,partial:seq > windowParts,text:result.text || ''};
  }
  if (jobs.has(key) || jobs.size >= 4 || (buffers.size >= 8 && !buffers.has(key))) {
    return {status:429, error:'转写繁忙，请稍后重试。'};
  }
  if (seq === 0) {
    discardAudio(key);
    buffers.set(key, {batch, parts:[]});
  }
  const buf = buffers.get(key);
  if (!buf || buf.batch !== batch || seq !== buf.parts.length) {
    return {status:409, error:'收音中断，请重新说一遍。'};
  }
  clearTimeout(buf.timer);
  buf.parts.push(bytes);
  if (!final) {
    buf.timer = setTimeout(() => discardAudio(key), 25000).unref();
    return {status:200, received:seq};
  }
  buffers.delete(key);
  return recognize(key, Buffer.concat(buf.parts));
}
