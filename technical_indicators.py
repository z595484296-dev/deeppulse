"""Deterministic, dependency-free technical indicators for frozen OHLCV rows.

The output is descriptive research evidence.  It deliberately avoids signal,
position, target-price, or trading-action fields.
"""

from math import sqrt


MODEL_VERSION = 'technical-indicators-v1'


def _number(value):
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if result == result and abs(result) != float('inf') else None


def _round(value, digits=2):
    return None if value is None else round(float(value), digits)


def _ema(values, period):
    if len(values) < period:
        return None, []
    alpha = 2.0 / (period + 1.0)
    current = sum(values[:period]) / period
    series = [None] * (period - 1) + [current]
    for value in values[period:]:
        current = value * alpha + current * (1.0 - alpha)
        series.append(current)
    return current, series


def _wilder(values, period):
    if len(values) < period:
        return None
    current = sum(values[:period]) / period
    for value in values[period:]:
        current = ((period - 1) * current + value) / period
    return current


def _dated_extreme(rows, field, choose):
    candidates = [(row[field], row.get('date')) for row in rows if row.get(field) is not None]
    if not candidates:
        return None
    value = choose(row[0] for row in candidates)
    date = next((row[1] for row in reversed(candidates) if row[0] == value), None)
    return {'value': _round(value), 'date': str(date or '')}


def calculate(rows):
    """Return transparent technical statistics for chronologically ordered rows."""
    clean = []
    for raw in rows or []:
        if not isinstance(raw, dict):
            continue
        close = _number(raw.get('close'))
        if close is None or close <= 0:
            continue
        clean.append({
            'date': str(raw.get('date') or ''),
            'open': _number(raw.get('open')), 'close': close,
            'high': _number(raw.get('high')), 'low': _number(raw.get('low')),
            'volume': _number(raw.get('volume')), 'amount': _number(raw.get('amount')),
        })
    if len(clean) < 10:
        return {
            'modelVersion': MODEL_VERSION, 'status': 'insufficient',
            'observations': len(clean), 'minimumRequired': 10,
            'asOf': clean[-1]['date'] if clean else '',
            'boundary': '样本不足，仅保留原始行情，不生成技术指标或交易判断。',
        }

    closes = [row['close'] for row in clean]
    last_close = closes[-1]
    moving = []
    for period in (5, 10, 20, 30, 60):
        if len(closes) < period:
            continue
        value = sum(closes[-period:]) / period
        moving.append({
            'period': period, 'value': _round(value),
            'distancePct': _round((last_close / value - 1) * 100) if value else None,
        })

    volumes = [row['volume'] for row in clean]
    volume = {'latest': _round(volumes[-1], 0) if volumes[-1] is not None else None}
    for period in (5, 20):
        values = [value for value in volumes[-period:] if value is not None and value >= 0]
        if len(values) == period:
            volume['average%d' % period] = _round(sum(values) / period, 0)
    if volume.get('latest') is not None and volume.get('average20'):
        volume['ratioToAverage20'] = _round(volume['latest'] / volume['average20'], 3)

    changes = [closes[index] - closes[index - 1] for index in range(1, len(closes))]
    gains = [max(value, 0.0) for value in changes]
    losses = [max(-value, 0.0) for value in changes]
    avg_gain, avg_loss = _wilder(gains, 14), _wilder(losses, 14)
    rsi14 = None
    if avg_gain is not None and avg_loss is not None:
        rsi14 = 100.0 if avg_loss == 0 else 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)

    true_ranges = []
    for index, row in enumerate(clean):
        high, low = row.get('high'), row.get('low')
        if high is None or low is None:
            continue
        previous = closes[index - 1] if index else None
        true_ranges.append(max(high - low, abs(high - previous), abs(low - previous))
                           if previous is not None else high - low)
    atr14 = _wilder(true_ranges, 14)

    ema12, series12 = _ema(closes, 12)
    ema26, series26 = _ema(closes, 26)
    dif_series = []
    if ema12 is not None and ema26 is not None:
        for fast, slow in zip(series12, series26):
            if fast is not None and slow is not None:
                dif_series.append(fast - slow)
    dea, _ = _ema(dif_series, 9)
    dif = (ema12 - ema26) if ema12 is not None and ema26 is not None else None

    bollinger = None
    if len(closes) >= 20:
        sample = closes[-20:]
        middle = sum(sample) / 20
        deviation = sqrt(sum((value - middle) ** 2 for value in sample) / 20)
        bollinger = {'period': 20, 'middle': _round(middle),
                     'upper': _round(middle + 2 * deviation),
                     'lower': _round(middle - 2 * deviation)}

    levels = []
    for window in (10, 20, 60):
        if len(clean) < window:
            continue
        sample = clean[-window:]
        levels.append({'window': window,
                       'low': _dated_extreme(sample, 'low', min),
                       'high': _dated_extreme(sample, 'high', max)})

    return {
        'modelVersion': MODEL_VERSION, 'status': 'ready',
        'observations': len(clean), 'asOf': clean[-1]['date'],
        'lastClose': _round(last_close), 'movingAverages': moving,
        'volume': volume, 'rsi14': _round(rsi14),
        'atr14': _round(atr14),
        'atrPct': _round(atr14 / last_close * 100) if atr14 is not None and last_close else None,
        'macd': {'dif': _round(dif, 4), 'dea': _round(dea, 4),
                 'histogram': _round(2 * (dif - dea), 4) if dif is not None and dea is not None else None},
        'bollinger': bollinger, 'referenceLevels': levels,
        'methods': {
            'movingAverages': '收盘价简单移动平均（SMA）',
            'rsi14': 'Wilder RSI(14)', 'atr14': 'Wilder ATR(14)',
            'macd': 'EMA(12,26)，信号线 EMA(9)，柱值 2×(DIF-DEA)',
            'bollinger': '20日收盘价均值 ± 2倍总体标准差',
            'referenceLevels': '最近10/20/60个交易日最低价与最高价；仅为统计参考位',
        },
        'boundary': '技术指标由冻结日K确定性计算；滚动高低点不是已确认支撑阻力，不构成买卖信号。',
    }
