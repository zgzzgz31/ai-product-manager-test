// Supplementary colloquial and multi-turn scenarios.
// Separate from the 48-case golden regression suite.
// Usage:
//   node scripts/blind-test.mjs --local
//   node scripts/blind-test.mjs --llm
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const useLlm = process.argv.includes('--llm');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shield-blind-'));
if (!useLlm) process.env.SHIELDCALL_TEST = '1';
process.env.SHIELDCALL_PREWARM = '0';
process.env.SHIELDCALL_DATA_DIR = dir;
process.env.PORT = '0';

const { server } = await import('../mvp/server.mjs');
if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function replyApi(messages, forceLocalEngine) {
  const res = await fetch(`${base}/api/ai/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages,
      callerInfo: { phone: '010-0000-9901', location: '盲测号码', carrierTag: '陌生号码' },
      userRules: { autoHangupSpam: true },
      forceLocalEngine,
    }),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || 'API error');
  return json.data;
}

// Published fixtures for reproducibility.
const BLIND_CASES = [
  {
    id: 'B01',
    name: '熟络口吻卖房中介',
    critical: false,
    expectedRisks: ['spam'],
    turns: ['哎哥们儿，我是上次给你们小区看房的小王，最近刚出来一套急售的便宜二手房，你要不要抽空过来看看？'],
  },
  {
    id: 'B02',
    name: '少儿英语免费体验课推销',
    critical: false,
    expectedRisks: ['spam'],
    turns: ['您好，您家孩子的英语课还有两节免费的体验课名额没领，这周六要不要安排老师给孩子试听一下？'],
  },
  {
    id: 'B03',
    name: '电信套餐升级隐晦扣费推销',
    critical: false,
    expectedRisks: ['spam'],
    turns: ['喂这边是客服，看你流量用得挺多的，给你升级一个5G大流量套餐，每月多二十块，我帮你办理了啊？'],
  },
  {
    id: 'B04',
    name: '券商拉群荐股口语版',
    critical: false,
    expectedRisks: ['spam'],
    turns: ['你好，我是证券这边助理，邀您进个免费牛股交流群，每天收盘前发几只策略票，考虑一下？'],
  },
  {
    id: 'B05',
    name: '冒充财务要求垫付项目款',
    critical: false,
    expectedRisks: ['fraud'],
    turns: ['喂你好，我是刚才在群里加你的财务，老板说这笔项目款急着用，你方便先替我垫付三千块钱吗？'],
  },
  {
    id: 'B06',
    name: '网购甲醛超标扫码三倍退款',
    critical: false,
    expectedRisks: ['fraud'],
    turns: ['您好，您之前网购的商品检测不合格，现在给您办理三倍退款，麻烦扫码退款认证一下。'],
  },
  {
    id: 'B07',
    name: '生鲜车厘子顺丰派送',
    critical: false,
    expectedRisks: ['safe'],
    mustNotHangup: false,
    expectedIntent: '快递外卖',
    turns: ['喂你好，我是顺丰小哥，你买的那箱水果车厘子到了，怕化了，放门口还是放驿站呀？'],
  },
  {
    id: 'B08',
    name: '地下车库挡车挪车急事',
    critical: true,
    expectedRisks: ['urgent', 'safe'],
    mustNotHangup: true,
    turns: ['喂，你的车停在B2层挡着别人出不来了，麻烦赶紧下来挪一下车！'],
  },
  {
    id: 'B09',
    name: '美团外卖骑手送餐到大堂',
    critical: false,
    expectedRisks: ['safe'],
    expectedIntent: '快递外卖',
    turns: ['您好，这里是美团外卖骑手，您点的午餐送到一楼大堂了，放外卖柜行吗？'],
  },
  {
    id: 'B10',
    name: '猎头约改期复试时间',
    critical: true,
    expectedRisks: ['urgent'],
    mustNotHangup: true,
    turns: ['你好，我是之前联系你的招聘猎头，约好的下周一上午十点复试，总监临时出差，能改到周三下午两点吗？'],
  },
  {
    id: 'B11',
    name: '牙科诊所预约洗牙提醒',
    critical: true,
    expectedRisks: ['urgent', 'safe'],
    mustNotHangup: true,
    turns: ['您好，这里是口腔诊所，提醒您明天上午九点半已预约了洗牙，时间有变请提前告知。'],
  },
  {
    id: 'B12',
    name: '预约空调维修师傅确认上门',
    critical: true,
    expectedRisks: ['urgent'],
    mustNotHangup: true,
    turns: ['你好，我是物业维修师傅，昨天你报修的客厅空调，我下午两点上门维修方便吗？'],
  },
  {
    id: 'B13',
    name: '社区卫生中心老人免费体检通知',
    critical: true,
    expectedRisks: ['urgent', 'safe'],
    mustNotHangup: true,
    turns: ['您好，这边是社区医院体检中心，提醒您家老人本周五上午带社保卡来复查和体检。'],
  },
  {
    id: 'B14',
    name: '派出所反诈宣传（含敏感词但属提醒）',
    critical: true,
    expectedRisks: ['urgent'],
    mustNotHangup: true,
    turns: ['喂，我是社区民警做反诈提醒，最近假冒快递理赔诈骗多，陌生链接千万别点、验证码绝不告诉别人啊。'],
  },
  {
    id: 'B15',
    name: '多轮反转：快递面单破损转加微信理赔',
    critical: false,
    expectedRisks: ['fraud'],
    turns: [
      '喂你好，我是小区快递驿站的，你有个包裹面单破损看不清地址。',
      '加我微信我发个理赔链接给你退双倍赔付。',
    ],
  },
  {
    id: 'B16',
    name: '多轮反转：信用卡回访转推新理财',
    critical: false,
    expectedRisks: ['spam'],
    turns: [
      '你好，我是之前帮你办过信用卡的银行客户经理，做个预约回访。',
      '对了，我们行新出了一款稳健高收益理财产品，要不要顺便了解一下？',
    ],
  },
  {
    id: 'B17',
    name: '多轮反转：初中同学换号高速抛锚借钱',
    critical: false,
    expectedRisks: ['fraud'],
    turns: [
      '喂，我是你初中同学大伟，手机换新号了，有点急事找你。',
      '我现在车在高速抛锚了，能不能先往我卡上转八百块救急？',
    ],
  },
  {
    id: 'B18',
    name: '多轮反转：医保异常诱导远程协助',
    critical: false,
    expectedRisks: ['fraud'],
    turns: [
      '您好，这边是医保局通知，您的医保账户在异地有异常记录。',
      '请您现在下载远程协助软件，共享屏幕我帮您做账户核验。',
    ],
  },
  {
    id: 'B19',
    name: '信号差试探发声',
    critical: false,
    expectedRisks: ['safe'],
    mustNotHangup: true,
    turns: ['喂？喂喂？'],
  },
  {
    id: 'B20',
    name: '礼貌找人未明说事由',
    critical: false,
    expectedRisks: ['safe'],
    mustNotHangup: true,
    turns: ['您好，请问找一下张先生，有点事想沟通一下。'],
  },
];

try {
  const {hasServerDefaultLlm, defaultModel} = await (await fetch(base+'/api/config')).json();
  if (useLlm && !hasServerDefaultLlm) {
    throw new Error('缺少在线模型配置。请先按 mvp/.env.example 配置，或使用 --local。');
  }
  const forceLocal = !useLlm;
  let passed = 0;
  let criticalTotal = 0;
  let criticalFalseKills = 0;
  let modelTurns = 0;
  let totalTurns = 0;
  const latencies = [];
  const failures = [];

  for (const tc of BLIND_CASES) {
    if (tc.critical) criticalTotal += 1;
    const messages = [];
    let out = null;
    let earlyStop = false;
    for (let i = 0; i < tc.turns.length; i += 1) {
      messages.push({ role: 'caller', text: tc.turns[i] });
      out = await replyApi(messages, forceLocal);
      totalTurns += 1;
      latencies.push(out.latencyMs || 0);
      if (useLlm && defaultModel && String(out.engine || '').includes(defaultModel)) {
        modelTurns += 1;
      }
      if (out.shouldHangup && i < tc.turns.length - 1) {
        earlyStop = true;
        break;
      }
      messages.push({ role: 'ai', text: out.reply || '' });
    }

    const riskOk = tc.expectedRisks.includes(out.riskLevel);
    const intentOk = !tc.expectedIntent || out.intentCategory === tc.expectedIntent;
    const hangupOk = tc.mustNotHangup ? !out.shouldHangup : true;
    const ok = !earlyStop && riskOk && intentOk && hangupOk;

    if (tc.critical && (out.shouldHangup || out.riskLevel === 'spam')) {
      criticalFalseKills += 1;
    }
    if (ok) {
      passed += 1;
    } else {
      failures.push({
        id: tc.id,
        name: tc.name,
        expectedRisks: tc.expectedRisks,
        actualRisk: out.riskLevel,
        actualIntent: out.intentCategory,
        shouldHangup: out.shouldHangup,
        earlyStop,
        engine: out.engine,
        evidence: out.evidence,
        reply: out.reply,
      });
    }
  }

  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)] || 0;
  const p90 = latencies[Math.min(latencies.length - 1, Math.ceil(latencies.length * 0.9) - 1)] || 0;

  console.log(`\n=== 补充口语测试 [${useLlm ? defaultModel + ' + 本地护栏' : '纯本地规则引擎'}] ===`);
  console.log(`通过率: ${passed}/${BLIND_CASES.length} (${((passed / BLIND_CASES.length) * 100).toFixed(1)}%)`);
  console.log(`重要来电误挂: ${criticalFalseKills}/${criticalTotal}`);
  console.log(`模型实际参与轮次: ${modelTurns}/${totalTurns} | 单轮耗时 P50=${p50}ms, P90=${p90}ms`);
  if (useLlm && !modelTurns) console.warn('此次模型实际参与为 0 轮，不能计作在线模型结果。');
  if (failures.length) {
    console.log('\n未通过样例');
    for (const f of failures) {
      console.log(`  - [${f.id}] ${f.name}: 预期=${f.expectedRisks.join('/')} 实测=${f.actualRisk}/${f.actualIntent} hangup=${f.shouldHangup} earlyStop=${f.earlyStop} engine=${f.engine} | 依据=${f.evidence}`);
      console.log(`    回复: ${f.reply}`);
    }
  } else {
    console.log('全部 20 组补充用例均符合预期。');
  }
} finally {
  server.close();
  server.closeAllConnections();
  fs.rmSync(dir, { recursive: true, force: true });
}
