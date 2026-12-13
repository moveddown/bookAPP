# MCP 服务器配置与标准输入输出消息

2026-12-04，注释清理（#852）第 6 个 PR（electron）。

## 背景

electron/mcp/mcp-manager.ts 将外部配置转换为运行时服务器，并在子进程字节流上重组 JSON-RPC。字段类型不能单独说明配置格式的来源、工具名的含义或消息的边界。

## 决定

读取 Claude Desktop 形状的服务器配置，区分 stdio 使用的命令、参数、环境变量和 SSE 配置项中的 URL。当前连接实现只启动 stdio 子进程。工具描述保留服务器原始名称。stdout 上每行承载一条 JSON-RPC 消息，接收缓冲区必须把不完整的尾段留到下次读取。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/mcp/mcp-manager.ts`

- `MCPServerConfig`：MCP 服务器配置（兼容 Claude Desktop 格式）
- `command`：stdio 模式：要执行的命令
- `args`：stdio 模式：命令参数
- `env`：stdio 模式：环境变量
- `url`：SSE 模式：服务器 URL
- `MCPConfig`：MCP 配置文件格式（兼容 Claude Desktop）
- `name`：工具名（MCP 原始名称）
- 加载 MCP 配置文件 兼容 Claude Desktop 格式
- `lines`：MCP 使用 \n 分隔的 JSON-RPC 消息
- `line`：保留最后一行（可能不完整）
