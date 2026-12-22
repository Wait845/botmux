# 飞书会议实时音频测试

独立命令行示例，复用 Botmux 的飞书会议音频协议。直接接收会场 PCM，不依赖字幕，不读 `bots.json`，不启动或替换常驻 Botmux 服务。仅支持中国版飞书企业自建应用、单路混音和兼容 `gpt-realtime-1.5` 的 Realtime WebSocket 网关。

## 准备

使用公司批准的专用机器人和测试会，避免其他程序同时使用同一机器人入会。启用机器人能力，申请以下**应用身份**权限并发布生效：

- `vc:meeting.bot.join:write`：加入和离开会议。
- `vc:meeting.bot.realtime:write`：获取实时音频连接地址，收音自检也需要。
- `vc:meeting.message:write`：入会通知和文字回复，三种模式都要发通知。

确保主持人允许 AI 智能体发言。机器人入会不代表音频权限已开通。请先获得企业和全体参会人同意，不要让未同意的人中途进入。

## 启动

源码方式需要 Node.js 22+ 和 pnpm。从仓库根目录运行：

```sh
pnpm install --frozen-lockfile --ignore-scripts
cd examples/feishu-realtime
node --import tsx enterprise-cli.mjs --check
node --import tsx enterprise-cli.mjs
```

`--check` 仅验证身份、检查已授权权限，不入会。自查接口不可用时会显示未确认，并以非零状态退出。也可以在 macOS 双击 `企业会议测试.command`。要在另一台机器测试，可在本目录运行 `sh bundle-enterprise.sh`（需要 Python 3），复制 `Feishu-Meeting.zip` 到目标机解压，只需 Node.js 22+，执行 `node enterprise-runner.mjs`。

按终端提示填写 App ID 和 App Secret（隐藏输入）。输入九位会议号或标准会议链接，选择模式。模型模式还需填写经批准的 `wss://主机/v1/realtime` 地址（不含查询参数）与对应的 API Key。核对地址和机器人身份，再输入 `YES` 入会。可以通过本机密钥管理工具注入 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`ASTERGATE_REALTIME_URL`、`ASTERGATE_API_KEY`。只有预设了网关地址才会使用环境里的网关密钥。请勿将凭证提交到仓库或发到群里。

## 验收

1. **本机收音检测**：20 秒内仅统计本机收到的 PCM 时长和峰值，不连接模型，不发回音频。开麦说话并核对接收计数。非零峰值并不能保证人声清晰。
2. **听语音回文字**：说「Alex，六乘七是多少？」检查会中聊天是否收到回答。此模式不发回语音。
3. **全双工语音**：建议戴耳机。先说「Alex，请慢慢从一数到二十」，中途说「Alex，停，六乘七是多少？」检查是否停止数数并回答新问题。终端延迟从模型判停计到首包模型音频，不包括飞书收放音及判停时间。

模式 2、3 会把测试期间的**全部会场音频**发往指定网关及其上游，可能计费。点名是模型指令，不是收音开关。示例不将音频、对话原文或密钥写入文件；飞书会中消息及服务商留存规则另计。按 Ctrl+C 停止，最长 5 分钟，结束会尝试退会。断网或强制退出后请核对参会列表，必要时手动移除机器人。遇到 `99991672` 时检查报错所列权限、应用身份及已发布版本。
