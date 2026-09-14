#coding:gbk
"""QMT pure-signal strategy: writes one local JSON file, never places orders."""

import json
import os
from datetime import datetime
import numpy as np


SIGNAL_PATH = os.path.join(os.environ.get('LOCALAPPDATA', os.path.expanduser('~')),
                           'DeepPulse', 'qmt_signal.json')


def init(C):
    C.dp_stock = '601138.SH'
    C.dp_period = '1d'
    C.dp_ma_short = 5
    C.dp_ma_long = 20
    C.set_universe([C.dp_stock])
    print('DEEPPULSE_SIGNAL_ONLY_READY 601138.SH NO_ORDER_API')


def _write_signal(payload):
    folder = os.path.dirname(SIGNAL_PATH)
    if not os.path.isdir(folder):
        os.makedirs(folder)
    temp = SIGNAL_PATH + '.tmp'
    with open(temp, 'w') as handle:
        json.dump(payload, handle, ensure_ascii=False, separators=(',', ':'))
    os.replace(temp, SIGNAL_PATH)


def handlebar(C):
    end_date = timetag_to_datetime(C.get_bar_timetag(C.barpos), '%Y%m%d')
    data = C.get_market_data(['close'], stock_code=[C.dp_stock], period=C.dp_period,
                             end_time=end_date, count=C.dp_ma_long + 2,
                             skip_paused=False, dividend_type='front')
    close_frame = data.get('close')
    closes = np.array(close_frame.values if close_frame is not None else [], dtype=float).reshape(-1)
    if len(closes) < C.dp_ma_long + 1:
        return
    ma5 = float(np.mean(closes[-C.dp_ma_short:]))
    ma20 = float(np.mean(closes[-C.dp_ma_long:]))
    previous_ma5 = float(np.mean(closes[-C.dp_ma_short - 1:-1]))
    previous_ma20 = float(np.mean(closes[-C.dp_ma_long - 1:-1]))
    signal = 'NO_CROSS'
    if previous_ma5 <= previous_ma20 and ma5 > ma20:
        signal = 'CROSS_UP'
    elif previous_ma5 >= previous_ma20 and ma5 < ma20:
        signal = 'CROSS_DOWN'
    regime = 'MA5_ABOVE_MA20' if ma5 > ma20 else (
        'MA5_BELOW_MA20' if ma5 < ma20 else 'MA5_EQUAL_MA20')
    payload = {
        'schema': 1,
        'source': 'qmt_signal_only',
        'code': '601138',
        'market': 'SH',
        'asOf': '%s-%s-%s' % (end_date[:4], end_date[4:6], end_date[6:8]),
        'generatedAt': datetime.now().strftime('%Y-%m-%dT%H:%M:%S+08:00'),
        'close': round(float(closes[-1]), 4),
        'ma5': round(ma5, 4),
        'ma20': round(ma20, 4),
        'signal': signal,
        'regime': regime,
        'ordersEnabled': False,
    }
    _write_signal(payload)
    print('DEEPPULSE_SIGNAL_ONLY %s close=%.4f ma5=%.4f ma20=%.4f signal=%s' %
          (end_date, closes[-1], ma5, ma20, signal))
    try:
        C.paint('DP_MA5', ma5, -1, 0, 'white')
        C.paint('DP_MA20', ma20, -1, 0, 'yellow')
        C.paint('DP_SIGNAL', 1 if signal == 'CROSS_UP' else (-1 if signal == 'CROSS_DOWN' else 0),
                -1, 0, 'cyan')
    except Exception:
        pass
