import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { enterpriseBot, meetingNumber, realtimeEndpoint, MeetingError } from './enterprise-meeting.mjs';

let hidden = false;
const output = new Writable({ write(chunk, encoding, done) {
  if (!hidden) process.stdout.write(chunk);
  done();
} });
const controller = new AbortController();
const { signal } = controller;
const cancel = () => controller.abort();
for (const event of ['SIGINT', 'SIGHUP', 'SIGTERM']) process.on(event, cancel);
const terminal = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY), historySize: 0 });
terminal.on('SIGINT', cancel);
if (process.stdin.isTTY) terminal.on('close', cancel);

async function ask(label, secret = false) {
  signal.throwIfAborted();
  if (secret && !process.stdin.isTTY) throw new MeetingError('请在本机终端隐藏输入密钥。');
  hidden = secret;
  if (secret) process.stdout.write(label);
  try {
    return (await terminal.question(secret ? '' : label, { signal })).trim();
  } finally {
    hidden = false;
    if (secret) console.log();
  }
}

async function main() {
  console.log('飞书企业会议 · Alex 语音测试  |  Ctrl+C 停止并退会');
  console.log('仅使用公司批准的专用测试机器人。不要与其他会议助手同时使用同一个应用。');
  const appId = process.env.FEISHU_APP_ID || await ask('企业应用 App ID：');
  const secret = process.env.FEISHU_APP_SECRET || await ask('App Secret（隐藏输入）：', true);
  const bot = await enterpriseBot(appId, secret);
  console.log(`已验证：${bot.name ?? '飞书机器人'}（${appId}）`);
  if (bot.missing?.length) throw new MeetingError(`缺少应用身份权限：${bot.missing.join('、')}。请在企业后台开通并发布生效。未入会。`);
  console.log(bot.missing ? '入会、实时音频、会中消息权限均已授权。' : '无法读取应用权限清单，未确认权限，实际以入会及音频接口为准。');
  if (process.argv[2] === '--check') {
    if (!bot.missing) process.exitCode = 1;
    return;
  }
  if (!process.stdin.isTTY) throw new MeetingError('入会操作需要交互式终端。');
  const number = meetingNumber(await ask('专用测试会议号或链接：'));
  let gatewayUrl = process.env.ASTERGATE_REALTIME_URL;
  let apiKey = gatewayUrl ? process.env.ASTERGATE_API_KEY : undefined;
  while (!signal.aborted) {
    const choice = await ask('\n1 本机验收音（20 秒）  2 听语音回文字  3 全双工语音  0 退出\n选择：');
    if (choice === '0' || !choice) return;
    const mode = new Map([['1', 'listen'], ['2', 'text'], ['3', 'voice']]).get(choice);
    if (!mode) continue;
    if (mode !== 'listen') {
      gatewayUrl = realtimeEndpoint(gatewayUrl || await ask('公司批准的网关地址（wss://主机/v1/realtime）：'));
      console.log(`请核对密钥和音频的接收地址：${gatewayUrl}`);
      apiKey ||= await ask('AsterGate API Key（隐藏输入）：', true);
    }
    console.log(`会议 ${number}，请先开启「允许 AI 智能体发言」。${mode === 'listen'
      ? '仅在本机测量音量，不接模型、不保存音频。'
      : '所有会场音频（不只点名部分）会发给 AsterGate 和上游模型，最长 5 分钟，可能产生费用。'}`);
    if (await ask('已获公司批准及全体参会人同意，输入 YES 入会，其他输入返回：') !== 'YES') continue;
    const result = await bot.run({ number, mode, consent: true, apiKey, gatewayUrl, signal });
    console.log(`接收 ${Math.round(result.incomingBytes / 48)} ms 音频，发出 ${result.outputs} 包语音、${result.messages} 条文字，打断 ${result.cuts.length} 次。`);
    if (mode === 'listen') console.log(result.peak ? '已检测到非零音频。' : '未检测到非零音频，请核对会场是否有人开麦讲话。');
    if (result.requestId) console.log(`网关请求 ID：${result.requestId}`);
    if (!result.ok) console.error(`本次未通过：${result.reason}`);
    if (signal.aborted || process.exitCode) return;
  }
}

try {
  await main();
} catch (error) {
  if (!signal.aborted) {
    console.error(error instanceof MeetingError ? error.message : '测试未完成，请检查网络和应用配置。');
    process.exitCode = 1;
  }
} finally {
  terminal.close();
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
}
