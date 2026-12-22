import { WebSocket } from 'ws';
import { createProtoRealtimeVoiceProtocol } from '../../src/vc-agent/realtime/protocol.ts';

const validId = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);

const model = 'gpt-realtime-1.5';
const format = { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1, frameMs: 20 };
const frameBytes = 960;

export function runBridge({ connect, gatewayUrl, mode = 'voice', postText, signal, apiKey, Socket = WebSocket }) {
  if (!['listen', 'text', 'voice'].includes(mode)) throw Error('Invalid mode');
  if (mode !== 'listen' && !apiKey) throw Error('Missing ASTERGATE_API_KEY');
  if (mode === 'text' && !postText) throw Error('Missing text transport');
  const voice = mode === 'voice';
  const { promise, resolve } = Promise.withResolvers();
  const protocol = createProtoRealtimeVoiceProtocol();
  const metrics = { mode, model: mode === 'listen' ? null : model, incomingBytes: 0, peak: 0, messages: 0, inputs: 0, outputs: 0, turns: 0, cuts: [], firstAudioMs: [], truncated: 0 };
  const timers = [];
  let stopped = false, meeting, gateway, sessionId, track, pending = Buffer.alloc(0);
  let active, speechEnd, deadline, received = false, lastReport = 0;

  function finish(reason) {
    const success = mode === 'listen' ? metrics.peak > 0 : voice ? metrics.outputs > 0 : metrics.messages > 0;
    stop(reason, !success);
  }

  function stop(reason, failed = true) {
    if (stopped) return;
    stopped = true;
    for (const timer of timers) clearInterval(timer);
    clearTimeout(deadline);
    if (gateway?.readyState === WebSocket.OPEN) gateway.close();
    else if (gateway?.readyState === WebSocket.CONNECTING) gateway.terminate();
    try {
      if (sessionId !== undefined && meeting.readyState !== WebSocket.CLOSED && meeting.readyState !== WebSocket.CLOSING) {
        if (voice) meeting.send(protocol.encodeAudioUpstreamClear(sessionId));
        meeting.send(protocol.encodeSessionClose(sessionId));
      }
    } catch { failed = true; }
    meeting?.close();
    signal?.removeEventListener('abort', abort);
    resolve({ ...metrics, reason, ok: !failed });
  }

  function abort() { stop('operator stopped', false); }

  function guard(callback) {
    return (...args) => {
      if (stopped) return;
      try { callback(...args); } catch { stop('invalid event or transport failure'); }
    };
  }

  function send(event) {
    if (gateway.bufferedAmount > 96000) return stop('gateway congested');
    gateway.send(JSON.stringify(event));
  }

  function onFrame(data) {
    const event = protocol.decodeServerEvent(data);
    if (!event) return;
    if (event.type === 'error') return stop(`meeting error ${event.code}`);
    if (event.type === 'session.closed') return finish('meeting ended');
    if (event.type === 'session.created') {
      if (sessionId !== undefined || event.sessionId === undefined) return stop('invalid meeting session');
      sessionId = event.sessionId;
      clearTimeout(deadline);
      deadline = setTimeout(() => finish('time limit'), mode === 'listen' ? 20000 : 300000);
      if (voice) timers.push(setInterval(guard(play), format.frameMs));
      console.log(mode === 'listen' ? '连接已建立，请说话。20 秒内仅在本机检查音量。' : '语音通道已连接，请说「Alex，六乘七是多少？」');
      timers.push(setTimeout(() => { if (!received) console.log('仍未收到会场音频帧，请检查主持人授权和参会者麦克风。'); }, 6000));
      return;
    }
    if (event.type !== 'audio.downstream.delta' || !event.delta?.length || sessionId === undefined) return;
    if (event.sessionId !== undefined && sessionId !== event.sessionId) return stop('meeting session mismatch');
    if (event.delta.length % 2 || event.delta.length > 48000) return stop('invalid PCM frame');
    track ??= event.trackId;
    if (track && event.trackId && event.trackId !== track) return stop('multiple tracks: mixing required');
    received = true;
    metrics.incomingBytes += event.delta.length;
    if (mode === 'listen') {
      let peak = 0;
      for (let index = 0; index < event.delta.length; index += 2) peak = Math.max(peak, Math.abs(event.delta.readInt16LE(index)));
      metrics.peak = Math.max(metrics.peak, peak);
      if (metrics.incomingBytes - lastReport >= 48000) {
        console.log(`已接收 ${Math.floor(metrics.incomingBytes / 48000)} 秒 PCM，累计峰值 ${metrics.peak}/32768`);
        lastReport = metrics.incomingBytes;
      }
      return;
    }
    if (metrics.incomingBytes === event.delta.length) console.log('已收到首包会场音频。');
    pending = Buffer.concat([pending, event.delta]);
    while (pending.length >= frameBytes && !stopped) {
      send({ type: 'input_audio_buffer.append', audio: pending.subarray(0, frameBytes).toString('base64') });
      pending = pending.subarray(frameBytes);
      metrics.inputs++;
    }
  }

  function play() {
    if (!active?.buffer.length || (active.buffer.length < frameBytes && !active.done)) return;
    if (meeting.bufferedAmount > frameBytes * 10) return stop('meeting congested');
    const data = Buffer.alloc(frameBytes);
    active.sent += active.buffer.copy(data, 0, 0, frameBytes);
    active.buffer = active.buffer.subarray(frameBytes);
    meeting.send(protocol.encodeAudioFrame({ data, format, seq: metrics.outputs, durationMs: 20, offsetMs: metrics.outputs * 20 }, sessionId));
    metrics.outputs++;
  }

  function interrupt() {
    if (voice && active?.item && (active.buffer.length || !active.done)) {
      metrics.cuts.push({ sentMs: Math.floor(active.sent / 48), discardedMs: Math.round(active.buffer.length / 48) });
      meeting.send(protocol.encodeAudioUpstreamClear(sessionId));
      send({ type: 'conversation.item.truncate', item_id: active.item, content_index: active.index, audio_end_ms: Math.floor(active.sent / 48) });
    }
    active = undefined;
  }

  function onModel(raw) {
    const event = JSON.parse(raw);
    switch (event.type) {
      case 'session.created':
        if (event.session?.model !== model) return stop('unexpected model');
        send({ type: 'session.update', session: { type: 'realtime', output_modalities: [voice ? 'audio' : 'text'],
          instructions: '你是飞书测试会议中的 Alex。只回答明确叫 Alex 或阿历克斯的问题，没被叫到时保持沉默。被打断立刻停。说简洁中文，不执行操作，不自言自语。',
          audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, turn_detection: { type: 'server_vad', threshold: 0.5, silence_duration_ms: 400, interrupt_response: true, create_response: true } },
            ...(voice ? { output: { format: { type: 'audio/pcm', rate: 24000 }, voice: 'marin' } } : {}) } } });
        break;
      case 'session.updated': {
        const { input, output } = event.session.audio;
        if ((voice ? [input, output] : [input]).some(side => side?.format?.type !== 'audio/pcm' || side.format.rate !== 24000) || !input.turn_detection?.interrupt_response) return stop('unexpected audio configuration');
        if (!voice && !event.session.output_modalities?.includes('text')) return stop('text output unavailable');
        if (!meeting.started) {
          meeting.started = true;
          meeting.send(protocol.encodeSessionCreate(format));
        }
        break;
      }
      case 'input_audio_buffer.speech_started': interrupt(); break;
      case 'input_audio_buffer.speech_stopped': speechEnd = performance.now(); break;
      case 'conversation.item.truncated': metrics.truncated++; break;
      case 'response.created':
        active = { id: event.response.id, buffer: Buffer.alloc(0), sent: 0, done: false };
        metrics.turns++;
        break;
      case 'response.output_audio.delta':
        if (!voice) return stop('unexpected audio in text mode');
        if (!active || event.response_id !== active.id || active.done) break;
        if (!active.item) {
          active.item = event.item_id;
          active.index = event.content_index ?? 0;
          if (speechEnd) {
            metrics.firstAudioMs.push(Math.round(performance.now() - speechEnd));
            console.log(`模型判停至首包语音：${metrics.firstAudioMs.at(-1)} ms`);
          }
        }
        if (event.item_id !== active.item) return stop('unexpected output item');
        active.buffer = Buffer.concat([active.buffer, Buffer.from(event.delta, 'base64')]);
        if (active.buffer.length > 48000 * 30) return stop('output queue limit');
        break;
      case 'response.done':
        if (event.response.status === 'failed') return stop('generation failed');
        if (active?.id !== event.response.id || active.done) break;
        active.done = true;
        if (!voice && event.response.status === 'completed') {
          const text = event.response.output.flatMap(item => item.content ?? [])
            .filter(part => part.type === 'output_text').map(part => part.text).join('').trim();
          if (text) postText(text).then(() => {
            metrics.messages++;
            console.log('已发送会中回复。');
          }).catch(() => stop('meeting text delivery failed'));
        }
        break;
      case 'error': stop(`gateway error ${String(event.error?.code ?? 'unknown').slice(0,60)} ${event.error?.param ?? ''}`); break;
    }
  }

  async function start() {
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    deadline = setTimeout(() => stop('connection timeout'), 22000);
    meeting = await connect({ receive: guard(onFrame), stop, finish });
    if (stopped) return meeting.close();
    if (mode === 'listen') {
      meeting.send(protocol.encodeSessionCreate(format));
      return;
    }
    gateway = new Socket(`${gatewayUrl}?model=${model}`, {
      headers: { Authorization: `Bearer ${apiKey}` }, handshakeTimeout: 9000, perMessageDeflate: false });
    gateway.on('upgrade', response => { metrics.requestId = [response.headers['x-request-id'], response.headers['x-astergate-trace-id']].find(validId); });
    gateway.on('message', guard(onModel));
    gateway.on('error', () => stop('gateway socket error'));
    gateway.on('close', () => stop('gateway closed'));
  }
  start().catch(() => stop('meeting connection failed'));
  return promise;
}
