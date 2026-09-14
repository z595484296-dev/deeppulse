"""Read the explicit, account-free signal handoff written by a QMT strategy.

This adapter never imports XtQuant and never opens account, order, position or
trade files.  Its complete authority is one small JSON file under LocalAppData.
"""

import json
import math
import os
from datetime import datetime, timezone, timedelta


SCHEMA_VERSION = 1
MODEL_VERSION = 'qmt-signal-bridge-v1'
SIGNALS = frozenset(('CROSS_UP', 'CROSS_DOWN', 'NO_CROSS'))
REGIMES = frozenset(('MA5_ABOVE_MA20', 'MA5_BELOW_MA20', 'MA5_EQUAL_MA20'))
MAX_BYTES = 16 * 1024
BJC = timezone(timedelta(hours=8))


class QmtSignalError(RuntimeError):
    pass


def default_path():
    override = os.environ.get('DEEPPULSE_QMT_SIGNAL_FILE', '').strip()
    if override:
        return os.path.abspath(os.path.expandvars(override))
    base = os.environ.get('LOCALAPPDATA', '').strip()
    if not base:
        base = os.path.join(os.path.expanduser('~'), 'AppData', 'Local')
    return os.path.join(base, 'DeepPulse', 'qmt_signal.json')


def _number(value, field):
    if isinstance(value, bool):
        raise QmtSignalError('%s must be numeric' % field)
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise QmtSignalError('%s must be numeric' % field)
    if not math.isfinite(result):
        raise QmtSignalError('%s must be finite' % field)
    return round(result, 6)


def _parse_time(value):
    text = str(value or '').strip()
    if not text:
        raise QmtSignalError('generatedAt is required')
    try:
        parsed = datetime.fromisoformat(text.replace('Z', '+00:00'))
    except ValueError:
        raise QmtSignalError('generatedAt must be ISO-8601')
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=BJC)
    return parsed.astimezone(BJC)


def normalize(payload, now=None):
    if not isinstance(payload, dict):
        raise QmtSignalError('signal payload must be an object')
    if int(payload.get('schema') or 0) != SCHEMA_VERSION:
        raise QmtSignalError('unsupported signal schema')
    if payload.get('source') != 'qmt_signal_only':
        raise QmtSignalError('untrusted signal source')
    if payload.get('ordersEnabled') is not False:
        raise QmtSignalError('ordersEnabled must be false')
    code = ''.join(ch for ch in str(payload.get('code') or '') if ch.isdigit())
    if len(code) != 6:
        raise QmtSignalError('code must contain six digits')
    signal = str(payload.get('signal') or '').upper()
    regime = str(payload.get('regime') or '').upper()
    if signal not in SIGNALS:
        raise QmtSignalError('unsupported signal')
    if regime not in REGIMES:
        raise QmtSignalError('unsupported regime')
    as_of = str(payload.get('asOf') or '')
    try:
        datetime.strptime(as_of, '%Y-%m-%d')
    except ValueError:
        raise QmtSignalError('asOf must be YYYY-MM-DD')
    generated = _parse_time(payload.get('generatedAt'))
    current = (now or datetime.now(BJC)).astimezone(BJC)
    age_seconds = max(0, int((current - generated).total_seconds()))
    return {
        'schema': SCHEMA_VERSION,
        'source': 'qmt_signal_only',
        'modelVersion': MODEL_VERSION,
        'code': code,
        'market': str(payload.get('market') or '').upper()[:4],
        'asOf': as_of,
        'generatedAt': generated.isoformat(timespec='seconds'),
        'close': _number(payload.get('close'), 'close'),
        'ma5': _number(payload.get('ma5'), 'ma5'),
        'ma20': _number(payload.get('ma20'), 'ma20'),
        'signal': signal,
        'regime': regime,
        'ordersEnabled': False,
        'ageSeconds': age_seconds,
        'stale': age_seconds > 36 * 3600,
        'readOnly': True,
    }


def read(path=None, now=None):
    filename = os.path.abspath(path or default_path())
    try:
        size = os.path.getsize(filename)
        if size <= 0 or size > MAX_BYTES:
            raise QmtSignalError('signal file size is invalid')
        with open(filename, 'r', encoding='utf-8') as handle:
            payload = json.load(handle)
        result = normalize(payload, now=now)
        result['status'] = 'stale' if result['stale'] else 'ok'
        return result
    except FileNotFoundError:
        return {
            'schema': SCHEMA_VERSION, 'source': 'qmt_signal_only',
            'modelVersion': MODEL_VERSION, 'status': 'waiting', 'readOnly': True,
            'ordersEnabled': False, 'error': 'waiting for QMT signal file',
        }
    except (OSError, ValueError, QmtSignalError) as exc:
        return {
            'schema': SCHEMA_VERSION, 'source': 'qmt_signal_only',
            'modelVersion': MODEL_VERSION, 'status': 'invalid', 'readOnly': True,
            'ordersEnabled': False, 'error': str(exc)[:160],
        }


def environment_status(path=None, now=None):
    value = read(path=path, now=now)
    return {
        'status': value.get('status'),
        'read_only': True,
        'account_access': False,
        'order_access': False,
        'signal': value if value.get('status') in ('ok', 'stale') else None,
        'error': value.get('error'),
    }
