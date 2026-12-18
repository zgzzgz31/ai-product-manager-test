// The browser supplies a voice choice, never an upstream URL or credentials.
export const QWEN_MODEL = 'qwen-audio-3.1-tts-flash';
export const QWEN_VOICES = [
  { id: 'xieshurou_v3.1', label: '谢舒柔 · 柔和知性女声', fallback: 'zh-CN-XiaoxiaoNeural' },
  { id: 'xuyuyuan_v3.1', label: '许玉远 · 成熟专业女声', fallback: 'zh-CN-XiaoxiaoNeural' },
  { id: 'longze_v3.1', label: '龙泽 · 温暖自然男声', fallback: 'zh-CN-YunxiNeural' },
];
const url = 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
const instruction = '请用自然亲切的普通话，像招聘经理一对一电话沟通，语气放松、专业，短暂停顿，避免播音腔。';

// The mobile player needs a single complete clip. Never play or cache a partial SSE response.
async function requestSpeech(fetchImpl, apiKey, text, voice, rate) {
  const response = await fetchImpl(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4800),
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
      'X-DashScope-SSE': 'enable',
    },
    body: JSON.stringify({
      model: QWEN_MODEL,
      input: { text, voice, format: 'mp3', sample_rate: 24000, rate, instruction },
    }),
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel();
    throw Error('qwen_http_' + response.status);
  }
  const chunks = [];
  let complete = false;
  for (const line of (await response.text()).split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const {output, code} = JSON.parse(line.slice(5));
    if (code || !output) throw Error('qwen_synthesis_failed');
    if (output.audio?.data) chunks.push(Buffer.from(output.audio.data, 'base64'));
    if (output.finish_reason === 'stop') {
      complete = true;
      break;
    }
  }
  const mp3 = Buffer.concat(chunks);
  if (!complete || mp3.length < 512 ||
      (mp3.toString('ascii',0,3) !== 'ID3' && !(mp3[0] === 255 && (mp3[1] & 224) === 224))) {
    throw Error('qwen_incomplete_audio');
  }
  return mp3;
}

export function createVoiceService({apiKey, edge, fetchImpl = fetch}) {
  const cache = new Map();
  const pending = new Map();
  let bytes = 0, failures = 0, retryAt = 0;
  async function synthesize({text, voice, rate, pitch}) {
    const selected = QWEN_VOICES.find(v => v.id === voice);
    if (apiKey && selected) {
      const speed = /^[+-]\d{1,2}%$/.test(rate) ? Math.max(0.92, Math.min(1.14, (100 + parseInt(rate, 10)) / 100)) : 1.04;
      const key = JSON.stringify([voice, speed, text]);
      if (cache.has(key)) {
        const audioBuffer = cache.get(key);
        cache.delete(key);
        cache.set(key, audioBuffer);
        return {engine: QWEN_MODEL, voice, audioBuffer, cached:true};
      }
      if (pending.has(key)) return pending.get(key);
      if (Date.now() >= retryAt) {
        const request = requestSpeech(fetchImpl, apiKey, text, voice, speed).then(audioBuffer => {
          failures = retryAt = 0;
          cache.set(key, audioBuffer);
          bytes += audioBuffer.length;
          while (cache.size > 80 || bytes > 12 * 1024 * 1024) {
            const oldest = cache.keys().next().value;
            bytes -= cache.get(oldest).length;
            cache.delete(oldest);
          }
          return {engine: QWEN_MODEL, voice, audioBuffer, cached:false};
        }).catch(() => {
          // Keep provider messages and credentials out of logs and HTTP responses.
          if (++failures >= 2) retryAt = Date.now() + 20000;
          return edgeClip(selected.fallback);
        }).finally(() => pending.delete(key));
        pending.set(key, request);
        return request;
      }
    }
    return edgeClip(selected?.fallback || voice);

    async function edgeClip(edgeVoice) {
      const key = JSON.stringify(['edge',edgeVoice,rate,pitch,text]);
      if (!pending.has(key)) {
        const request = edge.synthesize({text,voice:edgeVoice,rate,pitch})
          .then(result=>({...result,engine:'edge-tts'}))
          .finally(()=>pending.delete(key));
        pending.set(key,request);
      }
      return pending.get(key);
    }
  }
  return {synthesize, enabled:Boolean(apiKey)};
}
