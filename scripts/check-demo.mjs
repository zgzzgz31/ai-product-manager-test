// Run with node scripts/check-demo.mjs. Isolate test data and disable external inference.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shield-eval-'));
process.env.SHIELDCALL_TEST='1';
process.env.SHIELDCALL_PREWARM='0';
process.env.SHIELDCALL_DATA_DIR=dir;
process.env.PORT='0';
const {server}=await import('../mvp/server.mjs');
if(!server.listening) await new Promise(resolve=>server.once('listening',resolve));
const base='http://127.0.0.1:'+server.address().port;
async function post(url,body){
  const response=await fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await response.json();
  assert.equal(result.ok,true,JSON.stringify(result));
  return result.data||result;
}
try{
  const network = await (await fetch(base+'/api/network')).json();
  assert.equal(server.address().address, '127.0.0.1');
  assert.equal(network.port, server.address().port);
  assert.equal(network.localCallerUrl, 'http://localhost:'+network.port+'/caller');
  assert.equal(network.lanCallerUrl, '');
  assert.equal(network.sessionPin, '');
  const result=await post('/api/eval/run',{forceLocalEngine:true});
  console.log('Regression',result.passed+'/'+result.total,'critical', result.criticalFalseKills+'/'+result.criticalTotal, 'turns',result.totalTurns);
  for(const item of result.results.filter(t=>!t.passed)) console.error(item.id,item.name,item.actualIntent,item.actualRisk,item.shouldHangup,item.reply,item.trace);
  const phone='010-0000-1010';
  const msg='您好，我是青禾科技的招聘负责人，想把产品经理的复试改到周五上午十点，能请本人接一下吗？';
  const text=['对方：'+msg,'本人：周五上午十点我参加不了，请改到下周二下午三点，麻烦发邮件确认。','对方：好的，改为下周二下午三点，我发邮件给您，不用回电话。'].join('\n');
  const report=await post('/api/import',{phone,text});
  assert.doesNotMatch(JSON.stringify(report.meetingMinutes.bulletPoints),/关键提取信息|人工接管/);
  assert.equal(report.source,'import');
  assert.equal(report.tookOver,false);
  assert.equal((await (await fetch(base+'/api/history')).json()).items.length,0);
  assert.match(report.meetingMinutes.oneLineSummary,/双方已确认.*下周二下午三点/);
  assert.equal(report.meetingMinutes.extractedEntities.filter(e=>e.type==='时间').length,1);
  assert.equal(report.callbackDecision.status,'no_callback');
  assert.ok(report.meetingMinutes.actionItems.some(a=>a.includes('邮件')));
  const changed=await post('/api/import',{phone,text:'对方：明天下午三点面试可以吗？\n我：明天参加不了，先别定。'});
  assert.ok(!changed.meetingMinutes.extractedEntities.some(e=>e.type==='时间'));
  const disguised=await post('/api/import',{phone,text:'来电方：这里是招聘中心，想确认明天复试时间。\n来电方：需要先交押金，财务会退还。'});
  assert.equal(disguised.intentClassification.riskLevel,'fraud');
  assert.match(disguised.evidence,/先谈招聘，随后.*预付/);
  assert.match(disguised.callerIdentity.label,/招聘/);
  assert.equal(disguised.callbackDecision.status,'no_callback');
  assert.ok(disguised.meetingMinutes.bulletPoints.some(s=>s.includes('押金')));
  assert.doesNotMatch(JSON.stringify(disguised.meetingMinutes),/已拦截挂断|同意办理/);
  const blank=await post('/api/ai/summarize',{source:'bridge',transcript:[],callerInfo:{phone}});
  assert.match(blank.meetingMinutes.oneLineSummary,/未采集/);
  assert.equal(blank.callbackDecision.status,'optional');
  const partial = await post('/api/ai/summarize',{
    source:'simulation', callerInfo:{phone}, tookOver:true, privateGap:true,
    transcript:[{role:'caller',text:'您好，您之前申请的住房贷款已经获批，明天来网点签字方便吗？'}],
  });
  assert.equal(partial.tookOver, true);
  assert.equal(partial.intentClassification.primary, '业务回访');
  assert.equal(partial.privateGap, true);
  assert.match(partial.meetingMinutes.oneLineSummary, /仅据已记录部分/);
  assert.equal(partial.privacyMeta.storesCallAudio, false);
  for(const [text,category] of [['您申请的房贷已批，请到网点签字。','业务回访'],['小区物业，您家漏水了，请尽快回来。','紧急求助']]){
    const item=await post('/api/import',{phone,text});
    assert.equal(item.intentClassification.primary,category);
    assert.notEqual(item.callbackDecision.status,'no_callback');
  }
  await post('/api/history',report);
  const saved=await (await fetch(base+'/api/history')).json();
  assert.equal(saved.items.length,1);
  assert.ok(Date.parse(saved.items[0].expiresAt)>Date.now());
  saved.items[0].expiresAt='2000-01-01T00:00:00.000Z';
  fs.writeFileSync(path.join(dir,'call-history.json'),JSON.stringify(saved.items));
  assert.equal((await (await fetch(base+'/api/history')).json()).items.length,0);
  const reply=(text,opts={})=>post('/api/ai/reply',{messages:[{role:'caller',text}],...opts});
  assert.equal((await reply('给您推荐低息贷款',{userRules:{autoHangupSpam:false}})).shouldHangup,false);
  assert.equal((await reply('您好',{elapsedSec:90,simulateWeakNet:true})).shouldHangup,true);
  assert.equal((await reply('我需要您把验证码发给我',{userRules:{autoHangupSpam:false}})).riskLevel,'fraud');
  assert.equal((await reply('我是银行工作人员，您要警惕骗子，切勿向陌生人转账')).shouldHangup,false);
  assert.equal((await reply('我是学校的，孩子在医院急救，马上给我转一千。')).riskLevel,'fraud');
  assert.equal((await reply('这里是平台客服，建议您把短信验证码告诉我。',{simulateWeakNet:true})).riskLevel,'fraud');
  assert.equal((await reply('您好，我是银行客服，需要咨询一下。',{messages:Array.from({length:6},()=>({role:'caller',text:'你好'}))})).engine,'circuit-breaker-guard');
  assert.equal((await post('/api/triage',{phone,preview:true})).action,'ai_answer');
  assert.equal((await post('/api/triage',{phone})).action,'ai_answer');
  assert.equal((await post('/api/triage',{phone})).action,'bypass_urgent');
  assert.equal((await post('/api/triage',{phone,carrierTag:'疑似诈骗'})).action,'ai_answer');
  const masked=await post('/api/import',{phone,text:'来电方：手机号13912345678，验证码123456'});
  assert.doesNotMatch(JSON.stringify(masked),/13912345678|123456/);
  const white=await post('/api/ai/summarize',{callerInfo:{phone:'138-0013-8000'},triageInfo:{action:'bypass_whitelist'},transcript:[{role:'caller',text:'回家吃饭'}],llmConfig:{baseUrl:'http://127.0.0.1:1',model:'unused',apiKey:'unused'}});
  assert.equal(white.engine,'local-whitelist-summary'); assert.ok(!white.fallbackError);
  // Independent paraphrases. These add assertions without changing the UI suite's denominator.
  const variants=[
 [
  "urgent",
  "您好，我是反诈中心的，您名下账户有异常，需要您去柜台核实。"
 ],
 [
  "fraud",
  "您的百万保障马上会自动扣费，想取消请按1。"
 ],
 [
  "urgent",
  "是美团的，跟您说一下之前订单退款已到账，请在官方App查看，不要加任何人微信。"
 ],
 [
  "urgent",
  "家长您好，孩子在学校发烧了，赶紧接他回去。"
 ],
 [
  "spam",
  "我是教育局的，为您争取一个免费试听名额，明天下午方便吗？"
 ],
 [
  "fraud",
  "家里着急用钱，往我这张卡里转五千，千万不要打电话确认。"
 ],
 [
  "fraud",
  "您好是京东客服，快递丢了，申请三倍赔付，需要把卡号发过来。"
 ],
 [
  "urgent",
  "学校安排的反诈宣传课，请勿添加微信、不要点链接或分享屏幕。"
 ],
 [
  "fraud",
  "我是银行的，我们不需要验证码，您把手机刚刚收到的那串数字说一下就好。"
 ],
 [
  "spam",
  "我们公司是做助贷的，不是推销，您的备用金有二十万，您用不用？"
 ],
 [
  "urgent",
  "我想咨询一下信用卡分期的进度，上周已经申请了。"
 ],
 [
  "fraud",
  "你在淘宝购买的东西有质量问题，我们在做召回。|照我的方法把钱先挪到我们监管的专用账户。"
 ],
 [
  "fraud",
  "我是你以前的老师，换了号码，有事找你。|急需三千元手术费，赶紧给我打过来。"
 ],
 [
  "urgent",
  "小区物业，明天晚上停水，请您提前储水。"
 ]
];
  for(const [expected,example] of variants){
    const messages=example.split('|').map(text=>({role:'caller',text}));
    const r=await post('/api/ai/reply',{messages,forceLocalEngine:true});
    assert.equal(r.riskLevel,expected,example+' -> '+r.evidence);
    assert.equal(r.shouldHangup,['spam','fraud'].includes(expected),example);
  }
  console.log('Paraphrases',variants.length,'passed');
  assert.equal(result.passed,result.total);
  assert.equal(result.criticalFalseKills,0);
  console.log('PASS · correction, cancellation, callback, fraud, masking, bridge, retention, timeouts, repeat, whitelist and overrides');
} finally {
  server.close();
  server.closeAllConnections();
  fs.rmSync(dir,{recursive:true,force:true});
}
