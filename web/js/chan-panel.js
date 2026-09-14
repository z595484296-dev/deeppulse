import { esc } from './util.js?v=2.5.14';
import { chanReading, selectChanLayers, SEGMENT_STATES } from './chan-view.js?v=2.5.14';
import { CENTER_STATES } from './chan-center-view.js?v=2.5.14';
import { AUTHOR_MARKER_LABELS, resolveMarkerSelection } from './chan-marker-view.js?v=2.5.14';

export function chanOverlaySeries(result, rows, enabled, mode = 'recent', { selectedCenterId, selectedMarkerId } = {}) {
  const show = enabled && result?.status === 'ready';
  const layers = show ? selectChanLayers(result, mode) : { fractals: [], strokes: [], zones: [] };
  const { fractals, strokes, zones, segments = [], centers = [], authorMarkers = [] } = layers;
  const selectedMarker = resolveMarkerSelection(authorMarkers, selectedMarkerId ?? 'latest').id;
  const selected = selectedCenterId === undefined ? centers.at(-1)?.id : selectedCenterId;
  return [
    ...['top', 'bottom'].map(type => ({
      id: `chan-${type}`, name: type === 'top' ? '顶分型（实验）' : '底分型（实验）',
      type: 'scatter', xAxisIndex: 0, yAxisIndex: 0, silent: true,
      symbol: 'triangle', symbolRotate: type === 'top' ? 180 : 0, symbolSize: 8,
      itemStyle: { color: type === 'top' ? '#f4b840' : '#4f8cff' }, tooltip: { show: false },
      data: fractals.filter(point => point.type === type).map(point => [rows[point.index].date, point.price]),
    })),
    { id: 'chan-strokes', name: '候选笔', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: [], silent: true,
      markLine: { silent: true, symbol: ['none', 'none'], label: { show: false }, lineStyle: { color: '#a78bfa', width: 2, type: 'dashed' },
        data: strokes.map(stroke => [{ coord: [rows[stroke.fromIndex].date, stroke.from.price] }, { coord: [rows[stroke.toIndex].date, stroke.to.price] }]) },
      markArea: { silent: true, label: { show: false }, itemStyle: { color: 'rgba(79,140,255,.12)', borderColor: '#4f8cff', borderWidth: 1 },
        data: zones.map(zone => [{ xAxis: rows[zone.fromIndex].date, yAxis: zone.low }, { xAxis: rows[zone.toIndex].date, yAxis: zone.high }]) },
    },
    ...['rule_met','pending'].map(state => ({ id:`chan-segments-${state}`, name:state==='rule_met'?'线段（满足实验规则）':'线段（待确认）',
      type:'line',xAxisIndex:0,yAxisIndex:0,data:[],silent:true,
      markLine:{silent:true,symbol:['none','none'],label:{show:false},lineStyle:{color:'#159d9c',width:3,type:state==='rule_met'?'solid':'dashed'},
        data:segments.filter(s=>state==='rule_met'?s.state==='rule_met':s.state!=='rule_met').map(s=>[{coord:[rows[s.fromIndex].date,s.from.price]},{coord:[rows[s.toIndex].date,s.to.price]}])} })),
    { id: 'chan-centers', name: '线段代理区域', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: [],
      markArea: { silent: false, tooltip: { show: false },
        data: centers.filter(center => rows[center.fromIndex] && rows[center.toIndex]).map(center => [{
          name: center.id, xAxis: rows[center.fromIndex].date, yAxis: center.low,
          label: { show: center.id === selected, position: 'insideTop', color: '#3971c7',
            formatter: `所选区域 · ${CENTER_STATES[center.state] || '状态待核对'}` },
          itemStyle: { color: center.id === selected ? 'rgba(79,140,255,.16)' : 'rgba(79,140,255,.035)',
            borderColor: center.id === selected ? '#4f8cff' : 'rgba(79,140,255,.35)',
            borderWidth: center.id === selected ? 2 : 1, borderType: 'dashed' },
        }, { xAxis: rows[center.toIndex].date, yAxis: center.high }]),
      },
    },
    ...Object.keys(AUTHOR_MARKER_LABELS).map(kind => ({ id: `chan-author-${kind}`, name: AUTHOR_MARKER_LABELS[kind],
      type: 'scatter', xAxisIndex: 0, yAxisIndex: 0, silent: false, symbol: 'triangle',
      symbolRotate: kind.endsWith('_sell') ? 180 : 0, tooltip: { show: false },
      data: authorMarkers.filter(marker => marker.kind === kind && rows[marker.index]).map(marker => ({
        id: marker.id, name: marker.id, value: [rows[marker.index].date, marker.price],
        symbolSize: marker.id === selectedMarker ? 16 : 10,
        symbolOffset: [kind.startsWith('third_') ? 9 : -9, kind.endsWith('_buy') ? 10 : -10],
        itemStyle: { color: marker.side === 'buy' ? '#d9534f' : '#159d9c', opacity: marker.id === selectedMarker ? 1 : .45 },
        label: { show: true, formatter: AUTHOR_MARKER_LABELS[kind].replace('二', '2').replace('三', '3').replace('候选', ''),
          position: marker.side === 'buy' ? 'bottom' : 'top', fontWeight: marker.id === selectedMarker ? 'bold' : 'normal' },
      })),
    })),
  ];
}

