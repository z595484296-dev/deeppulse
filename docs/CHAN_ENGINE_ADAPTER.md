# chanlun-engine：底层接入与边界

## 本轮交付

用户提供的链接末尾包含中文，实际项目为
[chanlunym666/chanlun-engine](https://github.com/chanlunym666/chanlun-engine)。
固定源码 commit：27cf32b17be5311f2d64787e6b7694aa8b1dac95。
原项目 MIT 许可及署名保留于 vendor/chanlun-engine/LICENSE；只使用 Rust 计算库，
不安装上游的通达信/MT4 DLL，不执行其部署脚本，不改变交易终端或系统 PATH。
依赖为 log 0.4.34，使用 lockfile 和相应许可；vendored 核心未作算法修改。

本地进程通过标准输入接收高低价，输出 JSON；Python 入口为 chan_engine.calculate。
只做只读计算，不自行获取市场数据、不持久化、不调用 AI、不访问账户或下单。
v2.5.4 已在个股 K 线上方提供手动算法切换与回放。默认仍是深脉实验规则；
鲸小财和墨水屏没有切换至此引擎。

## 规则差异

| 项目 | 必须保留的真实口径 |
| --- | --- |
| upstream-default | 作者默认 Case3/Case4 扩展启用，笔与各段级别一起使用 |
| extensions-off | 仅关闭 Case3/Case4；Case2 等规则仍存在，不得命名为严格版 |
| 层级 | 笔→线段→大段→高级段；结构递归层次，不等于已经取得多个行情周期 |
| 分型、笔、段 | 当前输入前缀上的结构快照，未提供首次确认时间，后续可能修正 |
| upstreamCenters | 每高级段仅首个区域；端点区间计算，不是内部全部 K 线极值 |
| construction | 明确区分反向对重叠、仅单反向段、两个反向段不重叠后的回退 |
| 作者候选点 | v2.5.10 新增 authorMarkers 二/三买卖候选，独立可选视图、回放与 AI 解释；不是严格认证 |
| 自动交易信号 | tradeSignals 仍固定为空，不产生交易动作或自动推送 |

原始 bar_index 是发生位置，不是系统当时可确认的位置。不得用它填 confirmAt。
中枢模块的 single_reverse_segment 和 non_overlap_fallback 不能以“标准中枢”显示。
即使 reverse_pair_overlap 也只代表作者指定的反向段对重叠，并非严格定义认证。

## 使用与构建

Windows 源码构建需要 Rust 和 MSVC。当前机器使用项目 .runtime/chan-rust 下隔离的
Rust 1.98.1，未修改全局 PATH。scripts/build-chan-engine.ps1 自动优先使用该工具链，
否则使用 PATH 中的 Cargo；-Offline 可在依赖已有缓存时使用。
输出为 bin/deeppulse-chan-engine.exe。该二进制不提交 git，
scripts/sync-all.ps1 会先从固定源码重新编译，并随桌面运行目录同步；终端用户运行不需要 Rust。
后续如更新编译器或依赖，必须重跑测试，不以文件存在替代验证。

Python 调用示例：

```python
from chan_engine import calculate
result = calculate(closed_ohlc_bars, profile="upstream-default", cutoff=89)
```

bars 是升序字典列表：time（ISO 日期或时刻）、open/high/low/close。
周期、复权、数据源一致性由调用方保证；不可混入不同标的。
3..5000 根；cutoff 为包含该根的索引，只计算此截止点之前的数据。
尾部明确 closed=False 时剔除；未提供 closed 表示调用方已保证收盘，
UI 保守排除每个观察前缀的末根后，再显式传入 closed=True；
因此当前即使在盘后也不使用最新一根，不把可能未闭合的日/周/月 K 线算入结构。
执行超时 8 秒，缺失引擎、异常价格、乱序/重复时点、未知配置及异常结果明确失败，
不静默替换为另一套规则。结果带固定源码版本、配置、输入哈希、实际截止时点及修正风险说明。

## 当前验证

以下为初次接入的历史记录；v2.5.10 作者候选新增验收见末节与 CHAN_TRADE_2.5.10.md，不将历史数字当作本轮结果。

- 上游 cargo test --locked --all-features：74 单元测试 + 2 集成测试通过。
  存在 2 条测试代码 dead_code 警告；未标注为 test 的函数不计入通过数。
- 适配器 Rust：4 测试通过，包括区域回退/仅触边分类及递归端点映射。
- Python：8 测试通过，包含真实 exe、两种配置、输入拒绝、超时/坏输出、
  未收盘尾部剔除、2,000 根合成数据的三层非空映射，以及 34 个历史前缀。
- 前缀测试将截止点之后的数据改为无效字典，结果仍与直接截断相同，
  证明适配器没有读取后缀；**不证明上游历史结构不重画，也不证明识别无遗漏。**
- 测试数据为合成样本，尚未完成真实个股标注集、不同复权/周期或跨引擎差异验收。

## v2.5.4 页面接入

- POST /api/chan/frame 仅接受 K 线与配置，最多两份请求并发；计算当前和前一根已闭合前缀。
- 个股页可选择两种新引擎配置；显示最近结构或单独显示线段/大段/高级段。
- 快速拖动时单页仅一份请求在途，合并中间请求；切标的/周期/算法时废弃旧结果。
- 请求期间先清旧结构，失败可重试或手动切回深脉，不混合两套算法。
- “这一根带来了什么”比较相邻前缀输出，不宣称首次确认时间或永久稳定。
- 新引擎的 AI 解释按钮暂不可用，避免复用原内核上下文而产生错误解释。

## 后续验收

1. 增加完整样本内首次观察到/修正/撤回记录与标注样本对照，不伪装为原生确认时点。
2. 完成真实行情样本、桌面与窄屏验收后，再接入鲸小财与墨水屏；
   中枢、背驰、多级别和买卖点仍逐项验收，不因换引擎宣称全部完成。

## v2.5.10 作者候选点

Rust 新增 markerSchemaVersion=1 和 authorMarkers，保留原 schemaVersion、tradeSignals=[]；直接调用固定源码二买/二卖及大段区域三类识别函数，不改 vendor。二类只输出末笔端点，可靠父级缺失保留 null；三类逐原生区域调用并附 region/superior 索引，不能借用深脉的线段代理中枢。

三类只比较回试终点 K 线最低价严格高于区域上沿，或最高价严格低于下沿；内部穿越仍可能产生标记，等号不触发。高级段末端之外的合法下一回试大段不被裁掉。未应用依赖 2+N 等其他标记的联合撤回过滤，filterApplied=false。

Python 严格校验字段、索引、价格依据和原生区域，二类匹配实际笔末端方向/价格，三类匹配原区域及终点条件。添加图形 date、本次闭合截止 observedAt、confirmationAt=null、mayRevise=true 及确定性 ID。旧适配器缺 markerSchemaVersion 时后端要求重新构建，不把缺能力伪装为成功空集合。

前端仅新引擎可选作者点；闭合前缀重算、显式选择撤回保持、固定系列在关闭时清空。markerStudy 单独冻结选中一项（或确实空集合），与本地 centerStudy/普通 layers 分离。模型解释允许承认实际作者结果，推演意图仍独立；不调用交易终端或设备推送。

Rust 8/8；2000 根合法合成 OHLC 全管线得到 second_buy@index1757，并验证前缀隔离。四类非空/等号/内部穿越均有构造层级单测，其余三类不能冒称已完成真实 OHLC 非空验收。未形成专家标注准确性、严格缠论认证或真实模型质量结论。
