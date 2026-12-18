# AI 产品经理笔试

两个可在本机运行的语音产品原型。灵盾代接帮助机主判断陌生来电是否值得接听，智面官帮助 HR 完成初面并复核候选人原话。

| 项目 | 可以体验的流程 | 方案与验证 |
| --- | --- | --- |
| [灵盾代接 · ShieldCall](ShieldCall/README.md) | 发起模拟来电，观察实时对话和风险变化，接管后查看纪要与回电建议 | [产品方案](ShieldCall/docs/01_产品方案与PRD_灵盾代接.md) · [三端权限与真机记录](ShieldCall/docs/03_三端技术可行性_权限矩阵与合规隐私论证.md) · [效果评测](ShieldCall/docs/05_AI效果评测集与指标体系.md) |
| [智面官 · MindHire Voice](ai-voice-interviewer/README.md) | 从岗位和简历生成大纲，通过独立邀请完成初面，回看逐字稿和面评证据 | [产品方案](ai-voice-interviewer/docs/01_产品方案与PRD_智面官.md) · [接入与合规](ai-voice-interviewer/docs/03_全渠道语音接入_技术架构与合规反作弊论证.md) · [成本与取舍](ai-voice-interviewer/docs/04_成本模型_失败情形与需求取舍.md) |

## 运行灵盾代接

在仓库根目录执行以下命令，打开[机主工作台](http://localhost:8765/)和[主叫页](http://localhost:8765/caller)。

```sh
node ShieldCall/mvp/server.mjs
```

试一次「房贷回访」和「一键接管通话」，再从机主页选择「招聘邀约变成收押金」，观察第二轮诉求如何改变回电建议。

完整交互在浏览器中模拟。REDMI K80 的 USB 辅助实验验证了真实来电的接听与挂断，真实蜂窝通话的双向音频和原线路人工接管仍待验证。项目不使用中间号码或呼转。

## 运行智面官

在仓库根目录另开终端执行以下命令。准备 Node.js 和 npm，本仓库使用 Node.js 24 验证。

```sh
cd ai-voice-interviewer/mvp
npm ci
npm run dev
```

在 [HR 工作台](http://localhost:3088/)选择虚构简历，生成独立邀请，在新标签页以候选人身份接听。切回工作台，查看面评中的引用能否定位到回答原文。缺少在线配置时可用本地规则和文字体验，语音识别、合成和模型服务需按[项目说明](ai-voice-interviewer/README.md)配置。

两套应用均建议使用虚构信息。麦克风、通知和在线服务按需授权。演示结束后在对应终端按 `Ctrl+C` 停止服务。
