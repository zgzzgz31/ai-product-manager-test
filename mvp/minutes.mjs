// Only people can agree to a date. An assistant's suggestions are not evidence.
export const timesIn = text => String(text).match(/(?:(?:\d{1,2}月\d{1,2}[日号]|今天|明天|后天|(?:本|下|这)?(?:周|星期)[一二三四五六日天])\s*)?(?:凌晨|早上|上午|下午|晚上|中午)?\s*(?:[0-2]?\d[:：]\d{2}|(?:[0-2]?\d|[零〇一二两三四五六七八九十]{1,3})[点时](?:半|一刻|三刻|(?:\d{1,2}|[零一二三四五六七八九十]{1,3})分?)?)(?!间|候|长|代)/g)?.map(t=>t.trim()) || [];

function schedule(turns) {
  let candidate = null;
  for (const {role,text} of turns) {
    const time = timesIn(text).at(-1);
    const cancel = /取消|不行|不方便|没空|参加不了|待定|另行通知|不可以|来不了|不能参加|先别定|还没定|再商量/.test(text);
    const accepted = /好的|没问题|没错|就定|确认了|可以参加|准时|就按|那就|同意|已改|确定|行的|可以[。！!，,]|^可以$|^行$/.test(text) && !/[吗?？]|再确认|还要确认|无法确认/.test(text);
    if (cancel && (!time || !/(?:改为|改到|改成|换到|推迟到|换成|要不|改约)/.test(text.slice(0,text.lastIndexOf(time))))) { candidate=null; continue; }
    if (time) {
      const same = candidate && candidate.time === time;
      const confirming = same && role !== candidate.by && accepted;
      candidate = { time, by:role, confirmed:Boolean(confirming || (same && candidate.confirmed && !cancel)) };
    } else if (candidate && role !== candidate.by && accepted) candidate.confirmed = true;
  }
  return candidate;
}

