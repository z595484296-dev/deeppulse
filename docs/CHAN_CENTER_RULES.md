# 线段代理的固定核心与离开回试实验

规则标识：`segment-overlap-lifecycle-v1`。

本模块实现独立的固定核心、延伸、离开、回试状态机，不复用上游的单反向段/不重叠回退区域，也不只在页面修改术语。它仍以线段作代理；尚未证明这些线段就是递归定义中已完成的次级别走势类型。因此所有输出 `strict:false`、`mayRepaint:true`，不提供严格中枢认证、趋势/扩张结论、背驰、买卖点或交易动作。

## 接口和输入

`analyzeCenterStudy(segments, closedRows, {engine:'local'|'upstream'})` 返回 `{centers, centerStudy, decomposition}`。默认 local。它不取行情、不读写文件、不调用 AI；调用方必须先按当前回放截止截断行情，再排除观察末根，传入闭合前缀。不可先对完整未来样本计算再过滤形状。

v2.5.10 新增的 `decomposition` 仅枚举有效链内全部相邻三段正宽交集与种子/观察/候选引用，报告共享观察段，不给它们互斥归属或完成走势资格。`readyForRecursion=false`；不改变下述绘图生命周期。范围见 [分解与推演说明](CHAN_TRADE_2.5.10.md) 及 [原始定义审查](CHAN_RECURSION_REVIEW.md)。

`closedRows` 为 1..5000 根严格递增 ISO 日期和有限、正值、合法 OHLC。任何行情行无效则整次返回空结果 `invalid_rows`，不会自动删行拼接。额外行情字段不进入输出。

输入段采用现有结构：`fromIndex/toIndex`、`from/to:{index?,date,price}`、`direction/state`。日期和价格必须符合对应原始 bar，首尾索引递增、方向与价格一致。每个几何单元的 `low/high` 重新取原始 `closedRows[fromIndex..toIndex]` 的全部极值，不信任输入段的端点包络 `low/high`。因此内部影线进入核心时，即使终点仍在外侧，也不会误判为区间外回试。

- local：状态只接收 `rule_met/forming/waiting_gap/waiting_stroke`。`rule_met` 必须提供匹配的 `confirmIndex/confirmAt`，在闭合前缀内且不早于端点。其余状态允许两项均为 null 或缺省；若提供任何一项，则必须是完整有效、非未来的证据对。仅 `rule_met` 进入几何就绪链；其余状态不能完成种子或回试，也不因未知时点被误标为非法链。
- upstream：状态必须是 `snapshot`。不接收非空 `confirmIndex/confirmAt`，不凭端点或“不是末段”制造完成时钟。
- 相邻段必须索引和价格衔接、方向交替。非法段或未就绪段断链；不得跨其拼接三段。后续独立完整有效链可以继续产生结果。乱序/重复的已覆盖时间段不会重新组成相同区域。

## 固定核心与状态

1. 在每条有效连续链中寻找最早三个连续单元的正宽度交集：`low=max(low1,low2,low3)`，`high=min(high1,high2,high3)`，必须 `low<high`。只有点接触时不造矩形；找不到则继续寻找下一合法三段。没有单段回退。
2. 核心形成后固定，不随后续成员滚动收窄。不在同一活动核心内反复用滑动三段生成重复区域。`outerLow/outerHigh` 是全部已参与单元（含离开和回试）的行情范围，不冒称原文同向段定义的 DD/GG。
3. 新增单元在核心内延展时记录 `extended`。若其终点在外侧且方向朝该侧，记录 `departed`，状态转为 `awaiting_return`。离开段可以穿过核心，不要求其整体已经完全脱离核心。
4. 等待回试时，后续单元的整个范围只要与核心接触，就记录 `returned` 并回到 `extending`；恰好触边额外记录 `boundary_touch`。该版本明确把等号算返回，不能展示为“严格未回到”。
5. 只有存在一段方向与离开侧一致的、形成后新增的离开单元，且后续反向单元整个范围位于同一侧外部，才记录 `outside_return`。它只是当前代理序列下的区间外回试观察，不命名为破坏确认/三买/三卖。
6. 回试跨越整个核心后又在另一侧收尾，可先记录返回，再记录相反方向离开，继续等待新回试。
7. 种子第三段不兼任形成后的离开单元。这是明确的实验边界：如果形成后的第一单元已经全在区间外且朝内，只记区间外等待，不能把种子最后一段补造成已完成离开并立即宣称 `outside_return`；需要新的可配对离开，或回到核心。
8. 区间外回试观察成立后，从该次实际离开单元重新寻找下一组三段种子，允许离开、回试成为新区域组成部分。不受“每个高级段仅一个区域”限制；多个区域不等于已经证明趋势、扩张或递归级别。

价格用原始数值直接比较，不做隐含容差或四舍五入。调用方如需 tick 归一化，应在形成唯一行情输入前完成并公开口径；不得仅在显示时改变比较结果。

## 输出与证据时钟

`centerStudy`：`rule, qualification, strict:false, inputCount, eligibleCount, reason`。

`qualification` 为 `experimental_segments` 或 `snapshot_segments`。`reason`：

