# 缠论快照桥接参考

协议版本为 `chan-harness-v1`，消息字段 `version` 固定为数字 `1`。宿主仅接受当前 iframe 的 `contentWindow` 和实际 origin；子页面仅接受已连接的 localhost / 127.0.0.1:3080 父窗口。回复定向发送，不使用通配 origin。此协议不调用普通聊天上下文拼接器。

| 消息 | 输入 | 输出或作用 |
| --- | --- | --- |
| `dp-chan-status` | `requestId` | `dp-chan-status-result`：`ready`、`revision`、`error`；只查询预设能力 |
| `dp-chan-generate` | `requestId`、`snapshotId`、`prompt`、`confirmed:true` | 创建专用空白会话，仅发送一次冻结提示 |
| `dp-chan-progress` | 宿主发送原请求标识 | `sessionId`、`model`；使超时后仍能定位会话 |
| `dp-chan-generate-result` | 宿主发送原请求标识 | `ok`、`reply`、`sessionId`、`model`、`error`；只有完整轮次可成功 |
| `dp-chan-open` | `sessionId` | 只允许打开本实例通过该入口创建且回传的会话 |

请求 id 为 16–100 个字母、数字、下划线或连字符；快照 id 为 64 位小写 SHA-256 十六进制字符串，提示最多 64,000 UTF-8 字节。生成消息拒绝额外字段，同 id 不同内容拒绝，相同内容复用原回执；一次仅允许一个在途解释。宿主最多等待 180 秒的模型轮次，子页面等待 190 秒的总桥接响应；任何超时都不会自动重发，也不宣称取消了宿主工作。

`POST /api/chan/prepare` 校验冻结 DTO 并构建有界提示和快照摘要；`POST /api/chan/complete` 重新绑定快照并验证回复 JSON。两个接口均不读取模型配置、不调用供应商、不获取市场数据。旧 `/api/chan/explain` 返回 410，要求刷新工作台，不走独立模型接口。原始 DTO 的字段约束由[服务端校验器](../../chan_explanation.py)及其测试定义。

宿主创建会话指定 `deeppulse-chan`，后台 `prepare(id)` 加载日志而不切换当前聊天。预设核验在创建后和发送前各执行一次；非空历史、标题保存失败或模型不可路由时不发送。每次新问题独立创建，不派生父历史。关闭或卸载 iframe 只停止回填观察，不取消可能仍在运行的模型；再次生成须由用户明确发起。

结构化回填没有修改 App 或交易的权限，也不等于内容真实性证明。独立会话与模型可见输入按 Harness 日志留存；范围及用户提示见[使用说明](../../docs/CHAN_HARNESS_2.5.8.md)。
