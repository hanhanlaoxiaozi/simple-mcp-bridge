# simple-mcp-bridge

基于 Node.js 和官方 MCP SDK 的 stdio 服务。MCP 客户端通过 `query_model` 调用已配置的 OpenAI 兼容模型，获得回复文本、token 用量和请求耗时。

## 安装与配置

需要 Node.js 22 或更高版本。在仓库目录执行：

```sh
npm ci
cp config.example.json config.json
```

PowerShell 可使用 `Copy-Item config.example.json config.json`。按需修改本地配置：

- `defaultProfile` 选择省略 `profile` 时使用的配置。每个 profile 可配置 `baseURL`、`model` 和可选的 `apiKey`。例如将 `baseURL` 设为 `https://api.openai.com/v1`，桥接服务会追加 `/chat/completions`。
- 非空的 `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_MODEL` 分别覆盖所选 profile 的对应字段。连接多个提供方时，可在本地配置文件中分别设置凭据，以免全局覆盖将同一个 key 发给不同服务。
- 仅用环境变量时可省略 `config.json`。此时 profile 名为 `default`，必须提供 base URL 和模型。无需认证的本地服务可省略 key。
- `timeoutMs` 默认为 15000，允许 1 到 60000 毫秒，涵盖从发送请求到读取响应体的时间。

服务从 `server.js` 所在目录读取 `config.json`，该文件已被 Git 忽略。请将实际 API key 保存在本地配置文件或服务进程的环境中。

## 跨平台启动脚本

仓库提供两个等价入口 `start.bat`（Windows）和 `start.sh`（macOS/Linux），内部都执行 `npm start -- <参数>`，参数和退出码会原样传递给 `node server.js`。

前置要求：Node.js 22 或更高版本；首次使用先在项目根目录执行 `npm ci`。若要用 `--test` 自检或连接真实模型，还需按上一节准备 `config.json`（或相应环境变量）。

### Windows

在资源管理器中双击 `start.bat`，或在 cmd / PowerShell 中执行：

```bat
start.bat
start.bat --test
```

PowerShell 需要当前目录前缀：`.\start.bat --test`。

### macOS / Linux

```sh
chmod +x start.sh   # 首次运行时添加可执行权限（仓库已保留可执行位）
./start.sh
./start.sh --test
```

Windows 的 Git Bash 中也可以运行 `./start.sh`。若脚本在 Windows 检出时被转成 CRLF 换行而无法执行，请改用 `start.bat`，或执行 `git config core.autocrlf input` 后重新检出。

### 参数与退出码

脚本把全部参数转发给 `npm start`，因此 `./start.sh --test` 与 `start.bat --test` 都等价于 `npm start -- --test`。脚本返回 npm/node 的退出码：成功为 0，启动失败、参数非法或自检失败时为非零。两个脚本已对含空格和中文的路径加引号，可从任意目录调用。普通 `npm start` 会作为 stdio MCP 服务持续运行，等待客户端消息；`--test` 自检完成后立即退出。

## 终端演示

```sh
npm start -- --test
```

自检使用默认 profile 发送一次 `Reply with OK.` 并输出真实响应。失败时在 stderr 输出简短错误，以退出码 1 结束。也可运行 `npm test`，使用本地 HTTP mock 和真实 MCP stdio 客户端验证流程。

正常启动使用 `npm start`。工具只接收必填的 `prompt` 和可选的 `profile`，例如 `{"prompt":"回复 OK","profile":"local"}`。成功时返回 JSON 文本和等价的 MCP 结构化结果：

```json
{
  "text": "OK",
  "usage": { "prompt_tokens": 9, "completion_tokens": 1, "total_tokens": 10 },
  "elapsed_ms": 287
}
```

上游未报告的 token 项为 `null`。HTTP 错误、超时和无效响应会返回 MCP 工具错误。

## 接入 Claude Code 和 Codex

以下示例使用本地 `config.json`。将入口换成实际绝对路径，Windows 上可用 `C:/path/to/simple-mcp-bridge/server.js`。确保客户端能在 PATH 中找到 Node.js，也可以直接使用 Node.js 可执行文件的绝对路径。

```sh
claude mcp add --transport stdio simple-mcp-bridge -- node "/absolute/path/to/simple-mcp-bridge/server.js"
claude mcp list
```

在 Claude Code 会话中用 `/mcp` 检查连接，再请求“用 query_model 向默认模型发送‘请回复 OK’”。[Claude Code MCP 文档](https://code.claude.com/docs/en/mcp)

```sh
codex mcp add simple-mcp-bridge -- node "/absolute/path/to/simple-mcp-bridge/server.js"
codex mcp list
```

启动 Codex 会话后可用 `/mcp` 查看工具。若使用环境变量配置服务，可在 Codex 的 `[mcp_servers.simple-mcp-bridge]` 配置中用 `env_vars = ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_MODEL"]` 转发启动 Codex 时已有的环境变量。[Codex MCP 文档](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

## 架构

```text
Claude Code / Codex -> MCP stdio -> query_model
                                     |
                                     v
                    解析 profile 和环境变量 -> POST /chat/completions
                                     |
                                     v
                         文本、token 用量、耗时
```

服务模式下 stdout 仅承载 MCP 协议。每次调用发送一个非流式用户消息，并返回第一条文本回复。端点和凭据由服务端配置控制，工具拒绝额外参数。HTTP 请求禁用重定向，工具错误只返回简短诊断。

项目使用 [MIT 许可证](LICENSE)。反馈问题时请附 Node.js 版本、操作系统和脱敏后的复现步骤，并移除 API key、私有端点和真实业务提示词。