export function chanSummaryHtml(result, context, changes, { showReading = true } = {}) {
  const stroke = result.strokes.at(-1);
  const zone = result.zones.filter(item => !stroke?.chainId || item.chainId === stroke.chainId).at(-1);
  const number = value => Number.isFinite(value) ? value.toFixed(2) : '—';
  const reading = chanReading(result, context);
  const readingHtml = `<section class="chan-reading"><span class="chan-eyebrow">${context.replay ? '历史回放' : '当前观察'} · ${esc(context.name)} · ${esc(context.period)} · ${esc(context.adjustment)}</span><h3>${esc(reading.title)}</h3><p>${esc(reading.detail)}</p><small>参与计算的最后收盘：${esc(context.evaluatedDate || '—')} · ${number(context.evaluatedClose)}。${context.replay ? '回放不包含截止时间之后的K线；页面顶部报价仍为当前行情。' : '末根K线暂不参与计算。'}</small></section>`;
  return `${showReading ? readingHtml : ''}
    <div class="chan-evidence">
    <p>${result.status === 'invalid' ? '数据未通过校验，暂不画线。' : !stroke ? '当前样本尚不足以形成候选笔。' : `末笔候选${stroke.direction === 'up' ? '上行' : '下行'}：${esc(stroke.from.date)} ${number(stroke.from.price)} → ${esc(stroke.to.date)} ${number(stroke.to.price)}；识别依据截至 ${esc(stroke.confirmAt)}。`}</p>
    ${zone ? `<p>最近笔级重叠区候选：${number(zone.low)}–${number(zone.high)}；识别依据截至 ${esc(zone.confirmAt)}。这不是严格缠论中枢。</p>` : '<p>当前没有满足本实验规则的笔级重叠区候选。</p>'}
    </div>${chanSegmentHtml(result)}${chanChangesHtml(changes)}<details class="chan-rules"><summary>计算依据与术语说明</summary><p>样本 ${esc(context.firstDate)} 至 ${esc(context.lastDate)}；排除可能未收盘的末根 ${esc(result.excludedLastDate || '—')}。仅按加载区间计算，改变样本可能改变起始结构。</p><div class="chan-metrics"><span><b>${result.fractals.length}</b>分型</span><span><b>${result.strokes.length}</b>候选笔</span><span><b>${result.zones.length}</b>笔级重叠区候选</span></div><p>分型是局部转折形态；候选笔连接符合间隔规则的交替分型；重叠区是三候选笔共有的价格范围，不等于严格中枢。</p><p>规则 ${esc(result.version)}：方向化处理包含关系；三根合并K线识别分型；交替分型中心间隔至少4根合并K线，两个分型的三根合并K线价格区间须沿笔方向递进且互不包含（允许部分重叠），端点须包住整笔原始高低点（含端点K线）。等价或区间包含不强行连笔。三候选笔的正宽度重叠仅作观察；线段按特征序列实验规则计算，尚不代表完整严格缠论，不计算中枢、背驰或买卖点。图形标在发生日，不代表当日已能识别；识别还需后续K线。</p><ul>${result.warnings.map(warning => `<li>${esc(warning)}</li>`).join('')}</ul><ol>${result.fractals.slice(-8).map(point => `<li>${point.type === 'top' ? '顶' : '底'}分型：${esc(point.date)} · ${number(point.price)}；识别依据截至 ${esc(point.confirmAt)}</li>`).join('')}</ol><a href="https://openclarr.com/learn/core-concepts" target="_blank" rel="noopener noreferrer">参考产品的概念说明</a></details>`;
}