export function finishMinutes(report, body) {
  const turns=(body.transcript || []).filter(t=>['human','caller'].includes(t.role));
  const mm=report.meetingMinutes, decision=body.latestAnalysis;
  const privateGap=Boolean(body.privateGap);
  const risk=report.intentClassification.riskLevel;
  const imported=body.source === 'import';
  // Schedule changes are reconciled below. Never echo a stale time list.
  mm.bulletPoints=mm.bulletPoints.filter(s=>!/^关键提取信息/.test(s));
  if(imported) mm.bulletPoints=mm.bulletPoints.map(s=>s.replace(/^人工接管沟通摘要/, '机主原话'));
  const hybridBridge = body.source === 'bridge_hybrid';
  report.source = imported ? 'import' : body.source === 'bridge' ? 'bridge' : hybridBridge ? 'bridge_hybrid' : 'simulation';
  report.privateGap=privateGap;
  report.privacyMeta={storageMode:'本机 JSON，保留来电号码用于回拨，正文部分脱敏', storesCallAudio:false};
  report.evidence=decision?.evidence || report.intentClassification.secondary;
  if (imported) {
    report.handledMode='手动导入 · 本地分析';
    report.tookOver=false;
    report.callbackDecision={status:'optional',label:'按需跟进，核实后再回电',reason:'仅根据导入原文整理，未核实来电人身份。'};
    mm.actionItems=mm.actionItems.filter(x=>!/尽快回拨|加入.*黑名单/.test(x));
  }
  if (body.source==='bridge') report.handledMode='桥接事件 · 未采集手机音频';
  if (hybridBridge) report.handledMode = body.tookOver ? '真机 ADB 零呼转代接 + 声学实验 → 人工接管' : '真机 ADB 零呼转代接 + 声学实验';
  if (report.source!=='simulation' && !hybridBridge) {
    mm.bulletPoints=mm.bulletPoints.filter(s=>!/^AI 处理动作/.test(s));
    mm.oneLineSummary=turns.length ? report.intentClassification.primary+' · '+turns.filter(t=>t.role==='caller').at(-1)?.text.slice(0,60) : '仅收到桥接状态，未取得可分析的语音或文字。';
    if (risk==='spam') report.callbackDecision.reason='导入内容包含推介话术，请核对原文。';
  }
  if (!turns.length && report.callerIdentity.tag!=='本地通讯录白名单') {
    report.callerIdentity.label='身份不明';
    report.intentClassification={primary:'意图不明',secondary:'未收到有效来电方文字',riskLevel:'safe'};
    mm.oneLineSummary=body.source==='bridge' ? '仅收到状态，未采集蜂窝通话内容。' : '没有可分析的对话，无法判断来意。';
    mm.bulletPoints=[]; mm.actionItems=['如有需要，请自行核实来电。']; mm.extractedEntities=[];
    report.callbackDecision={status:'optional',label:'信息不足，待核实',reason:'没有收到有效内容，无法给出回电依据。'};
  } else if (risk==='fraud' || risk==='spam') {
    const fraud=risk==='fraud';
    report.callbackDecision={status:'no_callback',label:fraud ? '请勿直接回拨，使用官方渠道核实' : '疑似推介，无需回电',
      reason: report.evidence || '对方身份未核实，请勿透露隐私。', suggestedAction:'查看原文后自行决定是否拉黑'};
    mm.actionItems=[fraud?'不要按对方要求提供信息或操作资金。如对方提及亲友遇险，请另用已知联系方式核实。':'请核对原文，避免在电话中开通业务。'];
    mm.oneLineSummary=(fraud?'疑似诈骗':'疑似推销')+' · '+report.evidence;
    mm.bulletPoints=mm.bulletPoints.filter(x=>!/^AI 处理动作/.test(x));
    const lastRequest=turns.filter(t=>t.role==='caller').at(-1)?.text;
    if(lastRequest && !mm.bulletPoints.some(s=>s.includes(lastRequest)))mm.bulletPoints.unshift('最后一轮来电方原话：'+lastRequest.slice(0,120));
    mm.extractedEntities=(mm.extractedEntities||[]).filter(e=>e.type!=='时间');
  } else {
    if (decision?.requiresVerification || /紧急来电/.test(report.callerIdentity.label)) {
      report.callbackDecision={status:'optional',label:'先核实身份，再决定是否回电',reason:decision?.evidence || report.evidence,suggestedAction:'使用已知联系方式核实'};
      mm.actionItems=['请通过已知号码或官方渠道核实，不向陌生来电透露个人信息。'];
      mm.oneLineSummary=report.evidence+'。'+(turns.find(t=>t.role==='caller')?.text || '');
    }
    const candidate=schedule(turns);
    mm.extractedEntities=(mm.extractedEntities||[]).filter(e=>e.type!=='时间');
    mm.actionItems=(mm.actionItems||[]).filter(x=>!/^同步日程|^归档备查/.test(x));
    const last=turns.filter(t=>t.role==='caller').at(-1)?.text || '';
    if (candidate && /预约|改到|改为|面试|见面|开会|会议|复试|[一二三终初]面|签字|参加|复查|约定|就定|时间|就诊|到场|上门/.test(turns.map(t=>t.text).join(''))) {
      const label=candidate.confirmed?'双方已确认':'待核实时间';
      mm.extractedEntities.unshift({type:'时间',value:candidate.time});
      mm.actionItems.unshift(label+' · '+candidate.time);
      mm.oneLineSummary=report.callerIdentity.label+' · '+label+'为'+candidate.time;
      if (candidate.confirmed) mm.bulletPoints.unshift('最后确认：'+candidate.time+'。以本次确认覆盖之前提议。');
    }
    const finalExchange=turns.slice(-2).map(t=>t.text).join(' ');
    if (/(?:发|收|查收|留意).{0,9}(?:邮件|邮箱)|邮件.{0,5}确认/.test(finalExchange)) mm.actionItems.unshift('跟进邮件确认，留意收件箱。');
    if (/不用回电|无需回电|不用回电话|不需要回电/.test(last)) {
      report.callbackDecision={status:'no_callback',label:'无需回电',reason:'对方已明确表示无需回电，请跟进已约定事项。'};
    } else if (/(请|需要|麻烦|记得).{0,8}(回电|回拨|回个电话|回电话)/.test(last) && !decision?.requiresVerification) {
      report.callbackDecision={status:'recommend_callback',label:'请核实身份后回电',reason:'最后一轮明确提出了回电请求。'};
    }
    if(!mm.actionItems.length) mm.actionItems.push('请核对原文，暂无明确待办。');
  }
  if(privateGap) {
    mm.bulletPoints.unshift('记录不完整，已跳过暂停记录期间的内容。');
    mm.oneLineSummary='仅据已记录部分 · '+mm.oneLineSummary;
  }
  if(report.source==='bridge')report.evidence='只收到通话状态，未核实身份或来意';
  if(!turns.length) report.evidence='缺少有效对话，请先核实来电';
  if(body.endReason) mm.bulletPoints.unshift('结束原因：'+body.endReason);
  return report;
}
