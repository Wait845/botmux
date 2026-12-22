import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { runBridge } from './meeting-bridge.mjs';

const joinScope = 'vc:meeting.bot.join:write';
const audioScope = 'vc:meeting.bot.realtime:write';
const chatScope = 'vc:meeting.message:write';

export class MeetingError extends Error {}

export function realtimeEndpoint(value) {
  const error = new MeetingError('请使用受信任的 wss://主机/v1/realtime 地址，不要包含账号、密钥或查询参数。');
  if (!URL.canParse(value)) throw error;
  const url = new URL(value);
  if (url.protocol !== 'wss:' || url.username || url.password || url.search || url.hash || url.pathname !== '/v1/realtime') throw error;
  return `${url.origin}${url.pathname}`;
}

export function meetingNumber(value) {
  const number = value.trim().replace(/\s/g, '').replace(/^https:\/\/vc\.(?:feishu\.cn|larkoffice\.com)\/j\//, '');
  if (!/^\d{9}$/.test(number)) throw new MeetingError('请输入 9 位会议号，或标准飞书会议链接。');
  return number;
}

export async function enterpriseBot(appId, secret, request = fetch) {
  if (!/^cli_[a-zA-Z0-9]+$/.test(appId) || !secret) throw new MeetingError('请提供有效的企业自建应用 App ID 和 App Secret。');
  let token;
  async function api(label, path, body) {
    let result;
    try {
      const response = await request(`https://open.feishu.cn/open-apis/${path}`, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(9000),
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      result = await response.json();
    } catch {
      throw new MeetingError(`${label}请求未确认。${label === '入会' ? '请检查参会列表，如已加入请手动移除机器人。' : '请检查网络。'}`);
    }
    if (result?.code !== 0) {
      const code = Number(result?.code);
      const scopes = [...new Set(JSON.stringify(result).match(/vc:meeting[.\w:]+/g) ?? [])];
      throw new MeetingError(`${label}失败（${code}）${scopes.length ? '，请核对应用身份权限：' + scopes.join('、') : ''}`);
    }
    return result;
  }

  const auth = await api('飞书鉴权', 'auth/v3/tenant_access_token/internal', { app_id: appId, app_secret: secret });
  token = auth.tenant_access_token;
  if (!token) throw new MeetingError('飞书未返回应用凭证。');
  const info = await api('读取机器人身份', 'bot/v3/info');
  if (!info.bot?.open_id) throw new MeetingError('请先给企业自建应用开启机器人能力并发布。');
  const catalog = await api('查询权限', 'application/v6/scopes').catch(() => null);
  const granted = catalog?.data?.scopes?.filter(entry => entry.scope_type === 'tenant' && [1, 2].includes(entry.grant_status))
    .map(entry => entry.scope_name);
  const required = [joinScope, audioScope, chatScope];
  const missing = granted ? required.filter(scope => !granted.includes(scope)) : null;
  return {
    name: info.bot.app_name, missing,
    async run({ number, mode, consent, apiKey, gatewayUrl, signal, Socket = WebSocket }) {
      if (!consent || !['listen', 'voice', 'text'].includes(mode)) throw new MeetingError('未确认测试模式和参会人同意。');
      if (missing?.length) throw new MeetingError(`缺少应用身份权限：${missing.join('、')}`);
      if (mode !== 'listen' && !apiKey) throw new MeetingError('未提供 AsterGate Key。');
      if (mode !== 'listen') gatewayUrl = realtimeEndpoint(gatewayUrl);
      const meetingNo = meetingNumber(number);
      signal.throwIfAborted();
      const joined = await api('入会', 'vc/v1/bots/join', { join_type: 1, join_identify: { meeting_no: meetingNo } });
      const id = joined.data?.meeting?.id;
      if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new MeetingError('未获得有效的会议 ID，请检查参会列表并手动移除机器人。');
      try {
        signal.throwIfAborted();
        console.log(`已加入测试会 ${meetingNo}。`);
        const endpoint = await api('获取实时音频地址', `vc/v1/realtime/endpoint?meeting_id=${id}`);
        const url = endpoint.data?.websocket_url ?? endpoint.data?.websocketUrl ?? endpoint.data?.ws_url ?? endpoint.data?.url;
        if (!url || !/^wss:\/\//i.test(url)) throw new MeetingError('未获取到安全音频地址，请检查主持人是否允许 AI 发言。');
        const postText = content => api('发送会中消息', 'vc/v1/bots/message', { meeting_id: id, msg_type: 'text', content, uuid: randomUUID() });
        signal.throwIfAborted();
        await postText(mode === 'listen'
          ? '机器人将用 20 秒在本机检测会议音量，不录音、不连接模型。'
          : `Alex 正在测试实时${mode === 'voice' ? '语音' : '文字'}回复。会场音频将发往 AsterGate 及上游模型，最多 5 分钟。叫 Alex 提问；如不同意，请立即移除机器人。`);
        return await runBridge({ mode, apiKey, gatewayUrl, signal, postText, Socket, connect({ receive, stop, finish }) {
          return new Promise((resolve, reject) => {
            const socket = new Socket(url, { handshakeTimeout: 9000, perMessageDeflate: false, maxPayload: 1024 * 1024 });
            socket.once('open', () => resolve(socket));
            socket.on('message', receive);
            socket.on('error', error => { reject(error); stop('meeting socket error'); });
            socket.once('close', () => { reject(new Error('connection closed')); finish('meeting closed'); });
          });
        } });
      } finally {
        try {
          await api('退会', 'vc/v1/bots/leave', { meeting_id: id });
          console.log('机器人已退会。');
        } catch (error) {
          console.error(`${error.message} 请检查参会列表，必要时手动移除机器人。`);
          process.exitCode = 1;
        }
      }
    },
  };
}
