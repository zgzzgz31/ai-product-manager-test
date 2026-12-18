// Runs on the presenter's PC. The relay never needs this project or its .env.
import { fork, spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';

const here = fileURLToPath(new URL('.', import.meta.url));
const hostFile = resolve(here, '.onsite-host');
const serverIp = process.env.MINDHIRE_ONSITE_HOST?.trim() ||
  (existsSync(hostFile) ? readFileSync(hostFile, 'utf8').trim() : '');
const publicOrigin = 'https://' + serverIp;
const hrPort = 3188;
const candidatePort = 3189;
const remotePort = 13089;
const onsiteKey = resolve(homedir(), '.ssh', 'mindhire_onsite_ed25519');
const run = randomUUID();
const data = resolve(here,'onsite-data',run);
let backend, tunnel, deadline, stopWatcher, stopped = false;
let endsAt = 0;
const duration = 2 * 60 * 60 * 1000;

function report(message) {
  const line = '[' + new Date().toLocaleString('zh-CN', {hour12:false}) + '] ' + message;
  console.log(line);
  try { appendFileSync(resolve(data,'relay.log'),line+'\n'); } catch { /* backend may not have started */ }
}

function stop(code, message) {
  if (stopped) return;
  stopped = true;
  clearTimeout(deadline);
  clearInterval(stopWatcher);
  if (message) report(message);
  if (tunnel?.pid && tunnel.exitCode === null) tunnel.kill();
  if (backend?.connected) backend.disconnect();
  process.exitCode = code;
}

function requireTrustedTransport() {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('请恢复系统证书校验后再启动。');
}

function checkHost(host) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host)) {
    throw Error('请在 mvp/.onsite-host 或 MINDHIRE_ONSITE_HOST 中配置受信任的服务器地址，不含协议、端口或路径。');
  }
}

export function makeForwardArgs(user, port, host = serverIp) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(user)) throw Error('请填写 SSH 用户名，不含主机名、密码或空格。');
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw Error('SSH 端口无效。');
  checkHost(host);
  return ['-F','none','-N','-T','-a','-x','-o','ExitOnForwardFailure=yes',
    '-o','StrictHostKeyChecking=yes','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3',
    '-o','ConnectTimeout=10','-p',String(port),'-R','127.0.0.1:' + remotePort + ':127.0.0.1:' + candidatePort,
    user + '@' + host];
}

export function makeOnsiteKeyArgs(host = serverIp) {
  const args = makeForwardArgs('mindhire-demo', '22', host);
  // Use just this identity. Never prompt for, or fall back to, a server password.
  args.splice(-1, 0, '-i', onsiteKey, '-o','IdentitiesOnly=yes','-o','IdentityAgent=none',
    '-o','BatchMode=yes','-o','PreferredAuthentications=publickey','-o','PasswordAuthentication=no');
  return args;
}

async function checkEdge() {
  checkHost(serverIp);
  requireTrustedTransport();
  const resp = await fetch(publicOrigin + '/onsite/status', {signal:AbortSignal.timeout(6500),redirect:'error'});
  if (!resp.ok || (await resp.text()).trim() !== 'mindhire-edge-v1') throw Error('入口尚未配置，或当前 HTTPS 站点不匹配。');
  console.log('HTTPS 证书与入口标记正常。');
}

async function startBackend() {
  const env = {...process.env, PORT:String(hrPort), MINDHIRE_CANDIDATE_ORIGIN:publicOrigin,
    MINDHIRE_TLS_CERT:'', MINDHIRE_TLS_KEY:'', MINDHIRE_CANDIDATE_PORT:String(candidatePort),
    MINDHIRE_DATA_DIR:data, MINDHIRE_INVITE_HOURS:'2', MINDHIRE_ONSITE_RUN:run};
  console.log('本场面评保存在本机目录 ' + data);
  backend = fork(resolve(here,'server.mjs'),[],{cwd:here,env,stdio:['ignore','inherit','inherit','ipc']});
  await new Promise((ready, fail) => {
    const timer = setTimeout(()=>fail(Error('本地候选人入口启动超时。')),10000);
    backend.on('message', msg => {
      if (msg?.type === 'listening' && msg.run === run) { clearTimeout(timer); ready(); }
    });
    backend.once('error', err => {clearTimeout(timer);fail(err);});
    backend.once('exit', (code,signal) => {
      clearTimeout(timer);
      const msg = '工作台进程已退出（' + (signal || code) + '）。请检查本机 3188 和 3189 端口与启动日志。';
      if (!stopped) stop(1,msg);
      fail(Error(msg));
    });
  });
}

async function currentRun() {
  try {
    const r = await fetch('http://127.0.0.1:'+hrPort+'/api/health',{redirect:'error',signal:AbortSignal.timeout(2000)});
    const id = (await r.json()).onsite?.run;
    if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) return id;
  } catch { /* No local onsite server. */ }
}

