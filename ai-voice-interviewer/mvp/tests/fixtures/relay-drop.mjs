// Loaded only by TC-27's private Node process. No live server, key or network is used.
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';

let run, ssh, forks=0, connections=0;
process.env.MINDHIRE_ONSITE_HOST = '192.0.2.10';
const messages=[];
fs.existsSync = name => String(name).endsWith('mindhire_onsite_ed25519');
fs.appendFileSync = () => {};
cp.fork = (file,args,{env}) => {
  forks++;
  run=env.MINDHIRE_ONSITE_RUN;
  const backend=new EventEmitter();
  backend.connected=true;
  backend.disconnect=()=>{ backend.connected=false; };
  backend.send=msg=>{
    messages.push(msg);
    if (msg.type==='ready') setImmediate(()=>ssh.close(255));
    else if (msg.online) setImmediate(()=>process.emit('SIGTERM'));
  };
  setImmediate(()=>backend.emit('message',{type:'listening',run}));
  return backend;
};
cp.spawn = (command,args) => {
  assert.equal(command,'ssh');
  assert.ok(args.includes('BatchMode=yes'));
  connections++;
  const child=new EventEmitter();
  child.pid=connections;
  child.exitCode=child.signalCode=null;
  child.close=code=>{child.exitCode=code;child.emit('close',code,null);};
  child.kill=()=>child.close(0);
  return ssh=child;
};
syncBuiltinESMExports();
globalThis.fetch=async url=>{
  if (url.endsWith('/api/health')) return {json:async()=>({})};
  if (url.endsWith('/onsite/status')) return {ok:true,text:async()=>'mindhire-edge-v1'};
  assert.ok(url.endsWith('/api/onsite-ready'));
  return {ok:true,json:async()=>({run})};
};
process.once('exit',()=>{
  assert.equal(forks,1);
  assert.equal(connections,2);
  assert.deepEqual(messages.map(m=>[m.type,m.online]),[['ready',true],['relay',false],['relay',true]]);
  assert.ok(messages.every(m=>m.run===run && m.endsAt===messages[0].endsAt));
  assert.ok(messages[0].endsAt>Date.now());
  assert.equal(ssh.exitCode,0);
});
