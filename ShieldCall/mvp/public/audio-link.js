// Optional person-to-person browser audio. Both sides have to opt in for this call.
window.makeAudioLink = function makeAudioLink(initiator, send, status, session, onLevel) {
  let pc, stream, deadline, generation=0, ready=false, pending=[], remote;
  let local, context, processor, watchdog, lastAudio, localLive=false, waiting=false;
  let meterCtx, meterRaf;
  const stopMeter=()=>{
    if(meterRaf){cancelAnimationFrame(meterRaf);meterRaf=null;}
    if(meterCtx){meterCtx.close().catch(()=>{});meterCtx=null;}
    if(onLevel) onLevel(0);
  };
  const startMeter=(mediaStream)=>{
    stopMeter();
    if(!onLevel || !mediaStream) return;
    try{
      const AC=window.AudioContext||window.webkitAudioContext;
      if(!AC) return;
      meterCtx=new AC();
      const src=meterCtx.createMediaStreamSource(mediaStream);
      const an=meterCtx.createAnalyser();
      an.fftSize=256;
      src.connect(an);
      const buf=new Uint8Array(an.frequencyBinCount);
      const loop=()=>{
        if(!meterCtx) return;
        an.getByteTimeDomainData(buf);
        let sum=0;
        for(let i=0;i<buf.length;i++){const v=(buf[i]-128)/128;sum+=v*v;}
        onLevel(Math.min(1,Math.sqrt(sum/buf.length)*4.2));
        meterRaf=requestAnimationFrame(loop);
      };
      loop();
    }catch{}
  };
  const stopLocal=()=>{
    if(local) { local.onmessage=null;local.close(); }
    if(processor) {processor.port.onmessage=null; processor.disconnect();}
    if(context)context.close().catch(()=>{});
    clearInterval(watchdog);
    local=null;context=null;processor=null;localLive=false;
  };
  const close=(label='')=>{
    generation++;waiting=false;
    stopMeter();
    stopLocal();
    clearTimeout(deadline);
    if(pc) { pc.onconnectionstatechange=null; pc.close(); }
    pc=null;
    if(stream) stream.getTracks().forEach(t=>t.stop());
    if(remote) { remote.pause(); remote.srcObject=null; }
    remote=null; stream=null; pending=[]; ready=false;
    status(label,false);
  };
  const fail=()=>{close('语音未接通，可继续打字'); send('rtc_exit');};
  // Keep real-time audio off the HTTP server. Two tabs in the same profile can
  // exchange samples locally even if the browser provides no usable ICE path.
  async function tryLocal(id,audio) {
    if (!window.BroadcastChannel || !window.AudioWorkletNode || !session()) return;
    const ctx=context=new AudioContext({sampleRate:48000});
    await Promise.all([ctx.resume(),ctx.audioWorklet.addModule('/pcm-bridge.js')]);
    if(id!==generation || ctx!==context || pc?.connectionState==='connected')return;
    const channel=local=new BroadcastChannel('shield-voice-'+session());
    const node=processor=new AudioWorkletNode(ctx,'shield-local-duplex',{outputChannelCount:[1]});
    node.port.onmessage=({data})=>{
      if (localLive && local===channel)channel.postMessage(data);
    };
    channel.onmessage=({data})=>{
      if(channel!==local || id!==generation)return;
      if (data==='join' || data==='accept') {
        if(data==='join')channel.postMessage('accept');
        if(localLive)return;
        localLive=true; lastAudio=Date.now();
        if(pc){pc.onconnectionstatechange=null;pc.close();pc=null;}
        if(remote){remote.pause();remote.srcObject=null;remote=null;}
        ctx.createMediaStreamSource(audio).connect(node).connect(ctx.destination);
        watchdog=setInterval(()=>{if(Date.now()-lastAudio>5000)fail();},1000);
        status('同机已配对，等待双向音频',true);
      } else if(localLive && data instanceof Float32Array){
        if(deadline){clearTimeout(deadline);deadline=null;status('同机原声已连接 · 不录音',true);}
        lastAudio=Date.now();node.port.postMessage(data);
      }
    };
    channel.postMessage('join');
  }
  async function enable() {
    if(stream||waiting)return;
    waiting=true;
    const id=++generation;
    status('等待麦克风授权…',true);
    try {
      const audio=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true},video:false});
      if(generation!==id){audio.getTracks().forEach(t=>t.stop());return;}
      waiting=false; stream=audio;
      startMeter(audio);
      tryLocal(id,audio).catch(()=>{if(id===generation)stopLocal();});
      const conn=pc=new RTCPeerConnection({iceServers:[]});
      conn.onicecandidate=e=>{if(e.candidate && conn===pc) send('rtc_ice',{candidate:e.candidate.toJSON()});};
      conn.ontrack=e=>{
        if(pc!==conn)return;
        remote=new Audio();
        remote.srcObject=e.streams[0];
        remote.play().catch(()=>{if(pc===conn)status('浏览器阻止播音，请允许后重试',true);});
      };
      conn.onconnectionstatechange=()=>{
        if(pc!==conn)return;
        if(conn.connectionState==='connected') { stopLocal();clearTimeout(deadline);status('浏览器原声已连接 · 不录音',true); }
        if(['failed','disconnected','closed'].includes(conn.connectionState)) fail();
      };
      for(const track of audio.getTracks()) {
        conn.addTrack(track,audio);
        track.onended=()=>{if(id===generation)fail();};
      }
      status('已开麦，等待对方开启原声',true);
      deadline=setTimeout(()=>{if(pc===conn)fail();},30000);
      await send('rtc_ready');
      if(ready && initiator && pc===conn) await offer(conn);
    } catch { if(id===generation && !localLive) fail(); }
  }
  async function offer(conn) {
    if(conn.started)return;
    conn.started=true;
    await conn.setLocalDescription(await conn.createOffer());
    if(pc===conn) await send('rtc_desc',{description:conn.localDescription.toJSON()});
  }
  async function receive(type,p) {
    const conn=pc;
    try {
      if(type==='rtc_exit') { close('对方已退出原声，可继续打字'); return; }
      if(localLive)return;
      if(type==='rtc_ready'){
        ready=true;
        if(!conn)status('对方请求原声通话，点击开启',false);
        else if(initiator) await offer(conn);
        return;
      }
      if(!conn)return;
      if(type==='rtc_ice'){
        if(!conn.remoteDescription)pending.push(p.candidate);
        else await conn.addIceCandidate(p.candidate);
      } else if(type==='rtc_desc' && p.description?.type===(initiator?'answer':'offer')){
        await conn.setRemoteDescription(p.description);
        for(const c of pending.splice(0)) await conn.addIceCandidate(c);
        if(!initiator) {
          await conn.setLocalDescription(await conn.createAnswer());
          if(pc===conn) await send('rtc_desc',{description:conn.localDescription.toJSON()});
        }
      }
    } catch { if(conn && conn===pc)fail(); }
  }
  window.addEventListener('pagehide',()=>close());
  return {receive,close,toggle:()=>{if(stream||waiting){close('原声已关闭');send('rtc_exit');}else enable();}};
};