export function chanSegmentHtml(result) {
  const segments=result.segments||[],last=segments.at(-1),number=n=>Number.isFinite(n)?n.toFixed(2):'—';
  const headline=last?`${last.direction==='up'?'上行':'下行'}线段 · ${SEGMENT_STATES[last.state]||'待核对'}`:'线段尚未形成';
  return `<details class="chan-segment"><summary>${esc(headline)} <span>查看线段依据</span></summary><p>切换上方“骨架 · 线段”可单独看线段。青绿色实线：满足当前实验规则；虚线：仍在形成或等待。均依赖候选笔，不表示永久确认或交易信号。</p>${last?`<p>${esc(last.from.date)} ${number(last.from.price)} → ${esc(last.to.date)} ${number(last.to.price)}，共 ${last.strokeCount} 笔；识别依据截至 ${esc(last.confirmAt)}。</p>`:'<p>至少需要三笔及合法起始重叠，线段结束还需特征序列证据；不强行画出结构。</p>'}<ol>${segments.slice(-4).map(s=>`<li><b>${esc(SEGMENT_STATES[s.state])}</b> · ${esc(s.from.date)} → ${esc(s.to.date)}<p>${s.evidence.case==='gap_reverse'?'第一、第二特征元素有缺口；'+(s.evidence.reverseSequence.length?'已出现反向特征序列分型。':'还在等待反向特征序列分型。'):s.evidence.case==='no_gap'?'特征序列分型无缺口。':'尚未出现合法结束分型。'}${s.state==='waiting_stroke'?' 证据涉及末笔，尚不能标为满足规则。':''} 依据截至 ${esc(s.confirmAt)}。</p></li>`).join('')}</ol><small>规则 ${esc(result.segmentRule||'feature-sequence-v1')}；起始区间、笔的重画或复权变化可能改变划分。复杂边界仍需更多标注样本验证。</small></details>`;
}

export function chanChangesHtml(changes) {
  if (!changes) return '';
  const events = changes.events || [];
  const labels = { added: '新增', removed: '撤回', extended: '延伸', revised: '重画', evidence: '依据更新' };
  const headline = changes.status === 'invalid' ? '数据校验未通过，暂不比较结构变化'
    : changes.status === 'initial' ? '起始样本，尚无上一根可比较'
      : events.length ? Object.entries(changes.counts).filter(([, n]) => n).map(([k, n]) => `${labels[k]} ${n}`).join(' · ')
        : '没有新增、延伸或撤回的结构';
  const number = n => Number.isFinite(n) ? n.toFixed(2) : '—';
  const describe = (kind, s) => !s ? '—' : kind === 'gaps' ? `第 ${s.fromIndex + 1} 根后断开，从第 ${s.toIndex + 1} 根独立识别（依据截至 ${s.evidenceAt}，不是行情缺失）`
    : kind === 'authorMarkers' ? `${AUTHOR_MARKER_LABELS[s.type]} ${s.date} ${number(s.price)}（观察截至 ${s.observedAt}；首次确认未知）`
    : kind === 'fractals' ? `${s.type === 'top' ? '顶' : '底'} ${s.date} ${number(s.price)}`
    : ['strokes','segments','bigSegments','superiorSegments'].includes(kind) ? `${s.fromDate} ${number(s.fromPrice)} → ${s.toDate} ${number(s.toPrice)}`
      : `${number(s.low)}–${number(s.high)}（依据截至 ${s.confirmAt}）`;
  const evidence = s => `${s?.state ? SEGMENT_STATES[s.state] || CENTER_STATES[s.state] || '状态待核对' : s?.mayRepaint ? '末端可变' : '非末端候选'}；依据截至 ${s?.evidenceAt || s?.confirmAt || '未知'}${Number.isFinite(s?.outerLow) ? `；外围 ${number(s.outerLow)}–${number(s.outerHigh)}` : ''}`;
  const eventHtml = event => {
    const before = event.kind === 'centers' ? `${describe(event.kind, event.before)} · ${evidence(event.before)}` : event.action === 'evidence' && event.kind !== 'gaps' ? evidence(event.before) : describe(event.kind, event.before);
    const after = event.kind === 'centers' ? `${describe(event.kind, event.after)} · ${evidence(event.after)}` : event.action === 'evidence' && event.kind !== 'gaps' ? evidence(event.after) : describe(event.kind, event.after);
    return `<li><b>${esc(labels[event.action])} · ${esc(event.label)}</b><p>之前：${esc(before)}<br>现在：${esc(after)}</p></li>`;
  };
  return `<details class="chan-changes"><summary>这一根带来了什么 <span>${esc(headline)}</span></summary><p>观察截止 ${esc(changes.fromDate || '—')} → ${esc(changes.toDate || '—')}，只比较相邻两份数据前缀；不是与上次刷新或滑块停留位置比较。两份都排除各自末根。</p>${events.length ? `<ol>${events.map(eventHtml).join('')}</ol>` : `<p>${esc(headline)}。</p>`}<small>“撤回 / 重画”指算法结构变化，不表示价格反转；“依据更新”不代表永久确认。更换样本区间或复权版本仍可能改变历史结构。</small></details>`;
}

export function centerFrameChanges(changes) {
  if (!changes) return changes;
  const events = changes.events.filter(event => event.kind === 'centers');
  return { ...changes, events,
    counts: Object.fromEntries(Object.keys(changes.counts).map(key => [key, events.filter(event => event.action === key).length])) };
}