// A reconnect repairs transport only. The backend, invitations and cutoff stay unchanged.
async function maintainRelay(args,useKey) {
  let retries = 0;
  while (!stopped) {
    if (endsAt && Date.now() >= endsAt) return stop(0,'本次两小时体验已结束。');
    const child = tunnel = spawn('ssh',args,{stdio:useKey ? ['ignore','inherit','inherit'] : 'inherit',windowsHide:useKey});
    const closed = new Promise(resolve => {
      child.once('error',err=>stop(1,'无法运行 OpenSSH（'+err.code+'）。'));
      child.once('close',(code,signal)=>resolve(signal || '退出码 '+code));
    });
    let connected = false, misses = 0;
    const startupUntil = Date.now() + 90000;
    let interval;
    while (!stopped && child.exitCode === null && !child.signalCode) {
      let verified = false;
      try {
        const r = await fetch(publicOrigin+'/api/onsite-ready',{signal:AbortSignal.timeout(3500),redirect:'error',cache:'no-store'});
        verified = r.ok && (await r.json()).run === run;
      } catch { /* Startup and network changes can temporarily interrupt the public route. */ }
      if (stopped || child.exitCode !== null || child.signalCode) break;
      if (verified) {
        if (!connected) {
          const first = !endsAt;
          if (first) {
            endsAt = Date.now()+duration;
            deadline = setTimeout(()=>stop(0,'本次两小时体验已结束。'),duration);
          }
          connected = true;
          retries = 0;
          backend.send({type:first?'ready':'relay',run,endsAt,online:true});
          report((first?'现场入口验证通过。打开 http://127.0.0.1:'+hrPort+' 生成专属二维码。':'现场转发已恢复，原场次及有效二维码保留。')+
            ' 本场截止 '+new Date(endsAt).toLocaleTimeString('zh-CN',{hour12:false})+'，按 Ctrl+C 或双击「停止现场体验」结束。');
        }
        misses = 0;
      } else if (connected && ++misses >= 2) {
        report('连续两次未验证到本场公网入口。');
        child.kill();
        break;
      } else if (!connected && Date.now() >= startupUntil) {
        child.kill();
        break;
      }
      const wait = new Promise(resolve => { interval=setTimeout(()=>resolve(false),verified ? 15000 : 1500); });
      const ended = await Promise.race([closed,wait]);
      clearTimeout(interval);
      if (ended) break;
    }
    const reason = await closed;
    if (stopped) return;
    if (!endsAt || !useKey) return stop(1,'现场转发未建立或已断开（'+reason+'）。请检查 SSH 提示与服务器转发配置。');
    backend.send({type:'relay',run,endsAt,online:false});
    const seconds = Math.min(30,2 ** Math.min(5,++retries));
    report('转发中断（'+reason+'），工作台仍在运行，'+seconds+' 秒后重连。');
    await delay(seconds*1000,undefined,{ref:false});
  }
}

async function start() {
  if (process.argv.includes('--check')) return checkEdge();
  const active = await currentRun();
  if (process.argv.includes('--stop')) {
    if (!active) return console.log('本机没有正在运行的现场体验。');
    writeFileSync(resolve(here,'onsite-data',active,'stop.request'),'stop');
    return console.log('已请求关闭本场体验。');
  }
  if (active) return console.log('现场工作台已在运行，请打开 http://127.0.0.1:'+hrPort+' 。没有重新生成场次。');
  console.log('正在验证服务器的 HTTPS 入口。未通过时不会启动转发。');
  await checkEdge();
  if (stopped) return;
  const useKey = !process.argv.includes('--manual') && existsSync(onsiteKey);
  let args;
  if (useKey) {
    console.log('使用本机现场专用密钥，账号 mindhire-demo。');
    args = makeOnsiteKeyArgs();
  } else {
    const cli = createInterface({input:process.stdin,output:process.stdout});
    try {
      const user = (await cli.question('服务器 SSH 用户名（不填密码）：')).trim();
      const port = (await cli.question('服务器 SSH 端口（回车使用 22）：')).trim() || '22';
      args = makeForwardArgs(user,port);
    } finally {cli.close();}
  }
  if (stopped) return;
  await startBackend();
  if (stopped) return;
  console.log(useKey ? '正在验证免密转发，无需输入密码。' : '正在建立候选人转发。SSH 如需密码，请在此窗口输入。');
  stopWatcher = setInterval(()=>{
    if (existsSync(resolve(data,'stop.request'))) stop(0,'已手动停止现场演示。');
    else if (endsAt && Date.now()>=endsAt) stop(0,'本次两小时体验已结束。');
  },1000);
  return maintainRelay(args,useKey);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const sig of ['SIGINT','SIGTERM','SIGHUP']) process.once(sig,()=>stop(0,'已停止现场演示。'));
  start().catch(err=>{
    const detail = err.cause?.code || err.message;
    stop(1,'现场模式未启动（' + detail + '）。请先按 docs/07 检查服务器。原「启动演示.bat」仍可单机使用。');
  });
}
