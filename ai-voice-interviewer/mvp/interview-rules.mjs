// Deterministic rules shared by the local and model-backed interview paths.
export const stopMessages = {
  declined: '已停止面试，不保留本次回答或生成面评。招聘团队会看到您希望改用其他方式沟通。',
  reschedule: '已提交改约请求，招聘团队可在看板中查看。本次不生成面评。',
  handoff: '已向招聘团队提出人工沟通请求，本次不生成面评。',
};

export function requestedStop(text) {
  const s = String(text || '').replace(/[\s，。！？、,.!?]/g, '');
  if (/(?:不同意|不接受|不希望|不想|不允许|不方便|不可以|拒绝|停止|别再?|不要再?|不用|不能|取消|请勿|禁止|关闭|不做|不留|不再|不)(?:你们?|继续|做|再|进行|给我|保留|本次|这次|任何|语音|文字|聊天|我的|通话|对话|被){0,4}(?:录音|记录|录制|转写|转录|录下来|录了|录我的|保存|留存|做笔记|做纪要|做评估)|(?:录音|转写|记录|录制|留存|自动评估)(?:我)?(?:不同意|不方便|不可以|不接受|不行|请停止|就免了)|撤回(?:我的)?(?:授权|同意)|删除(?:本次|我的)?(?:录音|记录|回答)|请停止面试/.test(s)) return 'declined';
  const unavailable = /^(?:抱歉|不好意思|对不起)?我?(?:现在|这会儿|今天|目前)?我?不太?方便(?:接听|说话|面试|沟通|聊|通话|接电话)?(?:了|啊|呀|呢)?$/;
  if (String(text || '').split(/[，。！？、,.!?；;]/).some(part => unavailable.test(part.replace(/\s/g,'')))
      || /(?:能否|能不能|能|可否|可以|麻烦|帮我|希望|想|需要|我们|咱们|还是|请|^)(?:再|给我)?(?:改个?时间|改约|重新约|另约|改天聊|晚点(?:再)?聊)|(?:现在|这会儿|今天|目前)不太?方便(?:接听|说话|面试|沟通|聊|通话|接电话|$)/.test(s)) return 'reschedule';
  return null;
}

export function exactEvidence(raw, turns) {
  const quote = String(raw?.quote || '').trim();
  const candidates = quote && !/^(?:未提及|未涉及|暂无|初面未考察)/.test(quote)
    ? turns.filter(t => String(t.text || '').includes(quote)) : [];
  const hit = candidates.find(t => String(t.turnIndex) === String(raw?.turnIndex)) || candidates[0];
  if (!hit) return { quote: '未定位到逐字原文，待人工复核', turnIndex: '-', timestamp: '--:--', verified: false };
  return { quote, turnIndex: hit.turnIndex || turns.indexOf(hit) + 1, timestamp: hit.timestamp || '00:00', verified: true };
}

export function hasSubstantiveAnswer(turns) {
  return turns.some(({text}) => {
    const s = String(text).replace(/[\s，。！？、,.!?]/g, '');
    if (/听得?清|录音|转写|你是(?:不是)?AI|时间不多|只有.{1,4}分钟|抓紧聊|没有其他问题|就聊到这/.test(s)
        && !/负责|项目|落地|实习|开发|推动|期望薪资|到岗/.test(s)) return false;
    return s.replace(/我|这个|也|完全|都|真的|不清楚|不知道|没有经验|没做过|没参与过|没经验|没兴趣|不感兴趣|不打算来工作|不接受|不会|没有|其他问题|没问题|不记得|记不清|可以开始|开始吧|好的|谢谢|再见|你好|嗯|啊|了/g,'').length >= 6;
  });
}

// Track each part of a combined social-recruitment question independently.
const criteria = [
  ['动机', /动机|看机会|换工作|求职原因|离职原因|择业|求职方向/, '这次看机会，你最看重什么？'],
  ['薪资', /薪资|待遇|月薪|薪酬|总包/, '你的薪资预期大概是多少？'],
  ['到岗', /到岗|入职时间|入职周期/, '如果合适，最快什么时候方便到岗？'],
];

export function intentProgress(item, text, logistics) {
  if (!item || item.category !== '确认意向' || /实习|校招|毕业|在校/.test(item.topic)) return null;
  const needs = criteria.filter(([, pattern]) => pattern.test(item.topic + ' ' + item.intent));
  if (needs.length < 2) return null;
  const fields = {...item.intentFields};
  const motivation = text.split(/[，。！？；,!?;\n]/).find(part =>
    /(?:想|希望|打算|计划|倾向|看重|更看好|更关注|愿意|看机会是|换工作是|离职是|转型是|看机会主要|转岗是)[^，。]{0,12}(?:做|发展|成长|转型|方向|行业|场景|业务|产品|团队|空间|换工作|服务|机会|技术|挑战|平台|落地)|(?:离职|看机会|换工作|转岗).{0,5}(?:因为|主要是|原因是)|不打算来工作|没有求职意向/.test(part));
  if (motivation) fields['动机'] = motivation.trim().slice(0,100);
  if (logistics.salary !== '待确认') fields['薪资'] = logistics.salary;
  if (logistics.availability !== '待确认') fields['到岗'] = logistics.availability;
  const missing = needs.filter(([key]) => !fields[key]);
  return { fields, missing: missing.map(([key]) => key), question: missing[0]?.[2],
    note: needs.filter(([key]) => fields[key]).map(([key]) => key + ' ' + fields[key]).join('；') };
}

export function repeatedRoleQuestion(text, question) {
  return /(?:我|本人).{0,12}(?:负责|主导|整理|推动|设计|改了|改造|牵头|抽样|搭建)/.test(text)
    && /(?:你|您|本人).{0,12}(?:负责|做了|盯|承担|分工|贡献|扮演).{0,8}(?:哪|什么|多少|角色)|(?:职责|分工|角色)是/.test(question);
}