| 值 | 含义 |
| --- | --- |
| observed | 有当前样本区域观察 |
| no_overlap | 有至少三段就绪几何，但没有有效链的正宽交集 |
| insufficient_segments | 几何就绪单元不足三个 |
| pending_segments | 包含未就绪本地段；已有区域可保留有效前缀观察 |
| partial_invalid_chain | 存在非法或断裂段；仅保留独立有效链结果，不能称全链正常 |
| invalid_rows / invalid_segments / invalid_engine | 输入整体类别或行情无效，返回空结果 |

每个区域：

`id, rule, qualification, strict:false, mayRepaint:true, state, fromIndex, toIndex, low, high, outerLow, outerHigh, formationIndex, confirmIndex, confirmAt, evidenceIndex, evidenceAt, observedIndex, observedAt, seed, members, events`。

- ID 为种子起点索引和第三段端点索引组合；延伸不改 ID。它是同一输入口径内的标识，跨标的/周期/复权/引擎不得直接比对 ID。
- `formationIndex` 是第三种子几何端点，不是获知日。
- local `confirmIndex/At` 是三个种子证据位置的最大值，仅为此次实验形成所用证据；形成后固定。`evidenceIndex/At` 随参与段证据取最大值，不倒退。不是全历史首次出现记录。
- upstream 上述确认与证据字段以及单元/事件中的证据一律为 `null`；仅 `observedIndex/At` 指向此次闭合前缀末根，表明当前才观察到这份快照。
- 每个区域的 `observedIndex/At` 始终是本次闭合前缀末根。后续新增输入可能重画历史区域；必须重新计算并在调用层比较，不能把上一前缀的结果当不可撤回事实。
- `seed` 恰好三单元；`members` 含当前核心实际处理的种子、延伸、离开和回试单元。成员为新对象，不引用输入结构。

单元固定字段：`id,fromIndex,toIndex,fromPrice,toPrice,direction,low,high,state,evidenceIndex,evidenceAt`。

事件固定字段：`kind,unitId,atIndex,evidenceIndex,evidenceAt,direction`。事件种类为 `formed/extended/departed/returned/boundary_touch/outside_return`；`atIndex` 为几何单元终点，事件证据位置是到该事件为止所有依赖证据的最大值。上游仍为 `null`。事件 direction 是核心的空间侧别，不把它作为买卖方向。

## 固定反例与验收

测试入口：`node --test tests/test_chan_centers.mjs`。

核心例 `10→20→15→25` 形成 `[15,20]`；新增 `25→18` 仍为同一核心，不能缩为 `[18,20]`。再 `18→30` 等待回试；`30→22` 为区间外回试观察，`30→19` 为返回，`30→20` 为触边返回。如果 `30→22` 内部最低是 19，则必须返回，不能仅看终点。

测试还覆盖多区域、pending 尾段、确认时间延后、未来/伪造证据拒绝、非法断链不拼、上游未知时间、镜像对称、不修改输入、闭合前缀不受未传入后缀影响。上述机械测试不构成真实标注集或完整递归缠论认证。

已增加真实算法管线回归 `tests/test_chan_center_pipeline.mjs`：固定合成 OHLC 经 `analyzeChan/buildChanFrame` 自行生成笔和线段，257 根样本产生 5 条 `rule_met` 与一个非空区域；未人工指定已确认状态。逐前缀、前后跳转、排除末根/未来扰动、上下镜像均验证到纯 HTML 结果。另用三个固定 521 根合成路径分别覆盖实际离开、返回、外侧回试，验证事件在所需证据前缀可以重现且不能提前一根宣称获知。改换样本起点须重新计算索引，不接纳旧样本坐标。

## 2026-09-14 原始定义复核与下一边界

复核来源：[用户参考站核心概念](https://openclarr.com/learn/core-concepts)、[缠中说禅原作者第 20 课](https://blog.sina.cn/dpool/blog/s/blog_486e105c010007zw.html)。后者为原作者账号的可访问移动页面，不依赖转载或二手买卖点说明。

原文讨论的是连续次级别走势类型及其递归关系；三段初始交集确定后，后续延续不滚动缩核。原文还区分核心与围绕其产生的波动范围，不能仅因新旧矩形不重叠就宣布趋势。当前实验以就绪线段代替走势类型，并不完成这些递归前提。

原文第三类点描述含回试不穿越边界的条件；本模块把等号保守归入触边返回，并单独记录事件。这是明确的实验约定，不是实现该类点的判定器。第三种子不能兼任形成后的离开也是本模块的观察边界，不能据此声称覆盖原文全部可分解情况。

尚缺严格递归输入合同：每个已完成次级别走势类型的级别、方向、分解成员、完成条件和当时证据时钟；由这些类型而非裸线段构造同级核心、同向 Z 单元和外围关系；对合法分解歧义、级别扩张及逐前缀修正/撤回建立人工标注验收。现有合成回归证明固定算法自洽、数据隔离和真实管线兼容，不等于人工真实行情标注认证。上游仍没有首次确认时点；不得将快照端点当作历史可知日。
