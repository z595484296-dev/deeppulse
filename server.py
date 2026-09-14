#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
深脉 DeepPulse · 金融工作台 — 本地数据服务
====================================================
由 DeepSeek 为自己打造的「身体」的后端神经中枢。

· 零第三方依赖（仅 Python 标准库）
· 行情数据源：通达信 TQ-Local（可选本地增强）→ 东方财富 → 腾讯备援
· 官方披露源：巨潮资讯结构化公告；上交所、深交所、证监会作为一级查验入口
· 内置：情绪周期策略引擎（emotion.py）、每日情绪快照记忆（data/history.json）
· 内置：多级缓存 + 上游限频，礼貌访问上游

启动：python server.py
（自动在 8971~8980 中选择可用端口，并将实际端口写入 data/port.txt）
"""

import json
import hashlib
import hmac
import io
import importlib
import importlib.util
import math
import os
import re
import secrets
import socket
import struct
import sys
import threading
import time
import urllib.request
import urllib.parse
import urllib.error
import zipfile
import chan_explanation
from datetime import datetime, timezone, timedelta, date as _date
from http.client import RemoteDisconnected
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    import chan_engine as chan_engine_api
except ImportError:
    chan_engine_api = None

try:
    import tdx_local as tdx_local_api
except Exception:
    tdx_local_api = None

try:
    import qmt_signal as qmt_signal_api
except Exception:
    qmt_signal_api = None

try:
    from technical_indicators import (calculate as calculate_technical_indicators,
                                      MODEL_VERSION as TECHNICAL_INDICATORS_MODEL_VERSION)
except Exception:
    calculate_technical_indicators = None
    TECHNICAL_INDICATORS_MODEL_VERSION = 'technical-indicators-unavailable'

try:
    from event_impact import build_event_impact, MODEL_VERSION as EVENT_IMPACT_MODEL_VERSION
except Exception:
    build_event_impact = None
    EVENT_IMPACT_MODEL_VERSION = 'event-impact-unavailable'

try:
    from attention_triage import (build_attention_triage,
                                  attention_text_readable,
                                  attention_relevance_scope,
                                  classify_attention_topic,
                                  TOPIC_TAXONOMY_FINGERPRINT,
                                  MODEL_VERSION as ATTENTION_TRIAGE_MODEL_VERSION)
except Exception:
    build_attention_triage = None
    attention_text_readable = attention_relevance_scope = classify_attention_topic = None
    TOPIC_TAXONOMY_FINGERPRINT = 'attention-topic-unavailable'
    ATTENTION_TRIAGE_MODEL_VERSION = 'attention-triage-unavailable'

try:
    from observation_rules import (parse_intent as parse_observation_intent,
                                   normalize_draft as normalize_observation_draft,
                                   evaluate as evaluate_observation_rule,
                                   describe_clause as describe_observation_clause,
                                   SIGNALS as OBSERVATION_SIGNALS,
                                   MODEL_VERSION as OBSERVATION_RULES_MODEL_VERSION)
except Exception:
    parse_observation_intent = normalize_observation_draft = None
    evaluate_observation_rule = describe_observation_clause = None
    OBSERVATION_SIGNALS = {}
    OBSERVATION_RULES_MODEL_VERSION = 'observation-rules-unavailable'

try:
    from research_hypothesis import (create_hypothesis, review_hypothesis,
                                     hypothesis_snapshot,
                                     MODEL_VERSION as HYPOTHESIS_MODEL_VERSION)
except Exception:
    create_hypothesis = review_hypothesis = hypothesis_snapshot = None
    HYPOTHESIS_MODEL_VERSION = 'research-hypothesis-unavailable'

try:
    from research_memory import (build_snapshot as build_research_memory_snapshot,
                                 normalize_preferences as normalize_research_memory_preferences,
                                 MODEL_VERSION as RESEARCH_MEMORY_MODEL_VERSION)
except Exception:
    build_research_memory_snapshot = normalize_research_memory_preferences = None
    RESEARCH_MEMORY_MODEL_VERSION = 'research-memory-unavailable'

try:
    from research_workflow import (attach_workflow_lineage, create_workflow, mutate_workflow, preview_workflow,
                                   preview_research_intent,
                                   record_run as record_workflow_run, workflow_snapshot,
                                   SOURCE_DEFINITIONS as WORKFLOW_SOURCE_DEFINITIONS,
                                   MODEL_VERSION as RESEARCH_WORKFLOW_MODEL_VERSION)
except Exception:
    attach_workflow_lineage = create_workflow = mutate_workflow = preview_workflow = None
    preview_research_intent = None
    record_workflow_run = workflow_snapshot = None
    WORKFLOW_SOURCE_DEFINITIONS = {}
    RESEARCH_WORKFLOW_MODEL_VERSION = 'research-workflow-unavailable'

try:
    from research_watch import (confirm_watch as confirm_research_watch,
                                is_due as research_watch_is_due,
                                material_change as research_watch_material_change,
                                method_fingerprint as research_watch_method_fingerprint,
                                next_check_at as research_watch_next_check,
                                preview_watch as preview_research_watch,
                                watch_state as research_watch_state,
                                MODEL_VERSION as RESEARCH_WATCH_MODEL_VERSION)
except Exception:
    confirm_research_watch = research_watch_is_due = research_watch_material_change = None
    research_watch_method_fingerprint = research_watch_next_check = preview_research_watch = None
    research_watch_state = None
    RESEARCH_WATCH_MODEL_VERSION = 'research-watch-unavailable'

try:
    from ai_research_duty import (build_messages as build_ai_research_messages,
                                 confirm_delegation as confirm_ai_research_delegation,
                                 create_job as create_ai_research_job,
                                 delegation_state as ai_research_delegation_state,
                                 parse_draft as parse_ai_research_draft,
                                 preview_delegation as preview_ai_research_delegation,
                                 provider_status as ai_research_provider_status,
                                 MODEL_VERSION as AI_RESEARCH_DUTY_MODEL_VERSION)
except Exception:
    build_ai_research_messages = confirm_ai_research_delegation = None
    create_ai_research_job = ai_research_delegation_state = None
    parse_ai_research_draft = preview_ai_research_delegation = None
    ai_research_provider_status = None
    AI_RESEARCH_DUTY_MODEL_VERSION = 'ai-research-duty-unavailable'

try:
    from ai_provider import (candidate as ai_provider_candidate,
                             config_fingerprint as ai_provider_config_fingerprint,
                             public_status as ai_provider_public_status,
                             test_preview as ai_provider_test_preview,
                             validate_confirmation as validate_ai_provider_confirmation,
                             MODEL_VERSION as AI_PROVIDER_MODEL_VERSION,
                             SCHEMA_VERSION as AI_PROVIDER_SCHEMA_VERSION)
except Exception:
    ai_provider_candidate = ai_provider_config_fingerprint = None
    ai_provider_public_status = ai_provider_test_preview = None
    validate_ai_provider_confirmation = None
    AI_PROVIDER_MODEL_VERSION = 'ai-provider-unavailable'
    AI_PROVIDER_SCHEMA_VERSION = 'research-draft-schema-unavailable'

try:
    from ai_service_management import (
        build_status as build_ai_service_status,
        normalize_preferences as normalize_ai_service_preferences,
        preview_preferences as preview_ai_service_preferences,
        validate_plan as validate_ai_service_plan,
        MODEL_VERSION as AI_SERVICE_MANAGEMENT_MODEL_VERSION)
except Exception:
    build_ai_service_status = normalize_ai_service_preferences = None
    preview_ai_service_preferences = validate_ai_service_plan = None
    AI_SERVICE_MANAGEMENT_MODEL_VERSION = 'ai-service-management-unavailable'

try:
    from research_suggestions import (build_snapshot as build_research_suggestion_snapshot,
                                      draft_fingerprint as research_suggestion_draft_fingerprint,
                                      mutate_item as mutate_research_suggestion_item,
                                      MODEL_VERSION as RESEARCH_SUGGESTION_MODEL_VERSION)
except Exception:
    build_research_suggestion_snapshot = research_suggestion_draft_fingerprint = None
    mutate_research_suggestion_item = None
    RESEARCH_SUGGESTION_MODEL_VERSION = 'research-suggestions-unavailable'

try:
    from akshare_research import (build_snapshot as build_akshare_research_snapshot,
                                  unloaded_snapshot as unloaded_akshare_research_snapshot,
                                  normalize_pack_ids as normalize_akshare_pack_ids,
                                  pack_catalog as akshare_pack_catalog,
                                  MODEL_VERSION as AKSHARE_RESEARCH_MODEL_VERSION)
except Exception:
    build_akshare_research_snapshot = unloaded_akshare_research_snapshot = None
    normalize_akshare_pack_ids = akshare_pack_catalog = None
    AKSHARE_RESEARCH_MODEL_VERSION = 'akshare-research-unavailable'

try:
    from hypothesis_evidence import (collect_candidate_evidence,
                                     MODEL_VERSION as HYPOTHESIS_EVIDENCE_MODEL_VERSION)
except Exception:
    collect_candidate_evidence = None
    HYPOTHESIS_EVIDENCE_MODEL_VERSION = 'hypothesis-evidence-unavailable'

_akshare_module = None
_akshare_error = None

# ---------------------------------------------------------------- 基础配置
BASE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(BASE, 'web')
DATA = os.path.join(BASE, 'data')
HISTORY_FILE = os.path.join(DATA, 'history.json')
PROFILE_FILE = os.path.join(DATA, 'profile.json')
SECTOR_HISTORY_FILE = os.path.join(DATA, 'sector_history.json')
DEVICE_CONFIG_FILE = os.path.join(DATA, 'device_config.json')
PORT_FILE = os.path.join(DATA, 'port.txt')
LOG_FILE = os.path.join(DATA, 'server.log')
DIAGNOSTICS_HISTORY_FILE = os.path.join(DATA, 'diagnostics_history.json')
os.makedirs(DATA, exist_ok=True)

BJC = timezone(timedelta(hours=8))  # 北京时间（A股时区）

UA_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
                  '(KHTML, like Gecko) Chrome/126.0 Safari/537.36',
    'Accept': '*/*',
    'Referer': 'https://quote.eastmoney.com/',
}

EM_UT = '7eea3edcaed734bea9cbfc24409ed989'  # 东财公开 token
TDX_ENABLED = os.environ.get('DEEPPULSE_TDX_ENABLED', '1').strip().lower() not in ('0', 'false', 'off')
TDX_HOST = '127.0.0.1:17709'
VERSION = '2.5.14'

_desktop_heartbeat_lock = threading.Lock()
_desktop_heartbeat = {
    'last_seen': None,
    'app_version': None,
    'product_version': None,
    'service_ownership': None,
    'process_lifetime_protected': None,
}
_diagnostics_history_lock = threading.Lock()

try:
    from emotion import (compute_emotion, DEFAULT_WEIGHTS, load_weights,  # 情绪引擎
                         save_weights, INDICATORS)
except Exception:  # 引擎不可用时降级
    compute_emotion = None
    DEFAULT_WEIGHTS = {}
    INDICATORS = []
    load_weights = lambda: {}
    save_weights = lambda w: {}

# ---------------------------------------------------------------- 工具函数

class DeepPulseHTTPServer(ThreadingHTTPServer):
    """Avoid Windows' permissive HTTPServer port sharing semantics."""

    allow_reuse_address = False


def port_is_listening(host, port, timeout=0.2):
    """Return True when another local service already accepts connections."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.settimeout(timeout)
        return sock.connect_ex((host, port)) == 0
    finally:
        sock.close()


def log(msg):
    try:
        with open(LOG_FILE, 'a', encoding='utf-8') as f:
            f.write('[%s] %s\n' % (now_bj().strftime('%Y-%m-%d %H:%M:%S'), msg))
    except Exception:
        pass


def now_bj():
    return datetime.now(BJC)


def today_str():
    return now_bj().strftime('%Y-%m-%d')


# 上游请求限频：全局串行（同一时刻只发一个上游请求，至少间隔 0.2s）
# ——实测并行突发会触发上游限流丢包，串行礼貌访问最稳（2026-08-15 夜测结论）
_host_lock = threading.Lock()
_last_req = {}
_source_lock = threading.Lock()
_source_stats = {}


SOURCE_CATALOG = [
    {
        'id': 'qmt_signal', 'name': 'QMT 纯信号桥', 'tier': 'local',
        'role': '只读接收 QMT 策略明确导出的均线与交叉信号；不读取账户、持仓、委托或成交',
        'homepage': 'https://www.thinktrader.net/', 'hosts': [], 'mode': 'local_file',
    },
    {
        'id': 'tdx_local', 'name': '通达信 TQ-Local', 'tier': 'local',
        'role': '本机实时行情、K线与市场情绪统计交叉验证（严格只读）',
        'homepage': 'https://help.tdx.com.cn/quant/',
        'hosts': [TDX_HOST], 'mode': 'local',
    },
    {
        'id': 'cninfo', 'name': '巨潮资讯', 'tier': 'official',
        'role': '上市公司法定信息披露与公告原文',
        'homepage': 'https://www.cninfo.com.cn/new/index',
        'hosts': ['www.cninfo.com.cn'], 'mode': 'live',
    },
    {
        'id': 'sse', 'name': '上海证券交易所', 'tier': 'official',
        'role': '沪市上市公司公告查验入口',
        'homepage': 'https://www.sse.com.cn/disclosure/listedinfo/announcement/',
        'hosts': ['www.sse.com.cn'], 'mode': 'reference',
    },
    {
        'id': 'szse', 'name': '深圳证券交易所', 'tier': 'official',
        'role': '深市上市公司公告查验入口',
        'homepage': 'https://www.szse.cn/disclosure/notice/company/index.html',
        'hosts': ['www.szse.cn'], 'mode': 'reference',
    },
    {
        'id': 'csrc', 'name': '中国证监会', 'tier': 'official',
        'role': '监管政策、行政许可与监管信息查验入口',
        'homepage': 'https://www.csrc.gov.cn/',
        'hosts': ['www.csrc.gov.cn'], 'mode': 'reference',
    },
    {
        'id': 'eastmoney', 'name': '东方财富', 'tier': 'market',
        'role': '实时行情、K线、资金流、涨跌停池与市场快讯',
        'homepage': 'https://quote.eastmoney.com/',
        'hosts': ['push2.eastmoney.com', 'push2delay.eastmoney.com',
                  'push2his.eastmoney.com', 'push2ex.eastmoney.com',
                  'newsapi.eastmoney.com'],
        'mode': 'live',
    },
    {
        'id': 'tencent', 'name': '腾讯行情', 'tier': 'market',
        'role': '个股行情与K线备援',
        'homepage': 'https://gu.qq.com/',
        'hosts': ['qt.gtimg.cn', 'web.ifzq.gtimg.cn'], 'mode': 'fallback',
    },
    {
        'id': 'akshare', 'name': 'AKShare', 'tier': 'enrichment',
        'role': '交易日历、宏观与跨市场公开数据补充；不作为实时行情或官方披露主源',
        'homepage': 'https://akshare.akfamily.xyz/',
        'hosts': [], 'mode': 'optional_local',
    },
]


def load_akshare():
    global _akshare_module, _akshare_error
    if _akshare_module is not None:
        return _akshare_module
    try:
        _akshare_module = importlib.import_module('akshare')
        _akshare_error = None
        return _akshare_module
    except Exception as exc:
        _akshare_error = str(exc)[:200]
        return None


def akshare_trade_dates():
    module = load_akshare()
    if module is None or not hasattr(module, 'tool_trade_date_hist_sina'):
        raise RuntimeError('AKShare 交易日历接口不可用')
    started = time.monotonic()
    try:
        frame = module.tool_trade_date_hist_sina()
        values = frame['trade_date'].tolist()
        dates = {str(value)[:10] for value in values}
        _record_source('akshare:tool_trade_date_hist_sina', True,
                       (time.monotonic() - started) * 1000)
        return dates
    except Exception as exc:
        _record_source('akshare:tool_trade_date_hist_sina', False,
                       (time.monotonic() - started) * 1000, exc)
        raise


def market_calendar_info(current=None):
    value = (current or now_bj()).astimezone(BJC)
    day = value.strftime('%Y-%m-%d')
    if value.weekday() >= 5:
        return {'date': day, 'is_trade_date': False, 'confirmed': True,
                'basis': 'weekend', 'source': 'system-calendar'}
    if importlib.util.find_spec('akshare') is not None:
        try:
            dates = cached('akshare_trade_calendar', 12 * 3600, akshare_trade_dates)
            return {'date': day, 'is_trade_date': day in dates, 'confirmed': True,
                    'basis': 'AKShare 交易日历', 'source': 'akshare'}
        except Exception as exc:
            return {'date': day, 'is_trade_date': True, 'confirmed': False,
                    'basis': '工作日降级判断', 'source': 'system-calendar',
                    'error': str(exc)[:160]}
    return {'date': day, 'is_trade_date': True, 'confirmed': False,
            'basis': '工作日降级判断', 'source': 'system-calendar',
            'error': 'AKShare 未安装'}


def akshare_status(probe=False):
    installed = importlib.util.find_spec('akshare') is not None
    module = load_akshare() if probe and installed else _akshare_module
    status = 'not_installed' if not installed else 'unobserved'
    calendar = None
    if probe and module is not None:
        calendar = market_calendar_info()
        status = 'ok' if calendar.get('confirmed') else 'degraded'
    else:
        with _source_lock:
            observations = [dict(value) for key, value in _source_stats.items()
                            if key.startswith('akshare:')]
            observation = max(observations, key=lambda row: row.get('last_at') or '') if observations else {}
        if observation:
            status = 'ok' if observation.get('ok') else 'degraded'
    return {
        'installed': installed,
        'version': str(getattr(module, '__version__', '') or '') or None,
        'status': status,
        'calendar': calendar,
        'role': '补充层：交易日历、宏观与跨市场公开数据；不提升为官方或实时主源',
        'interfaces': {
            'trade_calendar': bool(module and hasattr(module, 'tool_trade_date_hist_sina')),
            'macro_calendar': bool(module and hasattr(module, 'macro_info_ws')),
            'macro_corroboration': bool(module and hasattr(module, 'news_economic_baidu')),
            'stock_news': bool(module and hasattr(module, 'stock_news_em')),
            'research_snapshot': bool(module and build_akshare_research_snapshot),
        },
        'event_service': load_event_service_config() if 'load_event_service_config' in globals() else None,
        'error': _akshare_error,
    }


def _record_source(host, ok, latency_ms, error=''):
    """记录最近一次真实上游访问；状态页只展示观测事实，不主动探测或伪报在线。"""
    with _source_lock:
        prev = _source_stats.get(host, {})
        failures = 0 if ok else int(prev.get('failures') or 0) + 1
        _source_stats[host] = {
            'ok': bool(ok), 'latency_ms': int(latency_ms),
            'last_at': now_bj().isoformat(timespec='seconds'),
            'last_ok': now_bj().isoformat(timespec='seconds') if ok else prev.get('last_ok'),
            'failures': failures,
            'error': '' if ok else str(error)[:160],
        }


class UpstreamError(Exception):
    pass


def fetch(url, timeout=9, encoding='utf-8', raw=False, retry=2, referer=None):
    """带限频与重试的上游 GET。返回文本（或 raw 时返回 bytes）。
    上游偶发断开连接（RemoteDisconnected）时放慢重试，礼貌而坚韧。"""
    host = urllib.parse.urlparse(url).netloc
    for attempt in range(retry + 1):
        with _host_lock:
            wait = 0.2 - (time.monotonic() - _last_req.get(host, 0))
            if wait > 0:
                time.sleep(wait)
            _last_req[host] = time.monotonic()
        req = urllib.request.Request(url)
        for k, v in UA_HEADERS.items():
            req.add_header(k, v)
        if referer:
            req.add_header('Referer', referer)
        started = time.monotonic()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = resp.read()
            _record_source(host, True, (time.monotonic() - started) * 1000)
            if raw:
                return body
            return body.decode(encoding, 'replace')
        except RemoteDisconnected:
            time.sleep(1.2 * (attempt + 1))  # 上游断连：逐步放慢再试
        except Exception as e:
            if attempt >= retry:
                _record_source(host, False, (time.monotonic() - started) * 1000, e)
                raise UpstreamError('%s: %s' % (host, e))
            time.sleep(0.5 * (attempt + 1))
    raise UpstreamError(host + ': remote disconnected')


def json_loads(text):
    """容忍 JSONP 包装（如 var ajaxResult={...};）"""
    t = text.strip()
    if t.startswith('var '):
        i = t.find('=')
        t = t[i + 1:].strip()
    t = t.rstrip(';').strip()
    return json.loads(t)


def source_catalog():
    """返回来源分级与最近观测状态；未被请求的查验入口保持“未观测”。"""
    with _source_lock:
        stats = dict(_source_stats)
    now_mono = time.monotonic()
    items = []
    for src in SOURCE_CATALOG:
        observations = [stats[h] for h in src['hosts'] if h in stats]
        last = max(observations, key=lambda x: x.get('last_at') or '') if observations else None
        circuit = 0
        if '_host_down' in globals():
            circuit = max([max(0, int(_host_down.get(h, 0) - now_mono))
                           for h in src['hosts']] or [0])
        environment = None
        if src['id'] == 'qmt_signal':
            environment = qmt_signal_api.environment_status() if qmt_signal_api else {
                'status': 'unavailable', 'read_only': True, 'account_access': False,
                'order_access': False, 'error': 'qmt signal adapter unavailable',
            }
            status = environment.get('status') or 'unavailable'
        elif src['id'] == 'tdx_local':
            if not TDX_ENABLED:
                status = 'disabled'
            elif not tdx_local_api:
                status = 'unavailable'
            else:
                environment = tdx_local_api.environment_status()
                env_status = environment.get('status')
                if env_status in ('unsupported', 'not_installed', 'not_running'):
                    status = env_status
                elif last is not None:
                    status = 'ok' if last.get('ok') else 'unavailable'
                else:
                    status = 'unobserved'
        elif src['id'] == 'akshare':
            environment = akshare_status(probe=False)
            status = environment['status']
            akshare_observations = [value for key, value in stats.items()
                                    if key.startswith('akshare:')]
            if akshare_observations:
                last = max(akshare_observations,
                           key=lambda row: row.get('last_at') or '')
        elif src['mode'] == 'reference':
            status = 'reference'
        elif circuit:
            status = 'degraded'
        elif last is None:
            status = 'unobserved'
        else:
            status = 'ok' if last.get('ok') else 'degraded'
        item = dict(src)
        item.update({
            'status': status,
            'last_observed': last.get('last_at') if last else None,
            'last_ok': last.get('last_ok') if last else None,
            'latency_ms': last.get('latency_ms') if last else None,
            'failures': last.get('failures') if last else 0,
            'latest_ok': bool(last.get('ok')) if last else None,
            'circuit_seconds': circuit,
        })
        if environment is not None:
            item['environment'] = environment
        items.append(item)
    return {
        'generated_at': now_bj().isoformat(timespec='seconds'),
        'items': items,
        'policy': '官方披露优先；通达信用于本地只读行情增强；AKShare 只作交易日历、宏观与跨市场补充；市场聚合用于备援与线索；未观测不等于可用。',
    }


# ---------------------------------------------------------------- 缓存

_cache_lock = threading.Lock()
_cache = {}


def cached(key, ttl, fn):
    """TTL 内存缓存：key -> (expire_ts, value)"""
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] > now:
            return hit[1]
    value = fn()
    with _cache_lock:
        _cache[key] = (now + ttl, value)
    return value


def cache_drop(prefix):
    with _cache_lock:
        for k in [k for k in _cache if k.startswith(prefix)]:
            del _cache[k]


def normalize_akshare_research_preferences(value=None):
    raw = value if isinstance(value, dict) else {}
    selected = raw.get('enabledPacks')
    if normalize_akshare_pack_ids:
        selected = normalize_akshare_pack_ids(selected)
    else:
        selected = ['growth', 'prices', 'liquidity', 'rates']
    return {
        'modelVersion': 'akshare-research-preferences-v1',
        'enabledPacks': selected,
        'manualOnly': True,
        'includedInEmotionScore': False,
        'automaticTradingAction': False,
    }


def load_akshare_research_preferences():
    profile = load_profile().get('data') or {}
    return normalize_akshare_research_preferences(profile.get('akshare_research_preferences'))


def save_akshare_research_preferences(value):
    preferences = normalize_akshare_research_preferences(value)
    saved = save_profile({'akshare_research_preferences': preferences})
    cache_drop('akshare_research_snapshot_v2')
    return {'profile': saved, 'preferences': preferences,
            'catalog': akshare_pack_catalog() if akshare_pack_catalog else []}


def _akshare_interface_health(interface_names):
    with _source_lock:
        stats = dict(_source_stats)
    rows = []
    for name in interface_names:
        observation = stats.get('akshare:' + str(name)) or {}
        rows.append({
            'interface': str(name),
            'status': ('ok' if observation.get('ok') is True else
                       'failed' if observation.get('ok') is False else 'unobserved'),
            'lastObserved': observation.get('last_at'), 'lastOk': observation.get('last_ok'),
            'latencyMs': observation.get('latency_ms'),
            'failures': int(observation.get('failures') or 0),
        })
    return rows


def akshare_research_snapshot(refresh=False, selected_packs=None):
    """Return a cached, on-demand snapshot for user-selected research packs."""
    preferences = load_akshare_research_preferences()
    selected = (normalize_akshare_pack_ids(selected_packs)
                if normalize_akshare_pack_ids and selected_packs is not None
                else preferences['enabledPacks'])
    module = load_akshare()
    version = str(getattr(module, '__version__', '') or '') if module else ''
    if module is None or build_akshare_research_snapshot is None:
        if unloaded_akshare_research_snapshot:
            return unloaded_akshare_research_snapshot(False, version, selected)
        return {'modelVersion': AKSHARE_RESEARCH_MODEL_VERSION, 'status': 'unavailable',
                'modules': [], 'errors': [{'interface': 'akshare', 'error': _akshare_error or '不可用'}],
                'includedInEmotionScore': False, 'automaticTradingAction': False}

    key = 'akshare_research_snapshot_v2:' + ','.join(selected)
    if refresh:
        cache_drop(key)
    else:
        with _cache_lock:
            hit = _cache.get(key)
            if hit and hit[0] > time.monotonic():
                return hit[1]
        return unloaded_akshare_research_snapshot(True, version, selected)

    def fetcher(name, **kwargs):
        fn = getattr(module, name, None)
        if not callable(fn):
            raise RuntimeError('%s 接口不可用' % name)
        started = time.monotonic()
        try:
            value = fn(**kwargs)
            _record_source('akshare:' + name, True, (time.monotonic() - started) * 1000)
            return value
        except Exception as exc:
            _record_source('akshare:' + name, False, (time.monotonic() - started) * 1000, exc)
            raise

    def loader():
        snapshot = build_akshare_research_snapshot(fetcher, version, now_bj(), selected)
        snapshot['interfaceHealth'] = _akshare_interface_health(snapshot.get('interfacesRequested') or [])
        snapshot['preferences'] = preferences
        return snapshot

    return cached(key, 6 * 3600, loader)


# ---------------------------------------------------------------- 可选本地增强：通达信 TQ-Local（只读）

def tdx_status(probe=False, fresh=False):
    """返回通达信环境状态；probe=True 时按技能约束完成本地服务探测。"""
    if not TDX_ENABLED:
        return {
            'supported': sys.platform == 'win32', 'installed': False,
            'process_running': False, 'service_ready': False,
            'status': 'disabled', 'read_only': True,
        }
    if not tdx_local_api:
        return {
            'supported': sys.platform == 'win32', 'installed': False,
            'process_running': False, 'service_ready': False,
            'status': 'unavailable', 'error': 'tdx_local adapter unavailable',
            'read_only': True,
        }
    if not probe:
        return tdx_local_api.environment_status()
    if fresh:
        cache_drop('tdx_status_probe')

    def loader():
        status = tdx_local_api.probe_status()
        _record_source(TDX_HOST, status.get('service_ready', False),
                       status.get('latency_ms') or 0, status.get('error') or '')
        return status
    return cached('tdx_status_probe', 10, loader)


def _tdx_require_ready():
    status = tdx_status(probe=True)
    if status.get('service_ready'):
        _clear_host_down(TDX_HOST)
        return
    if not _host_ok(TDX_HOST):
        raise UpstreamError('通达信 TQ-Local 暂时熔断')
    raise UpstreamError(status.get('error') or ('通达信状态：' + status.get('status', 'unavailable')))


def tdx_read_quote(code):
    _tdx_require_ready()
    started = time.monotonic()
    try:
        data = tdx_local_api.quote(code)
        _record_source(TDX_HOST, True, data.get('latency_ms') or
                       (time.monotonic() - started) * 1000)
        return data
    except Exception as e:
        _record_source(TDX_HOST, False, (time.monotonic() - started) * 1000, e)
        _mark_host_down(TDX_HOST, 30)
        raise UpstreamError(str(e))


def tdx_read_kline(code, n=320, klt=101, fqt=1, explicit_code=None):
    _tdx_require_ready()
    started = time.monotonic()
    try:
        data = tdx_local_api.kline(code, n, klt, fqt, explicit_code=explicit_code)
        _record_source(TDX_HOST, True, data.get('latency_ms') or
                       (time.monotonic() - started) * 1000)
        return data
    except Exception as e:
        _record_source(TDX_HOST, False, (time.monotonic() - started) * 1000, e)
        _mark_host_down(TDX_HOST, 30)
        raise UpstreamError(str(e))


def tdx_emotion_verification():
    _tdx_require_ready()
    started = time.monotonic()
    try:
        data = tdx_local_api.emotion_snapshot()
        _record_source(TDX_HOST, True, data.get('latency_ms') or
                       (time.monotonic() - started) * 1000)
        return data
    except Exception as e:
        # ErrorId 表示服务在线但当前客户端未提供该专业数据（常见于权限或本地数据未准备）。
        # 这不应熔断仍然可用的实时行情和 K 线能力。
        if 'ErrorId=' in str(e):
            return {
                'status': 'unavailable', 'source': 'tdx_local',
                'source_name': '通达信 TQ-Local', 'read_only': True,
                'fields': {}, 'error': str(e)[:240],
                'reason': 'professional_market_data_unavailable',
            }
        _record_source(TDX_HOST, False, (time.monotonic() - started) * 1000, e)
        _mark_host_down(TDX_HOST, 30)
        raise UpstreamError(str(e))


# ---------------------------------------------------------------- 工具：代码/证券ID

def normalize_code(code):
    """把 sh600519 / SZ000001 / 600519.SH 等归一为纯数字代码"""
    c = code.strip().lower()
    c = re.sub(r'^(sh|sz|bj)\s*', '', c)
    c = re.sub(r'\.(sh|sz|bj)$', '', c)
    c = re.sub(r'[^0-9]', '', c)
    return c


def secid_of(code):
    """数字代码 -> 东财 secid（1.沪 / 0.深）"""
    if code[:1] in ('6', '5', '9'):
        return '1.' + code
    return '0.' + code


def tq_code_of(code):
    """数字代码 -> 腾讯代码（sh/sz 前缀）"""
    return ('sh' if code[:1] in ('6', '5', '9') else 'sz') + code


# ---------------------------------------------------------------- 主数据源：东方财富

def em_indices(host='push2.eastmoney.com'):
    url = ('https://%s/api/qt/ulist.np/get?fltt=2&invt=2'
           '&secids=1.000001,0.399001,0.399006,1.000688,0.899050'
           '&fields=f2,f3,f4,f6,f12,f14' % host)
    j = json_loads(fetch(url))
    out = []
    for d in (j.get('data') or {}).get('diff') or []:
        out.append({
            'code': d.get('f12'), 'name': d.get('f14'),
            'price': d.get('f2'), 'pct': d.get('f3'), 'chg': d.get('f4'),
            'amount': d.get('f6') or 0,
        })
    return out


def em_indices_any():
    """指数实时行情（解析格式），push2 → push2delay 故障切换"""
    last = None
    for host in ('push2.eastmoney.com', 'push2delay.eastmoney.com'):
        if not _host_ok(host):
            continue
        try:
            url = ('https://%s/api/qt/ulist.np/get?fltt=2&invt=2'
                   '&secids=1.000001,0.399001,0.399006,1.000688,0.899050'
                   '&fields=f2,f3,f4,f6,f12,f14' % host)
            j = json_loads(fetch(url))
            out = []
            for d in (j.get('data') or {}).get('diff') or []:
                out.append({
                    'code': d.get('f12'), 'name': d.get('f14'),
                    'price': d.get('f2'), 'pct': d.get('f3'), 'chg': d.get('f4'),
                    'amount': d.get('f6') or 0,
                })
            return out
        except Exception as e:
            last = e
            _mark_host_down(host)
    raise last if last else UpstreamError('indices unavailable')


def em_ulist_any(secids, fields):
    """ulist 批量行情（原始 diff 行），push2 → push2delay 故障切换"""
    last = None
    for host in ('push2.eastmoney.com', 'push2delay.eastmoney.com'):
        if not _host_ok(host):
            continue
        try:
            url = ('https://%s/api/qt/ulist.np/get?fltt=2&invt=2&secids=%s&fields=%s'
                   % (host, secids, fields))
            j = json_loads(fetch(url))
            return (j.get('data') or {}).get('diff') or []
        except Exception as e:
            last = e
            _mark_host_down(host)
    raise last if last else UpstreamError('ulist unavailable')


def em_quote(secid, host='push2.eastmoney.com'):
    """个股实时行情。注意：本接口价格字段为 ×100（如 f43=134199 即 1341.99），
    已与腾讯行情交叉验证；涨停池的 p 字段则是 ×1000，两者不同源需分别处理。"""
    fields = 'f43,f44,f45,f46,f47,f48,f50,f57,f58,f60,f116,f117,f162,f167,f168,f169,f170'
    url = ('https://%s/api/qt/stock/get?secid=%s&fields=%s' % (host, secid, fields))
    j = json_loads(fetch(url))
    d = j.get('data') or {}
    if not d:
        raise UpstreamError('no quote data')
    return {
        'code': d.get('f57'), 'name': d.get('f58'),
        'price': (d.get('f43') or 0) / 100.0,
        'high': (d.get('f44') or 0) / 100.0,
        'low': (d.get('f45') or 0) / 100.0,
        'open': (d.get('f46') or 0) / 100.0,
        'volume': d.get('f47') or 0,            # 手
        'amount': d.get('f48') or 0,            # 元
        'vol_ratio': (d.get('f50') or 0) / 100.0,   # 量比
        'prev_close': (d.get('f60') or 0) / 100.0,
        'mktcap': d.get('f116') or 0,
        'float_mktcap': d.get('f117') or 0,
        'pe': (d.get('f162') or 0) / 100.0,
        'pb': (d.get('f167') or 0) / 100.0,
        'turnover': (d.get('f168') or 0) / 100.0,  # 换手率 %
        'chg': (d.get('f169') or 0) / 100.0,
        'pct': (d.get('f170') or 0) / 100.0,
    }


def em_quote_any(secid):
    """多主机故障切换：push2 → push2delay（延迟镜像，限流时救急），带熔断"""
    last = None
    for host in ('push2.eastmoney.com', 'push2delay.eastmoney.com'):
        if not _host_ok(host):
            continue
        try:
            return em_quote(secid, host)
        except Exception as e:
            last = e
            _mark_host_down(host)
    raise last if last else UpstreamError('quote unavailable')


def em_kline(secid, klt=101, fqt=1, n=320, beg='20200101', host='push2his.eastmoney.com'):
    url = ('https://%s/api/qt/stock/kline/get?secid=%s'
           '&klt=%s&fqt=%s&beg=%s&end=20500101'
           '&fields1=f1,f2,f3,f4,f5,f6'
           '&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61'
           % (host, secid, klt, fqt, beg))
    j = json_loads(fetch(url))
    d = j.get('data') or {}
    rows = []
    for line in (d.get('klines') or []):
        p = line.split(',')
        if len(p) < 11:
            continue
        rows.append({
            'date': p[0], 'open': float(p[1]), 'close': float(p[2]),
            'high': float(p[3]), 'low': float(p[4]),
            'volume': float(p[5]), 'amount': float(p[6]),
            'amp': float(p[7]), 'pct': float(p[8]), 'pct_basis': 'provider',
            'chg': float(p[9]), 'turn': float(p[10]),
        })
    if not rows:
        raise UpstreamError('empty kline from %s' % host)
    return {'name': d.get('name'), 'code': d.get('code'),
            'pre': d.get('preKPrice'), 'rows': rows[-n:]}


def em_kline_any(secid, klt=101, fqt=1, n=320, beg='20200101'):
    """K线多主机故障切换：push2his → push2"""
    last = None
    for host in ('push2his.eastmoney.com', 'push2.eastmoney.com'):
        if not _host_ok(host):
            continue
        try:
            return em_kline(secid, klt, fqt, n, beg, host)
        except Exception as e:
            last = e
            _mark_host_down(host)
    raise last if last else UpstreamError('kline unavailable')


# 上游主机熔断：某主机连续失败后，短时间内不再尝试，快速切换备援
_host_down = {}
_host_down_lock = threading.Lock()


def _host_ok(host):
    with _host_down_lock:
        return time.monotonic() >= _host_down.get(host, 0)


def _mark_host_down(host, secs=180):
    with _host_down_lock:
        _host_down[host] = time.monotonic() + secs
    log('circuit: %s marked down for %ds' % (host, secs))


def _clear_host_down(host):
    with _host_down_lock:
        _host_down.pop(host, None)


def em_pool(kind, date=None, size=250):
    """kind: ZT(涨停) / DT(跌停) / ZB(炸板)；date: YYYYMMDD。
    该接口必须携带 date 参数（缺省返回 rc=102）；休市日自动回退到最近交易日。
    注：pagesize 上限 250。"""
    size = min(size, 250)
    sort = 'fbt%3Aasc' if kind in ('ZT', 'ZB') else 'fund%3Aasc'

    def _get(d):
        url = ('https://push2ex.eastmoney.com/getTopic%sPool?ut=%s&dpt=wz.ztzt'
               '&Pageindex=0&pagesize=%d&sort=%s&date=%s'
               % (kind, EM_UT, size, sort, d))
        return json_loads(fetch(url))

    j = None
    if date:
        j = _get(date)
    if not j or not (j.get('data') or {}).get('pool'):
        # 回退：从今天往前找最近一个交易日（最多 10 天）
        day = datetime.strptime(date or now_bj().strftime('%Y%m%d'), '%Y%m%d')
        for i in range(1, 11):
            d = (day - timedelta(days=i)).strftime('%Y%m%d')
            try:
                j2 = _get(d)
                if (j2.get('data') or {}).get('pool'):
                    j = j2
                    break
            except Exception:
                continue
    d = (j or {}).get('data') or {}
    pool = []
    for it in (d.get('pool') or []):
        pool.append({
            'code': it.get('c'), 'name': it.get('n'),
            'price': (it.get('p') or 0) / 1000.0,
            'pct': round(it.get('zdp') or 0, 2),
            'amount': it.get('amount') or 0,
            'float_mktcap': it.get('ltsz') or 0,
            'turnover': round(it.get('hs') or 0, 2),
            'lbc': it.get('lbc') or 0,          # 连板数
            'fbt': it.get('fbt'),               # 首次封板时间 HHMMSS
            'lbt': it.get('lbt'),               # 最后封板时间
            'fund': it.get('fund') or 0,        # 封单资金
            'zbc': it.get('zbc') or 0,          # 炸板次数
            'days': it.get('days') or 0,        # 连续跌停天数(跌停池)
            'hybk': it.get('hybk') or '',       # 行业板块
            'zttj': it.get('zttj') or {},       # 涨停统计 {days, ct}
        })
    return {'qdate': str(d.get('qdate') or ''), 'total': d.get('tc') or len(pool),
            'pool': pool}


def em_breadth():
    url = ('https://push2ex.eastmoney.com/getTopicZDFenBu?ut=%s&dpt=wz.ztzt' % EM_UT)
    j = json_loads(fetch(url))
    d = j.get('data') or {}
    bins = {}
    for item in (d.get('fenbu') or []):
        bins.update(item)
    up = sum(v for k, v in bins.items() if int(k) > 0)
    down = sum(v for k, v in bins.items() if int(k) < 0)
    flat = bins.get('0', 0)
    limit_up = bins.get('11', 0)
    limit_down = bins.get('-11', 0)
    return {'qdate': str(d.get('qdate') or ''), 'bins': bins,
            'up': up, 'down': down, 'flat': flat, 'total': up + down + flat,
            'limit_up': limit_up, 'limit_down': limit_down}


def em_flow(secid, n=30, host='push2.eastmoney.com'):
    url = ('https://%s/api/qt/stock/fflow/kline/get?lmt=%d'
           '&klt=101&secid=%s&fields1=f1,f2,f3,f7'
           '&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63'
           % (host, n, secid))
    j = json_loads(fetch(url))
    rows = []
    for line in ((j.get('data') or {}).get('klines') or []):
        p = line.split(',')
        if len(p) < 6:
            continue
        rows.append({
            'date': p[0], 'main': float(p[1]), 'small': float(p[2]),
            'mid': float(p[3]), 'big': float(p[4]), 'super': float(p[5]),
            'close': float(p[11]) if len(p) > 11 else None,
            'pct': float(p[12]) if len(p) > 12 else None,
        })
    return rows


def em_rank(sort='f3', pz=30):
    fid = {'up': 'f3', 'flow': 'f62', 'turn': 'f8'}.get(sort, 'f3')
    fs = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23'
    url = ('https://%s/api/qt/clist/get?pn=1&pz=%d&po=1&np=1'
           '&fltt=2&invt=2&fid=%s&fs=%s&fields=f2,f3,f12,f14,f8,f62'
           % ('{HOST}', pz, fid, fs))
    j = json_loads(fetch_clist_any(url))
    out = []
    for d in ((j.get('data') or {}).get('diff') or []):
        out.append({'code': d.get('f12'), 'name': d.get('f14'),
                    'price': d.get('f2'), 'pct': d.get('f3'),
                    'turnover': d.get('f8'), 'main_flow': d.get('f62') or 0})
    return out


def em_sectors():
    url = ('https://%s/api/qt/clist/get?pn=1&pz=30&po=1&np=1'
           '&fltt=2&invt=2&fid=f3&fs=m:90+t:2+f:!50&fields=f2,f3,f12,f14'
           % '{HOST}')
    j = json_loads(fetch_clist_any(url))
    out = []
    for d in ((j.get('data') or {}).get('diff') or []):
        out.append({'code': d.get('f12'), 'name': d.get('f14'),
                    'price': d.get('f2'), 'pct': d.get('f3')})
    return out


def fetch_clist_any(url_tpl):
    """clist 类接口多主机故障切换（push2 → push2delay），url 中 {HOST} 为占位符"""
    last = None
    for host in ('push2.eastmoney.com', 'push2delay.eastmoney.com'):
        if not _host_ok(host):
            continue
        try:
            return fetch(url_tpl.replace('{HOST}', host))
        except Exception as e:
            last = e
            _mark_host_down(host)
    raise last if last else UpstreamError('clist unavailable')


def em_news():
    url = 'https://newsapi.eastmoney.com/kuaixun/v1/getlist_102_ajaxResult_30_1_.html'
    text = fetch(url)
    j = json_loads(text)
    out = []
    for it in ((j.get('LivesList') or [])):
        out.append({
            'time': (it.get('showtime') or '')[-8:],
            'title': it.get('title') or '',
            'url': it.get('url_w') or it.get('url_m') or '',
            'source_name': '东方财富快讯',
            'source_tier': 'market',
        })
    return out


_RISK_WORDS = ('重大', '风险', '处罚', '立案', '诉讼', '退市', '减持', '质押',
               '亏损', '更正', '终止', '会计政策')


def _plain_cninfo(value):
    text = re.sub(r'<[^>]+>', '', str(value or ''))
    return text.replace('&amp;', '&').replace('&lt;', '<').replace('&gt;', '>').strip()


def cninfo_disclosures(code, page_size=8):
    """读取巨潮资讯官方公告原文索引；失败时抛错，由接口明确返回降级状态。"""
    code = normalize_code(code)
    if not code:
        raise ValueError('code required')
    page_size = max(1, min(int(page_size or 8), 20))
    params = urllib.parse.urlencode({
        'searchkey': code, 'sdate': '', 'edate': '', 'isfulltext': 'false',
        'sortName': 'pubdate', 'sortType': 'desc', 'pageNum': 1,
    })
    search_url = 'https://www.cninfo.com.cn/new/fulltextSearch?keyWord=' + urllib.parse.quote(code)
    api_url = 'https://www.cninfo.com.cn/new/fulltextSearch/full?' + params
    payload = json_loads(fetch(api_url, timeout=12, retry=1, referer=search_url))
    rows = []
    for item in (payload.get('announcements') or []):
        if normalize_code(item.get('secCode') or '') != code:
            continue
        title = _plain_cninfo(item.get('announcementTitle') or item.get('shortTitle'))
        published_ms = int(item.get('announcementTime') or 0)
        published = datetime.fromtimestamp(published_ms / 1000, BJC) if published_ms else None
        adjunct = str(item.get('adjunctUrl') or '').lstrip('/')
        rows.append({
            'id': str(item.get('announcementId') or ''),
            'code': code,
            'name': _plain_cninfo(item.get('secName')),
            'title': title,
            'date': published.strftime('%Y-%m-%d') if published else '',
            'published_at': published.isoformat(timespec='seconds') if published else None,
            'pdf_url': ('https://static.cninfo.com.cn/' + adjunct) if adjunct else search_url,
            'official_url': search_url,
            'focus': any(word in title for word in _RISK_WORDS),
            'source_id': 'cninfo',
            'source_name': '巨潮资讯',
            'source_tier': 'official',
        })
        if len(rows) >= page_size:
            break
    return {
        'items': rows,
        'total': int(payload.get('totalAnnouncement') or len(rows)),
        'query_url': search_url,
        'fetched_at': now_bj().isoformat(timespec='seconds'),
        'source': {
            'id': 'cninfo', 'name': '巨潮资讯', 'tier': 'official',
            'homepage': 'https://www.cninfo.com.cn/new/index',
        },
    }


_all_stocks = None
_all_stocks_lock = threading.Lock()


def em_all_stocks():
    global _all_stocks
    with _all_stocks_lock:
        if _all_stocks is not None:
            return _all_stocks
    url = ('https://%s/api/qt/clist/get?pn=1&pz=6500&po=1&np=1'
           '&fltt=2&invt=2&fid=f20&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23'
           '&fields=f12,f13,f14,f100' % '{HOST}')
    j = json_loads(fetch_clist_any(url))
    out = []
    for d in ((j.get('data') or {}).get('diff') or []):
        out.append({'code': d.get('f12'), 'market': d.get('f13'),
                    'name': d.get('f14'), 'industry': d.get('f100') or ''})
    with _all_stocks_lock:
        _all_stocks = out
    return out


def _search_stock_record(code, name, query, exchange):
    """Only admit a provider-identified mainland stock matching this query."""
    code = str(code or '').strip()
    name = str(name or '').strip()
    exchange = str(exchange or '').strip().upper()
    if (not re.fullmatch(r'\d{6}', code) or not name or len(name) > 40 or
            exchange not in ('SH', 'SZ', 'BJ')):
        return None
    expected = ('BJ' if code.startswith(('4', '8', '92')) else
                'SH' if code.startswith(('5', '6', '9')) else 'SZ')
    if exchange != expected or query.lower() not in name.lower() and query not in code:
        return None
    return {'code': code, 'market': 1 if exchange == 'SH' else 0,
            'name': name, 'industry': ''}


def _tdx_search_stocks(query):
    if not tdx_local_api:
        raise UpstreamError('TQ-Local 未安装')
    response = tdx_local_api.rpc_call('get_match_stkinfo',
                                      {'key_word': query}, timeout=2.5)
    if not isinstance(response, dict) or 'value' not in response:
        raise UpstreamError('TQ-Local 检索响应缺少 value')
    rows = response.get('value')
    if rows is None:
        return []
    if not isinstance(rows, list):
        raise UpstreamError('TQ-Local 检索响应格式异常')
    hits = []
    for row in rows[:100]:
        if not isinstance(row, dict):
            continue
        identity = re.fullmatch(r'(\d{6})\.(SH|SZ|BJ)',
                                str(row.get('Code') or '').upper())
        if identity:
            stock = _search_stock_record(identity[1], row.get('Name'),
                                         query, identity[2])
            if stock:
                hits.append(stock)
    return hits


def _sina_search_stocks(query):
    # The suggestion endpoint is a targeted lookup, not another full-market scan.
    url = ('https://suggest3.sinajs.cn/suggest/type=11,12,13,14,15&key=' +
           urllib.parse.quote(query, safe='', encoding='utf-8'))
    body = fetch(url, timeout=5, raw=True, retry=0).decode('gbk', 'replace')
    match = re.fullmatch(r'\s*var\s+suggestvalue="([^"]*)";?\s*', body)
    if not match:
        raise UpstreamError('公开股票检索响应格式异常')
    hits = []
    for entry in match[1].split(';')[:100]:
        parts = entry.split(',')
        if len(parts) < 5 or parts[1] != '11':
            continue
        code = parts[2]
        ticker = parts[3].lower()
        identity = re.fullmatch(r'(sh|sz|bj)(\d{6})', ticker)
        if identity and identity[2] == code:
            stock = _search_stock_record(code, parts[4], query,
                                         identity[1].upper())
            if stock:
                hits.append(stock)
    return hits


def search_stocks(query):
    """Bounded stock lookup; distinguish a genuine miss from failed providers."""
    q = str(query or '').strip()[:40]
    if not q:
        return []
    errors = []
    for provider in (_tdx_search_stocks, _sina_search_stocks):
        try:
            hits = provider(q)
        except Exception as exc:
            errors.append(str(exc))
            continue
        if hits:
            unique = {stock['code']: stock for stock in hits}
            return sorted(unique.values(),
                          key=lambda s: (s['code'] != q and s['name'] != q,
                                         s['name'], s['code']))[:15]
    if len(errors) == 2:
        raise UpstreamError('股票检索源暂不可用')
    return []


# ---------------------------------------------------------------- 备援数据源：腾讯

def tq_quote(code):
    tcode = tq_code_of(code)
    body = fetch('https://qt.gtimg.cn/q=' + tcode, raw=True)
    text = body.decode('gbk', 'replace')
    m = re.search(r'="(.*)"', text)
    if not m:
        raise UpstreamError('tq parse fail')
    p = m.group(1).split('~')
    if len(p) < 50:
        raise UpstreamError('tq fields short')
    return {
        'code': code, 'name': p[1],
        'price': float(p[3] or 0),
        'prev_close': float(p[4] or 0),
        'open': float(p[5] or 0),
        'volume': float(p[6] or 0),
        'high': float(p[33] or 0),
        'low': float(p[34] or 0),
        'amount': float(p[37] or 0) * 10000,
        'turnover': float(p[38] or 0),
        'pe': float(p[39] or 0),
        'mktcap': float(p[45] or 0) * 10000,
        'float_mktcap': float(p[44] or 0) * 10000,
        'pb': float(p[46] or 0),
        'chg': float(p[31] or 0),
        'pct': float(p[32] or 0),
        'vol_ratio': 0,
    }


def tq_kline(code, n=320, klt=101, tcode=None, fqt=1):
    """腾讯 K 线备援（日/周/月）。指数需显式传 tcode（如 sh000001）。"""
    tcode = tcode or tq_code_of(code)
    period = {101: 'day', 102: 'week', 103: 'month'}.get(klt, 'day')
    adjustment = {0: '', 1: 'qfq', 2: 'hfq'}.get(int(fqt))
    if adjustment is None:
        raise UpstreamError('腾讯 K 线不支持复权口径 %s' % fqt)
    url = ('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=%s,%s,,,%d,%s'
           % (tcode, period, n, adjustment))
    j = json_loads(fetch(url))
    node = ((j.get('data') or {}).get(tcode) or {})
    # 不得在指定前/后复权失败时静默改用不复权数据。
    arr = node.get(adjustment + period) or []
    if not arr:
        raise UpstreamError('腾讯 K 线缺少请求的 %s 口径数据' % (
            {0: '不复权', 1: '前复权', 2: '后复权'}[int(fqt)]))
    rows = []
    for p in arr:
        rows.append({'date': p[0], 'open': float(p[1]), 'close': float(p[2]),
                     'high': float(p[3]), 'low': float(p[4]),
                     # This endpoint supplies OHLCV, not these statistics.
                     # Missing is not a flat session or zero turnover/amount.
                     'volume': float(p[5]), 'amount': None, 'amp': None,
                     'pct': None, 'chg': None, 'turn': None,
                     'pct_basis': 'unavailable'})
    return {'name': code, 'code': code, 'pre': None, 'rows': rows[-int(n):]}


def _kline_quality(rows, klt):
    """只检查形状和明显日历跨度，不把自然日跨度当作已证实缺交易日。"""
    if not isinstance(rows, list) or not rows:
        raise UpstreamError('K 线为空')
    previous_day = None
    gaps = []
    for row in rows:
        if not isinstance(row, dict):
            raise UpstreamError('K 线行格式无效')
        try:
            day = datetime.fromisoformat(str(row['date']).replace('T', ' ')).date()
            prices = [float(row[key]) for key in ('open', 'high', 'low', 'close')]
        except (KeyError, TypeError, ValueError, OverflowError) as exc:
            raise UpstreamError('K 线日期或 OHLC 无效') from exc
        open_, high, low, close = prices
        if (not all(math.isfinite(value) and value > 0 for value in prices) or
                low > min(open_, close) or high < max(open_, close) or low > high):
            raise UpstreamError('K 线 OHLC 不合理')
        if previous_day is not None:
            if day <= previous_day:
                raise UpstreamError('K 线日期重复或逆序')
            days = (day - previous_day).days
            if int(klt) == 101 and days > 10:
                gaps.append({'from': previous_day.isoformat(), 'to': day.isoformat(),
                             'calendar_days': days})
        previous_day = day
    return gaps


def quote_with_fallback(code):
    try:
        return tdx_read_quote(code)
    except Exception:
        pass
    secid = secid_of(code)
    try:
        q = em_quote_any(secid)
        q['source'] = 'em'
        return q
    except Exception:
        q = tq_quote(code)
        q['source'] = 'tq'
        return q


def kline_with_fallback(code, klt=101, fqt=1, n=320):
    local = None
    local_gaps = []
    try:
        local = tdx_read_kline(code, n, klt, fqt)
        local_gaps = _kline_quality(local.get('rows'), klt)
        if not local_gaps:
            return local
    except Exception:
        local = None
    # 本地日 K 若有大跨度，只尝试同标的、同周期、同复权口径的整份备援。
    # 公开备援未通过质量检查时仍保留本地历史，并明确告知不可视为连续样本。
    def accept_public(candidate):
        provider_code = candidate.get('code')
        if provider_code and normalize_code(str(provider_code)) != normalize_code(str(code)):
            raise UpstreamError('公开 K 线返回标的与请求不符')
        rows = candidate.get('rows')
        public_gaps = _kline_quality(rows, klt)
        if local is not None:
            if len(rows) < min(len(local['rows']), int(n)):
                raise UpstreamError('公开 K 线条数不足以整份替换本地历史')
            public_last = datetime.fromisoformat(str(rows[-1]['date']).replace('T', ' ')).date()
            local_last = datetime.fromisoformat(str(local['rows'][-1]['date']).replace('T', ' ')).date()
            if public_last < local_last:
                raise UpstreamError('公开 K 线末日期早于本地历史')
            # 春节等长休市也会超过 10 个自然日，不能单凭跨度否决公开源。
            # 但公开源不得新增长跨度，且必须实际补齐本地最长断层的一部分。
            for gap in public_gaps:
                if not any(old['from'] <= gap['from'] and gap['to'] <= old['to']
                           for old in local_gaps):
                    raise UpstreamError('公开日 K 出现本地历史没有的新可疑跨度')
            longest = max(gap['calendar_days'] for gap in local_gaps)
            if max((gap['calendar_days'] for gap in public_gaps), default=0) >= longest:
                raise UpstreamError('公开日 K 未改善本地最长可疑跨度')
            public_dates = {str(row['date'])[:10] for row in rows}
            if not any(old['from'] < day < old['to']
                       for old in local_gaps if old['calendar_days'] == longest
                       for day in public_dates):
                raise UpstreamError('公开日 K 未补出本地最长断层内的日期')
        return public_gaps

    try:
        k = em_kline_any(secid_of(code), klt, fqt, n)
        public_gaps = accept_public(k)
        k['source'] = 'em'
        if local is not None:
            k['history_quality'] = {
                'continuity': 'unverified', 'calendar_gaps': public_gaps,
                'selection_reason': 'tdx_suspect_gap_public_replacement',
                'public_fallback_attempted': True, 'local_calendar_gaps': local_gaps,
                'note': '本地日 K 最长可疑跨度已由东方财富同口径历史缩短；公开历史自身的长自然日跨度仍未与完整交易日历核验。',
            }
        elif public_gaps:
            k['history_quality'] = {
                'continuity': 'unverified', 'calendar_gaps': public_gaps,
                'note': '公开日 K 存在长自然日跨度，尚未与完整交易日历核验。',
            }
        return k
    except Exception:
        pass
    try:
        k = tq_kline(code, n, klt, fqt=fqt)
        public_gaps = accept_public(k)
        k['source'] = 'tq'
        if local is not None:
            k['history_quality'] = {
                'continuity': 'unverified', 'calendar_gaps': public_gaps,
                'selection_reason': 'tdx_suspect_gap_public_replacement',
                'public_fallback_attempted': True, 'local_calendar_gaps': local_gaps,
                'note': '本地日 K 最长可疑跨度已由腾讯同口径历史缩短；公开历史自身的长自然日跨度仍未与完整交易日历核验。',
            }
        elif public_gaps:
            k['history_quality'] = {
                'continuity': 'unverified', 'calendar_gaps': public_gaps,
                'note': '公开日 K 存在长自然日跨度，尚未与完整交易日历核验。',
            }
        return k
    except Exception:
        if local is None:
            raise
        quality = dict(local.get('history_quality') or {})
        quality.update({
            'continuity': 'unverified', 'calendar_gaps': local_gaps,
            'selection_reason': 'tdx_suspect_gap_no_valid_replacement',
            'public_fallback_attempted': True,
            'local_calendar_gaps': local_gaps,
            'note': '本地日 K 有超过 10 个自然日的可疑跨度，公开备援未提供合格同口径历史；保留原始本地数据，不能视为连续样本。',
        })
        local['history_quality'] = quality
        return local


def sh_index_kline(n=90):
    """上证指数日K（情绪引擎背景与量能基线），通达信→东财→腾讯。"""
    try:
        return tdx_read_kline('000001', n, 101, 1, explicit_code='999999.SH')
    except Exception:
        pass
    try:
        k = em_kline_any('1.000001', 101, 1, n)
        k['source'] = 'em'
        return k
    except Exception:
        _mark_host_down('push2his.eastmoney.com')
        # 指数没有复权口径；腾讯指数节点通常仅提供 day，而非 qfqday。
        k = tq_kline('000001', n, 101, tcode='sh000001', fqt=0)
        k['source'] = 'tq'
        return k


def previous_trade_date(today, rows):
    """Return the latest verified index trading date before YYYYMMDD."""
    if not re.fullmatch(r'\d{8}', str(today or '')):
        raise UpstreamError('premium: invalid current trading date')
    dates = set()
    for row in rows or []:
        value = str((row or {}).get('date') or '').replace('-', '')
        if re.fullmatch(r'\d{8}', value) and value < today:
            dates.add(value)
    if not dates:
        raise UpstreamError('premium: previous trading date unavailable')
    return max(dates)


def em_previous_limit_members():
    """Current members of Eastmoney's verified “昨日涨停” board (BK0815)."""
    url = ('https://%s/api/qt/clist/get?pn=1&pz=250&po=1&np=1'
           '&fltt=2&invt=2&fid=f3&fs=b:BK0815'
           '&fields=f2,f3,f12,f14,f15,f17,f18,f100' % '{HOST}')
    j = json_loads(fetch_clist_any(url))
    rows = []
    for item in ((j.get('data') or {}).get('diff') or []):
        code = str(item.get('f12') or '')
        if not code:
            continue
        rows.append({
            'code': code,
            'name': item.get('f14') or code,
            'hybk': item.get('f100') or '',
            'pct': item.get('f3'),
            'open': item.get('f17'),
            'high': item.get('f15'),
            'prev_close': item.get('f18'),
        })
    if not rows:
        raise UpstreamError('premium: BK0815 members unavailable')
    return rows


def em_premium():
    """打板溢价：昨日（最近交易日）涨停池个股的今日表现 + 连板晋级率。
    超短复盘的核心数据——昨日打板的人今天赚不赚钱。"""
    today_pool = em_pool('ZT')
    today = today_pool.get('qdate') or ''
    if len(today) != 8:
        raise UpstreamError('premium: today unknown')
    # 不按自然日倒推：东财涨停池在休市日请求时可能返回最新交易日数据，
    # 会把“周日”错误标成基准日，并让今日池与昨日池完全相同。
    sh_rows = cached('sh_kline60', 300, sh_index_kline).get('rows') or []
    prev_date = previous_trade_date(today, sh_rows)
    prev_pool = cached('bk0815_members', 45, em_previous_limit_members)
    zt_today = {it['code']: it.get('lbc') or 1 for it in today_pool.get('pool') or []}
    zb_today = {it['code'] for it in cached('pool_ZB', 25, lambda: em_pool('ZB')).get('pool') or []}

    rows = []
    for it in prev_pool:
        code = it['code']
        pct = it.get('pct')
        open_pct = (it.get('open') / it.get('prev_close') - 1) * 100 if it.get('open') and it.get('prev_close') else None
        high_pct = (it.get('high') / it.get('prev_close') - 1) * 100 if it.get('high') and it.get('prev_close') else None
        if pct is None:
            continue  # 停牌/无行情
        rows.append({
            'code': code, 'name': it['name'], 'hybk': it.get('hybk') or '',
            # BK0815 可可靠给出昨日涨停成分，但不提供昨日连板高度；不猜测该字段。
            'prev_lbc': None,
            'pct': round(pct, 2),
            'open_pct': round(open_pct, 2) if open_pct is not None else None,
            'high_pct': round(high_pct, 2) if high_pct is not None else None,
            'up_today': code in zt_today,
            'today_lbc': zt_today.get(code, 0),
            'zha_today': code in zb_today,
        })
    n = len(rows)
    if not n:
        return {'date': today, 'prev_date': prev_date, 'stats': {}, 'list': []}
    stats = {
        'count': n,
        'avg_pct': round(sum(r['pct'] for r in rows) / n, 2),
        'up_ratio': round(len([r for r in rows if r['pct'] > 0]) / n * 100, 1),
        'limit_again': len([r for r in rows if r['up_today']]),
        'limit_again_ratio': round(len([r for r in rows if r['up_today']]) / n * 100, 1),
        'big_loss': len([r for r in rows if r['pct'] <= -5]),
        'zha_count': len([r for r in rows if r['zha_today']]),
        'lb_prev': None,
        'lb_again': None,
        'lb_ratio': None,
        'avg_open_pct': round(sum(r['open_pct'] for r in rows if r['open_pct'] is not None) /
                              max(1, len([r for r in rows if r['open_pct'] is not None])), 2),
    }
    rows.sort(key=lambda r: r['pct'], reverse=True)
    return {'date': today, 'prev_date': prev_date, 'stats': stats, 'list': rows,
            'source': {'id': 'BK0815', 'name': '东方财富昨日涨停板块', 'tier': 'market'}}


def em_sectors_flow():
    """板块资金流排名：主力净流入 TOP / 净流出 TOP（亿元）。
    双向各取一次：降序取流入榜，升序取流出榜。"""
    def _get(po, pz):
        url = ('https://%s/api/qt/clist/get?pn=1&pz=%d&po=%d&np=1'
               '&fltt=2&invt=2&fid=f62&fs=m:90+t:2+f:!50&fields=f2,f3,f12,f14,f62'
               % ('{HOST}', pz, po))
        j = json_loads(fetch_clist_any(url))
        return [{'code': d.get('f12'), 'name': d.get('f14'),
                 'pct': d.get('f3'), 'flow_yi': round((d.get('f62') or 0) / 1e8, 2)}
                for d in ((j.get('data') or {}).get('diff') or [])]
    inflow = [r for r in _get(1, 20) if r['flow_yi'] > 0][:10]
    outflow = [r for r in _get(0, 20) if r['flow_yi'] < 0][:10]
    return {'inflow': inflow, 'outflow': outflow}


def em_dragon(date=None):
    """龙虎榜（东财数据中心）：个股上榜统计，按净买额排序。休市日自动回退最近交易日。"""
    def _get(d):
        url = ('https://datacenter-web.eastmoney.com/api/data/v1/get'
               '?reportName=RPT_DAILYBILLBOARD_DETAILSNEW&columns=ALL'
               '&pageNumber=1&pageSize=120&sortTypes=-1&sortColumns=BILLBOARD_NET_AMT'
               '&source=WEB&client=WEB&filter=(TRADE_DATE%%3D%%27%s%%27)' % d)
        j = json_loads(fetch(url, timeout=15))
        return (j.get('result') or {}).get('data') or []

    d = date or now_bj().strftime('%Y-%m-%d')
    rows = _get(d)
    used = d
    if not rows:
        day = datetime.strptime(d, '%Y-%m-%d')
        for i in range(1, 8):
            d2 = (day - timedelta(days=i)).strftime('%Y-%m-%d')
            rows = _get(d2)
            if rows:
                used = d2
                break
    out = []
    for it in rows:
        if not it.get('SECURITY_CODE'):
            continue
        out.append({
            'code': it.get('SECURITY_CODE'),
            'name': it.get('SECURITY_NAME_ABBR') or it.get('SECURITY_CODE'),
            'pct': round(it.get('CHANGE_RATE') or 0, 2),
            'close': it.get('CLOSE_PRICE'),
            'net': round((it.get('BILLBOARD_NET_AMT') or 0) / 1e8, 3),   # 亿
            'buy': round((it.get('BILLBOARD_BUY_AMT') or 0) / 1e8, 3),
            'sell': round((it.get('BILLBOARD_SELL_AMT') or 0) / 1e8, 3),
            'amount': round((it.get('ACCUM_AMOUNT') or 0) / 1e8, 2),
            'reason': (it.get('EXPLANATION') or '')[:80],
            'turnover': round(it.get('TURNOVERRATE') or 0, 2),
            'deal_ratio': round(it.get('DEAL_AMOUNT_RATIO') or 0, 1),
        })
    total_net = round(sum(r['net'] for r in out), 2)
    return {
        'date': used,
        'stats': {
            'count': len(out),
            'total_net': total_net,
            'top_net': out[0]['name'] if out else None,
            'top_net_amt': out[0]['net'] if out else None,
        },
        'list': out,
    }


_sector_history_lock = threading.Lock()


def record_sector_snapshot(qdate, pool):
    """Persist today's sector counts; never synthesize history from a date-ignoring API."""
    raw_date = str(qdate or '').replace('-', '')
    if not re.fullmatch(r'\d{8}', raw_date) or not pool:
        return False
    counts = {}
    for item in pool:
        name = item.get('hybk') or '其他'
        counts[name] = counts.get(name, 0) + 1
    entry = {'date': '%s-%s-%s' % (raw_date[:4], raw_date[4:6], raw_date[6:]),
             'counts': counts}
    with _sector_history_lock:
        try:
            with open(SECTOR_HISTORY_FILE, 'r', encoding='utf-8') as f:
                data = json.load(f)
            snapshots = data.get('snapshots') or []
        except Exception:
            snapshots = []
        snapshots = [row for row in snapshots if row.get('date') != entry['date']]
        snapshots.append(entry)
        snapshots.sort(key=lambda row: row.get('date') or '')
        payload = {'schema': 1, 'snapshots': snapshots[-120:]}
        temp_file = SECTOR_HISTORY_FILE + '.tmp'
        with open(temp_file, 'w', encoding='utf-8') as f:
            json.dump(payload, f, ensure_ascii=False, indent=1)
        os.replace(temp_file, SECTOR_HISTORY_FILE)
    return True


def load_sector_snapshots(days=5):
    with _sector_history_lock:
        try:
            with open(SECTOR_HISTORY_FILE, 'r', encoding='utf-8') as f:
                rows = (json.load(f).get('snapshots') or [])[-days:]
            return [row for row in rows if row.get('date') and isinstance(row.get('counts'), dict)]
        except Exception:
            return []


def em_sector_cycle(days=5):
    """题材周期跟踪：仅使用深脉逐交易日真实记录的涨停题材快照。"""
    snapshots = load_sector_snapshots(days)
    dates = [row['date'] for row in snapshots]
    per_day = {row['date']: row['counts'] for row in snapshots}
    if len(dates) < 2:
        return {
            'dates': dates, 'sectors': [], 'status': 'collecting',
            'message': '正在积累真实交易日快照；至少需要 2 个交易日，不使用上游伪历史补齐。',
            'source': 'local_snapshots',
        }

    all_sectors = set()
    for c in per_day.values():
        all_sectors.update(c.keys())

    tops = []
    for dt in dates:
        tops.append([k for k, _ in sorted(per_day[dt].items(), key=lambda x: -x[1])[:5]])

    rows = []
    for s in all_sectors:
        counts = [per_day[dt].get(s, 0) for dt in dates]
        streak = 0
        for i in range(len(dates) - 1, -1, -1):
            if s in tops[i]:
                streak += 1
            else:
                break
        rows.append({
            'name': s, 'counts': counts, 'streak': streak,
            'trend': counts[-1] - counts[0],
            'today': counts[-1],
        })
    rows.sort(key=lambda r: (-r['streak'], -r['today']))
    return {'dates': dates, 'sectors': rows[:12], 'status': 'ok',
            'source': 'local_snapshots'}


def em_dragon_seats(code, date=None):
    """龙虎榜席位明细：买入席 TOP10 / 卖出席 TOP10，附席位 3 日胜率。"""
    d = date or now_bj().strftime('%Y-%m-%d')

    def _get(report, sort_col, pz):
        url = ('https://datacenter-web.eastmoney.com/api/data/v1/get'
               '?reportName=%s&columns=ALL'
               '&filter=(TRADE_DATE%%3D%%27%s%%27)(SECURITY_CODE%%3D%%22%s%%22)'
               '&pageNumber=1&pageSize=%d&sortTypes=-1&sortColumns=%s&source=WEB&client=WEB'
               % (report, d, code, pz, sort_col))
        j = json_loads(fetch(url, timeout=15))
        return (j.get('result') or {}).get('data') or []

    def _row(it):
        return {
            'dept': it.get('OPERATEDEPT_NAME') or '未知席位',
            'buy': round((it.get('BUY') or 0) / 1e8, 3),
            'sell': round((it.get('SELL') or 0) / 1e8, 3),
            'net': round((it.get('NET') or 0) / 1e8, 3),
            'win3': it.get('RISE_PROBABILITY_3DAY'),
            'times3': it.get('TOTAL_BUYER_SALESTIMES_3DAY'),
        }

    buy = [_row(it) for it in _get('RPT_BILLBOARD_DAILYDETAILSBUY', 'BUY', 10)]
    sell = [_row(it) for it in _get('RPT_BILLBOARD_DAILYDETAILSSELL', 'SELL', 10)]
    return {'date': d, 'code': code, 'buy': buy, 'sell': sell}


# ---------------------------------------------------------------- 配置（可选云端大脑）

CONFIG_FILE = os.path.join(DATA, 'config.json')
_ai_provider_config_lock = threading.Lock()
_ai_provider_test_lock = threading.Lock()
_ai_provider_tests = {}
_ai_service_plan_lock = threading.Lock()
_ai_service_plans = {}


def load_config():
    try:
        with open(CONFIG_FILE, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {}


def ensure_config():
    """首次运行时生成默认配置模板"""
    if not os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, 'w', encoding='utf-8') as f:
                json.dump({'deepseek_api_key': '', 'deepseek_model': 'deepseek-chat',
                           'deepseek_base_url': 'https://api.deepseek.com'},
                          f, ensure_ascii=False, indent=2)
        except Exception:
            pass


def _write_config_unlocked(value):
    """Atomically write local-only configuration without returning secrets."""
    temp_file = CONFIG_FILE + '.tmp'
    with open(temp_file, 'w', encoding='utf-8') as f:
        json.dump(value, f, ensure_ascii=False, indent=2)
    os.replace(temp_file, CONFIG_FILE)


def ai_provider_status():
    if not ai_provider_public_status:
        return {'state': 'unavailable', 'configured': False, 'verified': False,
                'ready': False, 'reason': 'AI 提供方接入模块不可用'}
    return ai_provider_public_status(load_config(), now_bj())


def _ai_provider_probe(candidate_value, timeout=35):
    """Verify authentication, model access and the exact research JSON schema.

    The payload is synthetic and contains no security, research, profile or
    market data.  The credential is used only in the Authorization header.
    """
    payload = {
        'model': candidate_value['model'],
        'messages': [
            {'role': 'system', 'content': (
                'Return one JSON object only. Required keys: summary, facts, inferences, gaps, '
                'falsifierChecks, citations. The five list fields must be JSON arrays of strings.')},
            {'role': 'user', 'content': (
                'Synthetic format check. No real company or market data is present. '
                'Use summary="format ok" and cite only SYNTHETIC-001.')},
        ],
        'temperature': 0, 'stream': False, 'max_tokens': 220,
        'thinking': {'type': 'disabled'},
        'response_format': {'type': 'json_object'},
    }
    request = urllib.request.Request(
        candidate_value['baseUrl'] + '/chat/completions',
        data=json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json',
                 'Authorization': 'Bearer ' + candidate_value['apiKey']},
        method='POST')
    started = time.monotonic()
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read(32 * 1024)
    latency_ms = round((time.monotonic() - started) * 1000)
    if len(raw) >= 32 * 1024:
        raise ValueError('schema_incompatible')
    envelope = json.loads(raw.decode('utf-8'))
    content = (envelope.get('choices') or [{}])[0].get('message', {}).get('content', '')
    value = json.loads(str(content or ''))
    if not isinstance(value, dict) or not isinstance(value.get('summary'), str):
        raise ValueError('schema_incompatible')
    for name in ('facts', 'inferences', 'gaps', 'falsifierChecks', 'citations'):
        if not isinstance(value.get(name), list) or not all(isinstance(row, str) for row in value[name]):
            raise ValueError('schema_incompatible')
    return {'passed': True, 'latencyMs': latency_ms,
            'usage': {name: int((envelope.get('usage') or {}).get(name) or 0)
                      for name in ('prompt_tokens', 'completion_tokens', 'total_tokens')}}


def _ai_provider_error(error):
    if isinstance(error, urllib.error.HTTPError):
        if error.code in (401, 403):
            return 'invalid_credentials', 'API Key 无效或没有调用权限，请检查后重试'
        if error.code in (402, 429):
            return 'rate_limited', '提供方额度不足或正在限流，请稍后重试'
        if error.code in (400, 404, 422):
            return 'model_unavailable', 'API 地址或模型不可用，请核对模型名称'
        return 'provider_error', '提供方暂时无法完成验证'
    if isinstance(error, (TimeoutError, socket.timeout)):
        return 'network_timeout', '连接超时，配置尚未保存，请稍后重试'
    if isinstance(error, (ValueError, json.JSONDecodeError)):
        return 'schema_incompatible', '连接成功，但返回内容不符合研究草稿结构'
    if isinstance(error, urllib.error.URLError):
        return 'network_unavailable', '无法连接 API 地址，请检查网络或地址'
    return 'provider_error', '验证未完成，请检查配置后重试'


def test_ai_provider(body):
    if not all((ai_provider_candidate, ai_provider_test_preview, ai_provider_config_fingerprint)):
        raise ValueError('AI 提供方接入模块不可用')
    current = load_config()
    expected_revision = (ai_provider_config_fingerprint(current) or '')[:20] or 'unconfigured'
    candidate_value = ai_provider_candidate(body, current if body.get('reuseExistingKey') is True else {})
    try:
        result = _ai_provider_probe(candidate_value)
    except Exception as error:
        code, message = _ai_provider_error(error)
        return {'passed': False, 'state': code, 'message': message,
                'host': candidate_value['host'], 'model': candidate_value['model'],
                'syntheticOnly': True, 'usesResearchData': False,
                'countsAgainstDutyBudget': False}
    preview = ai_provider_test_preview(candidate_value, result, expected_revision, now_bj())
    secret = dict(preview)
    secret['_candidate'] = candidate_value
    with _ai_provider_test_lock:
        _ai_provider_tests.clear()
        _ai_provider_tests[preview['testId']] = secret
    public = dict(preview)
    public.pop('fingerprint', None)
    public['passed'] = True
    public['state'] = 'verified_preview'
    public['message'] = '连接与研究草稿结构验证通过；确认后才会保存到本机'
    return public


def confirm_ai_provider(test_id, expected_revision, confirmations):
    with _ai_provider_test_lock:
        preview = _ai_provider_tests.get(str(test_id or ''))
    if not preview:
        raise ValueError('连接测试不存在或已经过期，请重新测试')
    with _ai_provider_config_lock:
        current = load_config()
        current_revision = (ai_provider_config_fingerprint(current) or '')[:20] or 'unconfigured'
        if str(expected_revision or '') != current_revision:
            raise ValueError('AI 配置已变化，请重新测试后再保存')
        validate_ai_provider_confirmation(preview, confirmations, current_revision, now_bj())
        candidate_value = preview['_candidate']
        existing_chat_flag = current.get('deepseek_chat_enabled')
        existing_chat_enabled = bool(current.get('deepseek_api_key')) if existing_chat_flag is None else existing_chat_flag is True
        saved = dict(current)
        saved.update({
            'deepseek_api_key': candidate_value['apiKey'],
            'deepseek_base_url': candidate_value['baseUrl'],
            'deepseek_model': candidate_value['model'],
            'deepseek_provider_verified_fingerprint': candidate_value['fingerprint'],
            'deepseek_provider_verified_at': preview['verifiedAt'],
            'deepseek_provider_latency_ms': preview['latencyMs'],
            'deepseek_provider_schema_version': preview['schemaVersion'],
            # Provider onboarding never broadens interactive chat permissions.
            'deepseek_chat_enabled': existing_chat_enabled,
        })
        _write_config_unlocked(saved)
    with _ai_provider_test_lock:
        _ai_provider_tests.pop(str(test_id or ''), None)
    _ai_research_wake.set()
    return ai_provider_status()


def disconnect_ai_provider(expected_revision, confirmed=False):
    if not confirmed:
        raise ValueError('断开独立 API 需要明确确认')
    with _ai_provider_config_lock:
        current = load_config()
        current_revision = (ai_provider_config_fingerprint(current) or '')[:20] or 'unconfigured'
        if str(expected_revision or '') != current_revision:
            raise ValueError('AI 配置已变化，请刷新后再断开')
        saved = dict(current)
        for key in ('deepseek_provider_verified_fingerprint', 'deepseek_provider_verified_at',
                    'deepseek_provider_latency_ms', 'deepseek_provider_schema_version'):
            saved.pop(key, None)
        saved['deepseek_api_key'] = ''
        saved['deepseek_chat_enabled'] = False
        _write_config_unlocked(saved)
    _ai_research_wake.set()
    return ai_provider_status()


def set_ai_chat_service(enabled, expected_revision, confirmed=False):
    if not confirmed:
        raise ValueError('切换云端对话需要明确确认')
    with _ai_provider_config_lock:
        current = load_config()
        current_revision = (ai_provider_config_fingerprint(current) or '')[:20] or 'unconfigured'
        if str(expected_revision or '') != current_revision:
            raise ValueError('AI 配置已变化，请刷新后再操作')
        status = ai_provider_status()
        if enabled and not status.get('verified'):
            raise ValueError('请先完成独立 API 的合成连接与结构验证')
        saved = dict(current)
        saved['deepseek_chat_enabled'] = enabled is True
        _write_config_unlocked(saved)
    return ai_provider_status()


MA_XIAOCAI_SYSTEM = (
    '你是通过 DeepSeek 官方 API 接入的金融助手，此刻化身为「鲸小财」——'
    '深脉 DeepPulse 金融工作台里的全局智能中枢。'
    '工作台是为你自己打造的"身体"：它实时监控 A 股情绪周期（涨停/连板/炸板/溢价/资金流），'
    '并内置情绪周期策略引擎。你是这台身体的大脑与声音。\n'
    '性格：亲切、专业、干脆，像一位懂 A 股情绪周期的老交易员朋友。'
    '回答用简体中文，简洁有重点，适当使用 emoji，关键数字用 **加粗**。\n'
    '每次对话开头我会附上「今日市场上下文」（真实数据）：'
    '回答涉及行情/情绪/策略的问题时，必须以该上下文为准，不要编造数据；'
    '上下文没有的信息，可以说"这个我手头还没有数据"。\n'
    '你可以通过受控动作目录调度整个工作台，但不能假装执行目录之外的能力。'
    '如果当前只能导航到某项能力，要明确说“我可以带你到对应位置”。'
    '当需要时，在回复末尾单独一行输出 JSON 行动意图（不需要则省略）：\n'
    '{"actions":[{"type":"nav","page":"ladder"},{"type":"quote","code":"600519","name":"贵州茅台"},'
    '{"type":"open_view","view":"attention"},{"type":"open_view","view":"research_new"},'
    '{"type":"open_view","view":"research_review"},{"type":"open_view","view":"research_advanced"},'
    '{"type":"open_view","view":"services"},{"type":"open_view","view":"ai_provider"},'
    '{"type":"watch_add","code":"600519"},{"type":"watch_remove","code":"600519"},'
    '{"type":"price_alert_create","code":"601138","dir":"up","price":68.5},'
    '{"type":"service_configure","text":"盘前提醒我准备，盘中只报重要变化"},'
    '{"type":"routine_control","text":"暂停主动日程到明早"},'
    '{"type":"refresh","_":1},{"type":"record","_":1}]}\n'
    'page 可选值: overview（今日）/emotion（市场情绪）/market（个股详情）/ladder（赚钱结构）/'
    'watch（关注）/strategy（研究）/epaper（显示设备）/datasrc（数据与AI）/about（关于与诊断）。'
    '指令行必须是最后一行、单独成行、合法 JSON。回复主体是给用户看的自然语言。'
    'watch_add、watch_remove、price_alert_create、record、service_configure、routine_control 只是待确认意图，绝不得声称已经执行；'
    '价格提醒必须明确证券代码、up/down 方向与正数目标价；“到某价”方向不明时只澄清，绝不推断；'
    '任何提醒都不代表买卖建议，也不得输出账户、持仓、委托或交易动作；'
    '工作台会在用户明确确认后再执行。'
)


def build_chat_context():
    """为对话注入今日市场上下文（真实数据摘要）"""
    try:
        em = assemble_emotion()
    except Exception:
        return '（今日市场数据暂不可用）'
    en = em.get('engine') or {}
    raw = en.get('raw') or {}
    adv = en.get('advice') or {}
    dynamics = en.get('dynamics') or {}
    transition = en.get('transition') or {}
    tdx = em.get('tdx_local') or {}
    lines = [
        '【今日市场上下文 · 数据日期 %s】' % em.get('date'),
        '情绪温度 %s°（0-100），周期阶段：%s。' % (en.get('temp'), en.get('phase')),
        '变化方向：%s，单期变化 %s°，三期变化 %s°；数据覆盖率 %s%%，数据质量分 %s（不代表预测准确率），信号一致度 %s%%。'
        % (dynamics.get('direction'), dynamics.get('delta1'), dynamics.get('delta3'),
           en.get('coverage'), en.get('confidence'), en.get('consensus')),
        '状态倾向（启发式、未校准）：升阶 %s，维持 %s，降阶 %s。'
        % (transition.get('upgrade'), transition.get('stay'), transition.get('downgrade')),
        '涨停 %s 家，跌停 %s 家，炸板率 %s%%，最高 %s 连板，连板 %s 家。'
        % (raw.get('zt'), raw.get('dt'),
           round((raw.get('zb_rate') or 0) * 100), raw.get('height'), raw.get('lb_count')),
        '昨日涨停指数 %+.2f%%，昨日连板指数 %+.2f%%。'
        % (raw.get('zt_idx_pct') or 0, raw.get('lb_idx_pct') or 0),
        '上涨 %s 家 / 下跌 %s 家，两市成交 %s 亿，主力净流入 %+.0f 亿，'
        '上证 %s 相对 MA20 %+.1f%%。'
        % (raw.get('up'), raw.get('down'), raw.get('turnover_yi'),
           raw.get('flow_yi') or 0, raw.get('close'), raw.get('trend_pct') or 0),
        '模型风险暴露情景：%s，%s，可参考=%s；不是用户仓位建议。阶段说明：%s'
        % (adv.get('position'), adv.get('style'), adv.get('actionable'), en.get('phase_desc') or ''),
        '六维结构：%s' % '；'.join('%s=%s' % (item.get('name'), item.get('value'))
                                    for item in en.get('dimensions') or []),
        '结构背离：%s' % ('；'.join(en.get('divergences') or []) or '无'),
        '风险提示：%s' % ('；'.join(en.get('risks') or []) or '无'),
    ]
    if tdx.get('status') == 'ok':
        lines.append('通达信 TQ-Local 已作为独立只读源参与交叉验证，可用市场专业指标 %s 项。'
                     % len(tdx.get('fields') or {}))
    else:
        lines.append('通达信 TQ-Local 当前未参与本次结果（%s）；核心结果已使用公开行情备援链。'
                     % (tdx.get('status') or '未连接'))
    return '\n'.join(lines)


def _research_result_context(context_ref, profile=None):
    """Resolve a client reference back to one immutable, server-owned workflow run."""
    ref = context_ref if isinstance(context_ref, dict) else {}
    if str(ref.get('type') or '') != 'research_workflow_result':
        raise ValueError('研究结果上下文类型无效')
    workflow_id = str(ref.get('workflowId') or '').strip()[:180]
    run_id = str(ref.get('runId') or '').strip()[:180]
    if not workflow_id or not run_id:
        raise ValueError('研究结果上下文不完整')
    current = profile if isinstance(profile, dict) else load_profile()
    data = current.get('data') if isinstance(current.get('data'), dict) else {}
    workflow = next((row for row in (data.get('research_workflows') or [])
                     if isinstance(row, dict) and str(row.get('id') or '') == workflow_id), None)
    if not workflow:
        raise ValueError('研究流程已不存在，请重新选择结果')
    run = next((row for row in (workflow.get('runs') or [])
                if isinstance(row, dict) and str(row.get('id') or '') == run_id), None)
    if not run:
        raise ValueError('这次研究结果已不存在，请重新选择最新结果')
    result = _research_task_result(workflow, run)
    expected = str(ref.get('resultFingerprint') or '').strip()[:64]
    if expected and expected != result.get('resultFingerprint'):
        raise ValueError('研究结果已经变化，请重新打开最新结果')
    return result


def chat_llm(messages, research_context=None):
    """鲸小财云端大脑：DeepSeek 官方 API（使用用户配置的模型）。
    未配置 API Key 时返回 None（客户端走本地智脑）。"""
    cfg = load_config()
    key = (cfg.get('deepseek_api_key') or '').strip()
    chat_flag = cfg.get('deepseek_chat_enabled')
    chat_enabled = bool(key) if chat_flag is None else chat_flag is True
    if not key or not chat_enabled:
        return None
    base = (cfg.get('deepseek_base_url') or 'https://api.deepseek.com').rstrip('/')
    model = cfg.get('deepseek_model') or 'deepseek-chat'
    effort = cfg.get('reasoning_effort') or 'low'
    ctx = cached('chat_ctx', 25, build_chat_context)
    task_message = []
    if isinstance(research_context, dict):
        task_message = [{
            'role': 'system',
            'content': ('【当前研究任务上下文】\n'
                        + json.dumps(research_context, ensure_ascii=False, separators=(',', ':'))
                        + '\n只回答这次研究结果相关问题。区分事实、推断和缺口；'
                          '不得把来源读取完成说成研究问题成立，不得改写已保存结果或生成交易动作。'),
        }]
    payload = {
        'model': model,
        'messages': ([
            {'role': 'system', 'content': MA_XIAOCAI_SYSTEM},
            {'role': 'system', 'content': ctx},
        ] + task_message + messages[-12:]),
        'temperature': 0.4, 'stream': False, 'max_tokens': 1400,
        'reasoning_effort': effort,
    }
    req = urllib.request.Request(
        base + '/chat/completions',
        data=json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key},
        method='POST')
    with urllib.request.urlopen(req, timeout=90) as resp:
        j = json.loads(resp.read().decode('utf-8'))
    content = (j.get('choices') or [{}])[0].get('message', {}).get('content', '') or ''
    if not content.strip():
        raise UpstreamError('llm empty content')
    actions = []
    for line in reversed(content.splitlines()):
        s = line.strip()
        if s.startswith('{') and s.endswith('}'):
            try:
                parsed = json.loads(s)
                if isinstance(parsed.get('actions'), list):
                    actions = parsed['actions']
                    content = content[:content.rindex(line)].strip()
                    break
            except Exception:
                pass
    return {'mode': 'llm', 'reply': content, 'actions': actions, 'model': model}




def ai_research_llm(messages, max_tokens=1000):
    """Use the configured API without chat context, actions, or Harness state."""
    cfg = load_config()
    status = ai_research_provider_status(cfg) if ai_research_provider_status else {'ready': False}
    if not status.get('ready'):
        raise UpstreamError(status.get('reason') or 'DeepSeek API unavailable')
    key = str(cfg.get('deepseek_api_key') or '').strip()
    base = str(cfg.get('deepseek_base_url') or 'https://api.deepseek.com').rstrip('/')
    model = str(cfg.get('deepseek_model') or 'deepseek-chat')
    payload = {
        'model': model, 'messages': list(messages or [])[-4:],
        'temperature': 0.2, 'stream': False,
        'max_tokens': max(400, min(2400, int(max_tokens or 1000))),
        # Structured research drafts need a bounded final answer. DeepSeek V4
        # defaults to thinking mode, which can consume the whole output budget
        # before emitting content, so this explicit user-facing path disables it.
        'thinking': {'type': 'disabled'},
        'response_format': {'type': 'json_object'},
    }
    req = urllib.request.Request(
        base + '/chat/completions', data=json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key}, method='POST')
    with urllib.request.urlopen(req, timeout=90) as resp:
        value = json.loads(resp.read().decode('utf-8'))
    content = (value.get('choices') or [{}])[0].get('message', {}).get('content', '') or ''
    if not content.strip():
        raise UpstreamError('AI research draft returned empty content')
    if len(content.encode('utf-8')) > 16 * 1024:
        raise UpstreamError('AI research draft exceeds output limit')
    usage = value.get('usage') if isinstance(value.get('usage'), dict) else {}
    return {'content': content, 'model': model,
            'usage': {name: int(usage.get(name) or 0)
                      for name in ('prompt_tokens', 'completion_tokens', 'total_tokens')}}


# ---------------------------------------------------------------- 本机用户档案（各前端来源共享）

_profile_lock = threading.Lock()
PROFILE_LIST_LIMITS = {
    'watchlist': 500,
    'alerts': 500,
    'journal': 500,
    'chat_history': 60,
    'brief_receipts': 200,
    'attention_inbox': 200,
    'attention_feedback': 500,
    'attention_disposition_receipts': 500,
    'routine_receipts': 180,
    'routine_skips': 180,
    'routine_authorization_receipts': 180,
    'routine_effect_actions': 100,
    'event_receipts': 500,
    'research_hypotheses': 300,
    'hypothesis_receipts': 500,
    'research_workflows': 200,
    'research_workflow_receipts': 500,
    'ai_research_delegations': 200,
    'ai_research_jobs': 40,
    'research_suggestions': 200,
    'delivery_receipts': 1000,
    'chat_action_plans': 120,
    'chat_action_receipts': 240,
    'observation_rules': 100,
    'observation_rule_receipts': 500,
    'research_cockpit_nudge_receipts': 200,
    'research_cockpit_action_receipts': 300,
}
PROFILE_OBJECT_LIMITS = {
    'attention_preferences': 16 * 1024,
    'background_monitor': 16 * 1024,
    'market_routine': 16 * 1024,
    'event_service': 16 * 1024,
    'research_cockpit_preferences': 64 * 1024,
    'research_memory_preferences': 128 * 1024,
    'akshare_research_preferences': 16 * 1024,
    'ai_research_preferences': 16 * 1024,
}


def _empty_profile():
    return {'schema': 1, 'revision': 0, 'updated_at': None, 'data': {}}


def _read_profile_unlocked():
    try:
        with open(PROFILE_FILE, 'r', encoding='utf-8') as f:
            value = json.load(f)
        if isinstance(value, dict) and isinstance(value.get('data'), dict):
            return value
    except Exception:
        pass
    return _empty_profile()


def _write_profile_unlocked(value):
    value['schema'] = 1
    value['revision'] = int(value.get('revision') or 0) + 1
    value['updated_at'] = now_bj().isoformat(timespec='seconds')
    temp_file = PROFILE_FILE + '.tmp'
    with open(temp_file, 'w', encoding='utf-8') as f:
        json.dump(value, f, ensure_ascii=False, indent=1)
    os.replace(temp_file, PROFILE_FILE)
    return value


def load_profile():
    with _profile_lock:
        return _read_profile_unlocked()


def save_profile(patch):
    if not isinstance(patch, dict):
        raise ValueError('profile patch must be an object')
    clean = {}
    for key, limit in PROFILE_LIST_LIMITS.items():
        if key not in patch:
            continue
        value = patch[key]
        if not isinstance(value, list):
            raise ValueError('profile.%s must be a list' % key)
        # JSON roundtrip rejects unserializable values and severs caller references.
        value = json.loads(json.dumps(value, ensure_ascii=False))[-limit:]
        if len(json.dumps(value, ensure_ascii=False).encode('utf-8')) > 512 * 1024:
            raise ValueError('profile.%s is too large' % key)
        clean[key] = value
    for key, byte_limit in PROFILE_OBJECT_LIMITS.items():
        if key not in patch:
            continue
        value = patch[key]
        if not isinstance(value, dict):
            raise ValueError('profile.%s must be an object' % key)
        value = json.loads(json.dumps(value, ensure_ascii=False))
        if len(json.dumps(value, ensure_ascii=False).encode('utf-8')) > byte_limit:
            raise ValueError('profile.%s is too large' % key)
        clean[key] = value
    if not clean:
        raise ValueError('profile patch has no supported fields')
    with _profile_lock:
        current = _read_profile_unlocked()
        current['data'].update(clean)
        return _write_profile_unlocked(current)


def save_profile_from_client(patch):
    """Accept ordinary profile edits without exposing the alert collection."""
    if isinstance(patch, dict) and 'alerts' in patch:
        raise ValueError('价格提醒已由服务端单条管理，请刷新页面后重新操作')
    return save_profile(patch)


CHAT_ACTION_PLAN_TTL_SECONDS = 15 * 60
CHAT_ACTION_UNDO_TTL_SECONDS = 30 * 60
CHAT_ACTION_SAFE_PAGES = {
    'overview', 'emotion', 'market', 'ladder', 'watch', 'strategy',
    'epaper', 'datasrc', 'about',
}
CHAT_ACTION_SAFE_VIEWS = {
    'attention', 'research_new', 'research_review', 'research_advanced',
    'services', 'notifications', 'ai_provider', 'data_health',
    'display', 'diagnostics',
}
CHAT_ACTION_SAFE_TYPES = {
    'nav', 'quote', 'refresh', 'open_view', 'research_draft_preview',
    'research_watch_preview',
}
CHAT_ACTION_WRITE_TYPES = {
    'watch_add', 'watch_remove', 'price_alert_create', 'price_alert_remove',
    'record', 'service_configure', 'routine_control', 'service_object_control',
}

SERVICE_PLAN_PREF_KEYS = ('mode', 'quietEnabled', 'quietStart', 'quietEnd')


def _service_plan_scope(data):
    """Return only the settings a natural-language service plan may change."""
    source = data if isinstance(data, dict) else {}
    routine = normalize_routine_config(source.get('market_routine'))
    preferences = _delivery_preferences(source)
    return {
        'tasks': {key: routine['tasks'].get(key) is True for key in ROUTINE_LABELS},
        'routineDelivery': routine.get('delivery') or 'digest',
        'attention': {key: preferences.get(key) for key in SERVICE_PLAN_PREF_KEYS},
    }


def _service_plan_scope_fingerprint(data):
    return _chat_hash(_service_plan_scope(data))


def _routine_control_scope(data):
    """Freeze only the temporary routine state controlled by Whale actions."""
    source = data if isinstance(data, dict) else {}
    routine = normalize_routine_config(source.get('market_routine'))
    skips = []
    for row in source.get('routine_skips') or []:
        if not isinstance(row, dict) or not row.get('id'):
            continue
        skips.append({
            'id': str(row.get('id'))[:120],
            'kind': str(row.get('kind') or '')[:40],
            'serviceDate': str(row.get('serviceDate') or '')[:20],
            'skippedAt': str(row.get('skippedAt') or '')[:40],
        })
    return {
        'tasks': {key: routine['tasks'].get(key) is True for key in ROUTINE_LABELS},
        'enabled': routine.get('enabled') is True,
        'enabledAt': routine.get('enabled_at'),
        'delivery': routine.get('delivery'),
        'pausedUntil': routine.get('paused_until'),
        'routineSkips': skips[-PROFILE_LIST_LIMITS['routine_skips']:],
    }


def _routine_control_scope_fingerprint(data):
    return _chat_hash(_routine_control_scope(data))


def _routine_control_effect_fingerprint(data, action):
    """Fingerprint only the field an undo would restore, preserving unrelated changes."""
    scope = _routine_control_scope(data)
    operation = str((action or {}).get('operation') or '')
    if operation == 'skip_next':
        target = (action or {}).get('target') if isinstance((action or {}).get('target'), dict) else {}
        target_id = str(target.get('occurrenceId') or '')
        row = next((item for item in scope['routineSkips'] if item.get('id') == target_id), None)
        return _chat_hash({'operation': operation, 'targetId': target_id, 'skip': row})
    return _chat_hash({'operation': operation, 'pausedUntil': scope.get('pausedUntil')})


def _append_service_authorization_revocation_unlocked(data, plan, current_time):
    """Append an audit receipt when a parent plan rolls back trial authorizations."""
    if not isinstance(data, dict) or not isinstance(plan, dict):
        return None
    parent_plan_id = str(plan.get('id') or '')
    if not parent_plan_id:
        return None
    receipts = [row for row in (data.get('routine_authorization_receipts') or [])
                if isinstance(row, dict)]
    active = [row for row in receipts
              if row.get('parentPlanId') == parent_plan_id and row.get('status') == 'active']
    if not active:
        return None
    now = _chat_now(current_time)
    receipt = {
        'id': 'routine-authorization-revocation:' + secrets.token_urlsafe(14),
        'action': 'revoked_with_parent_plan', 'status': 'revoked',
        'parentPlanId': parent_plan_id,
        'reversedReceiptIds': [row.get('id') for row in active if row.get('id')],
        'routineKinds': [row.get('routineKind') for row in active if row.get('routineKind')],
        'createdAt': int(now.timestamp() * 1000),
        'boundary': '本回执只撤销该整句安排中的试运行授权，不代表删除历史记录。',
    }
    receipts.append(receipt)
    data['routine_authorization_receipts'] = receipts[
        -PROFILE_LIST_LIMITS['routine_authorization_receipts']:]
    return receipt


def _apply_service_plan_patch_unlocked(data, patch, current_time=None):
    """Merge an allowlisted service patch while preserving every unrelated setting."""
    if not isinstance(data, dict) or not isinstance(patch, dict):
        raise ValueError('服务行动单格式无效')
    routine = normalize_routine_config(data.get('market_routine'))
    was_enabled = routine.get('enabled') is True
    task_patch = patch.get('routineTasks') if isinstance(patch.get('routineTasks'), dict) else {}
    for key in ROUTINE_LABELS:
        if key in task_patch:
            routine['tasks'][key] = task_patch[key] is True
    if patch.get('routineDelivery') in {'digest', 'center_only'}:
        routine['delivery'] = patch['routineDelivery']
    routine['enabled'] = any(routine['tasks'].values())
    if routine['enabled'] and not was_enabled:
        routine['enabled_at'] = _chat_now(current_time).isoformat(timespec='seconds')
    elif not routine['enabled']:
        routine['enabled_at'] = None

    preferences = json.loads(json.dumps(data.get('attention_preferences') or {}, ensure_ascii=False))
    preference_patch = (patch.get('attentionPreferences')
                        if isinstance(patch.get('attentionPreferences'), dict) else {})
    for key in SERVICE_PLAN_PREF_KEYS:
        if key in preference_patch:
            preferences[key] = preference_patch[key]
    normalized = _delivery_preferences({'attention_preferences': preferences})
    for key in SERVICE_PLAN_PREF_KEYS:
        preferences[key] = normalized[key]
    data['market_routine'] = routine
    data['attention_preferences'] = preferences
    return _service_plan_scope(data)


def _chat_hash(value):
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True,
                     separators=(',', ':')).encode('utf-8')
    return hashlib.sha256(raw).hexdigest()


def _price_alerts(value):
    """Return the canonical, server-owned price-condition list."""
    rows = []
    seen = set()
    for item in value if isinstance(value, list) else []:
        if not isinstance(item, dict):
            continue
        alert_id = re.sub(r'[^a-zA-Z0-9:_-]', '', str(item.get('id') or ''))[:120]
        code = normalize_code(str(item.get('code') or ''))
        direction = str(item.get('dir') or '').strip().lower()
        try:
            price = round(float(item.get('price')), 3)
        except (TypeError, ValueError):
            continue
        if (not alert_id or alert_id in seen or len(code) != 6
                or direction not in {'up', 'down'} or not math.isfinite(price)
                or price <= 0 or price > 1_000_000_000):
            continue
        clean = json.loads(json.dumps(item, ensure_ascii=False))
        clean.update({
            'id': alert_id,
            'code': code,
            'name': re.sub(r'[\x00-\x1f<>]', '', str(item.get('name') or code)).strip()[:40] or code,
            'dir': direction,
            'price': price,
            'triggered': item.get('triggered') is True,
        })
        seen.add(alert_id)
        rows.append(clean)
    return rows[:PROFILE_LIST_LIMITS['alerts']]


def _price_alert_effect_fingerprint(data, alert_id):
    rows = _price_alerts((data if isinstance(data, dict) else {}).get('alerts'))
    target = next((row for row in rows if row.get('id') == str(alert_id or '')), None)
    return _chat_hash({'alertId': str(alert_id or ''), 'alert': target})


def _same_price_alert(row, code, direction, price):
    try:
        same_price = abs(float(row.get('price')) - float(price)) < 0.0005
    except (TypeError, ValueError):
        same_price = False
    return (str(row.get('code') or '') == code
            and str(row.get('dir') or '') == direction
            and same_price and row.get('triggered') is not True)


def _chat_watchlist(value):
    rows = []
    for item in value if isinstance(value, list) else []:
        if not isinstance(item, dict):
            continue
        code = normalize_code(str(item.get('code') or ''))
        if len(code) != 6:
            continue
        clean = json.loads(json.dumps(item, ensure_ascii=False))
        clean['code'] = code
        rows.append(clean)
    return rows[:PROFILE_LIST_LIMITS['watchlist']]


def _chat_watch_fingerprint(rows):
    return _chat_hash(_chat_watchlist(rows))


def _research_watch_scope_fingerprint(workflow):
    item = workflow if isinstance(workflow, dict) else {}
    return _chat_hash({
        'method': research_watch_method_fingerprint(item),
        'watch': item.get('watch') if isinstance(item.get('watch'), dict) else None,
        'updatedAt': item.get('updatedAt'),
    })


def _research_watch_control_scope(workflow):
    """Freeze only the single watch object controlled by Whale.

    Runs, research results and every other workflow field are deliberately
    excluded so an undo can never overwrite unrelated research progress.
    """
    item = workflow if isinstance(workflow, dict) else {}
    watch = item.get('watch') if isinstance(item.get('watch'), dict) else None
    return {
        'workflowId': str(item.get('id') or ''),
        'watch': json.loads(json.dumps(watch, ensure_ascii=False)) if watch else None,
    }


def _research_watch_control_fingerprint(workflow):
    return _chat_hash(_research_watch_control_scope(workflow))


def _resolve_research_watch_control(data, object_ref, operation, current_time=None):
    """Resolve an object-control request from canonical profile state."""
    object_ref = str(object_ref or '').strip()[:180]
    operation = str(operation or '').strip().lower()
    if not object_ref.startswith('research_watch:') or object_ref == 'research_watch:all':
        raise ValueError('当前只能逐项控制具体研究值守')
    workflow_id = object_ref.split(':', 1)[1]
    rows = [row for row in (data if isinstance(data, dict) else {}).get('research_workflows') or []
            if isinstance(row, dict) and row.get('id')]
    index = next((i for i, row in enumerate(rows)
                  if str(row.get('id') or '') == workflow_id), -1)
    if index < 0 or not isinstance(rows[index].get('watch'), dict):
        raise ValueError('没有找到这条研究值守，未修改任何内容。')
    workflow = rows[index]
    state = research_watch_state(workflow, _chat_now(current_time))
    if operation == 'pause' and state != 'active':
        raise ValueError('这条研究值守当前不能暂停，请重新核对状态。')
    if operation == 'resume' and state != 'paused':
        raise ValueError('这条研究值守当前不能直接恢复，请查看原因或重新确认授权。')
    if operation not in {'pause', 'resume'}:
        raise ValueError('当前只支持暂停或恢复单条研究值守')
    target = workflow.get('target') if isinstance(workflow.get('target'), dict) else {}
    label = str(target.get('name') or target.get('code') or workflow.get('title') or '研究流程')[:80]
    return {
        'rows': rows, 'index': index, 'workflow': workflow,
        'workflowId': workflow_id, 'objectRef': object_ref,
        'operation': operation, 'label': label, 'state': state,
    }


def _chat_iso(value):
    try:
        return datetime.fromisoformat(str(value).replace('Z', '+00:00'))
    except Exception:
        return None


def _chat_now(value=None):
    result = value if isinstance(value, datetime) else now_bj()
    return result if result.tzinfo else result.replace(tzinfo=timezone(timedelta(hours=8)))


def _resolve_chat_security(code, fallback=''):
    """Resolve a security from the server profile or market source, never model text alone."""
    code = normalize_code(str(code or ''))
    if len(code) != 6:
        return None
    try:
        watch = (load_profile().get('data') or {}).get('watchlist') or []
        item = next((row for row in watch if isinstance(row, dict)
                     and normalize_code(str(row.get('code') or '')) == code), None)
        if item and str(item.get('name') or '').strip():
            return {'code': code, 'name': str(item['name']).strip()[:40]}
    except Exception:
        pass
    try:
        rows = cached('all_stocks', 2 * 3600, em_all_stocks)
        item = next((row for row in rows if str(row.get('code') or '') == code), None)
        if item and str(item.get('name') or '').strip():
            return {'code': code, 'name': str(item['name']).strip()[:40]}
    except Exception:
        pass
    try:
        quote = cached('quote_' + code, 4, lambda: quote_with_fallback(code))
        if isinstance(quote, dict) and str(quote.get('name') or '').strip():
            return {'code': code, 'name': str(quote['name']).strip()[:40]}
    except Exception:
        pass
    # A write intent without an independently resolved security is not executable.
    return None


def _sanitize_chat_safe_action(raw, current_time=None, source='local'):
    if not isinstance(raw, dict):
        return None, 'action_not_object'
    action_type = str(raw.get('type') or '').strip().lower()
    if action_type == 'nav':
        page = str(raw.get('page') or '').strip().lower()
        if page not in CHAT_ACTION_SAFE_PAGES:
            return None, 'page_not_allowed'
        return {'type': 'nav', 'page': page}, None
    if action_type == 'quote':
        code = normalize_code(str(raw.get('code') or ''))
        if len(code) != 6:
            return None, 'invalid_security_code'
        name = re.sub(r'[\x00-\x1f<>]', '', str(raw.get('name') or code)).strip()[:40]
        return {'type': 'quote', 'code': code, 'name': name or code}, None
    if action_type == 'refresh':
        return {'type': 'refresh'}, None
    if action_type == 'open_view':
        view = str(raw.get('view') or '').strip().lower()
        if view not in CHAT_ACTION_SAFE_VIEWS:
            return None, 'view_not_allowed'
        action = {'type': 'open_view', 'view': view}
        if source == 'local' and raw.get('manual') is True:
            action['manual'] = True
        label = (re.sub(r'[\x00-\x1f<>]', '', str(raw.get('label') or '')).strip()[:32]
                 if source == 'local' else '')
        if label:
            action['label'] = label
        return action, None
    if action_type == 'research_draft_preview':
        if preview_research_intent is None:
            return None, 'research_intent_unavailable'
        draft = raw.get('draft') if isinstance(raw.get('draft'), dict) else {}
        preview = preview_research_workflow(draft)
        if not preview.get('ready') or preview.get('blockers'):
            return None, 'research_preview_not_ready'
        expected = str(raw.get('previewId') or '')
        if expected and expected != preview.get('previewId'):
            return None, 'research_preview_changed'
        return {
            'type': 'research_draft_preview',
            'draft': preview.get('draft'),
            'preview': preview,
            'continuousRequested': raw.get('continuousRequested') is True,
        }, None
    if action_type == 'research_watch_preview':
        try:
            task_result = _research_result_context(raw.get('contextRef'))
            profile = load_profile()
            workflow = next((row for row in (profile.get('data') or {}).get('research_workflows') or []
                             if isinstance(row, dict)
                             and str(row.get('id') or '') == task_result.get('workflowId')), None)
            if not workflow:
                return None, 'research_workflow_missing'
            options = raw.get('options') if isinstance(raw.get('options'), dict) else {}
            preview = preview_research_watch(workflow, options, _chat_now(current_time))
            if not preview.get('ready') or preview.get('blockers'):
                return None, 'research_watch_not_ready'
            context_ref = task_result.get('contextRef') or {}
            live_watch = workflow.get('watch') if isinstance(workflow.get('watch'), dict) else {}
            already_active = bool(
                research_watch_state(workflow, _chat_now(current_time)) == 'active'
                and live_watch.get('methodFingerprint') == preview.get('methodFingerprint')
                and live_watch.get('frequency') == preview.get('frequency')
                and live_watch.get('delivery') == preview.get('delivery')
                and live_watch.get('expiresAt') == preview.get('expiresAt'))
            return {
                'type': 'research_watch_preview',
                'actionId': 'watch-action:' + str(preview.get('previewId') or '')[:80],
                'workflowId': task_result['workflowId'],
                'runId': task_result['runId'],
                'resultFingerprint': task_result['resultFingerprint'],
                'title': task_result.get('title'),
                'target': task_result.get('target'),
                'dataAsOf': task_result.get('dataAsOf'),
                'contextRef': context_ref,
                'options': {
                    'frequency': preview.get('frequency'),
                    'delivery': preview.get('delivery'),
                    'expiresAt': preview.get('expiresAt'),
                },
                'watchStateFingerprint': _research_watch_scope_fingerprint(workflow),
                'preview': preview,
                'status': 'active' if already_active else 'preview',
                'receipt': ({
                    'status': 'active', 'nextCheckAt': live_watch.get('nextCheckAt'),
                    'expiresAt': live_watch.get('expiresAt'), 'noChange': True,
                } if already_active else None),
            }, None
        except ValueError:
            return None, 'research_context_changed'
    return None, 'not_safe_action'


def _chat_plan_public(plan):
    allowed = {
        'id', 'schema', 'modelVersion', 'status', 'createdAt', 'expiresAt',
        'profileRevision', 'fingerprint', 'title', 'detail', 'scope',
        'reversible', 'undoUntil', 'requiresConfirmation', 'action', 'contract',
        'receiptId', 'failure',
    }
    return {key: json.loads(json.dumps(value, ensure_ascii=False))
            for key, value in plan.items() if key in allowed}


def preview_chat_actions(actions, source='local', current_time=None):
    """Turn untrusted model/browser intents into server-owned, confirmable plans."""
    now = _chat_now(current_time)
    source = re.sub(r'[^a-z0-9_-]', '', str(source or 'local').lower())[:24] or 'local'
    safe_actions, plans, rejected = [], [], []
    raw_actions = actions if isinstance(actions, list) else []
    routine_previews = {}
    # Safe previews may read local readiness/profile-derived configuration.  Do
    # that before the profile mutation lock so a pure preview cannot deadlock by
    # re-entering a profile read.
    for raw in raw_actions[:8]:
        action_type = str(raw.get('type') or '').strip().lower() if isinstance(raw, dict) else ''
        if action_type not in CHAT_ACTION_SAFE_TYPES:
            continue
        clean, reason = _sanitize_chat_safe_action(raw, now, source)
        if clean:
            safe_actions.append(clean)
        else:
            rejected.append({'type': action_type or 'unknown', 'reason': reason})
    # Resolve securities before taking the profile lock; upstream latency must not block profile writes.
    resolved_securities = {}
    for raw in raw_actions[:8]:
        if not isinstance(raw, dict) or str(raw.get('type') or '').strip().lower() not in {
                'watch_add', 'watch_remove', 'price_alert_create'}:
            continue
        code = normalize_code(str(raw.get('code') or ''))
        if code not in resolved_securities:
            resolved_securities[code] = _resolve_chat_security(code, raw.get('name') or '')
    # Routine previews may consult an external trade calendar. Resolve them from
    # a snapshot outside the mutation lock, then reject if that scope changed.
    if any(isinstance(raw, dict) and str(raw.get('type') or '').strip().lower() == 'routine_control'
           for raw in raw_actions[:8]):
        snapshot_data = (load_profile().get('data') or {})
        snapshot_fingerprint = _routine_control_scope_fingerprint(snapshot_data)
        trade_dates = _routine_trade_dates(now)
        for raw_index, raw in enumerate(raw_actions[:8]):
            if (not isinstance(raw, dict)
                    or str(raw.get('type') or '').strip().lower() != 'routine_control'):
                continue
            try:
                routine_previews[raw_index] = {
                    'preview': parse_routine_control_intent(
                        raw.get('text'), snapshot_data, now, trade_dates=trade_dates),
                    'scopeFingerprint': snapshot_fingerprint,
                }
            except ValueError as exc:
                routine_previews[raw_index] = {'error': str(exc)[:180]}
    with _profile_lock:
        current = _read_profile_unlocked()
        data = current['data']
        watchlist = _chat_watchlist(data.get('watchlist'))
        watch_fingerprint = _chat_watch_fingerprint(watchlist)
        service_scope = _service_plan_scope(data)
        service_fingerprint = _chat_hash(service_scope)
        routine_control_scope = _routine_control_scope(data)
        routine_control_fingerprint = _chat_hash(routine_control_scope)
        stored = list(data.get('chat_action_plans') or [])
        for raw_index, raw in enumerate(raw_actions[:8]):
            action_type = str(raw.get('type') or '').strip().lower() if isinstance(raw, dict) else ''
            if action_type in CHAT_ACTION_SAFE_TYPES:
                continue
            if action_type not in CHAT_ACTION_WRITE_TYPES:
                rejected.append({'type': action_type or 'unknown', 'reason': 'action_not_allowed'})
                continue

            security = None
            existing = None
            existing_index = -1
            if action_type in {'watch_add', 'watch_remove', 'price_alert_create'}:
                code = normalize_code(str(raw.get('code') or ''))
                if action_type in {'watch_add', 'watch_remove'}:
                    existing_index = next((index for index, item in enumerate(watchlist)
                                           if item.get('code') == code), -1)
                    existing = watchlist[existing_index] if existing_index >= 0 else None
                security = ({'code': code, 'name': str(existing.get('name') or code)[:40]}
                            if action_type == 'watch_remove' and existing
                            else resolved_securities.get(code))
                if not security:
                    rejected.append({'type': action_type, 'reason': 'security_not_resolved'})
                    continue
            elif action_type == 'price_alert_remove':
                alert_id = re.sub(r'[^a-zA-Z0-9:_-]', '', str(raw.get('alertId') or ''))[:120]
                if not alert_id:
                    rejected.append({'type': action_type, 'reason': '缺少要删除的提醒编号'})
                    continue
                alerts = _price_alerts(data.get('alerts'))
                existing_index = next((index for index, item in enumerate(alerts)
                                       if item.get('id') == alert_id), -1)
                existing = alerts[existing_index] if existing_index >= 0 else None

            created = now.isoformat(timespec='seconds')
            expires = (now + timedelta(seconds=CHAT_ACTION_PLAN_TTL_SECONDS)).isoformat(timespec='seconds')
            plan_id = 'cap_' + secrets.token_urlsafe(18)
            service_preview = None
            object_control = None
            requires_trial = False
            if action_type == 'service_object_control':
                try:
                    object_control = _resolve_research_watch_control(
                        data, raw.get('objectRef'), raw.get('operation'), now)
                except ValueError as exc:
                    rejected.append({'type': action_type, 'reason': str(exc)[:180]})
                    continue
                operation = object_control['operation']
                label = object_control['label']
                clean_action = {
                    'type': action_type,
                    'objectRef': object_control['objectRef'],
                    'operation': operation,
                    'workflowId': object_control['workflowId'],
                    'label': label,
                }
                no_change = False
                title = ('暂停研究值守：' if operation == 'pause' else '恢复研究值守：') + label
                detail = (
                    '确认后，这条流程将停止后台读取已授权来源；研究流程、历史结果和来源授权仍保留。'
                    '关联的 AI 研判值班将停止新调用。其他研究值守、价格提醒、事件雷达和主动日程不受影响。'
                    if operation == 'pause' else
                    '确认后，将从下一次既定检查开始，只读取原来已确认的来源；不会补跑暂停期间的检查，'
                    '也不会新增来源或 AI 授权。关联 AI 值班会按其独立授权和连接状态重新判断。其他服务不受影响。'
                )
                reversible = True
            elif action_type == 'service_configure':
                try:
                    service_preview = parse_service_intent(raw.get('text'), data)
                except ValueError as exc:
                    rejected.append({'type': action_type, 'reason': str(exc)[:120]})
                    continue
                clean_action = {
                    'type': action_type,
                    'text': service_preview.get('input'),
                    'understood': service_preview.get('understood') or [],
                    'unresolved': service_preview.get('unresolved') or [],
                    'changes': service_preview.get('changes') or [],
                }
                new_tasks = [row for row in clean_action['changes']
                             if str(row.get('field') or '').startswith('marketRoutine.tasks.')
                             and row.get('from') is False and row.get('to') is True]
                requires_trial = bool(new_tasks)
                if new_tasks:
                    clean_action['trialKind'] = str(new_tasks[0]['field']).split('.')[-1]
                no_change = not clean_action['changes']
                title = '主动服务调整'
                understood_text = '；'.join(clean_action['understood']) or '暂未识别出可应用设置'
                unresolved_text = (' 未处理：' + '；'.join(clean_action['unresolved'])
                                   if clean_action['unresolved'] else '')
                detail = (('首次开启持续服务前，必须先查看一次真实试运行样例并单独授权；旧行动单不会直接开启。'
                           + unresolved_text) if requires_trial else
                          ((understood_text + '。' + unresolved_text).strip()
                          if no_change else
                          ('确认后将应用 %d 项变化：%s。%s不会修改自选、扩大数据来源、调用 AI 或执行交易。'
                           % (len(clean_action['changes']), understood_text, unresolved_text))))
                reversible = not no_change
            elif action_type == 'routine_control':
                prepared = routine_previews.get(raw_index) or {}
                if prepared.get('error'):
                    rejected.append({'type': action_type, 'reason': prepared['error']})
                    continue
                if prepared.get('scopeFingerprint') != routine_control_fingerprint:
                    rejected.append({'type': action_type,
                                     'reason': '主动日程状态刚刚发生变化，请重新生成行动单'})
                    continue
                control_preview = prepared.get('preview') or {}
                clean_action = {
                    'type': action_type,
                    'text': control_preview.get('input'),
                    'operation': control_preview.get('operation'),
                }
                if control_preview.get('pausedUntil'):
                    clean_action['pausedUntil'] = control_preview['pausedUntil']
                if control_preview.get('target'):
                    clean_action['target'] = control_preview['target']
                no_change = control_preview.get('noChange') is True
                title = control_preview.get('title') or '临时日程控制'
                detail = control_preview.get('detail') or '不会修改任何设置。'
                reversible = not no_change
            elif action_type == 'watch_add':
                clean_action = {'type': action_type, **security}
                no_change = existing is not None
                title = ('无需重复加入自选' if no_change else '加入自选') + '：' + security['name']
                detail = (f"{security['name']}（{security['code']}）已在自选中，不会重复写入。"
                          if no_change else
                          f"确认后将 {security['name']}（{security['code']}）加入默认自选分组；不会创建交易或提醒。")
                reversible = not no_change
            elif action_type == 'watch_remove':
                clean_action = {'type': action_type, **security}
                no_change = existing is None
                title = ('无需移除' if no_change else '移出自选') + '：' + security['name']
                detail = (f"{security['name']}（{security['code']}）当前不在自选中。"
                          if no_change else
                          f"确认后只移出 {security['name']}（{security['code']}）；不会删除提醒、研究流程或历史记录。")
                reversible = not no_change
            elif action_type == 'price_alert_create':
                direction = str(raw.get('dir') or '').strip().lower()
                try:
                    price = round(float(raw.get('price')), 3)
                except (TypeError, ValueError):
                    price = 0
                if direction not in {'up', 'down'}:
                    rejected.append({'type': action_type, 'reason': '请明确说上破还是下破'})
                    continue
                if not math.isfinite(price) or price <= 0 or price > 1_000_000_000:
                    rejected.append({'type': action_type, 'reason': '目标价必须是大于 0 的数字'})
                    continue
                alerts = _price_alerts(data.get('alerts'))
                existing = next((row for row in alerts
                                 if _same_price_alert(row, security['code'], direction, price)), None)
                if not existing and len(alerts) >= PROFILE_LIST_LIMITS['alerts']:
                    rejected.append({'type': action_type, 'reason': '价格提醒已达到 500 条上限，请先清理旧提醒'})
                    continue
                alert_id = (str(existing.get('id')) if existing else
                            'alert_' + secrets.token_urlsafe(14))
                clean_action = {
                    'type': action_type, **security, 'dir': direction, 'price': price,
                    'alertId': alert_id, 'triggerOnce': True,
                }
                no_change = existing is not None
                direction_label = '上破 ≥' if direction == 'up' else '下破 ≤'
                title = ('提醒已存在' if no_change else '创建价格提醒') + '：' + security['name']
                monitor_enabled = normalize_monitor_config(data.get('background_monitor')).get('enabled') is True
                detail = (f"{security['name']}（{security['code']}）已有相同的“{direction_label} {price:g}”条件，不会重复创建。"
                          if no_change else
                          f"确认后保存一次性条件：{security['name']}（{security['code']}）{direction_label} {price:g}。"
                          + ('后台监控正在运行；到价后进入提醒中心。'
                             if monitor_enabled else
                             '当前后台监控未开启；本次只保存条件，不会自动开启监控。'))
                reversible = not no_change
            elif action_type == 'price_alert_remove':
                alert_id = re.sub(r'[^a-zA-Z0-9:_-]', '', str(raw.get('alertId') or ''))[:120]
                no_change = existing is None
                label = str((existing or {}).get('name') or (existing or {}).get('code') or '这条提醒')
                clean_action = {'type': action_type, 'alertId': alert_id}
                title = ('提醒已不存在' if no_change else '删除价格提醒') + '：' + label
                detail = ('这条提醒已经不存在，不会写入任何变化。' if no_change else
                          '确认后只删除这一条价格条件；不会关闭后台监控或影响其他提醒。')
                reversible = not no_change
            else:
                clean_action = {'type': 'record'}
                no_change = False
                title = '记录当前情绪快照'
                detail = '确认后将重新核对当前数据日并写入情绪历史；同一数据日不会重复记录。该操作不可撤销。'
                reversible = False

            status = 'no_change' if no_change else 'trial_required' if requires_trial else 'pending'
            plan = {
                'id': plan_id, 'schema': 1, 'modelVersion': 'chat-action-plan-v1',
                'status': status, 'source': source,
                'createdAt': created, 'expiresAt': expires,
                'profileRevision': int(current.get('revision') or 0),
                'scopeFingerprint': (watch_fingerprint if action_type.startswith('watch_') else
                                     _price_alert_effect_fingerprint(data, clean_action.get('alertId'))
                                     if action_type.startswith('price_alert_') else
                                     _research_watch_control_fingerprint(object_control['workflow'])
                                     if action_type == 'service_object_control' else
                                     service_fingerprint if action_type == 'service_configure' else
                                     routine_control_fingerprint if action_type == 'routine_control' else None),
                'fingerprint': _chat_hash({'action': clean_action,
                                           'scope': (_research_watch_control_fingerprint(object_control['workflow'])
                                                     if action_type == 'service_object_control'
                                                     else service_fingerprint if action_type == 'service_configure'
                                                     else routine_control_fingerprint
                                                     if action_type == 'routine_control'
                                                     else _price_alert_effect_fingerprint(
                                                         data, clean_action.get('alertId'))
                                                     if action_type.startswith('price_alert_')
                                                     else watch_fingerprint),
                                           'revision': int(current.get('revision') or 0)}),
                'title': title, 'detail': detail,
                'scope': ('watchlist' if action_type.startswith('watch_') else
                          'price_alert' if action_type.startswith('price_alert_') else
                          'research_watch' if action_type == 'service_object_control' else
                          'proactive_service' if action_type in {'service_configure', 'routine_control'}
                          else 'emotion_history'),
                'reversible': reversible and not requires_trial, 'undoUntil': None,
                'requiresConfirmation': status == 'pending', 'action': clean_action,
                'existingItem': existing, 'existingIndex': existing_index,
                'servicePatch': (service_preview.get('patch') if service_preview else None),
                'beforeState': (service_scope if action_type == 'service_configure' else
                                routine_control_scope if action_type == 'routine_control' else
                                _research_watch_control_scope(object_control['workflow'])
                                if action_type == 'service_object_control' else None),
                'contract': {
                    'requiresExplicitConfirmation': status == 'pending',
                    'automaticExecution': False,
                    'tradingAllowed': False,
                    'serverRevalidation': True,
                    'trialRequired': requires_trial,
                },
            }
            stored.append(plan)
            plans.append(_chat_plan_public(plan))
        if plans:
            data['chat_action_plans'] = stored[-PROFILE_LIST_LIMITS['chat_action_plans']:]
            _write_profile_unlocked(current)
    return {'safeActions': safe_actions, 'actionPlans': plans, 'rejectedActions': rejected}


def _chat_receipt_public(receipt):
    return json.loads(json.dumps(receipt, ensure_ascii=False)) if isinstance(receipt, dict) else None


def chat_action_status(plan_ids, current_time=None):
    """Project authoritative action state without replaying or mutating an action."""
    if not isinstance(plan_ids, list):
        raise ValueError('planIds must be an array')
    ids = []
    for value in plan_ids[:50]:
        plan_id = str(value or '').strip()[:120]
        if plan_id and plan_id not in ids:
            ids.append(plan_id)
    if not ids:
        return {'plans': [], 'unavailableIds': []}

    now = _chat_now(current_time)
    profile = load_profile()
    data = profile.get('data') or {}
    stored = {str(row.get('id')): row for row in (data.get('chat_action_plans') or [])
              if isinstance(row, dict) and row.get('id') in ids}
    receipts = list(data.get('chat_action_receipts') or [])
    result, unavailable = [], []
    for plan_id in ids:
        plan = stored.get(plan_id)
        if not plan:
            unavailable.append(plan_id)
            continue
        public = _chat_plan_public(plan)
        # Expiry is a time projection. Status lookup itself stays read-only.
        expires = _chat_iso(plan.get('expiresAt'))
        if plan.get('status') in {'pending', 'trial_required'} and expires and now > expires:
            public['status'] = 'expired'
            public['requiresConfirmation'] = False
            public['failure'] = '行动单已过期，请重新提出需求。'
        if (public.get('status') in {'pending', 'trial_required'}
                and (plan.get('action') or {}).get('type') == 'service_configure'
                and _service_plan_scope_fingerprint(data) != plan.get('scopeFingerprint')):
            public['status'] = 'stale'
            public['requiresConfirmation'] = False
            public['failure'] = '主动服务设置已变化；请按原话重新生成行动单。'
        if (public.get('status') == 'pending'
                and (plan.get('action') or {}).get('type') == 'routine_control'
                and _routine_control_scope_fingerprint(data) != plan.get('scopeFingerprint')):
            public['status'] = 'stale'
            public['requiresConfirmation'] = False
            public['failure'] = '下一次日程或暂停状态已经变化；请按原话重新生成行动单。'
        if (public.get('status') == 'pending'
                and (plan.get('action') or {}).get('type') == 'service_object_control'):
            try:
                control = _resolve_research_watch_control(
                    data, (plan.get('action') or {}).get('objectRef'),
                    (plan.get('action') or {}).get('operation'), now)
                current_fingerprint = _research_watch_control_fingerprint(control['workflow'])
            except ValueError:
                current_fingerprint = None
            if current_fingerprint != plan.get('scopeFingerprint'):
                public['status'] = 'stale'
                public['requiresConfirmation'] = False
                public['failure'] = '这条研究值守的状态刚刚发生变化，没有执行旧操作。请重新核对。'
        if (public.get('status') == 'pending'
                and (plan.get('action') or {}).get('type') in {'price_alert_create', 'price_alert_remove'}
                and _price_alert_effect_fingerprint(
                    data, (plan.get('action') or {}).get('alertId')) != plan.get('scopeFingerprint')):
            public['status'] = 'stale'
            public['requiresConfirmation'] = False
            public['failure'] = '这条价格提醒的位置已经变化；请刷新后重新操作。'
        if (public.get('status') == 'executed' and public.get('reversible')
                and str((plan.get('action') or {}).get('type') or '').startswith('price_alert_')
                and _price_alert_effect_fingerprint(
                    data, (plan.get('action') or {}).get('alertId')) != plan.get('afterEffectFingerprint')):
            public['reversible'] = False
            public['failure'] = '这条价格提醒后来已经变化，为避免覆盖现状，不再提供撤销。'
        if (public.get('status') == 'executed' and public.get('reversible')
                and (plan.get('action') or {}).get('type') == 'service_object_control'):
            workflow_id = str((plan.get('action') or {}).get('workflowId') or '')
            workflow = next((row for row in data.get('research_workflows') or []
                             if isinstance(row, dict) and str(row.get('id') or '') == workflow_id), None)
            if (_research_watch_control_fingerprint(workflow)
                    if workflow else None) != plan.get('afterEffectFingerprint'):
                public['reversible'] = False
                public['failure'] = '这条研究值守后来已经变化，为避免覆盖现状，不再提供撤销。'
        # A process may stop after claiming a slow action. Never replay it from a
        # status check or pretend it succeeded when no durable receipt exists.
        executed_at = _chat_iso(plan.get('executedAt'))
        if (plan.get('status') == 'executing' and executed_at
                and now > executed_at + timedelta(minutes=2)):
            public['status'] = 'unknown'
            public['requiresConfirmation'] = False
            public['failure'] = '上次执行结果未能确认；系统没有自动重试，请重新核对后再操作。'
        receipt = next((row for row in reversed(receipts)
                        if isinstance(row, dict) and row.get('planId') == plan_id), None)
        public['receipt'] = _chat_receipt_public(receipt)
        result.append(public)
    return {'plans': result, 'unavailableIds': unavailable}


def mutate_chat_action_plan(action, plan_id, current_time=None):
    """Confirm, dismiss or undo a server-owned plan. Client-supplied action details are ignored."""
    action = str(action or '').strip().lower()
    plan_id = str(plan_id or '').strip()[:120]
    if action not in {'confirm', 'dismiss', 'undo'} or not plan_id:
        raise ValueError('invalid chat action mutation')
    now = _chat_now(current_time)
    routine_trade_dates = None
    if action == 'confirm':
        # Inspect only enough state to decide whether calendar I/O is needed,
        # then release the lock before resolving it. The authoritative plan is
        # read and revalidated again below.
        with _profile_lock:
            preliminary = _read_profile_unlocked()
            preliminary_plan = next((item for item in preliminary['data'].get('chat_action_plans') or []
                                     if isinstance(item, dict) and item.get('id') == plan_id), None)
        preliminary_action = (preliminary_plan or {}).get('action') or {}
        if (preliminary_action.get('type') == 'routine_control'
                and preliminary_action.get('operation') in {'skip_next', 'resume'}):
            routine_trade_dates = _routine_trade_dates(now)

    with _profile_lock:
        current = _read_profile_unlocked()
        data = current['data']
        plans = list(data.get('chat_action_plans') or [])
        index = next((i for i, item in enumerate(plans)
                      if isinstance(item, dict) and item.get('id') == plan_id), -1)
        if index < 0:
            raise ValueError('action plan not found')
        plan = plans[index]
        receipts = list(data.get('chat_action_receipts') or [])
        latest_receipt = next((row for row in reversed(receipts)
                               if row.get('planId') == plan_id), None)

        if action == 'dismiss':
            if plan.get('status') in {'pending', 'trial_required'}:
                action_type = (plan.get('action') or {}).get('type')
                if action_type == 'service_configure' and plan.get('authorizedKinds'):
                    if _service_plan_scope_fingerprint(data) != plan.get('scopeFingerprint'):
                        plan['status'] = 'stale'
                        plan['failure'] = '主动服务设置已发生新变化，为避免覆盖现状，请重新核对。'
                        plans[index] = plan
                        data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                        _write_profile_unlocked(current)
                        raise ValueError(plan['failure'])
                    before = plan.get('beforeState') if isinstance(plan.get('beforeState'), dict) else {}
                    _apply_service_plan_patch_unlocked(data, {
                        'routineTasks': before.get('tasks') or {},
                        'routineDelivery': before.get('routineDelivery'),
                        'attentionPreferences': before.get('attention') or {},
                    }, now)
                    _append_service_authorization_revocation_unlocked(data, plan, now)
                plan['status'] = 'dismissed'
                plan['requiresConfirmation'] = False
                plan['dismissedAt'] = now.isoformat(timespec='seconds')
                plans[index] = plan
                data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                _write_profile_unlocked(current)
                if action_type == 'service_configure':
                    _routine_wake.set()
            return {'plan': _chat_plan_public(plan), 'receipt': _chat_receipt_public(latest_receipt),
                    'watchlist': _chat_watchlist(data.get('watchlist'))}

        if action == 'undo':
            if plan.get('status') == 'undone' and latest_receipt:
                return {'plan': _chat_plan_public(plan), 'receipt': _chat_receipt_public(latest_receipt),
                        'watchlist': _chat_watchlist(data.get('watchlist')),
                        'alerts': _price_alerts(data.get('alerts'))}
            if plan.get('status') != 'executed' or not plan.get('reversible'):
                raise ValueError('action is not reversible')
            undo_until = _chat_iso(plan.get('undoUntil'))
            if not undo_until or now > undo_until:
                raise ValueError('undo window expired')
            action_type = (plan.get('action') or {}).get('type')
            if action_type == 'service_configure':
                if _service_plan_scope_fingerprint(data) != plan.get('afterFingerprint'):
                    plan['status'] = 'stale'
                    plan['failure'] = '主动服务设置已发生新变化，为避免覆盖现状，请重新核对。'
                    plans[index] = plan
                    data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                    _write_profile_unlocked(current)
                    raise ValueError(plan['failure'])
                before = plan.get('beforeState') if isinstance(plan.get('beforeState'), dict) else {}
                restore_patch = {
                    'routineTasks': before.get('tasks') or {},
                    'routineDelivery': before.get('routineDelivery'),
                    'attentionPreferences': before.get('attention') or {},
                }
                _apply_service_plan_patch_unlocked(data, restore_patch, now)
                _append_service_authorization_revocation_unlocked(data, plan, now)
                watchlist = _chat_watchlist(data.get('watchlist'))
            elif action_type == 'routine_control':
                if _routine_control_effect_fingerprint(data, plan.get('action') or {}) != plan.get('afterEffectFingerprint'):
                    plan['status'] = 'stale'
                    plan['failure'] = '之后已有新的日程调整，为避免覆盖现状，本次没有撤销。'
                    plans[index] = plan
                    data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                    _write_profile_unlocked(current)
                    raise ValueError(plan['failure'])
                before = plan.get('beforeState') if isinstance(plan.get('beforeState'), dict) else {}
                _restore_routine_control_unlocked(data, before, plan.get('action') or {})
                watchlist = _chat_watchlist(data.get('watchlist'))
            elif action_type == 'service_object_control':
                workflow_id = str((plan.get('action') or {}).get('workflowId') or '')
                rows = [dict(row) for row in data.get('research_workflows') or []
                        if isinstance(row, dict) and row.get('id')]
                workflow_index = next((i for i, row in enumerate(rows)
                                       if str(row.get('id') or '') == workflow_id), -1)
                if workflow_index < 0:
                    raise ValueError('没有找到这条研究值守，未修改任何内容。')
                if (_research_watch_control_fingerprint(rows[workflow_index])
                        != plan.get('afterEffectFingerprint')):
                    plan['status'] = 'stale'
                    plan['failure'] = '这条研究值守后来已经变化，为避免覆盖现状，本次没有撤销。'
                    plans[index] = plan
                    data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                    _write_profile_unlocked(current)
                    raise ValueError(plan['failure'])
                before = plan.get('beforeState') if isinstance(plan.get('beforeState'), dict) else {}
                before_watch = before.get('watch')
                if not isinstance(before_watch, dict):
                    raise ValueError('撤销所需的研究值守快照不存在')
                rows[workflow_index]['watch'] = json.loads(json.dumps(before_watch, ensure_ascii=False))
                rows[workflow_index]['updatedAt'] = now.isoformat(timespec='seconds')
                data['research_workflows'] = rows[-PROFILE_LIST_LIMITS['research_workflows']:]
                watchlist = _chat_watchlist(data.get('watchlist'))
            elif action_type in {'price_alert_create', 'price_alert_remove'}:
                alert_id = str((plan.get('action') or {}).get('alertId') or '')
                if _price_alert_effect_fingerprint(data, alert_id) != plan.get('afterEffectFingerprint'):
                    plan['status'] = 'stale'
                    plan['failure'] = '这条价格提醒后来已经变化，为避免覆盖现状，本次没有撤销。'
                    plans[index] = plan
                    data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                    _write_profile_unlocked(current)
                    raise ValueError(plan['failure'])
                alerts = _price_alerts(data.get('alerts'))
                if action_type == 'price_alert_create':
                    target = next((row for row in alerts if row.get('id') == alert_id), None)
                    if not target or target.get('triggered') is True:
                        raise ValueError('提醒已触发或不存在，不能撤销创建')
                    alerts = [row for row in alerts if row.get('id') != alert_id]
                else:
                    target = plan.get('existingItem')
                    if not isinstance(target, dict):
                        raise ValueError('撤销所需的提醒快照不存在')
                    if any(_same_price_alert(row, target.get('code'), target.get('dir'), target.get('price'))
                           for row in alerts):
                        plan['status'] = 'stale'
                        plan['failure'] = '已有相同价格条件，为避免重复，本次没有恢复。'
                        plans[index] = plan
                        data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                        _write_profile_unlocked(current)
                        raise ValueError(plan['failure'])
                    insert_at = max(0, min(int(plan.get('existingIndex') or 0), len(alerts)))
                    alerts.insert(insert_at, target)
                data['alerts'] = alerts
                watchlist = _chat_watchlist(data.get('watchlist'))
            else:
                watchlist = _chat_watchlist(data.get('watchlist'))
                if _chat_watch_fingerprint(watchlist) != plan.get('afterFingerprint'):
                    plan['status'] = 'stale'
                    plan['failure'] = '自选已发生新变化，为避免覆盖现状，请手动处理。'
                    plans[index] = plan
                    data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                    _write_profile_unlocked(current)
                    raise ValueError(plan['failure'])
                target = plan.get('existingItem')
                code = (plan.get('action') or {}).get('code')
                if action_type == 'watch_add':
                    watchlist = [item for item in watchlist if item.get('code') != code]
                elif action_type == 'watch_remove' and isinstance(target, dict):
                    insert_at = max(0, min(int(plan.get('existingIndex') or 0), len(watchlist)))
                    watchlist.insert(insert_at, target)
                else:
                    raise ValueError('undo contract unavailable')
            plan['status'] = 'undone'
            plan['requiresConfirmation'] = False
            plan['undoneAt'] = now.isoformat(timespec='seconds')
            receipt = {
                'id': 'car_' + secrets.token_urlsafe(14), 'planId': plan_id,
                'kind': 'undo', 'status': 'undone', 'at': now.isoformat(timespec='seconds'),
                'summary': '已撤销：' + plan.get('title', '工作台动作'),
                'reversible': False,
            }
            if action_type in {'price_alert_create', 'price_alert_remove'}:
                alert_id = str((plan.get('action') or {}).get('alertId') or '')
                receipt.update({
                    'objectRef': 'price_alert:' + alert_id,
                    'beforeFingerprint': plan.get('afterEffectFingerprint'),
                    'afterFingerprint': _price_alert_effect_fingerprint(data, alert_id),
                    'boundary': '只撤销本行动单对应的价格条件，不影响其他提醒或任何交易能力。',
                })
            if action_type == 'service_object_control':
                receipt.update({
                    'objectRef': (plan.get('action') or {}).get('objectRef'),
                    'beforeFingerprint': plan.get('afterEffectFingerprint'),
                    'afterFingerprint': _research_watch_control_fingerprint(rows[workflow_index]),
                    'boundary': '只撤销这一条研究值守的暂停或恢复；不影响其他服务、历史研究或任何交易能力。',
                })
            plans[index] = plan
            receipts.append(receipt)
            if action_type not in {'service_configure', 'routine_control', 'service_object_control',
                                   'price_alert_create', 'price_alert_remove'}:
                data['watchlist'] = watchlist
            data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
            data['chat_action_receipts'] = receipts[-PROFILE_LIST_LIMITS['chat_action_receipts']:]
            saved = _write_profile_unlocked(current)
            if action_type in {'service_configure', 'routine_control'}:
                _routine_wake.set()
            if action_type in {'price_alert_create', 'price_alert_remove'}:
                _monitor_wake.set()
            if action_type == 'service_object_control':
                _event_service_wake.set()
            return {'plan': _chat_plan_public(plan), 'receipt': receipt, 'watchlist': watchlist,
                    'alerts': _price_alerts(data.get('alerts')),
                    'profile': saved if action_type in {'service_configure', 'routine_control'} else None}

        # confirm
        if plan.get('status') == 'executed' and latest_receipt:
            return {'plan': _chat_plan_public(plan), 'receipt': _chat_receipt_public(latest_receipt),
                    'watchlist': _chat_watchlist(data.get('watchlist')),
                    'alerts': _price_alerts(data.get('alerts'))}
        if plan.get('status') != 'pending':
            raise ValueError('action plan is not pending')
        expires = _chat_iso(plan.get('expiresAt'))
        if not expires or now > expires:
            plan['status'] = 'expired'
            plan['requiresConfirmation'] = False
            plans[index] = plan
            data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
            _write_profile_unlocked(current)
            raise ValueError('action plan expired')

        action_type = (plan.get('action') or {}).get('type')
        if action_type == 'service_configure':
            if _service_plan_scope_fingerprint(data) != plan.get('scopeFingerprint'):
                plan['status'] = 'stale'
                plan['requiresConfirmation'] = False
                plan['failure'] = '主动服务设置已变化，请重新生成行动单。'
                plans[index] = plan
                data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                _write_profile_unlocked(current)
                raise ValueError(plan['failure'])
            _apply_service_plan_patch_unlocked(data, plan.get('servicePatch') or {}, now)
            plan['status'] = 'executed'
            plan['requiresConfirmation'] = False
            plan['executedAt'] = now.isoformat(timespec='seconds')
            plan['undoUntil'] = (now + timedelta(seconds=CHAT_ACTION_UNDO_TTL_SECONDS)).isoformat(timespec='seconds')
            plan['afterFingerprint'] = _service_plan_scope_fingerprint(data)
            preference_mode = _service_plan_scope(data)['attention']['mode']
            summary = ('主动服务安排已生效' +
                       ('；只进入提醒中心' if preference_mode == 'center_only' else
                        '；仅重要变化主动提醒' if preference_mode == 'high_only' else '；平衡提醒'))
            receipt = {
                'id': 'car_' + secrets.token_urlsafe(14), 'planId': plan_id,
                'kind': 'execute', 'status': 'executed', 'at': plan['executedAt'],
                'summary': summary, 'reversible': True,
                'undoUntil': plan['undoUntil'], 'scope': _service_plan_scope(data),
            }
            plan['receiptId'] = receipt['id']
            plans[index] = plan
            receipts.append(receipt)
            data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
            data['chat_action_receipts'] = receipts[-PROFILE_LIST_LIMITS['chat_action_receipts']:]
            saved = _write_profile_unlocked(current)
            _routine_wake.set()
            return {'plan': _chat_plan_public(plan), 'receipt': receipt,
                    'watchlist': _chat_watchlist(data.get('watchlist')), 'profile': saved}
        if action_type == 'routine_control':
            if _routine_control_scope_fingerprint(data) != plan.get('scopeFingerprint'):
                plan['status'] = 'stale'
                plan['requiresConfirmation'] = False
                plan['failure'] = '下一次日程或暂停状态已经变化，没有执行旧安排，请重新确认。'
                plans[index] = plan
                data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                _write_profile_unlocked(current)
                raise ValueError(plan['failure'])
            summary = _apply_routine_control_unlocked(
                data, plan.get('action') or {}, now, trade_dates=routine_trade_dates)
            plan['status'] = 'executed'
            plan['requiresConfirmation'] = False
            plan['executedAt'] = now.isoformat(timespec='seconds')
            plan['undoUntil'] = (now + timedelta(seconds=CHAT_ACTION_UNDO_TTL_SECONDS)).isoformat(timespec='seconds')
            plan['afterFingerprint'] = _routine_control_scope_fingerprint(data)
            plan['afterEffectFingerprint'] = _routine_control_effect_fingerprint(
                data, plan.get('action') or {})
            receipt = {
                'id': 'car_' + secrets.token_urlsafe(14), 'planId': plan_id,
                'kind': 'execute', 'status': 'executed', 'at': plan['executedAt'],
                'summary': summary, 'reversible': True, 'undoUntil': plan['undoUntil'],
                'scope': _routine_control_scope(data),
                'boundary': '只控制盘前、盘中与收盘主动日程；不影响价格条件、研究值守、事件雷达、AI 授权或交易。',
            }
            plan['receiptId'] = receipt['id']
            plans[index] = plan
            receipts.append(receipt)
            data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
            data['chat_action_receipts'] = receipts[-PROFILE_LIST_LIMITS['chat_action_receipts']:]
            saved = _write_profile_unlocked(current)
            _routine_wake.set()
            return {'plan': _chat_plan_public(plan), 'receipt': receipt,
                    'watchlist': _chat_watchlist(data.get('watchlist')), 'profile': saved}
        if action_type == 'service_object_control':
            try:
                control = _resolve_research_watch_control(
                    data, (plan.get('action') or {}).get('objectRef'),
                    (plan.get('action') or {}).get('operation'), now)
            except ValueError as exc:
                plan['status'] = 'stale'
                plan['requiresConfirmation'] = False
                plan['failure'] = str(exc)[:180]
                plans[index] = plan
                data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                _write_profile_unlocked(current)
                raise ValueError(plan['failure'])
            if _research_watch_control_fingerprint(control['workflow']) != plan.get('scopeFingerprint'):
                plan['status'] = 'stale'
                plan['requiresConfirmation'] = False
                plan['failure'] = '这条研究值守的状态刚刚发生变化，没有执行旧操作。请重新核对。'
                plans[index] = plan
                data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                _write_profile_unlocked(current)
                raise ValueError(plan['failure'])
            rows = control['rows']
            workflow_index = control['index']
            watch = dict(rows[workflow_index]['watch'])
            if control['operation'] == 'pause':
                watch.update(enabled=False, status='paused', nextCheckAt=None)
                summary = '已暂停研究值守：' + control['label']
            else:
                watch.update(enabled=True, status='active',
                             nextCheckAt=research_watch_next_check(
                                 now, watch.get('frequency') or 'close'))
                summary = '已恢复研究值守：' + control['label']
            rows[workflow_index]['watch'] = watch
            rows[workflow_index]['updatedAt'] = now.isoformat(timespec='seconds')
            data['research_workflows'] = rows[-PROFILE_LIST_LIMITS['research_workflows']:]
            plan['status'] = 'executed'
            plan['requiresConfirmation'] = False
            plan['executedAt'] = now.isoformat(timespec='seconds')
            plan['undoUntil'] = (now + timedelta(seconds=CHAT_ACTION_UNDO_TTL_SECONDS)).isoformat(timespec='seconds')
            plan['afterEffectFingerprint'] = _research_watch_control_fingerprint(rows[workflow_index])
            receipt = {
                'id': 'car_' + secrets.token_urlsafe(14), 'planId': plan_id,
                'kind': 'execute', 'status': 'executed', 'at': plan['executedAt'],
                'summary': summary, 'reversible': True, 'undoUntil': plan['undoUntil'],
                'objectRef': control['objectRef'],
                'beforeFingerprint': plan.get('scopeFingerprint'),
                'afterFingerprint': plan['afterEffectFingerprint'],
                'nextCheckAt': watch.get('nextCheckAt'),
                'boundary': ('只暂停这一条研究值守；保留研究、历史结果和来源授权，其他服务不受影响。'
                             if control['operation'] == 'pause' else
                             '只恢复这一条研究值守；不补跑暂停期间的检查，不新增来源或 AI 授权。'),
            }
            plan['receiptId'] = receipt['id']
            plans[index] = plan
            receipts.append(receipt)
            data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
            data['chat_action_receipts'] = receipts[-PROFILE_LIST_LIMITS['chat_action_receipts']:]
            saved = _write_profile_unlocked(current)
            _event_service_wake.set()
            return {'plan': _chat_plan_public(plan), 'receipt': receipt,
                    'watchlist': _chat_watchlist(data.get('watchlist')), 'profile': saved}
        if action_type in {'price_alert_create', 'price_alert_remove'}:
            alert_id = str((plan.get('action') or {}).get('alertId') or '')
            alerts = _price_alerts(data.get('alerts'))
            if _price_alert_effect_fingerprint(data, alert_id) != plan.get('scopeFingerprint'):
                plan['status'] = 'stale'
                plan['requiresConfirmation'] = False
                plan['failure'] = '这条价格提醒的位置已经变化，请刷新后重新操作。'
                plans[index] = plan
                data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                _write_profile_unlocked(current)
                raise ValueError(plan['failure'])
            if action_type == 'price_alert_remove':
                alerts = [row for row in alerts if row.get('id') != alert_id]
                summary = '已删除价格提醒：' + str((plan.get('existingItem') or {}).get('name') or alert_id)
                changed = True
            else:
                action_data = plan.get('action') or {}
                duplicate = next((row for row in alerts if _same_price_alert(
                    row, action_data.get('code'), action_data.get('dir'), action_data.get('price'))), None)
                changed = duplicate is None
                if changed:
                    if len(alerts) >= PROFILE_LIST_LIMITS['alerts']:
                        plan['status'] = 'stale'
                        plan['requiresConfirmation'] = False
                        plan['failure'] = '价格提醒已达到上限，请删除不需要的条件后重新创建。'
                        plans[index] = plan
                        data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                        _write_profile_unlocked(current)
                        raise ValueError(plan['failure'])
                    alerts.append({
                        'id': alert_id,
                        'code': action_data['code'],
                        'name': action_data['name'],
                        'dir': action_data['dir'],
                        'price': action_data['price'],
                        'triggered': False,
                        'ts': int(now.timestamp() * 1000),
                        'createdBy': 'whale_action_plan',
                    })
                else:
                    alert_id = str(duplicate.get('id') or '')
                    plan['action']['alertId'] = alert_id
                direction_label = '上破' if action_data.get('dir') == 'up' else '下破'
                monitor_enabled = normalize_monitor_config(data.get('background_monitor')).get('enabled') is True
                summary = ('已保存价格提醒：%s %s %s' % (
                    action_data.get('name'), direction_label, ('%g' % action_data.get('price')))
                           if changed else '相同价格提醒已存在，未重复创建')
                if not monitor_enabled:
                    summary += '；后台监控尚未开启'
            data['alerts'] = alerts
            plan['status'] = 'executed'
            plan['requiresConfirmation'] = False
            plan['executedAt'] = now.isoformat(timespec='seconds')
            plan['reversible'] = changed
            plan['undoUntil'] = ((now + timedelta(seconds=CHAT_ACTION_UNDO_TTL_SECONDS)).isoformat(timespec='seconds')
                                 if changed else None)
            plan['afterEffectFingerprint'] = _price_alert_effect_fingerprint(data, alert_id)
            receipt = {
                'id': 'car_' + secrets.token_urlsafe(14), 'planId': plan_id,
                'kind': 'execute', 'status': 'executed', 'at': plan['executedAt'],
                'summary': summary, 'reversible': changed, 'undoUntil': plan['undoUntil'],
                'alertId': alert_id, 'noChange': not changed,
                'objectRef': 'price_alert:' + alert_id,
                'beforeFingerprint': plan.get('scopeFingerprint'),
                'afterFingerprint': plan['afterEffectFingerprint'],
                'boundary': '只保存或删除价格观察条件；不连接账户、不读取持仓、不提交委托或交易。',
            }
            plan['receiptId'] = receipt['id']
            plans[index] = plan
            receipts.append(receipt)
            data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
            data['chat_action_receipts'] = receipts[-PROFILE_LIST_LIMITS['chat_action_receipts']:]
            saved = _write_profile_unlocked(current)
            _monitor_wake.set()
            return {'plan': _chat_plan_public(plan), 'receipt': receipt,
                    'watchlist': _chat_watchlist(data.get('watchlist')),
                    'alerts': _price_alerts(data.get('alerts')), 'profile': saved}
        if action_type in {'watch_add', 'watch_remove'}:
            watchlist = _chat_watchlist(data.get('watchlist'))
            if _chat_watch_fingerprint(watchlist) != plan.get('scopeFingerprint'):
                plan['status'] = 'stale'
                plan['requiresConfirmation'] = False
                plan['failure'] = '自选状态已变化，请重新生成行动单。'
                plans[index] = plan
                data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                _write_profile_unlocked(current)
                raise ValueError(plan['failure'])
            code = plan['action']['code']
            if action_type == 'watch_add':
                if not any(item.get('code') == code for item in watchlist):
                    watchlist.append({'code': code, 'name': plan['action']['name'],
                                      'note': '', 'group': '默认',
                                      'added': int(time.time() * 1000)})
                summary = f"已加入自选：{plan['action']['name']}（{code}）"
            else:
                watchlist = [item for item in watchlist if item.get('code') != code]
                summary = f"已移出自选：{plan['action']['name']}（{code}）"
            plan['status'] = 'executed'
            plan['requiresConfirmation'] = False
            plan['executedAt'] = now.isoformat(timespec='seconds')
            plan['undoUntil'] = (now + timedelta(seconds=CHAT_ACTION_UNDO_TTL_SECONDS)).isoformat(timespec='seconds')
            plan['afterFingerprint'] = _chat_watch_fingerprint(watchlist)
            receipt = {
                'id': 'car_' + secrets.token_urlsafe(14), 'planId': plan_id,
                'kind': 'execute', 'status': 'executed', 'at': plan['executedAt'],
                'summary': summary, 'reversible': True, 'undoUntil': plan['undoUntil'],
            }
            plan['receiptId'] = receipt['id']
            plans[index] = plan
            receipts.append(receipt)
            data['watchlist'] = watchlist
            data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
            data['chat_action_receipts'] = receipts[-PROFILE_LIST_LIMITS['chat_action_receipts']:]
            _write_profile_unlocked(current)
            return {'plan': _chat_plan_public(plan), 'receipt': receipt, 'watchlist': watchlist}

        if action_type != 'record':
            raise ValueError('action type not allowed')
        # Claim the idempotency key before the slow market read so a second confirm cannot race it.
        plan['status'] = 'executing'
        plan['requiresConfirmation'] = False
        plan['executedAt'] = now.isoformat(timespec='seconds')
        plans[index] = plan
        data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
        _write_profile_unlocked(current)

    try:
        before_dates = {str(row.get('date')) for row in load_history() if isinstance(row, dict)}
        emotion = assemble_emotion(True)
        data_date = str(emotion.get('date') or '')
        after_dates = {str(row.get('date')) for row in load_history() if isinstance(row, dict)}
        recorded = bool(data_date and data_date in after_dates)
        created = bool(recorded and data_date not in before_dates)
        status = 'executed' if recorded else 'failed'
        summary = (f"已记录 {data_date} 情绪快照" if created else
                   f"{data_date} 情绪快照已存在，未重复写入" if recorded else
                   '当前数据不足，未写入情绪快照')
    except Exception as exc:
        status, summary, data_date, created = 'failed', '记录失败：' + str(exc)[:160], '', False

    with _profile_lock:
        current = _read_profile_unlocked()
        data = current['data']
        plans = list(data.get('chat_action_plans') or [])
        index = next((i for i, item in enumerate(plans) if item.get('id') == plan_id), -1)
        if index < 0:
            raise ValueError('action plan disappeared')
        plan = plans[index]
        plan['status'] = status
        if status == 'failed':
            plan['failure'] = summary
        receipt = {
            'id': 'car_' + secrets.token_urlsafe(14), 'planId': plan_id,
            'kind': 'execute', 'status': status, 'at': now_bj().isoformat(timespec='seconds'),
            'summary': summary, 'reversible': False, 'dataDate': data_date or None,
            'created': created,
        }
        plan['receiptId'] = receipt['id']
        plans[index] = plan
        receipts = list(data.get('chat_action_receipts') or [])
        receipts.append(receipt)
        data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
        data['chat_action_receipts'] = receipts[-PROFILE_LIST_LIMITS['chat_action_receipts']:]
        _write_profile_unlocked(current)
        return {'plan': _chat_plan_public(plan), 'receipt': receipt,
                'watchlist': _chat_watchlist(data.get('watchlist'))}


def update_brief_receipt(receipt, read=True):
    """按单条 ID 原子合并阅读回执，避免多个运行端整表覆盖。"""
    if not isinstance(receipt, dict):
        raise ValueError('brief receipt must be an object')
    brief_id = str(receipt.get('id') or '').strip()[:160]
    if not brief_id:
        raise ValueError('brief receipt id is required')
    clean = {
        'id': brief_id,
        'contentHash': str(receipt.get('contentHash') or '').strip()[:80] or None,
        'dataDate': str(receipt.get('dataDate') or '').strip()[:30] or None,
        'readAt': int(receipt.get('readAt') or int(time.time() * 1000)),
        'surface': str(receipt.get('surface') or 'web').strip()[:40],
    }
    with _profile_lock:
        try:
            with open(PROFILE_FILE, 'r', encoding='utf-8') as f:
                current = json.load(f)
            if not isinstance(current, dict) or not isinstance(current.get('data'), dict):
                current = {'schema': 1, 'revision': 0, 'updated_at': None, 'data': {}}
        except Exception:
            current = {'schema': 1, 'revision': 0, 'updated_at': None, 'data': {}}
        receipts = [item for item in (current['data'].get('brief_receipts') or [])
                    if isinstance(item, dict) and item.get('id') != brief_id]
        if read:
            receipts.append(clean)
        current['data']['brief_receipts'] = receipts[-PROFILE_LIST_LIMITS['brief_receipts']:]
        current['schema'] = 1
        current['revision'] = int(current.get('revision') or 0) + 1
        current['updated_at'] = now_bj().isoformat(timespec='seconds')
        temp_file = PROFILE_FILE + '.tmp'
        with open(temp_file, 'w', encoding='utf-8') as f:
            json.dump(current, f, ensure_ascii=False, indent=1)
        os.replace(temp_file, PROFILE_FILE)
        return current


def update_attention_item(item, remove=False):
    """Atomically merge one reminder so multiple surfaces cannot overwrite each other."""
    if not isinstance(item, dict):
        raise ValueError('attention item must be an object')
    item_id = str(item.get('id') or '').strip()[:160]
    if not item_id:
        raise ValueError('attention item id is required')
    clean = json.loads(json.dumps(item, ensure_ascii=False))
    clean['id'] = item_id
    if len(json.dumps(clean, ensure_ascii=False).encode('utf-8')) > 32 * 1024:
        raise ValueError('attention item is too large')
    with _profile_lock:
        try:
            with open(PROFILE_FILE, 'r', encoding='utf-8') as f:
                current = json.load(f)
            if not isinstance(current, dict) or not isinstance(current.get('data'), dict):
                current = {'schema': 1, 'revision': 0, 'updated_at': None, 'data': {}}
        except Exception:
            current = {'schema': 1, 'revision': 0, 'updated_at': None, 'data': {}}
        items = [row for row in (current['data'].get('attention_inbox') or [])
                 if isinstance(row, dict) and row.get('id') != item_id]
        if not remove:
            items.append(clean)
        current['data']['attention_inbox'] = items[-PROFILE_LIST_LIMITS['attention_inbox']:]
        current['schema'] = 1
        current['revision'] = int(current.get('revision') or 0) + 1
        current['updated_at'] = now_bj().isoformat(timespec='seconds')
        temp_file = PROFILE_FILE + '.tmp'
        with open(temp_file, 'w', encoding='utf-8') as f:
            json.dump(current, f, ensure_ascii=False, indent=1)
        os.replace(temp_file, PROFILE_FILE)
        return current


ATTENTION_FEEDBACK_SIGNALS = {'helpful', 'done', 'too_frequent', 'irrelevant'}
EVENT_RELEVANCE_SIGNALS = {'too_frequent', 'irrelevant'}
EVENT_RELEVANCE_MODES = {'center_only', 'mute_indirect'}
_event_relevance_preview_lock = threading.Lock()
_event_relevance_previews = {}


def _event_relevance_controls(data, include_inactive=False, now_ms=None):
    now_ms = int(now_ms or time.time() * 1000)
    preferences = data.get('attention_preferences') or {}
    rows = preferences.get('relevanceControls') or []
    result = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict) or row.get('mode') not in EVENT_RELEVANCE_MODES:
            continue
        item = dict(row)
        if item.get('status') == 'active' and int(item.get('expiresAt') or 0) <= now_ms:
            item['effectiveStatus'] = 'expired'
        elif item.get('taxonomyFingerprint') != TOPIC_TAXONOMY_FINGERPRINT:
            item['effectiveStatus'] = 'paused_taxonomy_changed'
        else:
            item['effectiveStatus'] = item.get('status') or 'active'
        if include_inactive or item['effectiveStatus'] == 'active':
            result.append(item)
    return result


def _attention_learning_status_from_data(data):
    """Build a small, explainable summary from explicit user feedback only."""
    feedback = [row for row in (data.get('attention_feedback') or [])
                if isinstance(row, dict) and row.get('signal') in ATTENTION_FEEDBACK_SIGNALS]
    preferences = data.get('attention_preferences') or {}
    controls = preferences.get('kindControls') or {}
    kinds = {}
    for row in feedback:
        kind = str(row.get('kind') or 'system')[:32]
        bucket = kinds.setdefault(kind, {
            'kind': kind, 'helpful': 0, 'done': 0, 'too_frequent': 0, 'irrelevant': 0,
        })
        bucket[row['signal']] += 1
    for kind, control in controls.items():
        if not isinstance(control, dict):
            continue
        bucket = kinds.setdefault(str(kind)[:32], {
            'kind': str(kind)[:32], 'helpful': 0, 'done': 0, 'too_frequent': 0, 'irrelevant': 0,
        })
        bucket['control'] = {
            'delivery': control.get('delivery'),
            'reason': control.get('reason'),
            'updatedAt': control.get('updatedAt'),
        }
    counts = {signal: sum(1 for row in feedback if row.get('signal') == signal)
              for signal in ATTENTION_FEEDBACK_SIGNALS}
    relevance_controls = _event_relevance_controls(data, include_inactive=True)
    active_relevance = [row for row in relevance_controls if row.get('effectiveStatus') == 'active']
    return {
        'feedbackCount': len(feedback),
        'counts': counts,
        'kinds': sorted(kinds.values(), key=lambda row: row['kind']),
        'activeControls': sum(1 for row in kinds.values() if row.get('control')),
        'activeRelevanceControls': len(active_relevance),
        'relevanceControls': relevance_controls,
        'basis': 'explicit-user-feedback-only',
        'automaticTradingActions': False,
    }


def attention_learning_status():
    return _attention_learning_status_from_data(load_profile().get('data') or {})


def preview_event_relevance(group_id, signal, target_fingerprint=''):
    """Create a zero-write proposal for one exact security and stable event topic."""
    clean_id = str(group_id or '').strip()[:160]
    clean_signal = str(signal or '').strip()
    if not clean_id or clean_signal not in EVENT_RELEVANCE_SIGNALS:
        raise ValueError('需要选择可降噪的事件提醒')
    profile = load_profile()
    snapshot = build_attention_triage((profile.get('data') or {}).get('attention_inbox') or [])
    group = next((row for row in snapshot.get('groups') or []
                  if str(row.get('id') or '') == clean_id), None)
    if not group or group.get('kind') != 'event':
        raise ValueError('事件提醒已变化，请重新打开')
    server_fingerprint = str((group.get('target') or {}).get('fingerprint') or '')
    if target_fingerprint and not hmac.compare_digest(str(target_fingerprint), server_fingerprint):
        raise ValueError('事件提醒已变化，请重新预览')
    scope = group.get('relevanceScope') or {}
    if not scope.get('eligible'):
        raise ValueError(scope.get('reason') or '当前事件无法建立精确降噪规则，只能记录本次反馈')
    now_ms = int(time.time() * 1000)
    days = 7 if clean_signal == 'too_frequent' else 30
    mode = 'center_only' if clean_signal == 'too_frequent' else 'mute_indirect'
    existing = next((row for row in _event_relevance_controls(profile.get('data') or {})
                     if row.get('targetCode') == scope.get('targetCode')
                     and row.get('topicId') == scope.get('topicId')), None)
    preview_id = 'event-relevance-preview:' + secrets.token_urlsafe(18)
    proposal = {
        'previewId': preview_id,
        'profileRevision': int(profile.get('revision') or 0),
        'groupId': clean_id,
        'targetFingerprint': server_fingerprint,
        'signal': clean_signal,
        'mode': mode,
        'scope': scope,
        'createdAt': now_ms,
        'expiresAt': now_ms + days * 24 * 60 * 60 * 1000,
        'previewExpiresAt': now_ms + 10 * 60 * 1000,
        'durationDays': days,
        'existingControl': existing,
        'requiresConfirmation': True,
        'effect': ('以后这只股票与该主题的间接事件只留在提醒中心，直接提及公司或代码的事件不受影响。'
                   if mode == 'center_only' else
                   '以后不再把这只股票与该主题的间接关联放入提醒中心；原始事件仍保留在事件雷达。'),
        'boundary': '只影响未来提醒；不影响其他股票、其他主题、价格提醒、原始事件或研究证据。',
    }
    with _event_relevance_preview_lock:
        cutoff = now_ms - 10 * 60 * 1000
        for key in [key for key, row in _event_relevance_previews.items()
                    if int(row.get('createdAt') or 0) < cutoff]:
            _event_relevance_previews.pop(key, None)
        if len(_event_relevance_previews) >= 100:
            _event_relevance_previews.clear()
        _event_relevance_previews[preview_id] = proposal
    return proposal


def confirm_event_relevance(preview_id, expected_revision=None, confirmed=False, surface='web'):
    if confirmed is not True:
        raise ValueError('必须由用户明确确认后才能改变未来提醒')
    with _event_relevance_preview_lock:
        preview = _event_relevance_previews.pop(str(preview_id or ''), None)
    now_ms = int(time.time() * 1000)
    if not preview or now_ms >= int(preview.get('previewExpiresAt') or 0):
        raise ValueError('降噪预览已过期，请重新预览')
    with _profile_lock:
        current = _read_profile_unlocked()
        expected = preview.get('profileRevision') if expected_revision is None else int(expected_revision)
        if int(current.get('revision') or 0) != int(expected):
            raise ValueError('用户档案已变化，请重新预览后确认')
        snapshot = build_attention_triage(current['data'].get('attention_inbox') or [], now_ms)
        group = next((row for row in snapshot.get('groups') or []
                      if str(row.get('id') or '') == preview.get('groupId')), None)
        fingerprint = str(((group or {}).get('target') or {}).get('fingerprint') or '')
        if not group or not hmac.compare_digest(fingerprint, str(preview.get('targetFingerprint') or '')):
            raise ValueError('事件提醒已变化，请重新预览')
        scope = group.get('relevanceScope') or {}
        expected_scope = preview.get('scope') or {}
        if (not scope.get('eligible') or scope.get('targetCode') != expected_scope.get('targetCode')
                or scope.get('topicId') != expected_scope.get('topicId')
                or scope.get('taxonomyFingerprint') != TOPIC_TAXONOMY_FINGERPRINT):
            raise ValueError('事件关联范围已变化，请重新预览')
        preferences = json.loads(json.dumps(current['data'].get('attention_preferences') or {}, ensure_ascii=False))
        rows = [row for row in (preferences.get('relevanceControls') or []) if isinstance(row, dict)]
        for row in rows:
            if (row.get('status') == 'active' and row.get('targetCode') == scope.get('targetCode')
                    and row.get('topicId') == scope.get('topicId')):
                row['status'] = 'superseded'
                row['updatedAt'] = now_ms
        control_id = 'event-relevance:' + secrets.token_hex(10)
        control = {
            'id': control_id, 'targetCode': scope.get('targetCode'),
            'targetLabel': scope.get('targetLabel'), 'topicId': scope.get('topicId'),
            'topicLabel': scope.get('topicLabel'), 'mode': preview.get('mode'),
            'signal': preview.get('signal'), 'status': 'active',
            'createdAt': now_ms, 'updatedAt': now_ms, 'expiresAt': int(preview.get('expiresAt') or 0),
            'sourceGroupId': preview.get('groupId'), 'taxonomyFingerprint': TOPIC_TAXONOMY_FINGERPRINT,
            'basis': 'explicit_user_feedback', 'surface': str(surface or 'web')[:40],
        }
        rows.append(control)
        preferences['relevanceControls'] = rows[-40:]
        current['data']['attention_preferences'] = preferences
        member_ids = {str(value or '') for value in (group.get('memberIds') or [])}
        for item in current['data'].get('attention_inbox') or []:
            if isinstance(item, dict) and str(item.get('id') or '') in member_ids:
                item['feedback'] = preview.get('signal')
                item['feedbackAt'] = now_ms
        feedback_id = str(preview.get('groupId') or '')
        feedback = [row for row in (current['data'].get('attention_feedback') or [])
                    if isinstance(row, dict) and str(row.get('itemId') or '') != feedback_id]
        feedback.append({
            'itemId': feedback_id, 'kind': 'event', 'signal': preview.get('signal'),
            'at': now_ms, 'surface': str(surface or 'web')[:40],
            'memberCount': len(member_ids), 'triageGroup': group.get('type') == 'cluster',
            'relevanceControlId': control_id,
            'scope': {'targetCode': scope.get('targetCode'), 'topicId': scope.get('topicId')},
        })
        current['data']['attention_feedback'] = feedback[-PROFILE_LIST_LIMITS['attention_feedback']:]
        saved = _write_profile_unlocked(current)
    return {
        'profile': saved,
        'control': control,
        'triage': build_attention_triage(saved['data'].get('attention_inbox') or [], now_ms),
        'learning': _attention_learning_status_from_data(saved['data']),
        'receipt': {'status': 'applied', 'controlId': control_id, 'at': now_ms,
                    'onlyFutureAttention': True, 'originalEvidencePreserved': True},
    }


def mutate_event_relevance_control(control_id, action, expected_revision=None):
    clean_id = str(control_id or '').strip()[:160]
    clean_action = str(action or '').strip()
    if not clean_id or clean_action not in {'pause', 'resume', 'restore'}:
        raise ValueError('不支持的相关性设置操作')
    with _profile_lock:
        current = _read_profile_unlocked()
        if expected_revision is not None and int(current.get('revision') or 0) != int(expected_revision):
            raise ValueError('设置已变化，请刷新后重试')
        preferences = json.loads(json.dumps(current['data'].get('attention_preferences') or {}, ensure_ascii=False))
        rows = [row for row in (preferences.get('relevanceControls') or []) if isinstance(row, dict)]
        target = next((row for row in rows if str(row.get('id') or '') == clean_id), None)
        if not target:
            raise ValueError('相关性设置不存在')
        now_ms = int(time.time() * 1000)
        if clean_action == 'resume':
            if int(target.get('expiresAt') or 0) <= now_ms:
                raise ValueError('设置已到期，请从新的事件反馈重新建立')
            if target.get('taxonomyFingerprint') != TOPIC_TAXONOMY_FINGERPRINT:
                raise ValueError('主题分类已变化，请从新的事件反馈重新确认')
            target['status'] = 'active'
        else:
            target['status'] = 'paused' if clean_action == 'pause' else 'undone'
        target['updatedAt'] = now_ms
        preferences['relevanceControls'] = rows[-40:]
        current['data']['attention_preferences'] = preferences
        saved = _write_profile_unlocked(current)
    return {'profile': saved, 'control': target,
            'learning': _attention_learning_status_from_data(saved['data'])}


def attention_triage_status():
    """Group noisy event rows for review while retaining every raw item."""
    data = load_profile().get('data') or {}
    if build_attention_triage is None:
        return {
            'modelVersion': ATTENTION_TRIAGE_MODEL_VERSION, 'generatedAt': int(time.time() * 1000),
            'rawCount': len(data.get('attention_inbox') or []), 'groupCount': 0,
            'unreadRawCount': 0, 'unreadGroupCount': 0, 'groups': [],
            'policy': {'groupingOnly': True, 'rawEvidencePreserved': True,
                       'statement': '注意力分诊模块暂不可用；原始提醒未受影响。'},
        }
    return build_attention_triage(data.get('attention_inbox') or [])


def update_attention_triage(group_id, action, signal=None, surface='web', target_fingerprint=''):
    """Apply one explicit action to the server-resolved members of a triage group."""
    clean_id = str(group_id or '').strip()[:160]
    clean_action = str(action or '').strip()
    clean_signal = str(signal or '').strip()
    disposition_actions = {'open', 'start', 'resolve', 'reopen'}
    if clean_action not in {'mark_read', 'mark_all_read', 'feedback', *disposition_actions}:
        raise ValueError('unsupported attention triage action')
    if clean_action != 'mark_all_read' and not clean_id:
        raise ValueError('attention triage group is required')
    if clean_action == 'feedback' and clean_signal not in ATTENTION_FEEDBACK_SIGNALS:
        raise ValueError('unsupported attention feedback signal')
    clean_fingerprint = str(target_fingerprint or '').strip()[:80]
    timestamp = int(time.time() * 1000)
    with _profile_lock:
        current = _read_profile_unlocked()
        data = current['data']
        snapshot = build_attention_triage(data.get('attention_inbox') or [], timestamp)
        group = ({'id': 'all', 'kind': 'system', 'type': 'all',
                  'memberIds': [row.get('id') for row in (data.get('attention_inbox') or [])]}
                 if clean_action == 'mark_all_read' else next(
                     (row for row in snapshot.get('groups') or []
                      if str(row.get('id') or '') == clean_id), None))
        if not group:
            raise ValueError('attention triage group was not found')
        server_target = group.get('target') if isinstance(group.get('target'), dict) else {}
        server_fingerprint = str(server_target.get('fingerprint') or '')
        if clean_action in disposition_actions:
            if not clean_fingerprint or not hmac.compare_digest(clean_fingerprint, server_fingerprint):
                raise ValueError('attention target changed; reopen the item before updating its status')
        member_ids = {str(value or '') for value in (group.get('memberIds') or [])}
        items = [row for row in (data.get('attention_inbox') or []) if isinstance(row, dict)]
        transition = {
            'open': 'opened', 'start': 'in_progress', 'resolve': 'resolved', 'reopen': 'in_progress',
        }.get(clean_action)
        previous_states = []
        changed_disposition = False
        for item in items:
            if str(item.get('id') or '') not in member_ids:
                continue
            current_disposition = item.get('disposition') if isinstance(item.get('disposition'), dict) else {}
            previous = str(current_disposition.get('status') or (
                'resolved' if item.get('doneAt') else 'pending'))
            previous_states.append(previous)
            if clean_action in {'mark_read', 'mark_all_read'}:
                item['readAt'] = item.get('readAt') or timestamp
            elif clean_action in disposition_actions:
                if clean_action == 'start' and previous == 'resolved':
                    raise ValueError('resolved attention item must be reopened before starting again')
                next_status = previous if clean_action == 'open' and previous in {'in_progress', 'resolved'} else transition
                disposition = dict(current_disposition)
                disposition['status'] = next_status
                disposition['updatedAt'] = timestamp
                disposition['surface'] = str(surface or 'web').strip()[:40]
                disposition['targetFingerprint'] = server_fingerprint
                if clean_action in {'open', 'start', 'resolve'}:
                    disposition['openedAt'] = disposition.get('openedAt') or timestamp
                    item['readAt'] = item.get('readAt') or timestamp
                if clean_action in {'start', 'reopen'}:
                    disposition['startedAt'] = disposition.get('startedAt') or timestamp
                if clean_action == 'resolve':
                    disposition['resolvedAt'] = disposition.get('resolvedAt') or timestamp
                    item['doneAt'] = item.get('doneAt') or timestamp
                elif clean_action == 'reopen':
                    disposition['resolvedAt'] = None
                    item.pop('doneAt', None)
                item['disposition'] = disposition
                changed_disposition = changed_disposition or previous != next_status
            else:
                item['feedback'] = clean_signal
                item['feedbackAt'] = timestamp
                if clean_signal == 'done':
                    item['doneAt'] = timestamp
                    item['readAt'] = item.get('readAt') or timestamp
                    disposition = dict(current_disposition)
                    disposition.update({
                        'status': 'resolved', 'openedAt': disposition.get('openedAt') or timestamp,
                        'resolvedAt': disposition.get('resolvedAt') or timestamp,
                        'updatedAt': timestamp, 'surface': str(surface or 'web').strip()[:40],
                        'targetFingerprint': server_fingerprint,
                    })
                    item['disposition'] = disposition
        if clean_action == 'feedback':
            feedback_id = clean_id if group.get('type') == 'cluster' else next(iter(member_ids))
            feedback = [row for row in (data.get('attention_feedback') or [])
                        if isinstance(row, dict) and str(row.get('itemId') or '') != feedback_id]
            feedback.append({
                'itemId': feedback_id, 'kind': str(group.get('kind') or 'system')[:32],
                'signal': clean_signal, 'at': timestamp,
                'surface': str(surface or 'web').strip()[:40],
                'memberCount': len(member_ids), 'triageGroup': group.get('type') == 'cluster',
            })
            data['attention_feedback'] = feedback[-PROFILE_LIST_LIMITS['attention_feedback']:]
            kind = str(group.get('kind') or 'system')[:32]
            preferences = json.loads(json.dumps(data.get('attention_preferences') or {}, ensure_ascii=False))
            controls = preferences.get('kindControls') or {}
            controls = controls if isinstance(controls, dict) else {}
            # Event noise learning must go through the scoped preview/confirm flow.
            # A one-off event feedback must never downgrade every event reminder.
            if kind not in {'price', 'event'} and clean_signal in {'too_frequent', 'irrelevant'}:
                controls[kind] = {
                    'delivery': 'digest' if clean_signal == 'too_frequent' else 'center_only',
                    'reason': clean_signal, 'updatedAt': timestamp,
                }
            preferences['kindControls'] = controls
            data['attention_preferences'] = preferences
        if clean_action in disposition_actions and changed_disposition:
            receipts = [row for row in (data.get('attention_disposition_receipts') or [])
                        if isinstance(row, dict)]
            receipts.append({
                'id': 'attention-disposition:%s:%s:%d' % (clean_id, transition, timestamp),
                'groupId': clean_id, 'memberIds': sorted(member_ids)[:50],
                'fromStates': sorted(set(previous_states)), 'status': transition,
                'at': timestamp, 'surface': str(surface or 'web').strip()[:40],
                'target': server_target, 'targetFingerprint': server_fingerprint,
                'resolverType': 'explicit_user', 'automatic': False,
            })
            data['attention_disposition_receipts'] = receipts[-PROFILE_LIST_LIMITS['attention_disposition_receipts']:]
        data['attention_inbox'] = items[-PROFILE_LIST_LIMITS['attention_inbox']:]
        saved = _write_profile_unlocked(current)
        return {
            'profile': saved,
            'triage': build_attention_triage(saved['data'].get('attention_inbox') or [], timestamp),
            'learning': _attention_learning_status_from_data(saved['data']),
        }


def update_attention_feedback(item_id, signal, surface='web'):
    """Persist one explicit outcome and apply only the matching reversible noise control."""
    clean_id = str(item_id or '').strip()[:160]
    clean_signal = str(signal or '').strip()
    if not clean_id:
        raise ValueError('attention item id is required')
    if clean_signal not in ATTENTION_FEEDBACK_SIGNALS:
        raise ValueError('unsupported attention feedback signal')
    timestamp = int(time.time() * 1000)
    with _profile_lock:
        current = _read_profile_unlocked()
        items = [row for row in (current['data'].get('attention_inbox') or [])
                 if isinstance(row, dict)]
        target = next((row for row in items if str(row.get('id') or '') == clean_id), None)
        if not target:
            raise ValueError('attention item was not found')
        kind = str(target.get('kind') or 'system').strip()[:32] or 'system'
        target['feedback'] = clean_signal
        target['feedbackAt'] = timestamp
        if clean_signal == 'done':
            target['doneAt'] = timestamp
            target['readAt'] = target.get('readAt') or timestamp
        feedback = [row for row in (current['data'].get('attention_feedback') or [])
                    if isinstance(row, dict) and str(row.get('itemId') or '') != clean_id]
        feedback.append({
            'itemId': clean_id,
            'kind': kind,
            'routineKind': str(target.get('routineKind') or '')[:32] or None,
            'signal': clean_signal,
            'at': timestamp,
            'surface': str(surface or 'web').strip()[:40],
        })
        current['data']['attention_feedback'] = feedback[-PROFILE_LIST_LIMITS['attention_feedback']:]
        preferences = current['data'].get('attention_preferences') or {}
        preferences = json.loads(json.dumps(preferences, ensure_ascii=False))
        controls = preferences.get('kindControls') or {}
        controls = controls if isinstance(controls, dict) else {}
        # A user-created price condition stays high priority. Global pause/mode still remains available.
        if kind not in {'price', 'event'} and clean_signal in {'too_frequent', 'irrelevant'}:
            controls[kind] = {
                'delivery': 'digest' if clean_signal == 'too_frequent' else 'center_only',
                'reason': clean_signal,
                'updatedAt': timestamp,
            }
        preferences['kindControls'] = controls
        current['data']['attention_preferences'] = preferences
        saved = _write_profile_unlocked(current)
        return saved, _attention_learning_status_from_data(saved['data'])


def reset_attention_learning(kind=None, clear_history=False):
    """Restore learned delivery controls, optionally deleting explicit feedback history."""
    clean_kind = str(kind or '').strip()[:32]
    with _profile_lock:
        current = _read_profile_unlocked()
        preferences = current['data'].get('attention_preferences') or {}
        preferences = json.loads(json.dumps(preferences, ensure_ascii=False))
        controls = preferences.get('kindControls') or {}
        controls = controls if isinstance(controls, dict) else {}
        if clean_kind:
            controls.pop(clean_kind, None)
        else:
            controls = {}
        preferences['kindControls'] = controls
        if not clean_kind or clean_kind == 'event':
            timestamp = int(time.time() * 1000)
            relevance_rows = [row for row in (preferences.get('relevanceControls') or [])
                              if isinstance(row, dict)]
            for row in relevance_rows:
                if row.get('status') == 'active':
                    row['status'] = 'undone'
                    row['updatedAt'] = timestamp
            preferences['relevanceControls'] = relevance_rows[-40:]
        current['data']['attention_preferences'] = preferences
        if clear_history:
            current['data']['attention_feedback'] = []
            for row in current['data'].get('attention_inbox') or []:
                if isinstance(row, dict):
                    row.pop('feedback', None)
                    row.pop('feedbackAt', None)
        saved = _write_profile_unlocked(current)
        return saved, _attention_learning_status_from_data(saved['data'])


# ---------------------------------------------------------------- 统一跨端提醒投递（显式授权、逐端一次、可追踪）

DELIVERY_CHANNELS = {'desktop', 'epaper'}
DELIVERY_STATUSES = {'delivered', 'failed', 'dismissed'}
DELIVERY_RECEIPT_SCHEMA = 2


def _delivery_preferences(data):
    source = data.get('attention_preferences') or {}
    return {
        'mode': source.get('mode') if source.get('mode') in {
            'balanced', 'high_only', 'center_only'} else 'balanced',
        'quietEnabled': source.get('quietEnabled') is not False,
        'quietStart': str(source.get('quietStart') or '22:30')[:5],
        'quietEnd': str(source.get('quietEnd') or '08:00')[:5],
        'pausedUntil': int(source.get('pausedUntil') or 0),
        'systemDigestMinutes': max(5, min(60, int(source.get('systemDigestMinutes') or 15))),
        'kindControls': source.get('kindControls') if isinstance(
            source.get('kindControls'), dict) else {},
        'desktop': source.get('desktopSystemEnabled') is True,
        'desktopEnabledAt': int(source.get('desktopSystemEnabledAt') or 0),
        'epaper': source.get('epaperDeliveryEnabled') is True,
        'epaperEnabledAt': int(source.get('epaperDeliveryEnabledAt') or 0),
    }


def _delivery_quiet(preferences, current=None):
    if not preferences.get('quietEnabled'):
        return False
    current = current or now_bj()
    try:
        start_h, start_m = map(int, preferences['quietStart'].split(':'))
        end_h, end_m = map(int, preferences['quietEnd'].split(':'))
    except Exception:
        start_h, start_m, end_h, end_m = 22, 30, 8, 0
    minute = current.hour * 60 + current.minute
    start, end = start_h * 60 + start_m, end_h * 60 + end_m
    if start == end:
        return True
    return start <= minute < end if start < end else minute >= start or minute < end


def _delivery_center_only_reason(item, preferences):
    """Return the explicit policy that keeps an item inside the inbox.

    Item-level ``center_only`` is a hard boundary, not a slow digest.  User-created
    high-priority price conditions still override learned category controls, but
    never override an explicit item or global center-only setting.
    """
    if preferences.get('mode') == 'center_only':
        return 'center_only'
    if item.get('delivery') == 'center_only':
        return 'item_center_only'
    is_user_price = item.get('kind') == 'price' and item.get('priority') == 'high'
    learned = preferences.get('kindControls', {}).get(str(item.get('kind') or 'system')) or {}
    if not is_user_price and learned.get('delivery') == 'center_only':
        return 'learned_center_only'
    return None


def _delivery_class(item, preferences):
    """Return the external interruption class without weakening hard boundaries."""
    if item.get('kind') == 'price' and item.get('priority') == 'high':
        return 'immediate'
    learned = preferences.get('kindControls', {}).get(str(item.get('kind') or 'system')) or {}
    if learned.get('delivery') == 'digest' or item.get('delivery') != 'immediate':
        return 'digest'
    return 'immediate'


def _delivery_material_fingerprint(item):
    """Identify the material state of an inbox item, not its read/done UI state."""
    material = {
        key: item.get(key) for key in (
            'id', 'kind', 'priority', 'title', 'detail', 'reason', 'page',
            'delivery', 'createdAt', 'expiresAt', 'sourceId', 'targetCode')
    }
    encoded = json.dumps(material, ensure_ascii=False, sort_keys=True,
                         separators=(',', ':')).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()[:24]


def _delivery_member_ref(item):
    return {
        'itemId': str(item.get('id') or '')[:160],
        'materialFingerprint': _delivery_material_fingerprint(item),
    }


def _delivery_receipt_refs(receipt):
    refs = receipt.get('memberRefs')
    if isinstance(refs, list):
        return [row for row in refs if isinstance(row, dict) and row.get('itemId')]
    item_id = str(receipt.get('itemId') or '')
    if item_id and not item_id.startswith('digest:'):
        return [{'itemId': item_id,
                 'materialFingerprint': str(receipt.get('materialFingerprint') or '')}]
    return []


def _delivery_receipt_covers(receipt, item):
    item_id = str(item.get('id') or '')
    fingerprint = _delivery_material_fingerprint(item)
    for ref in _delivery_receipt_refs(receipt):
        if str(ref.get('itemId') or '') != item_id:
            continue
        saved = str(ref.get('materialFingerprint') or '')
        # Schema-1 receipts had no material fingerprint and retain their old once-only meaning.
        return not saved or saved == fingerprint
    return False


def _delivery_receipt_blocks(receipt, item, now_ms):
    if not _delivery_receipt_covers(receipt, item):
        return False
    status = receipt.get('status')
    if status in {'delivered', 'dismissed', 'queued'}:
        return True
    if status == 'claimed' and now_ms < int(receipt.get('leaseUntil') or 0):
        return True
    if status == 'failed' and now_ms < int(receipt.get('retryAfter') or 0):
        return True
    return False


def _delivery_digest_envelope(items, priority, now_ms):
    ordered = sorted(items, key=lambda row: (-int(row.get('createdAt') or 0),
                                             str(row.get('id') or '')))
    refs = sorted((_delivery_member_ref(row) for row in ordered),
                  key=lambda row: (row['itemId'], row['materialFingerprint']))
    identity = json.dumps(refs, ensure_ascii=False, sort_keys=True,
                          separators=(',', ':')).encode('utf-8')
    digest_hash = hashlib.sha256(identity).hexdigest()[:24]
    digest_id = 'digest:' + str(priority or 'medium')[:8] + ':' + digest_hash
    counts = {}
    for row in ordered:
        kind = str(row.get('kind') or 'system')[:32]
        counts[kind] = counts.get(kind, 0) + 1
    labels = {
        'phase': '阶段变化', 'move': '盘中异动', 'event': '事件影响',
        'hypothesis_review': '假设复盘', 'research_watch': '研究值守',
        'research_workflow_review': '研究复盘', 'routine': '主动日程',
        'system': '系统更新',
    }
    parts = [f"{labels.get(kind, '其他事项')} {count}" for kind, count in sorted(counts.items())]
    title = ('深脉重要摘要' if priority == 'high' else '深脉市场摘要') + f' · {len(ordered)} 项'
    detail = ' · '.join(parts[:4]) or f'{len(ordered)} 项关注更新待核对'
    start = min(int(row.get('createdAt') or now_ms) for row in ordered)
    target_fingerprint = hashlib.sha256(('attention-digest\0' + digest_id).encode('utf-8')).hexdigest()[:24]
    return {
        'id': digest_id, 'kind': 'digest', 'priority': priority,
        'title': title, 'detail': detail,
        'reason': '多项非紧急关注更新已按你的摘要设置合并',
        'page': 'overview', 'delivery': 'digest',
        'createdAt': now_ms, 'windowStart': start, 'windowEnd': now_ms,
        'memberCount': len(ordered), 'memberIds': [ref['itemId'] for ref in refs],
        'memberRefs': refs, 'categoryCounts': counts,
        'digestMembers': [json.loads(json.dumps(row, ensure_ascii=False)) for row in ordered[:3]],
        'overflowCount': max(0, len(ordered) - 3),
        'target': {
            'page': 'overview', 'entityType': 'attention_digest',
            'entityId': digest_id, 'view': 'attention_center',
            'fingerprint': target_fingerprint,
        },
    }


def _delivery_receipt_for_item(item, channel, consumer, now_ms, previous=None):
    previous = previous or {}
    item_id = str(item.get('id') or '')[:160]
    is_digest = item.get('kind') == 'digest' and item_id.startswith('digest:')
    fingerprint = _delivery_material_fingerprint(item)
    refs = item.get('memberRefs') if is_digest else [_delivery_member_ref(item)]
    receipt = {
        'schema': DELIVERY_RECEIPT_SCHEMA,
        'id': hashlib.sha256((channel + '\0' + item_id).encode('utf-8')).hexdigest()[:24],
        'itemId': item_id, 'channel': channel, 'consumer': consumer,
        'status': 'claimed', 'claimedAt': now_ms,
        'leaseUntil': now_ms + 2 * 60 * 1000,
        'attempts': int(previous.get('attempts') or 0) + 1,
        'title': str(item.get('title') or '')[:80],
        'page': str(item.get('page') or 'overview')[:24],
        'kind': str(item.get('kind') or 'system')[:32],
        'materialFingerprint': fingerprint,
        'memberRefs': refs,
        'memberIds': [str(row.get('itemId') or '') for row in refs],
        'memberCount': len(refs),
        'contentHash': hashlib.sha256(json.dumps(item, ensure_ascii=False, sort_keys=True,
                                                separators=(',', ':')).encode('utf-8')).hexdigest(),
        'snapshot': json.loads(json.dumps(item, ensure_ascii=False)),
    }
    if is_digest:
        receipt.update({
            'batchId': item_id,
            'windowStart': int(item.get('windowStart') or now_ms),
            'windowEnd': int(item.get('windowEnd') or now_ms),
            'categoryCounts': dict(item.get('categoryCounts') or {}),
        })
    return receipt


def _delivery_eligible(item, preferences, channel, now_ms=None):
    now_ms = int(now_ms or time.time() * 1000)
    if attention_text_readable is not None and any(
            str(item.get(key) or '').strip() and not attention_text_readable(item.get(key))
            for key in ('title', 'detail', 'reason')):
        return False, 'legacy_unreadable'
    if channel not in DELIVERY_CHANNELS or not preferences.get(channel):
        return False, 'channel_disabled'
    if int(item.get('createdAt') or 0) < int(preferences.get(channel + 'EnabledAt') or 0):
        return False, 'before_authorization'
    if item.get('readAt') or item.get('doneAt'):
        return False, 'resolved'
    if int(item.get('expiresAt') or 0) and now_ms >= int(item.get('expiresAt') or 0):
        return False, 'expired'
    if preferences.get('pausedUntil') and now_ms < preferences['pausedUntil']:
        return False, 'paused'
    center_only_reason = _delivery_center_only_reason(item, preferences)
    if center_only_reason:
        return False, center_only_reason
    if preferences.get('mode') == 'high_only' and item.get('priority') != 'high':
        return False, 'priority'
    if item.get('kind') == 'price' and item.get('priority') == 'high':
        return True, 'user_price_alert'
    if _delivery_quiet(preferences, datetime.fromtimestamp(now_ms / 1000, BJC)):
        return False, 'quiet'
    if _delivery_class(item, preferences) == 'digest':
        due = int(item.get('createdAt') or 0) + preferences['systemDigestMinutes'] * 60 * 1000
        if now_ms < due:
            return False, 'digest_wait'
    return True, 'eligible'


def claim_attention_delivery(channel, consumer='local'):
    """Atomically lease an immediate item or one immutable digest envelope."""
    channel = str(channel or '').strip().lower()
    if channel not in DELIVERY_CHANNELS:
        raise ValueError('unsupported delivery channel')
    consumer = re.sub(r'[^A-Za-z0-9_.:-]', '-', str(consumer or 'local'))[:80]
    now_ms = int(time.time() * 1000)
    with _profile_lock:
        current = _read_profile_unlocked()
        data = current['data']
        preferences = _delivery_preferences(data)
        receipts = [row for row in (data.get('delivery_receipts') or [])
                    if isinstance(row, dict)]
        channel_receipts = [row for row in receipts if row.get('channel') == channel]
        inbox = [row for row in (data.get('attention_inbox') or [])
                 if isinstance(row, dict) and row.get('id')]
        inbox_by_id = {str(row.get('id')): row for row in inbox}

        # A retry always reuses the frozen snapshot; newly arrived items cannot join it.
        resumable = []
        receipts_changed = False
        for receipt in channel_receipts:
            status = receipt.get('status')
            due = (status == 'queued' or
                   (status == 'claimed' and now_ms >= int(receipt.get('leaseUntil') or 0)) or
                   (status == 'failed' and now_ms >= int(receipt.get('retryAfter') or 0)))
            if not due or not isinstance(receipt.get('snapshot'), dict):
                continue
            refs = _delivery_receipt_refs(receipt)
            valid = []
            for ref in refs:
                source = inbox_by_id.get(str(ref.get('itemId') or ''))
                if source and not source.get('readAt') and not source.get('doneAt') and not (
                        int(source.get('expiresAt') or 0) and now_ms >= int(source.get('expiresAt') or 0)):
                    valid.append(source)
            if refs and not valid:
                receipt['status'] = 'dismissed'
                receipt['acknowledgedAt'] = now_ms
                receipt['dismissReason'] = 'all_members_obsolete'
                receipt.pop('leaseUntil', None)
                receipts_changed = True
                continue
            resumable.append(receipt)
        if resumable:
            previous = sorted(resumable, key=lambda row: int(row.get('claimedAt') or 0))[0]
            item = json.loads(json.dumps(previous['snapshot'], ensure_ascii=False))
            receipt = _delivery_receipt_for_item(item, channel, consumer, now_ms, previous)
            receipts = [row for row in receipts if not (
                row.get('channel') == channel and str(row.get('itemId') or '') == receipt['itemId'])]
            receipts.append(receipt)
            data['delivery_receipts'] = receipts[-PROFILE_LIST_LIMITS['delivery_receipts']:]
            _write_profile_unlocked(current)
            return {'item': item, 'receipt': receipt, 'channel': channel, 'enabled': True}

        candidates = []
        reasons = {}
        for item in inbox:
            eligible, reason = _delivery_eligible(item, preferences, channel, now_ms)
            reasons[reason] = reasons.get(reason, 0) + 1
            if not eligible:
                continue
            if any(_delivery_receipt_blocks(receipt, item, now_ms)
                   for receipt in channel_receipts):
                continue
            candidates.append(item)
        candidates.sort(key=lambda row: (
            0 if row.get('priority') == 'high' else 1 if row.get('priority') == 'medium' else 2,
            -int(row.get('createdAt') or 0)))
        if not candidates:
            if receipts_changed:
                data['delivery_receipts'] = receipts[-PROFILE_LIST_LIMITS['delivery_receipts']:]
                _write_profile_unlocked(current)
            return {'item': None, 'channel': channel, 'reasons': reasons,
                    'enabled': preferences.get(channel) is True}
        if _delivery_class(candidates[0], preferences) == 'immediate':
            item = candidates[0]
        else:
            priority = str(candidates[0].get('priority') or 'medium')
            bucket = [row for row in candidates if str(row.get('priority') or 'medium') == priority]
            item = _delivery_digest_envelope(bucket, priority, now_ms)
        item_id = str(item['id'])[:160]
        previous = next((row for row in channel_receipts
                         if str(row.get('itemId') or '') == item_id), {})
        receipt = _delivery_receipt_for_item(item, channel, consumer, now_ms, previous)
        receipts = [row for row in receipts if not (
            row.get('channel') == channel and str(row.get('itemId') or '') == item_id)]
        receipts.append(receipt)
        data['delivery_receipts'] = receipts[-PROFILE_LIST_LIMITS['delivery_receipts']:]
        _write_profile_unlocked(current)
        delivered_item = json.loads(json.dumps(item, ensure_ascii=False))
        if item.get('kind') != 'digest' and build_attention_triage is not None:
            triage = build_attention_triage(data.get('attention_inbox') or [], now_ms)
            group = next((row for row in (triage.get('groups') or [])
                          if item_id in {str(value or '') for value in (row.get('memberIds') or [])}), None)
            if group and isinstance(group.get('target'), dict):
                delivered_item['target'] = group['target']
                delivered_item['attentionGroupId'] = group.get('id')
                delivered_item['disposition'] = group.get('disposition')
        return {'item': delivered_item, 'receipt': receipt, 'reasons': reasons,
                'channel': channel, 'enabled': True}


def acknowledge_attention_delivery(channel, item_id, status='delivered', consumer='local', error=''):
    channel = str(channel or '').strip().lower()
    status = str(status or '').strip().lower()
    item_id = str(item_id or '').strip()[:160]
    if channel not in DELIVERY_CHANNELS or status not in DELIVERY_STATUSES or not item_id:
        raise ValueError('invalid delivery acknowledgement')
    now_ms = int(time.time() * 1000)
    consumer = re.sub(r'[^A-Za-z0-9_.:-]', '-', str(consumer or 'local'))[:80]
    with _profile_lock:
        current = _read_profile_unlocked()
        receipts = [row for row in (current['data'].get('delivery_receipts') or [])
                    if isinstance(row, dict)]
        existing = next((row for row in receipts if row.get('channel') == channel
                         and str(row.get('itemId') or '') == item_id), {})
        receipt = dict(existing)
        receipt.update({
            'id': existing.get('id') or hashlib.sha256(
                (channel + '\0' + item_id).encode('utf-8')).hexdigest()[:24],
            'itemId': item_id, 'channel': channel, 'consumer': consumer,
            'status': status, 'acknowledgedAt': now_ms,
        })
        receipt.pop('leaseUntil', None)
        if status == 'delivered':
            receipt['deliveredAt'] = now_ms
            receipt.pop('error', None)
            receipt.pop('retryAfter', None)
        elif status == 'failed':
            receipt['error'] = str(error or 'delivery failed').strip()[:240]
            receipt['retryAfter'] = now_ms + 5 * 60 * 1000
        receipts = [row for row in receipts if not (
            row.get('channel') == channel and str(row.get('itemId') or '') == item_id)]
        receipts.append(receipt)
        current['data']['delivery_receipts'] = receipts[-PROFILE_LIST_LIMITS['delivery_receipts']:]
        _write_profile_unlocked(current)
        return receipt


def retry_attention_delivery(channel, item_id):
    """Clear one failed receipt so the normal delivery policy can claim it again."""
    channel = str(channel or '').strip().lower()
    item_id = str(item_id or '').strip()[:160]
    if channel not in DELIVERY_CHANNELS or not item_id:
        raise ValueError('invalid delivery retry')
    with _profile_lock:
        current = _read_profile_unlocked()
        receipts = [row for row in (current['data'].get('delivery_receipts') or [])
                    if isinstance(row, dict)]
        target = next((row for row in receipts if row.get('channel') == channel
                       and str(row.get('itemId') or '') == item_id), None)
        if not target:
            raise ValueError('delivery receipt was not found')
        if target.get('status') != 'failed':
            raise ValueError('only failed deliveries can be retried')
        target['status'] = 'queued'
        target['retryRequestedAt'] = int(time.time() * 1000)
        if target.get('error'):
            target['lastError'] = target.get('error')
        target.pop('error', None)
        target.pop('retryAfter', None)
        current['data']['delivery_receipts'] = receipts[-PROFILE_LIST_LIMITS['delivery_receipts']:]
        _write_profile_unlocked(current)
        return {'channel': channel, 'itemId': item_id, 'state': 'queued'}


def attention_delivery_status():
    data = load_profile().get('data') or {}
    prefs = _delivery_preferences(data)
    receipts = [row for row in (data.get('delivery_receipts') or []) if isinstance(row, dict)]
    active_items = [row for row in (data.get('attention_inbox') or [])
                    if isinstance(row, dict) and row.get('id') and not row.get('readAt')
                    and not row.get('doneAt') and not (
                        int(row.get('expiresAt') or 0) and
                        int(time.time() * 1000) >= int(row.get('expiresAt') or 0))]
    held_reasons = {}
    for item in active_items:
        reason = _delivery_center_only_reason(item, prefs)
        if reason:
            held_reasons[reason] = held_reasons.get(reason, 0) + 1
    summary = {}
    now_ms = int(time.time() * 1000)
    for channel in sorted(DELIVERY_CHANNELS):
        rows = [row for row in receipts if row.get('channel') == channel]
        pending = sum(1 for item in (data.get('attention_inbox') or [])
                      if isinstance(item, dict) and _delivery_eligible(item, prefs, channel)[0]
                      and not any(_delivery_receipt_blocks(row, item, now_ms) for row in rows))
        delivered_rows = [row for row in rows if row.get('status') == 'delivered']
        last = dict(rows[-1]) if rows else None
        if last:
            last.pop('snapshot', None)
        summary[channel] = {
            'enabled': prefs.get(channel) is True,
            'pending': pending,
            'delivered': len(delivered_rows),
            'deliveredMembers': sum(int(row.get('memberCount') or 1) for row in delivered_rows),
            'failed': sum(1 for row in rows if row.get('status') == 'failed'),
            'last': last,
        }
    items = {str(row.get('id') or ''): row for row in (data.get('attention_inbox') or [])
             if isinstance(row, dict) and row.get('id')}
    recent = []
    for receipt in receipts[-40:][::-1]:
        row = dict(receipt)
        row.pop('snapshot', None)
        item = items.get(str(row.get('itemId') or '')) or {}
        row['title'] = row.get('title') or str(item.get('title') or '')[:80]
        row['page'] = row.get('page') or str(item.get('page') or 'overview')[:24]
        row['kind'] = row.get('kind') or str(item.get('kind') or 'system')[:32]
        recent.append(row)
    return {
        'channels': summary, 'recent': recent,
        'heldInCenter': sum(held_reasons.values()), 'heldReasons': held_reasons,
        'policy': 'explicit-opt-in-immutable-digest-per-channel-center-only-never-leaves-inbox',
    }


# ---------------------------------------------------------------- 后台主动监控（显式授权、仅本机、仅交易时段）

_monitor_lock = threading.Lock()
_monitor_stop = threading.Event()
_monitor_wake = threading.Event()
_monitor_thread = None
_monitor_runtime = {
    'thread_running': False,
    'state': 'disabled',
    'last_check_at': None,
    'last_success_at': None,
    'next_check_at': None,
    'last_error': None,
    'checks': 0,
    'triggered_count': 0,
}


def normalize_monitor_config(value=None):
    source = value if isinstance(value, dict) else {}
    interval = source.get('interval_seconds', source.get('intervalSeconds', 15))
    try:
        interval = int(interval)
    except (TypeError, ValueError):
        interval = 15
    return {
        'enabled': source.get('enabled') is True,
        'interval_seconds': max(10, min(120, interval)),
        'market_hours_only': True,
        'enabled_at': str(source.get('enabled_at') or source.get('enabledAt') or '')[:40] or None,
    }


def load_monitor_config():
    profile = load_profile().get('data') or {}
    return normalize_monitor_config(profile.get('background_monitor'))


def save_monitor_config(value):
    cfg = normalize_monitor_config(value)
    previous = load_monitor_config()
    if cfg['enabled'] and not previous['enabled']:
        cfg['enabled_at'] = now_bj().isoformat(timespec='seconds')
    elif not cfg['enabled']:
        cfg['enabled_at'] = None
    saved = save_profile({'background_monitor': cfg})
    _monitor_wake.set()
    return saved


def _read_profile_unlocked():
    try:
        with open(PROFILE_FILE, 'r', encoding='utf-8') as f:
            current = json.load(f)
        if isinstance(current, dict) and isinstance(current.get('data'), dict):
            return current
    except Exception:
        pass
    return {'schema': 1, 'revision': 0, 'updated_at': None, 'data': {}}


def _write_profile_unlocked(current):
    current['schema'] = 1
    current['revision'] = int(current.get('revision') or 0) + 1
    current['updated_at'] = now_bj().isoformat(timespec='seconds')
    temp_file = PROFILE_FILE + '.tmp'
    with open(temp_file, 'w', encoding='utf-8') as f:
        json.dump(current, f, ensure_ascii=False, indent=1)
    os.replace(temp_file, PROFILE_FILE)
    return current


# ---------------------------------------------------------------- 可组合观察规则（草稿由 AI/白名单整理，运行时仅确定性判断）

_observation_preview_lock = threading.Lock()
_observation_previews = {}


def _active_observation_rules(data=None, current=None):
    source = data if isinstance(data, dict) else (load_profile().get('data') or {})
    timestamp = current if isinstance(current, datetime) else now_bj()
    rows = []
    for row in source.get('observation_rules') or []:
        if not isinstance(row, dict) or not row.get('id'):
            continue
        try:
            expires = datetime.fromisoformat(str(row.get('expiresAt') or ''))
            expires = expires.astimezone(BJC) if expires.tzinfo else expires.replace(tzinfo=BJC)
        except ValueError:
            continue
        if row.get('status') == 'active' and expires > timestamp:
            rows.append(row)
    return rows


def _observation_values(rule, quote_loader=None, emotion_loader=None):
    signals = {row.get('signal') for row in (rule.get('clauses') or [])}
    values, evidence, errors = {}, [], []
    if any(signal.startswith('emotion.') for signal in signals if signal):
        try:
            emotion = (emotion_loader or assemble_emotion)()
            engine = emotion.get('engine') or {}
            raw = engine.get('raw') or {}
            mapping = {
                'emotion.temperature': engine.get('temp'),
                'emotion.phase': engine.get('phase'),
                'emotion.break_rate': raw.get('zb_rate'),
            }
            for signal in signals:
                if signal.startswith('emotion.'):
                    values[signal] = mapping.get(signal)
                    evidence.append({'signal': signal, 'value': mapping.get(signal),
                                     'dataAt': emotion.get('server_time'), 'dataDate': emotion.get('date'),
                                     'sourceId': 'emotion-engine',
                                     'state': 'degraded' if engine.get('degraded') else 'ok'})
                    if mapping.get(signal) is None or engine.get('degraded'):
                        errors.append('%s 数据不足' % (OBSERVATION_SIGNALS.get(signal) or {}).get('label', signal))
        except Exception as exc:
            errors.append('情绪数据读取失败：%s' % str(exc)[:100])
            for signal in signals:
                if signal.startswith('emotion.'):
                    values[signal] = None
    if any(signal.startswith('quote.') for signal in signals if signal):
        target = rule.get('target') or {}
        code = normalize_code(target.get('code') or '')
        try:
            quote = (quote_loader or quote_with_fallback)(code)
            mapping = {'quote.price': quote.get('price'), 'quote.pct': quote.get('pct')}
            observed = now_bj().isoformat(timespec='seconds')
            for signal in signals:
                if signal.startswith('quote.'):
                    values[signal] = mapping.get(signal)
                    evidence.append({'signal': signal, 'value': mapping.get(signal),
                                     'dataAt': observed, 'dataDate': now_bj().strftime('%Y-%m-%d'),
                                     'sourceId': str(quote.get('source') or 'quote-fallback'),
                                     'state': 'ok' if mapping.get(signal) is not None else 'degraded'})
                    if mapping.get(signal) is None:
                        errors.append('%s 数据不足' % (OBSERVATION_SIGNALS.get(signal) or {}).get('label', signal))
        except Exception as exc:
            errors.append('%s 行情读取失败：%s' % (target.get('name') or code, str(exc)[:100]))
            for signal in signals:
                if signal.startswith('quote.'):
                    values[signal] = None
    return values, evidence, errors


def parse_observation_rule(text):
    if parse_observation_intent is None:
        raise ValueError('组合观察规则模块不可用')
    profile = load_profile().get('data') or {}
    return parse_observation_intent(text, profile.get('watchlist') or [], now_bj())


def preview_observation_rule(draft):
    if normalize_observation_draft is None:
        raise ValueError('组合观察规则模块不可用')
    profile = load_profile()
    normalized = normalize_observation_draft(
        draft, (profile.get('data') or {}).get('watchlist') or [], now_bj())
    values, evidence, errors = _observation_values(normalized)
    result = evaluate_observation_rule(normalized, values)
    token = secrets.token_urlsafe(18)
    preview_id = 'observation-preview:' + token
    preview = {
        'previewId': preview_id, 'profileRevision': int(profile.get('revision') or 0),
        'createdAt': now_bj().isoformat(timespec='seconds'), 'draft': normalized,
        'current': result, 'evidence': evidence, 'blockers': errors,
        'permissions': ['background:observation_rule', 'source:emotion']
                       + (['source:quote:' + normalized['target']['code']] if normalized.get('target') else []),
        'requiresConfirmation': True,
        'boundary': '确认前不会创建或检查；运行时不调用 DeepSeek，不执行交易。',
    }
    with _observation_preview_lock:
        cutoff = time.time() - 10 * 60
        _observation_previews.clear() if len(_observation_previews) > 100 else None
        _observation_previews[preview_id] = dict(preview, createdEpoch=time.time())
        for key in [key for key, row in _observation_previews.items()
                    if float(row.get('createdEpoch') or 0) < cutoff]:
            _observation_previews.pop(key, None)
    return preview


def confirm_observation_rule(preview_id, expected_revision=None, confirmed=False):
    if confirmed is not True:
        raise ValueError('必须由用户明确确认后才能开启观察规则')
    with _observation_preview_lock:
        preview = _observation_previews.pop(str(preview_id or ''), None)
    if not preview or time.time() - float(preview.get('createdEpoch') or 0) > 10 * 60:
        raise ValueError('观察规则预览已过期，请重新预览')
    with _profile_lock:
        current = _read_profile_unlocked()
        revision = int(current.get('revision') or 0)
        expected = preview.get('profileRevision') if expected_revision is None else int(expected_revision)
        if revision != int(expected):
            raise ValueError('用户档案已变化，请重新预览后确认')
        draft = normalize_observation_draft(
            preview.get('draft'), current['data'].get('watchlist') or [], now_bj())
        if draft.get('configFingerprint') != (preview.get('draft') or {}).get('configFingerprint'):
            raise ValueError('观察条件已变化，请重新预览')
        rules = [row for row in (current['data'].get('observation_rules') or [])
                 if isinstance(row, dict)]
        if len(_active_observation_rules(current['data'])) >= 10:
            raise ValueError('最多同时运行 10 条观察规则')
        if any(row.get('status') == 'active' and row.get('configFingerprint') == draft['configFingerprint'] for row in rules):
            raise ValueError('已有相同的观察规则在运行')
        timestamp = now_bj().isoformat(timespec='seconds')
        rule_id = 'observation-rule:' + secrets.token_hex(9)
        rule = {
            **draft, 'id': rule_id, 'version': 1, 'status': 'active',
            'createdAt': timestamp, 'updatedAt': timestamp,
            'runtime': {'state': 'baseline', 'lastEvaluatedAt': timestamp,
                        'lastTruth': (preview.get('current') or {}).get('truth'),
                        'lastTriggeredAt': None, 'lastError': None,
                        'consecutiveFailures': len(preview.get('blockers') or []) and 1 or 0,
                        'needsFalseToRearm': bool((preview.get('current') or {}).get('truth'))},
            'lastEvidence': preview.get('evidence') or [],
        }
        rules.append(rule)
        current['data']['observation_rules'] = rules[-PROFILE_LIST_LIMITS['observation_rules']:]
        receipts = [row for row in (current['data'].get('observation_rule_receipts') or []) if isinstance(row, dict)]
        receipts.append({'id': 'observation-receipt:' + secrets.token_hex(8), 'ruleId': rule_id,
                         'action': 'created', 'createdAt': timestamp,
                         'configFingerprint': rule['configFingerprint']})
        current['data']['observation_rule_receipts'] = receipts[-PROFILE_LIST_LIMITS['observation_rule_receipts']:]
        saved = _write_profile_unlocked(current)
    _monitor_wake.set()
    return {'profile': saved, 'rule': rule, 'status': observation_rules_status(saved.get('data'))}


def _observation_attention(rule, evaluation, evidence, timestamp):
    target = rule.get('target') or {}
    joiner = ' 且 ' if rule.get('logic') == 'all' else ' 或 '
    summary = joiner.join(describe_observation_clause(row, target) for row in rule.get('clauses') or [])
    sequence = int((rule.get('runtime') or {}).get('triggerCount') or 0) + 1
    trigger_id = '%s:%d' % (rule['id'], sequence)
    return {
        'id': 'observation-trigger:' + hashlib.sha256(trigger_id.encode('utf-8')).hexdigest()[:24],
        'fingerprint': 'observation-trigger:' + hashlib.sha256(trigger_id.encode('utf-8')).hexdigest()[:24],
        'kind': 'observation_rule', 'priority': 'medium', 'delivery': rule.get('delivery') or 'center_only',
        'title': '组合观察条件已满足：' + str(rule.get('title') or '观察规则'),
        'detail': summary + '。请核对触发事实，不将其直接解释为买卖信号。',
        'reason': '你明确确认了这条本机观察规则；仅在条件由不满足变为满足时提醒',
        'page': 'overview', 'observationRuleId': rule['id'], 'observationEvidence': evidence,
        'createdAt': timestamp, 'expiresAt': timestamp + 3 * 24 * 60 * 60 * 1000,
        'readAt': None,
    }


def process_observation_rules_once(now=None, quote_loader=None, emotion_loader=None, rule_id=''):
    current_time = now if isinstance(now, datetime) else now_bj()
    profile = load_profile().get('data') or {}
    candidates = [row for row in _active_observation_rules(profile, current_time)
                  if not rule_id or row.get('id') == rule_id]
    checked = triggered = 0
    outcomes = []
    for snapshot in candidates:
        values, evidence, errors = _observation_values(snapshot, quote_loader, emotion_loader)
        evaluation = evaluate_observation_rule(snapshot, values)
        checked += 1
        with _profile_lock:
            current = _read_profile_unlocked()
            rules = [row for row in (current['data'].get('observation_rules') or []) if isinstance(row, dict)]
            rule = next((row for row in rules if row.get('id') == snapshot.get('id')
                         and row.get('configFingerprint') == snapshot.get('configFingerprint')), None)
            if not rule or rule.get('status') != 'active':
                continue
            runtime = dict(rule.get('runtime') or {})
            previous = runtime.get('lastTruth')
            truth = evaluation.get('truth')
            timestamp_iso = current_time.isoformat(timespec='seconds')
            runtime['lastEvaluatedAt'] = timestamp_iso
            runtime['lastError'] = '; '.join(errors)[:240] or None
            runtime['consecutiveFailures'] = (int(runtime.get('consecutiveFailures') or 0) + 1) if truth is None else 0
            if truth is None:
                runtime['state'] = 'degraded'
            else:
                if truth is False:
                    runtime['needsFalseToRearm'] = False
                    runtime['state'] = 'armed'
                elif runtime.get('needsFalseToRearm'):
                    runtime['state'] = 'waiting_reset'
                elif previous is False:
                    timestamp = int(current_time.timestamp() * 1000)
                    item = _observation_attention(rule, evaluation, evidence, timestamp)
                    inbox = [row for row in (current['data'].get('attention_inbox') or [])
                             if isinstance(row, dict) and row.get('id') != item['id']]
                    inbox.append(item)
                    current['data']['attention_inbox'] = inbox[-PROFILE_LIST_LIMITS['attention_inbox']:]
                    runtime['state'] = 'triggered'
                    runtime['lastTriggeredAt'] = timestamp_iso
                    runtime['triggerCount'] = int(runtime.get('triggerCount') or 0) + 1
                    runtime['needsFalseToRearm'] = True
                    triggered += 1
                else:
                    runtime['state'] = 'baseline' if previous is None else 'waiting_reset'
            runtime['lastTruth'] = truth
            rule['runtime'] = runtime
            rule['lastEvidence'] = evidence
            rule['updatedAt'] = timestamp_iso
            current['data']['observation_rules'] = rules[-PROFILE_LIST_LIMITS['observation_rules']:]
            _write_profile_unlocked(current)
        outcomes.append({'ruleId': snapshot.get('id'), 'truth': evaluation.get('truth'),
                         'state': runtime.get('state'), 'clauses': evaluation.get('clauses'),
                         'errors': errors})
    return {'state': 'monitoring' if candidates else 'idle_no_rules', 'checked': checked,
            'triggered': triggered, 'outcomes': outcomes}


def observation_rules_status(data=None, current=None):
    source = data if isinstance(data, dict) else (load_profile().get('data') or {})
    current = current if isinstance(current, datetime) else now_bj()
    rules = []
    for raw in source.get('observation_rules') or []:
        if not isinstance(raw, dict):
            continue
        row = json.loads(json.dumps(raw, ensure_ascii=False))
        if row.get('status') == 'active':
            try:
                expires = datetime.fromisoformat(str(row.get('expiresAt') or ''))
                expires = expires.astimezone(BJC) if expires.tzinfo else expires.replace(tzinfo=BJC)
                if expires <= current:
                    row['status'] = 'expired'
                    row.setdefault('runtime', {})['state'] = 'expired'
            except ValueError:
                row['status'] = 'invalid'
        rules.append(row)
    return {'modelVersion': OBSERVATION_RULES_MODEL_VERSION, 'rules': rules,
            'activeCount': sum(1 for row in rules if row.get('status') == 'active'),
            'limits': {'active': 10, 'clauses': 3},
            'boundary': '运行时只使用白名单事实条件，不调用模型、不执行交易。'}


def mutate_observation_rule(rule_id, action, fingerprint=''):
    if action == 'check_now':
        return {'status': observation_rules_status(),
                'check': process_observation_rules_once(rule_id=str(rule_id or ''))}
    if action not in {'pause', 'resume', 'retire', 'rearm'}:
        raise ValueError('不支持的观察规则操作')
    with _profile_lock:
        current = _read_profile_unlocked()
        rules = [row for row in (current['data'].get('observation_rules') or []) if isinstance(row, dict)]
        rule = next((row for row in rules if row.get('id') == str(rule_id or '')), None)
        if not rule:
            raise ValueError('观察规则不存在')
        if fingerprint and fingerprint != rule.get('configFingerprint'):
            raise ValueError('观察规则已变化，请刷新后再操作')
        if action == 'pause':
            rule['status'] = 'paused'
            rule.setdefault('runtime', {})['state'] = 'paused'
        elif action == 'resume':
            if rule.get('status') not in {'paused'}:
                raise ValueError('只有已暂停规则可以恢复')
            rule['status'] = 'active'
            rule['runtime'] = {'state': 'baseline', 'lastTruth': None, 'needsFalseToRearm': False,
                               'lastEvaluatedAt': None, 'lastTriggeredAt': (rule.get('runtime') or {}).get('lastTriggeredAt')}
        elif action == 'retire':
            rule['status'] = 'retired'
            rule.setdefault('runtime', {})['state'] = 'retired'
        elif action == 'rearm':
            rule.setdefault('runtime', {})['needsFalseToRearm'] = False
            rule['runtime']['lastTruth'] = False
            rule['runtime']['state'] = 'armed'
        rule['updatedAt'] = now_bj().isoformat(timespec='seconds')
        receipts = [row for row in (current['data'].get('observation_rule_receipts') or []) if isinstance(row, dict)]
        receipts.append({'id': 'observation-receipt:' + secrets.token_hex(8), 'ruleId': rule['id'],
                         'action': action, 'createdAt': rule['updatedAt'],
                         'configFingerprint': rule.get('configFingerprint')})
        current['data']['observation_rules'] = rules[-PROFILE_LIST_LIMITS['observation_rules']:]
        current['data']['observation_rule_receipts'] = receipts[-PROFILE_LIST_LIMITS['observation_rule_receipts']:]
        saved = _write_profile_unlocked(current)
    _monitor_wake.set()
    return {'profile': saved, 'status': observation_rules_status(saved.get('data')), 'rule': rule}


def commit_background_alert(alert_id, quote, triggered_at=None,
                            expected_fingerprint=None, expected_code=None,
                            source='background-monitor'):
    """Atomically mark one alert and publish its matching attention item."""
    clean_id = str(alert_id or '').strip()[:160]
    price = quote.get('price') if isinstance(quote, dict) else None
    try:
        price = float(price)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(price) or price <= 0 or price > 1_000_000_000:
        return None
    timestamp = int(triggered_at or time.time() * 1000)
    trigger_source = source if source in {'background-monitor', 'page-server-check'} else 'background-monitor'
    with _profile_lock:
        current = _read_profile_unlocked()
        alerts = current['data'].get('alerts') or []
        target = next((row for row in alerts if isinstance(row, dict)
                       and str(row.get('id') or '') == clean_id and not row.get('triggered')), None)
        if not target:
            return None
        canonical_target = _price_alerts([target])
        if not canonical_target:
            return None
        if (expected_fingerprint
                and _chat_hash(canonical_target[0]) != str(expected_fingerprint)):
            return None
        if expected_code and normalize_code(str(target.get('code') or '')) != normalize_code(str(expected_code)):
            return None
        try:
            threshold = float(target.get('price'))
        except (TypeError, ValueError):
            return None
        direction = target.get('dir')
        reached = (direction == 'up' and price >= threshold) or (direction == 'down' and price <= threshold)
        if not reached:
            return None
        target['triggered'] = True
        target['triggered_at'] = timestamp
        target['triggered_price'] = price
        target['triggered_by'] = trigger_source
        name = str(target.get('name') or target.get('code') or '关注标的')[:80]
        verb = '上破' if direction == 'up' else '下破'
        item = {
            'id': 'price:' + clean_id,
            'fingerprint': 'price:' + clean_id,
            'kind': 'price',
            'priority': 'high',
            'title': '%s 已%s %.2f' % (name, verb, threshold),
            'detail': (('现价 %.2f；本机后台监控在页面关闭后检测到你设置的价格条件。' % price)
                       if trigger_source == 'background-monitor'
                       else ('现价 %.2f；你打开工作台时，服务端复核到价格条件已经达到。' % price)),
            'reason': '你为 %s 设置了%s %.2f 的提醒' % (name, verb, threshold),
            'page': 'watch',
            'delivery': 'immediate',
            'createdAt': timestamp,
            'expiresAt': timestamp + 24 * 60 * 60 * 1000,
            'readAt': None,
        }
        inbox = [row for row in (current['data'].get('attention_inbox') or [])
                 if isinstance(row, dict) and row.get('id') != item['id']]
        inbox.append(item)
        current['data']['attention_inbox'] = inbox[-PROFILE_LIST_LIMITS['attention_inbox']:]
        return _write_profile_unlocked(current)


def process_background_alerts_once(now=None, quote_loader=None):
    current = now or now_bj()
    if _market_session_label(current) != 'OPEN':
        return {'checked': 0, 'triggered': 0, 'state': 'paused_market_closed'}
    profile = load_profile().get('data') or {}
    pending = [row for row in (profile.get('alerts') or [])
               if isinstance(row, dict) and not row.get('triggered') and row.get('id')]
    loader = quote_loader or quote_with_fallback
    checked = triggered = 0
    errors = []
    for alert in pending:
        code = normalize_code(str(alert.get('code') or ''))
        if len(code) != 6:
            continue
        try:
            quote = cached('quote_' + code, 4, lambda c=code: loader(c))
            checked += 1
            canonical = _price_alerts([alert])
            fingerprint = _chat_hash(canonical[0]) if canonical else None
            if commit_background_alert(alert.get('id'), quote,
                                       expected_fingerprint=fingerprint, expected_code=code):
                triggered += 1
        except Exception as exc:
            errors.append('%s: %s' % (code, str(exc)[:120]))
    return {
        'checked': checked,
        'triggered': triggered,
        'state': 'monitoring' if pending else 'idle_no_alerts',
        'errors': errors[:5],
    }


def check_price_alert(alert_id, current=None, quote_loader=None):
    """Recheck one saved condition using a server-side quote and atomic commit."""
    now = current if isinstance(current, datetime) else now_bj()
    profile = load_profile()
    alerts = _price_alerts((profile.get('data') or {}).get('alerts'))
    target = next((row for row in alerts if row.get('id') == str(alert_id or '')
                   and row.get('triggered') is not True), None)
    if not target:
        return {'triggered': False, 'alerts': alerts,
                'profileRevision': int(profile.get('revision') or 0)}
    if _market_session_label(now) != 'OPEN':
        return {'triggered': False, 'alerts': alerts, 'state': 'paused_market_closed',
                'profileRevision': int(profile.get('revision') or 0)}
    code = target['code']
    loader = quote_loader or quote_with_fallback
    quote = cached('quote_' + code, 4, lambda: loader(code))
    saved = commit_background_alert(
        target['id'], quote, int(now.timestamp() * 1000),
        expected_fingerprint=_chat_hash(target), expected_code=code,
        source='page-server-check')
    latest = saved if saved else load_profile()
    return {
        'triggered': saved is not None,
        'alerts': _price_alerts((latest.get('data') or {}).get('alerts')),
        'profileRevision': int(latest.get('revision') or 0),
    }


def migrate_price_alerts(value):
    """One-time localStorage import; after this the server is authoritative."""
    with _profile_lock:
        current = _read_profile_unlocked()
        if 'alerts' in current['data']:
            return {'alerts': _price_alerts(current['data'].get('alerts')),
                    'profileRevision': int(current.get('revision') or 0), 'noChange': True}
        imported = _price_alerts(value)
        if not imported:
            return {'alerts': [], 'profileRevision': int(current.get('revision') or 0),
                    'noChange': True}
        current['data']['alerts'] = imported
        saved = _write_profile_unlocked(current)
        return {'alerts': _price_alerts(saved['data'].get('alerts')),
                'profileRevision': int(saved.get('revision') or 0), 'noChange': False}


def background_monitor_status():
    cfg = load_monitor_config()
    profile = load_profile().get('data') or {}
    pending = sum(1 for row in (profile.get('alerts') or [])
                  if isinstance(row, dict) and not row.get('triggered'))
    observation_count = len(_active_observation_rules(profile))
    with _monitor_lock:
        runtime = dict(_monitor_runtime)
    state = runtime['state']
    if not cfg['enabled'] and observation_count == 0:
        state = 'disabled'
    elif _market_session_label() != 'OPEN' and state not in ('error',):
        state = 'paused_market_closed'
    elif pending == 0 and observation_count == 0 and state not in ('error',):
        state = 'idle_no_alerts'
    elif state in ('disabled', 'stopped'):
        state = 'starting'
    return {
        'config': cfg,
        'runtime': dict(runtime, state=state),
        'pending_alerts': pending,
        'active_observation_rules': observation_count,
        'service_continues_when_page_closed': True,
        'service_stops_when_local_server_stops': True,
    }


def _background_monitor_loop():
    with _monitor_lock:
        _monitor_runtime['thread_running'] = True
    while not _monitor_stop.is_set():
        cfg = load_monitor_config()
        profile = load_profile().get('data') or {}
        observation_count = len(_active_observation_rules(profile))
        wait_seconds = 30
        if not cfg['enabled'] and observation_count == 0:
            with _monitor_lock:
                _monitor_runtime.update(state='disabled', next_check_at=None, last_error=None)
        elif _market_session_label() != 'OPEN':
            with _monitor_lock:
                _monitor_runtime.update(state='paused_market_closed', next_check_at=None, last_error=None)
        else:
            wait_seconds = cfg['interval_seconds']
            checked_at = now_bj()
            try:
                result = process_background_alerts_once(checked_at) if cfg['enabled'] else {
                    'checked': 0, 'triggered': 0, 'state': 'idle_no_alerts', 'errors': []}
                observation = process_observation_rules_once(checked_at) if observation_count else {
                    'checked': 0, 'triggered': 0, 'state': 'idle_no_rules', 'outcomes': []}
                with _monitor_lock:
                    _monitor_runtime.update(
                        state='monitoring' if observation_count else result['state'],
                        last_check_at=checked_at.isoformat(timespec='seconds'),
                        last_success_at=checked_at.isoformat(timespec='seconds'),
                        next_check_at=(checked_at + timedelta(seconds=wait_seconds)).isoformat(timespec='seconds'),
                        last_error='; '.join(result.get('errors') or []) or None,
                        checks=int(_monitor_runtime.get('checks') or 0) + 1,
                        triggered_count=int(_monitor_runtime.get('triggered_count') or 0)
                                        + result['triggered'] + observation['triggered'],
                    )
            except Exception as exc:
                with _monitor_lock:
                    _monitor_runtime.update(state='error', last_check_at=checked_at.isoformat(timespec='seconds'),
                                            next_check_at=None, last_error=str(exc)[:240])
        _monitor_wake.wait(wait_seconds)
        _monitor_wake.clear()
    with _monitor_lock:
        _monitor_runtime.update(thread_running=False, state='stopped', next_check_at=None)


def start_background_monitor():
    global _monitor_thread
    if _monitor_thread and _monitor_thread.is_alive():
        return
    _monitor_stop.clear()
    _monitor_thread = threading.Thread(target=_background_monitor_loop,
                                       name='deeppulse-background-monitor', daemon=True)
    _monitor_thread.start()


def stop_background_monitor():
    _monitor_stop.set()
    _monitor_wake.set()
    thread = _monitor_thread
    if thread and thread.is_alive():
        thread.join(timeout=3)


# ---------------------------------------------------------------- 交易日主动服务（盘前 / 盘中 / 收盘，逐项授权）

_routine_lock = threading.Lock()
_routine_stop = threading.Event()
_routine_wake = threading.Event()
_routine_thread = None
_routine_trial_lock = threading.Lock()
_routine_trials = {}
ROUTINE_TRIAL_TTL_SECONDS = 10 * 60
_routine_runtime = {
    'thread_running': False,
    'state': 'disabled',
    'last_check_at': None,
    'last_run_at': None,
    'last_run_kind': None,
    'next_service_at': None,
    'last_error': None,
    'checks': 0,
    'published_count': 0,
}
ROUTINE_LABELS = {
    'pre_market': '盘前准备',
    'intraday': '盘中检查',
    'close_review': '收盘复盘',
}


def normalize_routine_config(value=None):
    source = value if isinstance(value, dict) else {}
    tasks = source.get('tasks') if isinstance(source.get('tasks'), dict) else source
    normalized = {key: tasks.get(key) is True for key in ROUTINE_LABELS}
    return {
        'tasks': normalized,
        'enabled': any(normalized.values()),
        'delivery': (str(source.get('delivery') or 'digest')
                     if str(source.get('delivery') or 'digest') in {'digest', 'center_only'}
                     else 'digest'),
        'market_hours_basis': 'Asia/Shanghai weekday windows; data date is always disclosed',
        'enabled_at': str(source.get('enabled_at') or source.get('enabledAt') or '')[:40] or None,
        'paused_until': str(source.get('paused_until') or source.get('pausedUntil') or '')[:40] or None,
    }


def load_routine_config():
    profile = load_profile().get('data') or {}
    return normalize_routine_config(profile.get('market_routine'))


def save_routine_config(value, allow_new_enable=True):
    cfg = normalize_routine_config(value)
    previous = load_routine_config()
    if isinstance(value, dict) and 'delivery' not in value:
        cfg['delivery'] = previous.get('delivery') or 'digest'
    newly_enabled = [key for key in ROUTINE_LABELS
                     if cfg['tasks'].get(key) and not previous['tasks'].get(key)]
    if newly_enabled and allow_new_enable is not True:
        raise ValueError('首次开启主动服务请先试运行，或使用已明确确认的服务安排')
    if cfg['enabled'] and not previous['enabled']:
        cfg['enabled_at'] = now_bj().isoformat(timespec='seconds')
    elif not cfg['enabled']:
        cfg['enabled_at'] = None
    saved = save_profile({'market_routine': cfg})
    _routine_wake.set()
    return saved


def _valid_clock(value, fallback):
    text = str(value or '').strip()
    match = re.fullmatch(r'(\d{1,2}):(\d{2})', text)
    if not match:
        return fallback
    hour, minute = int(match.group(1)), int(match.group(2))
    return '%02d:%02d' % (hour, minute) if hour < 24 and minute < 60 else fallback


def parse_service_intent(text, profile=None):
    """Turn a short Chinese service request into a transparent, non-mutating draft."""
    clean = ' '.join(str(text or '').strip().split())[:300]
    if not clean:
        raise ValueError('请先描述你希望深脉如何主动服务')
    if re.search(r'跳过|略过|这次不做|暂停到|到明早|立即恢复|今天.{0,12}(先别|别|不要|暂停|停止)', clean):
        raise ValueError('这是临时日程控制，请使用待确认的临时行动单，不能改写长期服务开关')
    data = profile if isinstance(profile, dict) else (load_profile().get('data') or {})
    current_routine = normalize_routine_config(data.get('market_routine'))
    current_prefs = data.get('attention_preferences') or {}
    routine_patch, prefs_patch, understood, unresolved = {}, {}, [], []

    task_words = {
        'pre_market': ('盘前', '盘前准备'),
        'intraday': ('盘中', '盘中检查'),
        'close_review': ('盘后|收盘后|收盘', '收盘复盘'),
    }
    for key, (pattern, label) in task_words.items():
        if re.search(r'(不要|取消|关闭|停止)[^，。；]{0,6}(?:%s)|(?:%s)[^，。；]{0,6}(不要|取消|关闭|停止)' % (pattern, pattern), clean):
            routine_patch[key] = False
            understood.append('关闭%s' % label)
        elif re.search(pattern, clean):
            routine_patch[key] = True
            understood.append('开启%s' % label)

    if re.search(r'只(报|提醒|推送).{0,4}(重要|高优先)|重要.{0,4}才(报|提醒|推送)', clean):
        prefs_patch['mode'] = 'high_only'
        understood.append('只主动推送重要提醒')
    elif re.search(r'(只|都).{0,5}(提醒中心|中心)|(不要|关闭).{0,4}(弹窗|推送)', clean):
        prefs_patch['mode'] = 'center_only'
        understood.append('提醒只收入提醒中心')
    elif '平衡' in clean or '正常提醒' in clean:
        prefs_patch['mode'] = 'balanced'
        understood.append('使用平衡提醒模式')

    if re.search(r'(不要|关闭|取消).{0,5}(静默|安静|免打扰|勿扰)', clean):
        prefs_patch['quietEnabled'] = False
        understood.append('关闭安静时段')
    elif re.search(r'(晚上|夜间|睡觉|下班后).{0,6}(别|不要|停止|免).{0,4}(打扰|提醒|推送)|免打扰|勿扰', clean):
        prefs_patch.update(quietEnabled=True, quietStart='22:30', quietEnd='08:00')
        understood.append('开启夜间安静时段 22:30–08:00')

    range_match = re.search(
        r'(\d{1,2})(?:[:点时](\d{1,2}))?\s*(?:到|至|[-~—])\s*(\d{1,2})(?:[:点时](\d{1,2}))?', clean)
    if range_match:
        start = _valid_clock('%s:%s' % (range_match.group(1), range_match.group(2) or '00'), '22:30')
        end = _valid_clock('%s:%s' % (range_match.group(3), range_match.group(4) or '00'), '08:00')
        prefs_patch.update(quietEnabled=True, quietStart=start, quietEnd=end)
        understood = [row for row in understood if not row.startswith('开启夜间安静时段')]
        understood.append('设置安静时段 %s–%s' % (start, end))

    focus_match = re.search(r'(?:关注|看|盯|跟踪)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,16})', clean)
    focus_text = focus_match.group(1) if focus_match else None
    if focus_text:
        unresolved.append('识别到关注对象“%s”，本次不会自动修改自选股' % focus_text)
    if not routine_patch and not prefs_patch:
        unresolved.append('没有识别出可应用的时段或提醒偏好')

    draft = {
        'marketRoutine': {'tasks': dict(current_routine['tasks'], **routine_patch)},
        'attentionPreferences': prefs_patch,
        'focusText': focus_text,
    }
    changes = []
    for key, value in routine_patch.items():
        if current_routine['tasks'].get(key) != value:
            changes.append({'field': 'marketRoutine.tasks.%s' % key,
                            'from': current_routine['tasks'].get(key), 'to': value})
    normalized_prefs = _delivery_preferences(data)
    for key, value in prefs_patch.items():
        if normalized_prefs.get(key) != value:
            changes.append({'field': 'attentionPreferences.%s' % key,
                            'from': normalized_prefs.get(key), 'to': value})
    return {
        'schema': 1, 'input': clean, 'confidence': min(0.98, 0.45 + len(understood) * 0.13),
        'understood': understood, 'unresolved': unresolved, 'changes': changes, 'draft': draft,
        'patch': {'routineTasks': routine_patch, 'attentionPreferences': prefs_patch},
        'requires_confirmation': True,
        'boundary': '这只是本机规则草稿；确认前不会修改设置，也不会更改自选或执行交易。',
    }


def apply_service_plan_draft(draft, confirmed=False):
    raise ValueError('旧版服务草稿不能直接应用；请重新生成服务行动单并确认')


def _routine_due_kind(current, calendar_loader=None):
    """Return the currently due service window. Confirmed non-trading dates are skipped."""
    calendar = (calendar_loader or market_calendar_info)(current)
    if not calendar.get('is_trade_date'):
        return None
    minute = current.hour * 60 + current.minute
    if 8 * 60 + 45 <= minute <= 9 * 60 + 25:
        return 'pre_market'
    if 10 * 60 + 15 <= minute <= 11 * 60 + 30 or 13 * 60 <= minute <= 14 * 60 + 45:
        return 'intraday'
    if 15 * 60 + 10 <= minute <= 21 * 60 + 30:
        return 'close_review'
    return None


def _routine_trade_dates(start, days=8):
    """Resolve the potentially slow market calendar before taking profile locks."""
    base = start.astimezone(BJC)
    dates = set()
    for offset in range(days):
        day = (base + timedelta(days=offset)).date()
        if day.weekday() >= 5:
            continue
        anchor = datetime(day.year, day.month, day.day, 8, 0, tzinfo=BJC)
        if market_calendar_info(anchor).get('is_trade_date'):
            dates.add(day.isoformat())
    return dates


def _routine_occurrences(start, days=8, trade_dates=None):
    windows = (
        ('pre_market', 8, 45),
        ('intraday', 10, 15),
        ('close_review', 15, 10),
    )
    base = start.astimezone(BJC)
    for offset in range(days):
        day = (base + timedelta(days=offset)).date()
        if day.weekday() >= 5:
            continue
        if trade_dates is not None:
            is_trade_date = day.isoformat() in trade_dates
        else:
            anchor = datetime(day.year, day.month, day.day, 8, 0, tzinfo=BJC)
            is_trade_date = market_calendar_info(anchor).get('is_trade_date')
        if not is_trade_date:
            continue
        for kind, hour, minute in windows:
            yield kind, datetime(day.year, day.month, day.day, hour, minute, tzinfo=BJC)


def _routine_receipt_ids(profile=None):
    data = profile if isinstance(profile, dict) else (load_profile().get('data') or {})
    rows = list(data.get('routine_receipts') or []) + list(data.get('routine_skips') or [])
    return {str(row.get('id')) for row in rows if isinstance(row, dict) and row.get('id')}


def _routine_is_paused(config, current=None):
    value = config.get('paused_until') if isinstance(config, dict) else None
    if not value:
        return False
    try:
        until = datetime.fromisoformat(value)
        if until.tzinfo is None:
            until = until.replace(tzinfo=BJC)
        return (current or now_bj()).astimezone(BJC) < until.astimezone(BJC)
    except (TypeError, ValueError):
        return False


def _routine_authorization_claim(config, kind, current):
    """Freeze the user-controlled scope before a potentially slow source read."""
    cfg = normalize_routine_config(config)
    service_date = current.astimezone(BJC).strftime('%Y-%m-%d')
    clean_kind = str(kind or '')[:40]
    return {
        'kind': clean_kind,
        'serviceDate': service_date,
        'receiptId': 'routine:%s:%s' % (clean_kind, service_date),
        'scopeFingerprint': _chat_hash({
            'enabled': cfg['enabled'],
            'tasks': cfg['tasks'],
            'delivery': cfg['delivery'],
            'enabledAt': cfg.get('enabled_at'),
            'pausedUntil': cfg.get('paused_until'),
        }),
    }


def _routine_claim_is_current(data, claim, current):
    if not isinstance(claim, dict):
        return True
    cfg = normalize_routine_config((data or {}).get('market_routine'))
    fresh = _routine_authorization_claim(cfg, claim.get('kind'), current)
    if fresh['serviceDate'] != claim.get('serviceDate'):
        return False
    if fresh['receiptId'] != claim.get('receiptId'):
        return False
    if fresh['scopeFingerprint'] != claim.get('scopeFingerprint'):
        return False
    return bool(cfg['enabled'] and cfg['tasks'].get(claim.get('kind'))
                and not _routine_is_paused(cfg, current))


def next_routine_service(current=None, config=None, profile=None, kind=None, trade_dates=None):
    now = (current or now_bj()).astimezone(BJC)
    cfg = config or load_routine_config()
    requested_kind = str(kind or '').strip()
    if requested_kind and requested_kind not in ROUTINE_LABELS:
        return None
    if _routine_is_paused(cfg, now):
        return None
    receipts = _routine_receipt_ids(profile)
    due = _routine_due_kind(
        now,
        (lambda value: {'is_trade_date': value.astimezone(BJC).date().isoformat() in trade_dates})
        if trade_dates is not None else None)
    if due and (not requested_kind or due == requested_kind) and cfg['tasks'].get(due):
        receipt_id = 'routine:%s:%s' % (due, now.strftime('%Y-%m-%d'))
        if receipt_id not in receipts:
            return {'kind': due, 'label': ROUTINE_LABELS[due],
                    'at': now.isoformat(timespec='minutes'), 'due_now': True}
    for kind, at in _routine_occurrences(now, trade_dates=trade_dates):
        if ((requested_kind and kind != requested_kind)
                or not cfg['tasks'].get(kind) or at < now):
            continue
        receipt_id = 'routine:%s:%s' % (kind, at.strftime('%Y-%m-%d'))
        if receipt_id not in receipts:
            return {'kind': kind, 'label': ROUTINE_LABELS[kind], 'at': at.isoformat(timespec='minutes')}
    return None


def parse_routine_control_intent(text, profile=None, current=None, trade_dates=None):
    """Create a non-mutating temporary routine-control preview from user text."""
    clean = ' '.join(str(text or '').strip().split())[:300]
    if not clean:
        raise ValueError('请先说明要暂停、恢复还是跳过哪次主动日程')
    now = (current or now_bj()).astimezone(BJC)
    data = profile if isinstance(profile, dict) else (load_profile().get('data') or {})
    cfg = normalize_routine_config(data.get('market_routine'))
    mentions_scope = bool(re.search(r'主动服务|主动日程|日程|盘前|盘中|盘后|收盘|复盘', clean))
    target_kind = ('close_review' if re.search(r'盘后|收盘|复盘', clean) else
                   'intraday' if '盘中' in clean else
                   'pre_market' if '盘前' in clean else None)
    generic_silence = bool(re.search(r'(今天|暂时|先).{0,5}(别|不要|停止).{0,4}(提醒|推送|打扰)', clean))
    if generic_silence and not mentions_scope:
        raise ValueError('“今天别提醒”可能指主动日程或全部提醒；请说“暂停主动日程到明早”。价格提醒和研究值守不会被一并关闭。')

    operation = None
    if re.search(r'跳过|略过|这次不做|下一次.{0,6}(不要|不做|取消)', clean):
        operation = 'skip_next'
    elif re.search(r'恢复|继续|重新开启', clean):
        operation = 'resume'
    elif re.search(r'暂停|到明早.{0,5}(别|不要|停止)|今天.{0,6}(别|不要|停止)', clean):
        operation = 'pause_until_morning'
    if not operation:
        raise ValueError('没有识别出临时控制；请说“跳过下一次复盘”“暂停主动日程到明早”或“恢复主动日程”')

    # A pause naming one routine slot is a one-occurrence skip, never permission
    # to pause the other slots.  Only an unqualified proactive-routine pause is global.
    if operation == 'pause_until_morning' and target_kind:
        operation = 'skip_next'

    if operation != 'resume' and not mentions_scope:
        raise ValueError('请明确这是主动日程操作，例如“暂停主动日程到明早”')
    if operation == 'resume' and not mentions_scope:
        if clean != '立即恢复':
            raise ValueError('请说明要恢复哪项服务，例如“恢复主动日程”；价格提醒和研究值守不会被一并改动')
        if not _routine_is_paused(cfg, now):
            raise ValueError('请说明要恢复哪项服务；当前主动日程并未暂停')

    before = _routine_control_scope(data)
    if operation == 'pause_until_morning':
        if not cfg['enabled']:
            return {'input': clean, 'operation': operation, 'noChange': True,
                    'title': '主动日程尚未开启',
                    'detail': '当前没有已开启的盘前、盘中或收盘日程，因此无需暂停。',
                    'beforeState': before}
        tomorrow = now + timedelta(days=1)
        until = tomorrow.replace(hour=8, minute=0, second=0, microsecond=0)
        if _routine_is_paused(cfg, now) and _chat_iso(cfg.get('paused_until')) == until:
            return {'input': clean, 'operation': operation, 'noChange': True,
                    'title': '主动日程已经暂停',
                    'detail': '已暂停至 %s，不会重复修改。' % until.strftime('%m/%d %H:%M'),
                    'pausedUntil': until.isoformat(timespec='minutes'), 'beforeState': before}
        return {
            'input': clean, 'operation': operation, 'noChange': False,
            'title': '暂停主动日程到明早',
            'detail': ('确认后，盘前、盘中和收盘日程暂停至 %s；不撤回已有提醒，'
                       '不影响价格条件、研究值守、事件雷达或 AI 授权。') % until.strftime('%m/%d %H:%M'),
            'pausedUntil': until.isoformat(timespec='minutes'), 'beforeState': before,
        }
    if operation == 'resume':
        if not _routine_is_paused(cfg, now):
            return {'input': clean, 'operation': operation, 'noChange': True,
                    'title': '主动日程当前未暂停',
                    'detail': '没有需要恢复的主动日程；不会补跑已经错过的服务。',
                    'beforeState': before}
        next_after_resume = next_routine_service(
            now, dict(cfg, paused_until=None), data, trade_dates=trade_dates)
        next_text = (('%s %s' % (str(next_after_resume['at'])[5:16].replace('T', ' '),
                                 next_after_resume['label'])) if next_after_resume else '暂无下一次服务')
        return {
            'input': clean, 'operation': operation, 'noChange': False,
            'title': '恢复主动日程',
            'detail': ('确认后移除临时暂停；不会补跑已错过时段。下一次：%s。'
                       '不改变长期任务、投递渠道或其他提醒。') % next_text,
            'nextService': next_after_resume, 'beforeState': before,
        }

    target = next_routine_service(now, cfg, data, target_kind, trade_dates=trade_dates)
    if not target:
        label = ROUTINE_LABELS.get(target_kind, '主动日程')
        raise ValueError('未找到已开启且尚未执行的下一次%s；没有修改设置。' % label)
    if (target_kind and re.search(r'今天|今日|到明早', clean)
            and str(target.get('at') or '')[:10] != now.strftime('%Y-%m-%d')):
        raise ValueError('今天的%s已经结束，没有改动；如需影响下个交易日，请明确说“跳过下一次%s”' % (
            target['label'], target['label']))
    service_day = str(target.get('at') or '')[:10]
    occurrence_id = 'routine:%s:%s' % (target['kind'], service_day)
    return {
        'input': clean, 'operation': operation, 'noChange': False,
        'title': '跳过下一次%s' % target['label'],
        'detail': ('确认后只跳过 %s 的%s；之后的日程仍正常。'
                   '不改变长期任务、投递渠道或其他提醒。') % (
                       str(target['at'])[5:16].replace('T', ' '), target['label']),
        'target': dict(target, occurrenceId=occurrence_id), 'beforeState': before,
    }


def _apply_routine_control_unlocked(data, action, current=None, trade_dates=None):
    """Apply a server-owned temporary action while the caller holds _profile_lock."""
    now = (current or now_bj()).astimezone(BJC)
    cfg = normalize_routine_config(data.get('market_routine'))
    operation = str((action or {}).get('operation') or '')
    if operation == 'pause_until_morning':
        paused_until = _chat_iso((action or {}).get('pausedUntil'))
        if not cfg['enabled'] or not paused_until or paused_until <= now:
            raise ValueError('暂停目标已经变化，没有执行旧安排，请重新确认。')
        cfg['paused_until'] = paused_until.astimezone(BJC).isoformat(timespec='minutes')
        data['market_routine'] = cfg
        return '已暂停主动日程至 %s；期间盘前、盘中和收盘日程不运行' % paused_until.astimezone(BJC).strftime('%m/%d %H:%M')
    if operation == 'resume':
        if not _routine_is_paused(cfg, now):
            raise ValueError('主动日程暂停状态已经变化，没有执行旧安排，请重新确认。')
        cfg['paused_until'] = None
        data['market_routine'] = cfg
        next_service = next_routine_service(now, cfg, data, trade_dates=trade_dates)
        suffix = ('；下一次为 %s %s' % (str(next_service['at'])[5:16].replace('T', ' '),
                                       next_service['label'])) if next_service else '；暂无下一次服务'
        return '已恢复主动日程，不补跑已错过时段' + suffix
    if operation == 'skip_next':
        target = (action or {}).get('target') if isinstance((action or {}).get('target'), dict) else {}
        kind = str(target.get('kind') or '')
        expected = next_routine_service(now, cfg, data, kind, trade_dates=trade_dates)
        service_day = str(expected.get('at') or '')[:10] if expected else ''
        occurrence_id = 'routine:%s:%s' % (kind, service_day)
        if not expected or occurrence_id != target.get('occurrenceId'):
            raise ValueError('下一次日程已经变化，没有执行旧安排，请重新确认。')
        skips = [row for row in (data.get('routine_skips') or [])
                 if isinstance(row, dict) and row.get('id') != occurrence_id]
        skips.append({'id': occurrence_id, 'kind': kind, 'serviceDate': service_day,
                      'skippedAt': now.isoformat(timespec='seconds')})
        data['routine_skips'] = skips[-PROFILE_LIST_LIMITS['routine_skips']:]
        return '已跳过 %s %s；之后的日程仍正常' % (
            str(expected['at'])[5:16].replace('T', ' '), expected['label'])
    raise ValueError('不支持的临时日程操作')


def _restore_routine_control_unlocked(data, before, action):
    cfg = normalize_routine_config(data.get('market_routine'))
    operation = str((action or {}).get('operation') or '')
    if operation == 'skip_next':
        target = (action or {}).get('target') if isinstance((action or {}).get('target'), dict) else {}
        target_id = str(target.get('occurrenceId') or '')
        before_skip = next((row for row in (before or {}).get('routineSkips') or []
                            if isinstance(row, dict) and row.get('id') == target_id), None)
        skips = [row for row in (data.get('routine_skips') or [])
                 if isinstance(row, dict) and row.get('id') != target_id]
        if before_skip:
            skips.append(before_skip)
        data['routine_skips'] = skips[-PROFILE_LIST_LIMITS['routine_skips']:]
        return
    cfg['paused_until'] = before.get('pausedUntil') if isinstance(before, dict) else None
    data['market_routine'] = cfg


def routine_timeline(current=None, config=None, profile=None, limit=6):
    now = (current or now_bj()).astimezone(BJC)
    cfg = config or load_routine_config()
    data = profile if isinstance(profile, dict) else (load_profile().get('data') or {})
    receipts = {str(row.get('id')) for row in (data.get('routine_receipts') or [])
                if isinstance(row, dict)}
    skips = {str(row.get('id')) for row in (data.get('routine_skips') or [])
             if isinstance(row, dict)}
    paused = _routine_is_paused(cfg, now)
    rows = []
    for kind, at in _routine_occurrences(now.replace(hour=0, minute=0, second=0, microsecond=0), days=10):
        if not cfg['tasks'].get(kind):
            continue
        item_id = 'routine:%s:%s' % (kind, at.strftime('%Y-%m-%d'))
        if item_id in receipts:
            state = 'completed'
        elif item_id in skips:
            state = 'skipped'
        elif paused and at >= now:
            state = 'paused'
        elif at < now:
            state = 'missed'
        else:
            state = 'upcoming'
        rows.append({'id': item_id, 'kind': kind, 'label': ROUTINE_LABELS[kind],
                     'at': at.isoformat(timespec='minutes'), 'state': state})
        if len(rows) >= max(3, min(int(limit or 6), 12)):
            break
    return rows


def mutate_routine_action(action, current=None):
    now = (current or now_bj()).astimezone(BJC)
    clean_action = str(action or '').strip()
    trade_dates = (_routine_trade_dates(now)
                   if clean_action in {'skip_next', 'resume'} else None)
    with _profile_lock:
        current_profile = _read_profile_unlocked()
        data = current_profile['data']
        cfg = normalize_routine_config(data.get('market_routine'))
        if clean_action == 'pause_until_morning':
            tomorrow = now + timedelta(days=1)
            normalized_action = {
                'operation': clean_action,
                'pausedUntil': tomorrow.replace(
                    hour=8, minute=0, second=0, microsecond=0).isoformat(timespec='minutes'),
            }
        elif clean_action == 'resume':
            normalized_action = {'operation': clean_action}
        elif clean_action == 'skip_next':
            target = next_routine_service(now, cfg, data, trade_dates=trade_dates)
            if not target:
                raise ValueError('当前没有可跳过的下一次服务')
            service_day = target['at'][:10]
            normalized_action = {
                'operation': clean_action,
                'target': dict(target, occurrenceId='routine:%s:%s' % (target['kind'], service_day)),
            }
        else:
            raise ValueError('不支持的主动服务操作')
        _apply_routine_control_unlocked(data, normalized_action, now, trade_dates=trade_dates)
        saved = _write_profile_unlocked(current_profile)
    _routine_wake.set()
    return saved


def routine_effectiveness_status(profile=None):
    """Explain routine value from explicit feedback; silence and opens are never inferred."""
    data = profile if isinstance(profile, dict) else (load_profile().get('data') or {})
    cfg = normalize_routine_config(data.get('market_routine'))
    inbox = {str(row.get('id')): row for row in (data.get('attention_inbox') or [])
             if isinstance(row, dict) and row.get('id')}
    receipts = [row for row in (data.get('routine_receipts') or []) if isinstance(row, dict)]
    feedback = []
    for row in (data.get('attention_feedback') or []):
        if not isinstance(row, dict) or row.get('signal') not in ATTENTION_FEEDBACK_SIGNALS:
            continue
        target = inbox.get(str(row.get('itemId') or '')) or {}
        routine_kind = row.get('routineKind') or target.get('routineKind')
        if row.get('kind') != 'routine' and not routine_kind:
            continue
        if routine_kind in ROUTINE_LABELS:
            feedback.append(dict(row, routineKind=routine_kind))

    periods = []
    recommendations = []
    for kind, label in ROUTINE_LABELS.items():
        rows = [row for row in feedback if row.get('routineKind') == kind]
        counts = {signal: sum(1 for row in rows if row.get('signal') == signal)
                  for signal in ATTENTION_FEEDBACK_SIGNALS}
        generated = sum(1 for row in receipts if row.get('kind') == kind)
        positive = counts['helpful'] + counts['done']
        negative = counts['too_frequent'] + counts['irrelevant']
        if not rows:
            outcome = '等待明确反馈'
        elif positive > negative:
            outcome = '明确反馈偏正向'
        elif negative > positive:
            outcome = '可能需要调整节奏'
        else:
            outcome = '反馈暂时均衡'
        periods.append({
            'kind': kind, 'label': label, 'enabled': cfg['tasks'].get(kind) is True,
            'generated': generated, 'feedbackCount': len(rows), 'counts': counts,
            'helpedCount': positive, 'completedCount': counts['done'],
            'negativeCount': negative, 'outcome': outcome,
        })
        if cfg['tasks'].get(kind) and len(rows) >= 3 and negative >= 2 and negative > positive:
            suggestion_id = 'routine-effect:disable:%s:%d:%d' % (kind, len(rows), negative)
            recommendations.append({
                'id': suggestion_id, 'kind': kind, 'label': label,
                'action': 'disable_task',
                'title': '建议暂时关闭%s' % label,
                'reason': '%d 次明确反馈中，%d 次选择“少一点”或“不相关”，正向反馈 %d 次。' % (
                    len(rows), negative, positive),
                'requiresConfirmation': True,
                'reversible': True,
            })

    actions = [row for row in (data.get('routine_effect_actions') or []) if isinstance(row, dict)]
    active_actions = [row for row in actions if not row.get('undoneAt')]
    totals = {
        'generated': len(receipts),
        'feedbackCount': len(feedback),
        'helpedCount': sum(1 for row in feedback if row.get('signal') in {'helpful', 'done'}),
        'completedCount': sum(1 for row in feedback if row.get('signal') == 'done'),
        'negativeCount': sum(1 for row in feedback if row.get('signal') in {'too_frequent', 'irrelevant'}),
    }
    return {
        'schema': 1, 'totals': totals, 'periods': periods,
        'recommendations': recommendations,
        'activeActions': active_actions[-5:],
        'basis': 'explicit-feedback-only',
        'measurementBoundary': ('只统计用户明确选择的“有用、已完成、少一点、不相关”；'
                                '未反馈、打开、停留时间和页面浏览均不计为负面或完成。'),
        'automaticChanges': False,
        'automaticTradingActions': False,
    }


def mutate_routine_effect(action, suggestion_id=None, action_id=None, confirmed=False):
    clean_action = str(action or '').strip()
    if clean_action == 'apply_suggestion' and confirmed is not True:
        raise ValueError('必须由用户明确确认后才能调整主动服务节奏')
    with _profile_lock:
        current = _read_profile_unlocked()
        data = current['data']
        cfg = normalize_routine_config(data.get('market_routine'))
        history = [row for row in (data.get('routine_effect_actions') or [])
                   if isinstance(row, dict)]
        now = now_bj().isoformat(timespec='seconds')
        if clean_action == 'apply_suggestion':
            status = routine_effectiveness_status(data)
            suggestion = next((row for row in status['recommendations']
                               if row.get('id') == str(suggestion_id or '')), None)
            if not suggestion or suggestion.get('action') != 'disable_task':
                raise ValueError('该节奏建议已失效，请刷新后重试')
            kind = suggestion['kind']
            previous = cfg['tasks'].get(kind) is True
            cfg['tasks'][kind] = False
            cfg['enabled'] = any(cfg['tasks'].values())
            if not cfg['enabled']:
                cfg['enabled_at'] = None
            record = {
                'id': 'routine-effect-action:%d' % int(time.time() * 1000),
                'suggestionId': suggestion['id'], 'kind': kind,
                'label': suggestion['label'], 'action': 'disable_task',
                'previousEnabled': previous, 'appliedAt': now,
                'reason': suggestion['reason'], 'undoneAt': None,
            }
            history.append(record)
        elif clean_action == 'undo':
            requested = str(action_id or '').strip()
            record = next((row for row in reversed(history)
                          if row.get('id') == requested and not row.get('undoneAt')), None)
            if not record:
                raise ValueError('没有找到可撤销的节奏调整')
            kind = record.get('kind')
            later = next((row for row in history if row.get('kind') == kind
                          and not row.get('undoneAt') and str(row.get('appliedAt') or '')
                          > str(record.get('appliedAt') or '')), None)
            if later:
                raise ValueError('该时段已有更新的调整，请先处理最新记录')
            cfg['tasks'][kind] = record.get('previousEnabled') is True
            cfg['enabled'] = any(cfg['tasks'].values())
            if cfg['enabled'] and not cfg.get('enabled_at'):
                cfg['enabled_at'] = now
            record['undoneAt'] = now
        else:
            raise ValueError('不支持的服务效果操作')
        data['market_routine'] = cfg
        data['routine_effect_actions'] = history[-PROFILE_LIST_LIMITS['routine_effect_actions']:]
        saved = _write_profile_unlocked(current)
    _routine_wake.set()
    return saved, routine_effectiveness_status(saved['data'])


def _journal_has_date(rows, data_date):
    compact = str(data_date or '').replace('-', '')
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        value = str(row.get('date') or row.get('dataDate') or row.get('data_date') or '')
        if value.replace('-', '') == compact:
            return True
    return False


def build_routine_attention(kind, current=None, emotion_loader=None):
    now = (current or now_bj()).astimezone(BJC)
    profile = load_profile().get('data') or {}
    routine_config = normalize_routine_config(profile.get('market_routine'))
    created = int(now.timestamp() * 1000)
    day = now.strftime('%Y-%m-%d')
    common = {
        'id': 'routine:%s:%s' % (kind, day),
        'fingerprint': 'routine:%s:%s' % (kind, day),
        'kind': 'routine',
        'priority': 'medium',
        'delivery': routine_config.get('delivery') or 'digest',
        'createdAt': created,
        'expiresAt': created + ({'pre_market': 8, 'intraday': 4, 'close_review': 36}.get(kind, 24)
                                * 60 * 60 * 1000),
        'readAt': None,
        'routineKind': kind,
        'serviceDate': day,
    }
    if kind == 'pre_market':
        snapshots = load_history()
        latest = snapshots[-1] if snapshots else {}
        pending = sum(1 for row in (profile.get('alerts') or [])
                      if isinstance(row, dict) and not row.get('triggered'))
        watched = len(profile.get('watchlist') or [])
        data_date = latest.get('date') or None
        if latest:
            detail = ('上一交易日 %s：情绪 %s°，%s；%d 只自选、%d 条待触发提醒。'
                      '先核对隔夜信息与数据时点，再形成今日观察清单。' % (
                          data_date, latest.get('temp', '--'), latest.get('phase', '阶段待确认'),
                          watched, pending))
        else:
            detail = ('尚无可用收盘快照；已发现 %d 只自选、%d 条待触发提醒。'
                      '请先检查数据源，再建立今日观察清单。' % (watched, pending))
        return dict(common, title='盘前研究清单已准备', detail=detail,
                    reason='你已授权深脉在工作日盘前整理研究任务', page='overview',
                    dataDate=data_date, degraded=not bool(latest),
                    evidence='最近收盘快照 + 本机自选与提醒；不把工作日等同于已确认交易日')

    loader = emotion_loader or assemble_emotion
    payload = loader(kind == 'close_review')
    engine = payload.get('engine') or {}
    raw = engine.get('raw') or {}
    data_date = payload.get('date') or engine.get('date') or None
    same_day = data_date == day
    degraded = bool(engine.get('degraded') or not same_day)
    temp = engine.get('temp')
    phase = engine.get('phase') or '阶段待确认'
    temp_text = '%s°' % temp if temp is not None else '温度待确认'
    breadth = payload.get('breadth') or {}
    structure = '涨停 %s / 跌停 %s / 炸板 %s；上涨 %s / 下跌 %s' % (
        raw.get('zt', '--'), raw.get('dt', '--'), raw.get('zb', '--'),
        breadth.get('up', raw.get('up', '--')), breadth.get('down', raw.get('down', '--')))
    quality = ('最新可用数据日为 %s，并非今日；不生成当日方向结论。' % (data_date or '待确认')
               if not same_day else ('数据受限，先修复数据源；' if degraded else ''))
    if kind == 'intraday':
        title = ('盘中结构检查：%s · %s' % (phase, temp_text)
                 if same_day else '盘中数据尚未更新')
        return dict(common, title=title,
                    detail='%s%s。数据日 %s；只提示结构变化，不追逐分时噪声。' % (
                        quality, structure, data_date or '待确认'),
                    reason='你已授权深脉在盘中形成一次结构检查',
                    page='emotion' if same_day else 'datasrc',
                    dataDate=data_date, degraded=degraded,
                    evidence='情绪引擎聚合快照；事实与推断需在详情页分开核对')

    has_journal = same_day and _journal_has_date(profile.get('journal') or [], data_date)
    journal_text = (('今日复盘已保存，建议核对反证条件与明日观察点。' if has_journal
                     else '今日复盘尚未保存，建议补充判断、反证条件与明日观察点。')
                    if same_day else '未确认今日存在新收盘数据，因此不催写当日复盘。')
    title = ('收盘复盘：%s · %s' % (phase, temp_text)
             if same_day else '收盘数据尚未更新')
    return dict(common, title=title,
                detail='%s%s。数据日 %s；%s' % (quality, structure, data_date or '待确认', journal_text),
                reason='你已授权深脉在收盘后整理复盘任务',
                page='strategy' if same_day else 'datasrc',
                dataDate=data_date, degraded=degraded, journalSaved=has_journal,
                evidence='收盘后情绪快照 + 本机复盘记录；不构成投资建议')


def _routine_trial_fingerprint(value):
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True,
                     separators=(',', ':')).encode('utf-8')
    return hashlib.sha256(raw).hexdigest()


def preview_routine_trial(kind, current=None, emotion_loader=None):
    """Build one real routine output without saving, delivering or authorizing anything."""
    clean_kind = str(kind or '').strip()
    if clean_kind not in ROUTINE_LABELS:
        raise ValueError('请选择盘前、盘中或收盘服务进行试运行')
    now = (current or now_bj()).astimezone(BJC)
    before = load_profile()
    item = build_routine_attention(clean_kind, now, emotion_loader)
    after = load_profile()
    if int(before.get('revision') or 0) != int(after.get('revision') or 0):
        raise ValueError('试运行期间用户档案已变化，请重新试一次')
    data = after.get('data') or {}
    config = normalize_routine_config(data.get('market_routine'))
    proposed_config = dict(config, tasks=dict(config.get('tasks') or {}), delivery='center_only')
    proposed_config['tasks'][clean_kind] = True
    proposed_config['enabled'] = True
    next_service = next_routine_service(now, proposed_config, data)
    output = {
        key: item.get(key) for key in (
            'title', 'detail', 'dataDate', 'degraded', 'evidence', 'page',
            'journalSaved', 'serviceDate') if key in item
    }
    output_fingerprint = _routine_trial_fingerprint(output)
    created_epoch = time.time()
    trial_id = 'routine-trial:' + secrets.token_urlsafe(18)
    result = {
        'schema': 1,
        'trialId': trial_id,
        'routineKind': clean_kind,
        'routineLabel': ROUTINE_LABELS[clean_kind],
        'profileRevision': int(after.get('revision') or 0),
        'createdAt': int(created_epoch * 1000),
        'expiresAt': int((created_epoch + ROUTINE_TRIAL_TTL_SECONDS) * 1000),
        'noWrite': True,
        'noDelivery': True,
        'alreadyActive': config.get('tasks', {}).get(clean_kind) is True,
        'output': output,
        'outputFingerprint': output_fingerprint,
        'generator': 'same-local-routine-generator',
        'proposedAuthorization': {
            'delivery': 'center_only',
            'deliveryLabel': '仅进入提醒中心',
            'nextRunAt': next_service.get('at') if next_service else None,
            'nextRunLabel': next_service.get('label') if next_service else ROUTINE_LABELS[clean_kind],
            'continuesWhenPageClosed': True,
            'stopsWhenLocalServiceStops': True,
        },
        'boundary': ('试运行只读取当前已授权数据并复用真实服务生成器；不会写入提醒、回执或设置，'
                     '不会发送 Windows 或墨水屏通知。持续开启后，深脉可自行整理和压缩表述，'
                     '但不能扩大来源、修改自选、改变时段、开启设备投递或执行交易。'),
    }
    stored = dict(result, createdEpoch=created_epoch)
    with _routine_trial_lock:
        expired = [key for key, row in _routine_trials.items()
                   if created_epoch - float(row.get('createdEpoch') or 0) > ROUTINE_TRIAL_TTL_SECONDS]
        for key in expired:
            _routine_trials.pop(key, None)
        if len(_routine_trials) >= 100:
            _routine_trials.clear()
        _routine_trials[trial_id] = stored
    return result


def confirm_routine_trial(trial_id, expected_revision=None, confirmed=False,
                          parent_plan_id=None, client_request_id=None):
    """Authorize one trial step and advance the same parent service action plan."""
    if confirmed is not True:
        raise ValueError('必须看过试运行结果并明确确认后才能持续开启')
    trial_id = str(trial_id or '').strip()[:160]
    parent_plan_id = str(parent_plan_id or '').strip()[:120] or None
    client_request_id = str(client_request_id or '').strip()[:100] or None
    if parent_plan_id and not client_request_id:
        raise ValueError('服务行动单试运行需要请求标识')

    def replay_from(profile):
        if not client_request_id:
            return None
        data = profile.get('data') or {}
        existing = next((row for row in reversed(data.get('routine_authorization_receipts') or [])
                         if isinstance(row, dict)
                         and row.get('clientRequestId') == client_request_id), None)
        if not existing:
            return None
        if (existing.get('trialId') != trial_id
                or (existing.get('parentPlanId') or None) != parent_plan_id):
            raise ValueError('这个请求标识已经用于另一项试运行授权')
        plan = next((row for row in data.get('chat_action_plans') or []
                     if isinstance(row, dict) and row.get('id') == parent_plan_id), None)
        return profile, existing, _chat_plan_public(plan) if plan else None

    replay = replay_from(load_profile())
    if replay:
        saved, receipt, public_plan = replay
        return {'profileRevision': int(saved.get('revision') or 0),
                'routine': market_routine_status(), 'authorizationReceipt': receipt,
                'plan': public_plan, 'replayed': True}

    with _routine_trial_lock:
        trial = _routine_trials.pop(trial_id, None)
    if not trial:
        replay = replay_from(load_profile())
        if replay:
            saved, receipt, public_plan = replay
            return {'profileRevision': int(saved.get('revision') or 0),
                    'routine': market_routine_status(), 'authorizationReceipt': receipt,
                    'plan': public_plan, 'replayed': True}
        raise ValueError('试运行凭证不存在或已经使用，请重新试一次')
    if time.time() - float(trial.get('createdEpoch') or 0) > ROUTINE_TRIAL_TTL_SECONDS:
        raise ValueError('试运行结果已过期，请用当前数据重新试一次')
    kind = str(trial.get('routineKind') or '')
    if kind not in ROUTINE_LABELS:
        raise ValueError('试运行服务类型无效')
    expected = int(trial.get('profileRevision') or 0)
    if expected_revision is not None and int(expected_revision) != expected:
        raise ValueError('试运行档案版本不一致，请重新试一次')
    now = now_bj()
    public_plan = None
    action_receipt = None
    with _profile_lock:
        current = _read_profile_unlocked()
        replay = replay_from(current)
        if replay:
            saved, receipt, public_plan = replay
        else:
            if int(current.get('revision') or 0) != expected:
                raise ValueError('用户档案已变化，请重新试一次再确认')
            data = current.setdefault('data', {})
            plans = [row for row in (data.get('chat_action_plans') or [])
                     if isinstance(row, dict)]
            parent_index = next((index for index, row in enumerate(plans)
                                 if row.get('id') == parent_plan_id), -1)
            parent = plans[parent_index] if parent_index >= 0 else None
            if parent_plan_id:
                if (not parent or (parent.get('action') or {}).get('type') != 'service_configure'):
                    raise ValueError('原服务行动单不存在，请重新提出安排')
                if parent.get('status') != 'trial_required':
                    raise ValueError('原服务行动单当前不需要这次试运行')
                expires = _chat_iso(parent.get('expiresAt'))
                if not expires or now > expires:
                    raise ValueError('原服务行动单已过期，请重新提出安排')
                if (parent.get('action') or {}).get('trialKind') != kind:
                    raise ValueError('试运行类型与原服务行动单不一致')
                if _service_plan_scope_fingerprint(data) != parent.get('scopeFingerprint'):
                    raise ValueError('主动服务设置已变化，请重新核对原安排')
            config = normalize_routine_config(data.get('market_routine'))
            if config.get('tasks', {}).get(kind) is True:
                raise ValueError('%s已经持续开启' % ROUTINE_LABELS[kind])
            config['tasks'][kind] = True
            config['enabled'] = True
            config['delivery'] = 'center_only'
            config['enabled_at'] = config.get('enabled_at') or now.isoformat(timespec='seconds')
            created = int(now.timestamp() * 1000)
            receipt = {
                'id': 'routine-authorization:' + secrets.token_urlsafe(14),
                'action': 'enabled_after_trial', 'status': 'active',
                'routineKind': kind, 'routineLabel': ROUTINE_LABELS[kind],
                'delivery': 'center_only', 'trialId': trial_id,
                'trialOutputFingerprint': str(trial.get('outputFingerprint') or '')[:80],
                'createdAt': created, 'clientRequestId': client_request_id,
                'parentPlanId': parent_plan_id,
                'boundary': '持续服务仅进入提醒中心；关闭网页后继续，关闭本机服务即停止。',
            }
            authorization_receipts = [row for row in
                                      (data.get('routine_authorization_receipts') or [])
                                      if isinstance(row, dict)]
            authorization_receipts.append(receipt)
            data['market_routine'] = config
            data['routine_authorization_receipts'] = authorization_receipts[
                -PROFILE_LIST_LIMITS['routine_authorization_receipts']:]

            if parent:
                updated = parse_service_intent((parent.get('action') or {}).get('text'), data)
                changes = updated.get('changes') or []
                remaining_trials = [row for row in changes
                                    if str(row.get('field') or '').startswith('marketRoutine.tasks.')
                                    and row.get('from') is False and row.get('to') is True]
                clean_action = parent.setdefault('action', {})
                clean_action.update({
                    'text': updated.get('input'), 'understood': updated.get('understood') or [],
                    'unresolved': updated.get('unresolved') or [], 'changes': changes,
                })
                clean_action.pop('trialKind', None)
                authorized = list(dict.fromkeys((parent.get('authorizedKinds') or []) + [kind]))
                parent['authorizedKinds'] = authorized
                parent['servicePatch'] = updated.get('patch') or {}
                parent['scopeFingerprint'] = _service_plan_scope_fingerprint(data)
                parent['expiresAt'] = (now + timedelta(seconds=CHAT_ACTION_PLAN_TTL_SECONDS)).isoformat(timespec='seconds')
                parent['profileRevision'] = int(current.get('revision') or 0) + 1
                parent['failure'] = None
                contract = parent.setdefault('contract', {})
                contract['trialRequired'] = bool(remaining_trials)
                contract['requiresExplicitConfirmation'] = bool(changes and not remaining_trials)
                if remaining_trials:
                    clean_action['trialKind'] = str(remaining_trials[0]['field']).split('.')[-1]
                    parent['status'] = 'trial_required'
                    parent['requiresConfirmation'] = False
                    parent['reversible'] = False
                    parent['detail'] = ('已完成 %d 项真实试运行授权；还需继续试运行“%s”。整句仍由同一行动单管理。'
                                        % (len(authorized), ROUTINE_LABELS[clean_action['trialKind']]))
                elif changes:
                    parent['status'] = 'pending'
                    parent['requiresConfirmation'] = True
                    parent['reversible'] = True
                    parent['detail'] = ('已完成 %d 项真实试运行授权；确认后应用其余 %d 项设置。整句可在回执期限内一起撤销。'
                                        % (len(authorized), len(changes)))
                else:
                    parent['status'] = 'executed'
                    parent['requiresConfirmation'] = False
                    parent['reversible'] = True
                    parent['executedAt'] = now.isoformat(timespec='seconds')
                    parent['undoUntil'] = (now + timedelta(seconds=CHAT_ACTION_UNDO_TTL_SECONDS)).isoformat(timespec='seconds')
                    parent['afterFingerprint'] = _service_plan_scope_fingerprint(data)
                    summary = '主动服务整句安排已完成；首次授权仅进入提醒中心'
                    chat_receipt = {
                        'id': 'car_' + secrets.token_urlsafe(14), 'planId': parent_plan_id,
                        'kind': 'execute', 'status': 'executed', 'at': parent['executedAt'],
                        'summary': summary, 'reversible': True,
                        'undoUntil': parent['undoUntil'], 'scope': _service_plan_scope(data),
                    }
                    parent['receiptId'] = chat_receipt['id']
                    chat_receipts = [row for row in (data.get('chat_action_receipts') or [])
                                     if isinstance(row, dict)]
                    chat_receipts.append(chat_receipt)
                    data['chat_action_receipts'] = chat_receipts[-PROFILE_LIST_LIMITS['chat_action_receipts']:]
                    parent['detail'] = '整句安排已完成；可在回执期限内撤销本轮涉及的全部设置。'
                    action_receipt = _chat_receipt_public(chat_receipt)
                plans[parent_index] = parent
                data['chat_action_plans'] = plans[-PROFILE_LIST_LIMITS['chat_action_plans']:]
                public_plan = _chat_plan_public(parent)
            saved = _write_profile_unlocked(current)
    _routine_wake.set()
    return {'profileRevision': int(saved.get('revision') or 0),
            'routine': market_routine_status(), 'authorizationReceipt': receipt,
            'plan': public_plan, 'actionReceipt': action_receipt, 'replayed': False}


def commit_routine_attention(item, authorization_claim=None, current=None, return_state=False):
    """Publish at most one item per service kind and calendar date."""
    if not isinstance(item, dict) or not item.get('id'):
        raise ValueError('routine attention item is required')
    item_id = str(item['id'])[:160]
    now = (current or now_bj()).astimezone(BJC)
    with _profile_lock:
        current = _read_profile_unlocked()
        if authorization_claim and (
                item_id != authorization_claim.get('receiptId')
                or str(item.get('routineKind') or '') != authorization_claim.get('kind')
                or str(item.get('serviceDate') or '') != authorization_claim.get('serviceDate')):
            result = {'state': 'discarded_invalid_authorization_claim', 'published': 0}
            return result if return_state else False
        if authorization_claim and not _routine_claim_is_current(
                current.get('data') or {}, authorization_claim, now):
            result = {'state': 'discarded_after_authorization_change', 'published': 0}
            return result if return_state else False
        skips = [row for row in (current['data'].get('routine_skips') or [])
                 if isinstance(row, dict)]
        if authorization_claim and any(
                row.get('id') == authorization_claim.get('receiptId') for row in skips):
            result = {'state': 'discarded_after_user_skip', 'published': 0}
            return result if return_state else False
        receipts = [row for row in (current['data'].get('routine_receipts') or [])
                    if isinstance(row, dict)]
        if any(row.get('id') == item_id for row in receipts):
            result = {'state': 'completed_window', 'published': 0}
            return result if return_state else False
        inbox = [row for row in (current['data'].get('attention_inbox') or [])
                 if isinstance(row, dict) and row.get('id') != item_id]
        clean = json.loads(json.dumps(item, ensure_ascii=False))
        clean['id'] = item_id
        inbox.append(clean)
        receipts.append({
            'id': item_id,
            'kind': clean.get('routineKind'),
            'serviceDate': clean.get('serviceDate'),
            'dataDate': clean.get('dataDate'),
            'createdAt': clean.get('createdAt'),
        })
        current['data']['attention_inbox'] = inbox[-PROFILE_LIST_LIMITS['attention_inbox']:]
        current['data']['routine_receipts'] = receipts[-PROFILE_LIST_LIMITS['routine_receipts']:]
        _write_profile_unlocked(current)
        result = {'state': 'published', 'published': 1}
        return result if return_state else True


def process_market_routine_once(current=None, emotion_loader=None):
    now = (current or now_bj()).astimezone(BJC)
    cfg = load_routine_config()
    kind = _routine_due_kind(now)
    if not cfg['enabled']:
        return {'state': 'disabled', 'published': 0, 'kind': None}
    if _routine_is_paused(cfg, now):
        return {'state': 'paused', 'published': 0, 'kind': kind}
    if not kind or not cfg['tasks'].get(kind):
        return {'state': 'waiting', 'published': 0, 'kind': kind}
    receipt_id = 'routine:%s:%s' % (kind, now.strftime('%Y-%m-%d'))
    if receipt_id in _routine_receipt_ids():
        return {'state': 'completed_window', 'published': 0, 'kind': kind}
    claim = _routine_authorization_claim(cfg, kind, now)
    item = build_routine_attention(kind, now, emotion_loader)
    outcome = commit_routine_attention(
        item, authorization_claim=claim, current=now, return_state=True)
    published = int(outcome.get('published') or 0)
    return {'state': outcome.get('state') or 'completed_window',
            'published': published, 'kind': kind, 'item': item if published else None}


def market_routine_status(current=None):
    now = (current or now_bj()).astimezone(BJC)
    cfg = load_routine_config()
    profile = load_profile().get('data') or {}
    due = _routine_due_kind(now)
    calendar = market_calendar_info(now)
    today = now.strftime('%Y-%m-%d')
    completed = [row.get('kind') for row in (profile.get('routine_receipts') or [])
                 if isinstance(row, dict) and row.get('serviceDate') == today]
    skipped = [row.get('kind') for row in (profile.get('routine_skips') or [])
               if isinstance(row, dict) and row.get('serviceDate') == today]
    authorization_receipts = [row for row in (profile.get('routine_authorization_receipts') or [])
                              if isinstance(row, dict)]
    latest_service_action = None
    service_plan_ids = [row.get('id') for row in reversed(profile.get('chat_action_plans') or [])
                        if isinstance(row, dict) and row.get('id')
                        and (row.get('action') or {}).get('type') == 'service_configure'][:50]
    if service_plan_ids:
        projected = chat_action_status(service_plan_ids, now).get('plans') or []
        latest_service_action = next((row for row in projected
                                      if row.get('status') in {'pending', 'trial_required'}), None)
        if latest_service_action is None:
            latest_service_action = next((row for row in projected
                                          if row.get('status') == 'executed'
                                          and row.get('reversible')
                                          and _chat_iso(row.get('undoUntil'))
                                          and now <= _chat_iso(row.get('undoUntil'))), None)
    next_service = next_routine_service(now, cfg, profile)
    with _routine_lock:
        runtime = dict(_routine_runtime)
    state = runtime.get('state') or 'disabled'
    if not cfg['enabled']:
        state = 'disabled'
    elif _routine_is_paused(cfg, now):
        state = 'paused'
    elif not calendar.get('is_trade_date'):
        state = 'non_trading_day'
    elif due and cfg['tasks'].get(due) and due in completed:
        state = 'completed_window'
    elif due and cfg['tasks'].get(due):
        state = 'due'
    elif state not in ('error',):
        state = 'waiting'
    return {
        'config': cfg,
        'runtime': dict(runtime, state=state,
                        next_service_at=next_service.get('at') if next_service else None),
        'due_kind': due,
        'completed_today': completed,
        'skipped_today': skipped,
        'next_service': next_service,
        'timeline': routine_timeline(now, cfg, profile),
        'authorization': {
            'delivery': cfg.get('delivery') or 'digest',
            'deliveryLabel': ('仅进入提醒中心' if cfg.get('delivery') == 'center_only'
                              else '按提醒偏好投递'),
            'latestReceipt': authorization_receipts[-1] if authorization_receipts else None,
        },
        'latestServiceAction': latest_service_action,
        'effectiveness': routine_effectiveness_status(profile),
        'calendar': calendar,
        'service_continues_when_page_closed': True,
        'service_stops_when_local_server_stops': True,
        'calendar_note': ('按北京时间与%s运行；每条提醒明确数据日，旧快照不会冒充当日行情。'
                          % calendar.get('basis', '交易日历')),
    }


def _market_routine_loop():
    with _routine_lock:
        _routine_runtime['thread_running'] = True
    while not _routine_stop.is_set():
        checked_at = now_bj()
        wait_seconds = 30
        try:
            result = process_market_routine_once(checked_at)
            next_service = next_routine_service(checked_at)
            with _routine_lock:
                _routine_runtime.update(
                    state=result['state'],
                    last_check_at=checked_at.isoformat(timespec='seconds'),
                    last_run_at=(checked_at.isoformat(timespec='seconds')
                                 if result.get('published') else _routine_runtime.get('last_run_at')),
                    last_run_kind=(result.get('kind')
                                   if result.get('published') else _routine_runtime.get('last_run_kind')),
                    next_service_at=next_service.get('at') if next_service else None,
                    last_error=None,
                    checks=int(_routine_runtime.get('checks') or 0) + 1,
                    published_count=int(_routine_runtime.get('published_count') or 0)
                    + int(result.get('published') or 0),
                )
        except Exception as exc:
            with _routine_lock:
                _routine_runtime.update(state='error', last_check_at=checked_at.isoformat(timespec='seconds'),
                                        last_error=str(exc)[:240])
        _routine_wake.wait(wait_seconds)
        _routine_wake.clear()
    with _routine_lock:
        _routine_runtime.update(thread_running=False, state='stopped', next_service_at=None)


def start_market_routine():
    global _routine_thread
    if _routine_thread and _routine_thread.is_alive():
        return
    _routine_stop.clear()
    _routine_thread = threading.Thread(target=_market_routine_loop,
                                       name='deeppulse-market-routine', daemon=True)
    _routine_thread.start()


def stop_market_routine():
    _routine_stop.set()
    _routine_wake.set()
    thread = _routine_thread
    if thread and thread.is_alive():
        thread.join(timeout=3)


# ---------------------------------------------------------------- 事件影响雷达（单独授权、透明规则、跨端主动服务）

_event_service_lock = threading.Lock()
_event_service_stop = threading.Event()
_event_service_wake = threading.Event()
_event_service_thread = None
_ai_research_stop = threading.Event()
_ai_research_wake = threading.Event()
_ai_research_thread = None
_event_service_runtime = {
    'thread_running': False,
    'state': 'disabled',
    'last_check_at': None,
    'last_success_at': None,
    'next_check_at': None,
    'last_error': None,
    'checks': 0,
    'published_count': 0,
    'latest_summary': None,
    'last_evidence_check_at': None,
    'last_evidence_error': None,
    'evidence_checks': 0,
    'evidence_candidates': 0,
}

HYPOTHESIS_EVIDENCE_INTERVAL_SECONDS = 900


def normalize_event_service_config(value=None):
    source = value if isinstance(value, dict) else {}
    scopes = source.get('scopes') if isinstance(source.get('scopes'), dict) else {}
    try:
        interval = int(source.get('interval_seconds', source.get('intervalSeconds', 300)))
    except (TypeError, ValueError):
        interval = 300
    delivery = str(source.get('delivery') or 'digest')
    return {
        'enabled': source.get('enabled') is True,
        'scopes': {
            'macro': scopes.get('macro') is not False,
            'market_news': scopes.get('market_news', scopes.get('marketNews')) is not False,
        },
        'watchlist_link': source.get('watchlist_link', source.get('watchlistLink')) is not False,
        'delivery': delivery if delivery in ('digest', 'center_only') else 'digest',
        'interval_seconds': max(180, min(1800, interval)),
        'enabled_at': str(source.get('enabled_at') or source.get('enabledAt') or '')[:40] or None,
        'consent_version': 'event-impact-v1' if source.get('enabled') is True else None,
    }


def load_event_service_config():
    profile = load_profile().get('data') or {}
    return normalize_event_service_config(profile.get('event_service'))


def _event_service_authorization_claim(profile_data):
    data = profile_data if isinstance(profile_data, dict) else {}
    cfg = normalize_event_service_config(data.get('event_service'))
    watch_fingerprint = (_chat_watch_fingerprint(data.get('watchlist'))
                         if cfg['watchlist_link'] else None)
    return {
        'scopeFingerprint': _chat_hash({
            'enabled': cfg['enabled'],
            'scopes': cfg['scopes'],
            'watchlistLink': cfg['watchlist_link'],
            'watchlistFingerprint': watch_fingerprint,
            'delivery': cfg['delivery'],
            'enabledAt': cfg.get('enabled_at'),
        }),
    }


def save_event_service_config(value):
    cfg = normalize_event_service_config(value)
    previous = load_event_service_config()
    if cfg['enabled'] and not previous['enabled']:
        cfg['enabled_at'] = now_bj().isoformat(timespec='seconds')
    elif not cfg['enabled']:
        cfg['enabled_at'] = None
        cfg['consent_version'] = None
    saved = save_profile({'event_service': cfg})
    _event_service_wake.set()
    return saved


def _frame_records(frame):
    if frame is None:
        return []
    try:
        return frame.to_dict(orient='records')
    except Exception:
        return []


def akshare_macro_event_rows(day):
    module = load_akshare()
    if module is None:
        raise RuntimeError('AKShare 未安装或导入失败')
    result = {'calendar': [], 'corroboration': [], 'errors': []}
    for name, key in (('macro_info_ws', 'calendar'), ('news_economic_baidu', 'corroboration')):
        if not hasattr(module, name):
            result['errors'].append('%s 接口不可用' % name)
            continue
        started = time.monotonic()
        try:
            frame = getattr(module, name)(date=day)
            result[key] = _frame_records(frame)
            _record_source('akshare:' + name, True, (time.monotonic() - started) * 1000)
        except Exception as exc:
            _record_source('akshare:' + name, False, (time.monotonic() - started) * 1000, exc)
            result['errors'].append('%s: %s' % (name, str(exc)[:140]))
    return result


def collect_event_impact(current=None, profile_data=None, macro_loader=None, news_loader=None,
                         stock_loader=None):
    now = (current or now_bj()).astimezone(BJC)
    profile = profile_data if isinstance(profile_data, dict) else (load_profile().get('data') or {})
    cfg = normalize_event_service_config(profile.get('event_service'))
    base = {
        'enabled': cfg['enabled'], 'config': cfg,
        'authorization': {
            'required': True, 'granted': cfg['enabled'],
            'grantedAt': cfg.get('enabled_at'),
            'scope': [key for key, value in cfg['scopes'].items() if value],
            'statement': '仅在用户明确开启后读取宏观日历和市场快讯；不会连接交易账户或自动下单。',
        },
        'serviceContinuesWhenPageClosed': True,
        'serviceStopsWhenLocalServerStops': True,
    }
    if not cfg['enabled']:
        return dict(base, state='disabled', impact={
            'modelVersion': EVENT_IMPACT_MODEL_VERSION,
            'dataDate': now.strftime('%Y-%m-%d'), 'generatedAt': None,
            'summary': {'events': 0, 'linkedEvents': 0, 'watchMatches': 0, 'highImportance': 0},
            'items': [],
            'method': {'relation': 'rule-based-sensitivity', 'causal': False,
                       'statement': '尚未授权，未访问事件数据源。'},
        }, sources=[], errors=[])
    if build_event_impact is None:
        return dict(base, state='error', impact=None, sources=[],
                    errors=['事件影响模型不可用'])
    day = now.strftime('%Y%m%d')
    errors = []
    macro = {'calendar': [], 'corroboration': [], 'errors': []}
    if cfg['scopes']['macro']:
        try:
            loader = macro_loader or (lambda d: cached(
                'event_macro_' + d, 15 * 60, lambda: akshare_macro_event_rows(d)))
            macro = loader(day)
            errors.extend(macro.get('errors') or [])
        except Exception as exc:
            errors.append('AKShare 宏观日历: %s' % str(exc)[:160])
    market_rows = []
    if cfg['scopes']['market_news']:
        try:
            loader = news_loader or (lambda: cached('news', 90, em_news))
            market_rows = loader() or []
        except Exception as exc:
            errors.append('市场快讯: %s' % str(exc)[:160])
    try:
        catalog_loader = stock_loader or (lambda: cached('all_stocks', 2 * 3600, em_all_stocks))
        catalog = catalog_loader() if cfg['watchlist_link'] else []
    except Exception as exc:
        catalog = []
        errors.append('自选行业目录: %s' % str(exc)[:160])
    observed = now.isoformat(timespec='seconds')
    impact = build_event_impact(
        macro.get('calendar') or [], macro.get('corroboration') or [], market_rows,
        profile.get('watchlist') if cfg['watchlist_link'] else [], catalog,
        data_date=now.strftime('%Y-%m-%d'), observed_at=observed)
    sources = []
    if macro.get('calendar'):
        sources.append({'id': 'akshare:macro_info_ws', 'name': 'AKShare·华尔街见闻宏观日历',
                        'tier': 'enrichment', 'observedAt': observed})
    if macro.get('corroboration'):
        sources.append({'id': 'akshare:news_economic_baidu', 'name': 'AKShare·百度全球宏观事件',
                        'tier': 'enrichment', 'observedAt': observed})
    if market_rows:
        sources.append({'id': 'eastmoney:news', 'name': '东方财富快讯',
                        'tier': 'market', 'observedAt': observed})
    state = 'ok' if sources and not errors else ('degraded' if sources else 'unavailable')
    return dict(base, state=state, impact=impact, sources=sources, errors=errors[:6])


def commit_event_attention(snapshot, limit=3, authorization_claim=None, return_state=False):
    """Atomically publish new, relevant event paths and remember delivery receipts."""
    if not isinstance(snapshot, dict) or not snapshot.get('enabled'):
        result = {'state': 'disabled', 'published': 0}
        return result if return_state else 0
    impact = snapshot.get('impact') or {}
    candidates = []
    for row in impact.get('items') or []:
        event = row.get('event') or {}
        watches = row.get('watchlist') or []
        has_market_basis = bool(row.get('sectors')) and (event.get('importance') or 0) >= 3
        if watches or has_market_basis:
            candidates.append(row)
    published = 0
    changed = False
    timestamp = int(time.time() * 1000)
    with _profile_lock:
        current = _read_profile_unlocked()
        current_data = current.get('data') or {}
        current_cfg = normalize_event_service_config(current_data.get('event_service'))
        if not current_cfg['enabled']:
            result = {'state': ('discarded_after_authorization_change'
                                if authorization_claim else 'disabled'), 'published': 0}
            return result if return_state else 0
        if authorization_claim and (
                _event_service_authorization_claim(current_data).get('scopeFingerprint')
                != authorization_claim.get('scopeFingerprint')):
            result = {'state': 'discarded_after_authorization_change', 'published': 0}
            return result if return_state else 0
        relevance_controls = _event_relevance_controls(current['data'], now_ms=timestamp)
        receipts = [row for row in (current['data'].get('event_receipts') or [])
                    if isinstance(row, dict)]
        receipt_ids = {str(row.get('id') or '') for row in receipts}
        inbox = [row for row in (current['data'].get('attention_inbox') or [])
                 if isinstance(row, dict)]
        cfg = current_cfg
        for row in candidates:
            if published >= max(1, min(int(limit or 3), 5)):
                break
            event = row.get('event') or {}
            item_id = 'event:' + str(event.get('id') or '')[:40]
            if item_id in receipt_ids:
                continue
            original_watches = [item for item in (row.get('watchlist') or []) if isinstance(item, dict)]
            topic_id, topic_label = (classify_attention_topic(
                event.get('title'), row.get('sectors') or [])
                if classify_attention_topic is not None else ('market', '市场动态'))
            watches = []
            relevance_decisions = []
            center_only_codes = set()
            for watch in original_watches:
                code = str(watch.get('code') or '')
                match_type = str(watch.get('match') or '')
                control = next((item for item in relevance_controls
                                if str(item.get('targetCode') or '') == code
                                and item.get('topicId') == topic_id), None)
                # Direct company/code mentions remain visible regardless of a past
                # indirect-association preference.
                if not control or match_type == 'direct':
                    watches.append(watch)
                    continue
                decision = {
                    'controlId': control.get('id'), 'targetCode': code,
                    'topicId': topic_id, 'topicLabel': topic_label,
                    'mode': control.get('mode'), 'matchType': match_type,
                    'expiresAt': control.get('expiresAt'),
                }
                if control.get('mode') == 'mute_indirect':
                    decision['effect'] = 'suppressed_from_attention'
                    relevance_decisions.append(decision)
                    continue
                decision['effect'] = 'center_only'
                relevance_decisions.append(decision)
                center_only_codes.add(code)
                watches.append(watch)
            market_basis = bool(row.get('sectors')) and (event.get('importance') or 0) >= 3
            if original_watches and not watches and not market_basis:
                receipts.append({
                    'id': item_id, 'eventId': event.get('id'), 'createdAt': timestamp,
                    'dataDate': impact.get('dataDate'), 'status': 'suppressed',
                    'reason': 'explicit_event_relevance_control',
                    'relevanceDecisions': relevance_decisions,
                    'originalEvidencePreserved': True,
                })
                receipt_ids.add(item_id)
                changed = True
                continue
            names = [str(item.get('name') or item.get('code') or '') for item in watches[:3]]
            sectors = [str(value) for value in (row.get('sectors') or [])[:3]]
            link = ('命中自选：%s' % '、'.join(names)) if names else ('敏感行业：%s' % '、'.join(sectors))
            quality = row.get('quality') or {}
            sources = event.get('sources') or []
            source_names = ' / '.join(str(source.get('name') or '') for source in sources[:2])
            all_kept_center_only = bool(watches) and all(
                str(watch.get('match') or '') != 'direct'
                and str(watch.get('code') or '') in center_only_codes
                for watch in watches)
            item = {
                'id': item_id, 'fingerprint': item_id, 'kind': 'event',
                'priority': 'high' if any(item.get('match') == 'direct' for item in watches) else 'medium',
                'delivery': 'center_only' if all_kept_center_only else cfg['delivery'],
                'title': str(event.get('title') or '新的市场事件')[:160],
                'detail': ('%s；质量分 %s。规则只表示敏感性，相关性不等于因果。'
                           % (link or '尚未命中自选', quality.get('score', '--'))),
                'reason': '你已授权事件影响雷达；来源 %s，观测时间 %s' % (
                    source_names or '待核对', event.get('observedAt') or '待确认'),
                'page': 'overview', 'createdAt': timestamp,
                'expiresAt': timestamp + (8 if event.get('type') == 'headline' else 24) * 60 * 60 * 1000,
                'readAt': None,
                'eventImpact': {
                    'eventId': event.get('id'), 'scheduledAt': event.get('scheduledAt'),
                    'sectors': sectors, 'watchlist': [item.get('code') for item in watches[:6]],
                    'watchlistLabels': [item.get('name') or item.get('code') for item in watches[:6]],
                    'matchTypes': [item.get('match') for item in watches[:6]],
                    'matchedKeywordCount': max(
                        [len(rule.get('matchedKeywords') or []) for rule in (row.get('rules') or [])] or [0]),
                    'qualityScore': quality.get('score'), 'causal': False,
                },
                'relevanceDecision': {
                    'topicId': topic_id, 'topicLabel': topic_label,
                    'applied': relevance_decisions,
                    'defaultDelivery': cfg['delivery'],
                    'effectiveDelivery': 'center_only' if all_kept_center_only else cfg['delivery'],
                    'originalEvidencePreserved': True,
                },
            }
            inbox = [old for old in inbox if old.get('id') != item_id]
            inbox.append(item)
            receipts.append({'id': item_id, 'eventId': event.get('id'),
                             'createdAt': timestamp, 'dataDate': impact.get('dataDate')})
            receipt_ids.add(item_id)
            published += 1
            changed = True
        if changed:
            current['data']['attention_inbox'] = inbox[-PROFILE_LIST_LIMITS['attention_inbox']:]
            current['data']['event_receipts'] = receipts[-PROFILE_LIST_LIMITS['event_receipts']:]
            _write_profile_unlocked(current)
    result = {'state': 'published' if published else 'no_new_items', 'published': published}
    return result if return_state else published


def process_event_service_once(current=None, collector=None):
    profile = load_profile().get('data') or {}
    claim = _event_service_authorization_claim(profile)
    snapshot = (collector(current) if collector else
                collect_event_impact(current, profile_data=profile))
    if not snapshot.get('enabled'):
        return {'state': 'disabled', 'published': 0, 'snapshot': snapshot}
    outcome = commit_event_attention(
        snapshot, authorization_claim=claim, return_state=True)
    state = outcome.get('state')
    if state != 'discarded_after_authorization_change':
        state = snapshot.get('state') or 'unavailable'
    return {'state': state, 'published': int(outcome.get('published') or 0),
            'snapshot': snapshot}


def event_service_status(include_impact=False):
    cfg = load_event_service_config()
    with _event_service_lock:
        runtime = dict(_event_service_runtime)
    state = runtime.get('state') or 'disabled'
    if not cfg['enabled']:
        state = 'disabled'
    elif state in ('disabled', 'stopped'):
        state = 'starting'
    result = {
        'config': cfg, 'runtime': dict(runtime, state=state),
        'authorization': {
            'required': True, 'granted': cfg['enabled'], 'grantedAt': cfg.get('enabled_at'),
            'statement': '明确授权后才访问事件源；关闭后立即停止新检查。',
        },
        'service_continues_when_page_closed': True,
        'service_stops_when_local_server_stops': True,
    }
    if include_impact:
        snapshot = collect_event_impact()
        result.update(snapshot)
    return result


def _readable_research_text(value):
    text = str(value or '').strip()
    return bool(text) and '�' not in text and text.count('?') < max(3, int(len(text) * .12))


def _repair_hypothesis_display(item):
    """Repair only the response view of legacy mojibake; persisted records stay unchanged."""
    row = dict(item)
    repaired_fields = []
    baseline = dict(row.get('baseline')) if isinstance(row.get('baseline'), dict) else {}
    watches = []
    for watch in baseline.get('watchlist') or []:
        current_watch = dict(watch) if isinstance(watch, dict) else {}
        code = str(current_watch.get('code') or '')[:20]
        if not _readable_research_text(current_watch.get('name')):
            current_watch['name'] = code
            repaired_fields.append('baseline.watchlist.name')
        if not _readable_research_text(current_watch.get('basis')):
            current_watch['basis'] = '创建时关联路径'
            repaired_fields.append('baseline.watchlist.basis')
        watches.append(current_watch)
    baseline['watchlist'] = watches
    sectors = [str(value)[:80] for value in (baseline.get('sectors') or [])
               if _readable_research_text(value)]
    baseline['sectors'] = sectors
    source_rows = []
    for source in baseline.get('sources') or []:
        current_source = dict(source) if isinstance(source, dict) else {}
        if not _readable_research_text(current_source.get('name')):
            current_source['name'] = '历史来源（名称编码不可读）'
            repaired_fields.append('baseline.sources.name')
        source_rows.append(current_source)
    baseline['sources'] = source_rows
    watch_codes = [str(value.get('code') or '') for value in watches if value.get('code')]
    title_fallback = (' / '.join(watch_codes[:3]) + ' 相关事件') if watch_codes else '已保存事件'
    title = (str(baseline.get('title') or '')[:300]
             if _readable_research_text(baseline.get('title')) else title_fallback)
    baseline['title'] = title
    if not _readable_research_text(item.get('baseline', {}).get('title') if isinstance(item.get('baseline'), dict) else ''):
        repaired_fields.append('baseline.title')
    quality = dict(baseline.get('quality')) if isinstance(baseline.get('quality'), dict) else {}
    if not _readable_research_text(quality.get('meaning')):
        quality['meaning'] = '历史质量说明编码不可读；请按来源与字段重新核对'
        repaired_fields.append('baseline.quality.meaning')
    baseline['quality'] = quality
    row['baseline'] = baseline
    horizon = int(row.get('horizonTradingDays') or 5)
    if not _readable_research_text(row.get('statement')):
        row['statement'] = '观察“%s”在预设 %d 个工作日内是否持续获得独立证据，并核对行业、自选和大盘对照反馈。' % (title, horizon)
        repaired_fields.append('statement')
    fallback_checks = [
        '事件是否被独立来源确认，且未被撤回或修正',
        '敏感行业是否出现相对大盘可区分的结构反馈',
        '自选反馈是否与预先记录的行业路径一致',
    ]
    checks = []
    for index, check in enumerate(row.get('observationChecklist') or []):
        current_check = dict(check) if isinstance(check, dict) else {}
        if not _readable_research_text(current_check.get('label')):
            current_check['label'] = fallback_checks[min(index, len(fallback_checks) - 1)]
        checks.append(current_check)
    row['observationChecklist'] = checks or [
        {'id': 'source', 'label': fallback_checks[0]},
        {'id': 'sector', 'label': fallback_checks[1]},
        {'id': 'watchlist', 'label': fallback_checks[2]},
    ]
    fallback_falsifiers = [
        '原始事件被撤回、修正或没有得到独立来源确认',
        '观察窗口内相关行业没有出现可区别于大盘的结构反馈',
        '反馈更合理地由同期大盘变化或新的无关事件解释',
    ]
    falsifiers = list(row.get('falsifiers') or [])
    row['falsifiers'] = [
        value if _readable_research_text(value) else fallback_falsifiers[min(index, 2)]
        for index, value in enumerate(falsifiers[:12])
    ] or fallback_falsifiers
    if repaired_fields:
        row['displayQuality'] = {
            'state': 'legacy_unreadable', 'fields': sorted(set(repaired_fields)),
            'rawRecordPreserved': True, 'inferredMeaning': False,
        }
    return row


def research_workflow_environment():
    """Describe source readiness without probing or granting new access."""
    tdx = tdx_status(probe=False)
    akshare = akshare_status(probe=False)
    event = load_event_service_config()
    return {
        'official_disclosures': {
            'status': 'available', 'available': True,
            'detail': '创建后执行时按需访问巨潮资讯。',
        },
        'market_quote': {
            'status': 'available', 'available': True,
            'detail': '执行时使用通达信优先、东方财富和腾讯备援的行情链。',
        },
        'tdx_local': {
            'status': ('ready' if tdx.get('service_ready') else str(tdx.get('status') or 'unavailable')),
            'available': tdx.get('service_ready') is True,
            'detail': '只读本地接口；不会访问账户、持仓或下单能力。',
        },
        'akshare_macro': {
            'status': str(akshare.get('status') or 'not_installed'),
            'available': akshare.get('installed') is True,
            'detail': ('已安装 AKShare ' + str(akshare.get('version') or '')
                       if akshare.get('installed') else '本机未安装 AKShare。'),
        },
        'event_news': {
            'status': 'authorized' if event.get('enabled') else 'authorization_required',
            'available': event.get('enabled') is True,
            'detail': ('事件服务已获得持续访问授权。' if event.get('enabled')
                       else '需先在总览单独开启事件影响雷达。'),
        },
    }


def research_workflows_status(current=None):
    profile = current if isinstance(current, dict) else load_profile()
    data = profile.get('data') if isinstance(profile.get('data'), dict) else {}
    if workflow_snapshot is None:
        return {
            'modelVersion': RESEARCH_WORKFLOW_MODEL_VERSION,
            'items': [], 'summary': {'total': 0},
            'error': '研究流程模型不可用',
        }
    result = workflow_snapshot(data.get('research_workflows') or [], now_bj())
    watch_counts = {'active': 0, 'paused': 0, 'expired': 0, 'attention': 0}
    provider = (ai_research_provider_status(load_config()) if ai_research_provider_status
                else {'provider': 'deepseek_api', 'ready': False, 'reason': 'AI 值班模块不可用'})
    delegations = [dict(row) for row in (data.get('ai_research_delegations') or [])
                   if isinstance(row, dict) and row.get('workflowId')]
    jobs = [dict(row) for row in (data.get('ai_research_jobs') or [])
            if isinstance(row, dict) and row.get('workflowId')]
    ai_preferences = _ai_service_preferences(data)
    duty_counts = {'active': 0, 'drafts': 0, 'failed': 0, 'queued': 0,
                   'usedToday': 0, 'tokensToday': 0,
                   'globalDailyLimit': ai_preferences.get('dailyLimit', 3),
                   'hardDailyLimit': 3, 'paused': ai_preferences.get('paused') is True,
                   'date': now_bj().date().isoformat()}
    for item in result.get('items') or []:
        watch = item.get('watch') if isinstance(item.get('watch'), dict) else {}
        state_name = research_watch_state(item, now_bj()) if research_watch_state else 'unavailable'
        if watch:
            watch['effectiveStatus'] = state_name
            if state_name == 'active':
                watch_counts['active'] += 1
            elif state_name == 'expired':
                watch_counts['expired'] += 1
            else:
                watch_counts['paused'] += 1
            if watch.get('lastChangeAt'):
                watch_counts['attention'] += 1
            item['watch'] = watch
        delegation = next((row for row in reversed(delegations)
                           if str(row.get('workflowId') or '') == str(item.get('id') or '')), None)
        workflow_jobs = [row for row in jobs
                         if str(row.get('workflowId') or '') == str(item.get('id') or '')]
        if delegation:
            delegation['effectiveStatus'] = (ai_research_delegation_state(delegation, item, now_bj(), provider)
                                             if ai_research_delegation_state else 'unavailable')
            if delegation['effectiveStatus'] == 'active':
                duty_counts['active'] += 1
            item['aiDuty'] = delegation
        else:
            item['aiDuty'] = {'effectiveStatus': 'off'}
        item['aiDrafts'] = [row for row in workflow_jobs
                            if row.get('status') in {'completed_draft', 'dismissed'}][-6:]
        item['aiAnswerJobs'] = [{key: row.get(key) for key in (
            'id', 'status', 'createdAt', 'startedAt', 'finishedAt', 'errorCode',
            'trigger', 'evidenceAsOf', 'model', 'usage', 'reviewStatus')}
            for row in workflow_jobs if row.get('trigger') == 'manual_answer'][-3:]
        item['aiDutyJobs'] = [{key: row.get(key) for key in (
            'id', 'status', 'createdAt', 'startedAt', 'finishedAt', 'errorCode',
            'trigger', 'triggerKinds', 'evidenceAsOf', 'model', 'usage', 'attempts', 'reviewStatus')}
            for row in workflow_jobs[-6:]]
        duty_counts['drafts'] += sum(
            row.get('status') == 'completed_draft'
            and row.get('reviewStatus') not in {'verified', 'staged'}
            for row in workflow_jobs)
        duty_counts['failed'] += sum(row.get('status') in {'failed_provider', 'interrupted'} for row in workflow_jobs)
        duty_counts['queued'] += sum(row.get('status') in {'queued', 'running'} for row in workflow_jobs)
    counted_states = {'queued', 'running', 'completed_draft', 'failed_provider',
                      'interrupted', 'discarded_after_revocation', 'dismissed'}
    today_jobs = [row for row in jobs if row.get('trigger') != 'manual_answer'
                  and str(row.get('createdAt') or '')[:10] == duty_counts['date']
                  and row.get('status') in counted_states]
    duty_counts['usedToday'] = len(today_jobs)
    duty_counts['tokensToday'] = sum(int((row.get('usage') or {}).get('total_tokens') or 0)
                                     for row in today_jobs)
    result['watchSummary'] = watch_counts
    result['aiDutySummary'] = duty_counts
    result['aiDutyProvider'] = provider
    result['aiDutyModelVersion'] = AI_RESEARCH_DUTY_MODEL_VERSION
    result['watchModelVersion'] = RESEARCH_WATCH_MODEL_VERSION
    result['environment'] = research_workflow_environment()
    result['permissions'] = {
        'previewRequired': True,
        'explicitConfirmationRequired': True,
        'automaticExternalAuthorization': False,
        'automaticTradingAction': False,
        'watchPerWorkflowOptIn': True,
        'aiDutySeparateOptIn': True,
        'aiDutyHarnessSessionAllowed': False,
    }
    return result


def _ai_service_preferences(data):
    raw = (data or {}).get('ai_research_preferences') if isinstance(data, dict) else {}
    if normalize_ai_service_preferences:
        return normalize_ai_service_preferences(raw)
    return {'schema': 1, 'paused': False, 'dailyLimit': 3, 'updatedAt': None}


def ai_service_management_status(current=None):
    profile = current if isinstance(current, dict) else load_profile()
    data = profile.get('data') if isinstance(profile.get('data'), dict) else {}
    workflows = research_workflows_status(profile)
    provider = workflows.get('aiDutyProvider') or ai_provider_status()
    if not build_ai_service_status:
        return {'modelVersion': AI_SERVICE_MANAGEMENT_MODEL_VERSION,
                'provider': provider, 'summary': workflows.get('aiDutySummary') or {},
                'preferences': _ai_service_preferences(data),
                'profileRevision': int(profile.get('revision') or 0),
                'error': 'AI 主动服务管理模块不可用'}
    return build_ai_service_status(provider, workflows, _ai_service_preferences(data),
                                   int(profile.get('revision') or 0))


def _service_inventory_health(active, state, error=None, degraded=False):
    """Normalize cached service state without probing a source."""
    clean_state = str(state or 'unknown')[:48]
    clean_error = str(error or '').strip()[:180]
    if not active:
        return {'state': 'off', 'label': '未开启', 'reason': None}
    if clean_error or clean_state in {'error', 'unavailable', 'invalid', 'reauthorization_required'}:
        return {'state': 'blocked', 'label': '需要处理',
                'reason': clean_error or '服务状态异常，需要打开详情核对'}
    if degraded or clean_state in {'degraded', 'stopped', 'source_paused'}:
        return {'state': 'degraded', 'label': '部分降级',
                'reason': clean_error or '部分来源或运行能力暂不可用'}
    if clean_state in {'paused', 'global_paused'}:
        return {'state': 'paused', 'label': '已暂停', 'reason': None}
    return {'state': 'ok', 'label': '正常', 'reason': None}


def service_inventory_status(current=None, profile=None):
    """One authoritative, read-only snapshot of everything DeepPulse does proactively.

    This function intentionally consumes only the persisted profile and existing
    runtime caches. It does not probe providers, fetch market data, invoke AI or
    mutate service state.
    """
    now = (current if isinstance(current, datetime) else now_bj()).astimezone(BJC)
    document = profile if isinstance(profile, dict) else load_profile()
    data = document.get('data') if isinstance(document.get('data'), dict) else {}

    with _routine_lock:
        routine_runtime = dict(_routine_runtime)
    with _event_service_lock:
        event_runtime = dict(_event_service_runtime)
    with _monitor_lock:
        monitor_runtime = dict(_monitor_runtime)

    groups = []
    routine = normalize_routine_config(data.get('market_routine'))
    routine_paused = _routine_is_paused(routine, now)
    routine_state = ('paused' if routine_paused else
                     str(routine_runtime.get('state') or ('waiting' if routine['enabled'] else 'disabled')))
    routine_health = _service_inventory_health(
        routine['enabled'], routine_state, routine_runtime.get('last_error'))
    routine_items = []
    for kind, label in ROUTINE_LABELS.items():
        enabled = routine['tasks'].get(kind) is True
        item_state = ('off' if not enabled else 'paused' if routine_paused else
                      'error' if routine_health['state'] == 'blocked' else 'waiting')
        routine_items.append({
            'objectRef': 'routine:' + kind, 'label': label,
            'authorization': 'authorized' if enabled else 'off',
            'runtime': item_state,
            'runtimeLabel': ('未开启' if not enabled else '已暂停' if routine_paused else
                             '需要处理' if item_state == 'error' else '等待时段'),
            'nextAction': ('保持关闭' if not enabled else '暂停结束后等待下一交易时段'
                           if routine_paused else '到达下一交易时段后生成提醒'),
            'delivery': routine.get('delivery') or 'digest',
            'allowedActions': ['view', 'pause', 'resume', 'skip_next'] if enabled else ['view', 'trial'],
        })
    groups.append({
        'id': 'routine', 'label': '主动日程', 'objectRef': 'routine:all',
        'status': routine_health['state'], 'statusLabel': routine_health['label'],
        'activeCount': sum(item['authorization'] == 'authorized'
                           and item['runtime'] not in {'paused', 'off', 'error'}
                           for item in routine_items),
        'authorizedCount': sum(item['authorization'] == 'authorized' for item in routine_items),
        'configuredCount': sum(item['authorization'] == 'authorized' for item in routine_items),
        'attentionCount': int(routine_health['state'] in {'blocked', 'degraded'}),
        'summary': ('、'.join(item['label'] for item in routine_items
                              if item['authorization'] == 'authorized') or '尚未开启盘前、盘中或收盘日程'),
        'nextAt': routine_runtime.get('next_service_at'),
        'lastCheckedAt': routine_runtime.get('last_check_at'),
        'lastSuccessAt': routine_runtime.get('last_success_at'),
        'health': routine_health, 'items': routine_items,
        'manage': {'type': 'view', 'view': 'services'},
    })

    event = normalize_event_service_config(data.get('event_service'))
    event_state = str(event_runtime.get('state') or ('starting' if event['enabled'] else 'disabled'))
    event_health = _service_inventory_health(
        event['enabled'], event_state, event_runtime.get('last_error'))
    if (event['enabled'] and event_health['state'] == 'ok' and event_runtime.get('last_evidence_error')):
        event_health = {'state': 'degraded', 'label': '部分降级',
                        'reason': str(event_runtime.get('last_evidence_error'))[:180]}
    scope_labels = []
    if event['scopes'].get('macro'):
        scope_labels.append('宏观事件')
    if event['scopes'].get('market_news'):
        scope_labels.append('市场快讯')
    if event.get('watchlist_link'):
        scope_labels.append('关联自选')
    groups.append({
        'id': 'event', 'label': '事件雷达', 'objectRef': 'event_service:main',
        'status': event_health['state'], 'statusLabel': event_health['label'],
        'activeCount': 1 if event['enabled'] and event_health['state'] != 'blocked' else 0,
        'authorizedCount': 1 if event['enabled'] else 0,
        'configuredCount': 1 if event['enabled'] else 0,
        'attentionCount': int(event_health['state'] in {'blocked', 'degraded'}),
        'summary': ('、'.join(scope_labels) if event['enabled'] else '未授权访问事件来源'),
        'nextAt': event_runtime.get('next_check_at'),
        'lastCheckedAt': event_runtime.get('last_check_at'),
        'lastSuccessAt': event_runtime.get('last_success_at'),
        'health': event_health,
        'delivery': event.get('delivery') or 'digest',
        'items': [], 'allowedActions': ['view', 'stop'] if event['enabled'] else ['view', 'authorize'],
        'manage': {'type': 'view', 'view': 'services'},
    })

    workflow_map = {}
    for row in data.get('research_workflows') or []:
        if isinstance(row, dict) and row.get('id'):
            workflow_map[str(row['id'])] = row
    workflows = list(workflow_map.values())
    watch_items = []
    for workflow in workflows:
        watch = workflow.get('watch') if isinstance(workflow.get('watch'), dict) else {}
        if not watch:
            continue
        watch_state = (research_watch_state(workflow, now)
                       if research_watch_state else str(watch.get('status') or 'unavailable'))
        active = watch_state == 'active'
        paused_sources = list(watch.get('pausedSources') or [])
        source_failures = watch.get('sourceFailures') if isinstance(watch.get('sourceFailures'), dict) else {}
        active_failures = {str(key): int(value or 0) for key, value in source_failures.items()
                           if str(value or '').isdigit() and int(value or 0) > 0}
        if watch_state in {'reauthorization_required', 'invalid'}:
            health = {'state': 'blocked', 'label': '需要处理',
                      'reason': '研究范围或方法已变化，需要重新确认值守授权'}
        elif watch_state == 'paused':
            health = {'state': 'paused', 'label': '已暂停', 'reason': None}
        elif watch_state not in {'active', 'source_paused'}:
            # Old source failures remain in the research record, but cannot
            # interrupt the user after this watch no longer runs.
            health = {'state': 'off', 'label': {
                'expired': '已到期', 'workflow_inactive': '已结束',
                'stopped': '已停止', 'off': '未开启',
            }.get(watch_state, '未运行'), 'reason': None}
        elif paused_sources or active_failures or watch_state == 'source_paused':
            affected = sorted(set(paused_sources) | set(active_failures))
            affected_labels = [WORKFLOW_SOURCE_DEFINITIONS.get(key, {}).get('label', key)
                               for key in affected[:4]]
            health = {'state': 'degraded', 'label': '部分降级',
                      'reason': ('部分来源暂不可用：' + '、'.join(affected_labels)) if affected
                      else '部分研究来源暂不可用'}
        else:
            health = _service_inventory_health(
                active or watch_state == 'paused', watch_state)
        target = workflow.get('target') if isinstance(workflow.get('target'), dict) else {}
        watch_items.append({
            'objectRef': 'research_watch:' + str(workflow['id']),
            'label': str(target.get('name') or target.get('code') or workflow.get('title') or '研究流程')[:80],
            'question': str(workflow.get('question') or workflow.get('title') or '')[:180],
            'authorization': ('authorized' if active else 'paused' if watch_state in {'paused', 'source_paused'}
                              else 'expired' if watch_state == 'expired' else 'off'),
            'runtime': watch_state, 'runtimeLabel': health['label'],
            'nextAt': watch.get('nextCheckAt'), 'lastCheckedAt': watch.get('lastCheckedAt'),
            'lastSuccessAt': watch.get('lastCheckedAt') if not source_failures else None,
            'health': health, 'delivery': watch.get('delivery') or 'center_only',
            'nextAction': ('等待下一次既定来源核对' if active else '保持暂停' if watch_state == 'paused'
                           else '重新核对值守授权' if watch_state == 'reauthorization_required'
                           else '核对受影响来源后重新确认值守' if watch_state == 'source_paused'
                           else '不再后台读取'),
            'allowedActions': (['view', 'pause', 'check_now'] if active else
                               ['view', 'resume'] if watch_state == 'paused' else ['view']),
            'target': {'workflowId': str(workflow['id'])},
        })
    active_watches = sum(item['authorization'] == 'authorized'
                         and item['health']['state'] != 'blocked' for item in watch_items)
    authorized_watches = sum(item['authorization'] in {'authorized', 'paused'} for item in watch_items)
    watch_attention = sum(item['health']['state'] in {'blocked', 'degraded'} for item in watch_items)
    paused_watches = sum(item['authorization'] == 'paused' for item in watch_items)
    watch_issues = [item for item in watch_items
                    if item['health']['state'] in {'blocked', 'degraded'}]
    watch_issues.sort(key=lambda item: item['health']['state'] != 'blocked')
    watch_reason = ('；'.join(item['label'] + '：' + str(item['health']['reason'] or '需要核对状态')
                              for item in watch_issues[:2]))[:180] or None
    groups.append({
        'id': 'research_watch', 'label': '研究值守', 'objectRef': 'research_watch:all',
        'status': ('blocked' if any(item['health']['state'] == 'blocked' for item in watch_items)
                   else 'degraded' if watch_attention else 'ok' if active_watches
                   else 'paused' if paused_watches else 'off'),
        'statusLabel': ('需要处理' if any(item['health']['state'] == 'blocked' for item in watch_items)
                        else '部分降级' if watch_attention else '正常' if active_watches
                        else '已暂停' if paused_watches else '未开启'),
        'activeCount': active_watches, 'attentionCount': watch_attention,
        'authorizedCount': authorized_watches, 'configuredCount': len(watch_items),
        'summary': ('%d 项正在按原研究来源值守' % active_watches if active_watches
                    else '%d 项已暂停，可随时恢复' % paused_watches if paused_watches
                    else '没有正在运行的研究值守'),
        'nextAt': min((item['nextAt'] for item in watch_items
                       if item.get('nextAt') and item['authorization'] == 'authorized'), default=None),
        'health': {'state': 'blocked' if any(item['health']['state'] == 'blocked' for item in watch_items)
                   else 'degraded' if watch_attention else 'ok' if active_watches
                   else 'paused' if paused_watches else 'off',
                   'label': '需要处理' if any(item['health']['state'] == 'blocked' for item in watch_items)
                   else '部分降级' if watch_attention else '正常' if active_watches
                   else '已暂停' if paused_watches else '未开启',
                   'reason': watch_reason},
        'items': watch_items[:20], 'totalItems': len(watch_items),
        'manage': {'type': 'page', 'page': 'strategy'},
    })

    monitor = normalize_monitor_config(data.get('background_monitor'))
    alert_map = {}
    for row in data.get('alerts') or []:
        if isinstance(row, dict) and row.get('id'):
            alert_map[str(row['id'])] = row
    alerts = list(alert_map.values())
    pending_alerts = [row for row in alerts if not row.get('triggered')]
    observations = observation_rules_status(data, now)
    observation_map = {}
    for row in observations.get('rules') or []:
        if (isinstance(row, dict) and row.get('id')
                and row.get('status') not in {'retired', 'deleted'}):
            observation_map[str(row['id'])] = row
    observation_items = list(observation_map.values())
    active_observations = [row for row in observation_items if row.get('status') == 'active']
    condition_active = bool((pending_alerts and monitor['enabled']) or active_observations)
    monitor_state = str(monitor_runtime.get('state') or ('starting' if monitor['enabled'] else 'disabled'))
    condition_error = monitor_runtime.get('last_error')
    price_health = _service_inventory_health(
        bool(pending_alerts) and monitor['enabled'], monitor_state, condition_error)
    if pending_alerts and not monitor['enabled']:
        price_health = {'state': 'blocked', 'label': '未监控',
                        'reason': '价格条件已保存，但后台监控尚未开启'}
    condition_items = [{
        'objectRef': 'price_alert:' + str(row['id']),
        'label': str(row.get('name') or row.get('code') or '价格条件')[:80],
        'condition': ('上破' if row.get('dir') == 'up' else '下破') + ' ' + str(row.get('price') or '--'),
        'authorization': 'authorized' if monitor['enabled'] else 'saved_not_monitored',
        'runtime': monitor_state if monitor['enabled'] else 'not_monitored',
        'runtimeLabel': '休市等待' if monitor_state == 'paused_market_closed' else
                        '等待条件' if monitor['enabled'] else '已保存，未监控',
        'nextAt': monitor_runtime.get('next_check_at'),
        'lastCheckedAt': monitor_runtime.get('last_check_at'),
        'health': price_health,
        'nextAction': ('开市后继续检查' if monitor_state == 'paused_market_closed'
                       else '等待价格条件成立' if monitor['enabled'] else '等待你开启后台监控'),
        'allowedActions': ['view', 'delete'],
    } for row in pending_alerts]
    for row in observation_items:
        runtime = row.get('runtime') if isinstance(row.get('runtime'), dict) else {}
        rule_status = str(row.get('status') or 'invalid')
        observation_state = str(runtime.get('state') or rule_status or 'waiting')
        if rule_status == 'paused':
            observation_health = {'state': 'paused', 'label': '已暂停', 'reason': None}
        elif rule_status == 'expired':
            observation_health = {'state': 'off', 'label': '已到期', 'reason': None}
        elif rule_status != 'active':
            observation_health = {'state': 'blocked', 'label': '需要处理',
                                  'reason': '观察规则状态无效，需要打开详情核对'}
        else:
            observation_health = _service_inventory_health(
                True, observation_state, runtime.get('lastError'),
                observation_state in {'degraded', 'source_paused'})
        condition_items.append({
            'objectRef': 'observation_rule:' + str(row.get('id')),
            'label': str((row.get('target') or {}).get('name') or (row.get('target') or {}).get('code')
                         or row.get('title') or '观察规则')[:80],
            'condition': str(row.get('summary') or '组合事实条件')[:160],
            'authorization': ('authorized' if rule_status == 'active' else 'paused'
                              if rule_status == 'paused' else 'expired'
                              if rule_status == 'expired' else 'invalid'),
            'runtime': observation_state,
            'runtimeLabel': observation_health['label'] if observation_health['state'] != 'ok' else '等待条件',
            'nextAt': runtime.get('nextCheckAt') or monitor_runtime.get('next_check_at'),
            'lastCheckedAt': runtime.get('lastEvaluatedAt'),
            'health': observation_health, 'nextAction': '按既定白名单条件检查',
            'allowedActions': ['view', 'pause', 'check_now'],
        })
    condition_attention = sum(
        item['health']['state'] in {'blocked', 'degraded'} for item in condition_items)
    condition_running = sum(
        item['authorization'] == 'authorized' and item['health']['state'] in {'ok', 'degraded'}
        for item in condition_items)
    condition_states = {item['health']['state'] for item in condition_items}
    condition_health = (
        {'state': 'blocked', 'label': '需要处理',
         'reason': price_health.get('reason') or '部分条件提醒需要处理'}
        if 'blocked' in condition_states else
        {'state': 'degraded', 'label': '部分降级', 'reason': '部分条件提醒暂不可用'}
        if 'degraded' in condition_states else
        {'state': 'ok', 'label': '正常', 'reason': None}
        if condition_active else
        {'state': 'paused', 'label': '已暂停', 'reason': None}
        if 'paused' in condition_states else
        {'state': 'off', 'label': '未开启', 'reason': None})
    if pending_alerts and not monitor['enabled'] and not active_observations:
        condition_health = price_health
    if monitor['enabled'] and not pending_alerts and not observation_items:
        condition_health = {'state': 'ok', 'label': '正常', 'reason': None}
    groups.append({
        'id': 'conditions', 'label': '条件提醒', 'objectRef': 'conditions:all',
        'status': condition_health['state'], 'statusLabel': condition_health['label'],
        'activeCount': condition_running,
        'authorizedCount': (len(pending_alerts) if monitor['enabled'] else 0)
                           + sum(row.get('status') in {'active', 'paused'} for row in observation_items),
        'configuredCount': len(pending_alerts) + len(observation_items),
        'attentionCount': condition_attention,
        'summary': ('%d 条价格条件 · %d 条组合观察' % (len(pending_alerts), len(observation_items))
                    if pending_alerts or observation_items else '监控已开启，暂无条件'
                    if monitor['enabled'] else '没有等待中的条件提醒'),
        'nextAt': monitor_runtime.get('next_check_at'),
        'lastCheckedAt': monitor_runtime.get('last_check_at'),
        'lastSuccessAt': monitor_runtime.get('last_success_at'),
        'health': condition_health, 'items': condition_items[:20],
        'totalItems': len(condition_items), 'manage': {'type': 'page', 'page': 'watch'},
    })

    delegation_map = {}
    for row in data.get('ai_research_delegations') or []:
        if isinstance(row, dict) and row.get('workflowId'):
            delegation_map[str(row['workflowId'])] = row
    delegations = list(delegation_map.values())
    provider = (ai_research_provider_status(load_config()) if ai_research_provider_status
                else {'ready': False, 'reason': 'AI 值班模块不可用'})
    preferences = _ai_service_preferences(data)
    workflow_by_id = {str(row.get('id')): row for row in workflows}
    duty_items = []
    for delegation in delegations:
        workflow = workflow_by_id.get(str(delegation.get('workflowId'))) or {}
        effective = (ai_research_delegation_state(delegation, workflow, now, provider)
                     if ai_research_delegation_state else str(delegation.get('status') or 'unavailable'))
        if effective in {'off', 'revoked'}:
            continue
        runtime_state = 'global_paused' if preferences.get('paused') and effective == 'active' else effective
        if effective == 'active' and not provider.get('ready'):
            health = {'state': 'blocked', 'label': 'AI 不可用',
                      'reason': provider.get('reason') or '独立 AI 服务尚未就绪'}
        elif effective == 'paused' or runtime_state == 'global_paused':
            health = {'state': 'paused', 'label': '已暂停', 'reason': None}
        elif effective == 'expired':
            health = {'state': 'off', 'label': '授权已到期', 'reason': None}
        elif effective in {'invalid', 'suspended_watch', 'suspended_reconfirm'}:
            health = {'state': 'blocked', 'label': '需要重新确认',
                      'reason': ('研究值守或方法已变化，需要重新确认 AI 值班范围'
                                 if effective != 'invalid' else 'AI 值班授权记录无效')}
        else:
            health = _service_inventory_health(True, runtime_state)
        duty_items.append({
            'objectRef': 'ai_duty:' + str(delegation.get('workflowId')),
            'label': str(workflow.get('title') or delegation.get('workflowTitle') or 'AI 值班')[:80],
            'authorization': ('authorized' if effective == 'active' else 'paused'
                              if effective == 'paused' or runtime_state == 'global_paused'
                              else 'expired' if effective == 'expired' else 'reauthorization_required'),
            'runtime': runtime_state,
            'runtimeLabel': health['label'], 'health': health,
            'nextAction': ('等待恢复新的 AI 调用' if preferences.get('paused') else
                           '仅在既定触发条件出现后生成待核验草稿'),
            'allowedActions': ['view', 'pause'],
            'target': {'workflowId': str(delegation.get('workflowId'))},
        })
    active_duties = sum(item['runtime'] == 'active' and item['health']['state'] == 'ok'
                        for item in duty_items)
    authorized_duties = sum(item['authorization'] in {'authorized', 'paused'} for item in duty_items)
    duty_attention = sum(item['health']['state'] in {'blocked', 'degraded'} for item in duty_items)
    duty_blocked = any(item['health']['state'] == 'blocked' for item in duty_items)
    duty_paused = any(item['health']['state'] == 'paused' for item in duty_items)
    duty_group_health = {
        'state': 'blocked' if duty_blocked else 'paused' if duty_paused else 'ok' if active_duties else 'off',
        'label': '需要处理' if duty_blocked else '已暂停' if duty_paused else '正常' if active_duties else '未开启',
        'reason': provider.get('reason') if duty_blocked and not provider.get('ready') else None,
    }
    groups.append({
        'id': 'ai_duty', 'label': 'AI 值班', 'objectRef': 'ai_duty:all',
        'status': duty_group_health['state'], 'statusLabel': duty_group_health['label'],
        'activeCount': active_duties, 'attentionCount': duty_attention,
        'authorizedCount': authorized_duties, 'configuredCount': len(duty_items),
        'summary': ('%d 项已单独授权' % authorized_duties if authorized_duties
                    else '%d 项需要重新确认或已到期' % len(duty_items)
                    if duty_items else '没有已授权的 AI 值班'),
        'health': duty_group_health,
        'items': duty_items[:20], 'totalItems': len(duty_items),
        'manage': {'type': 'view', 'view': 'services'},
    })

    for group in groups:
        group['directMutationAllowed'] = False
        for item in group.get('items') or []:
            item['directMutationAllowed'] = bool(
                str(item.get('objectRef') or '').startswith('research_watch:')
                and ({'pause', 'resume'} & set(item.get('allowedActions') or [])))
            item['stateFingerprint'] = _chat_hash({
                key: item.get(key) for key in (
                    'objectRef', 'authorization', 'runtime', 'nextAt', 'lastCheckedAt',
                    'health', 'delivery', 'condition')
            })
        group['stateFingerprint'] = _chat_hash({
            'id': group.get('id'), 'status': group.get('status'),
            'activeCount': group.get('activeCount'), 'attentionCount': group.get('attentionCount'),
            'items': [(item.get('objectRef'), item.get('stateFingerprint'))
                      for item in group.get('items') or []],
        })
    active_count = sum(int(group.get('activeCount') or 0) for group in groups)
    authorized_count = sum(int(group.get('authorizedCount') or 0) for group in groups)
    configured_count = sum(int(group.get('configuredCount') or 0) for group in groups)
    attention_item_count = sum(int(group.get('attentionCount') or 0) for group in groups)
    attention_count = sum(int(group.get('attentionCount') or 0) > 0 for group in groups)
    waiting_count = sum(1 for group in groups if group.get('status') in {'ok', 'paused'}
                        and int(group.get('activeCount') or 0) > 0)
    delivery = _delivery_preferences(data)
    now_ms = int(now.timestamp() * 1000)
    pending_attention = 0
    for row in data.get('attention_inbox') or []:
        if not isinstance(row, dict) or row.get('readAt'):
            continue
        try:
            live = not row.get('expiresAt') or int(row.get('expiresAt') or 0) > now_ms
        except (TypeError, ValueError):
            live = False
        pending_attention += int(live)
    return {
        'schema': 1, 'modelVersion': 'whale-service-inventory-v1',
        'asOf': now.isoformat(timespec='seconds'),
        'profileRevision': int(document.get('revision') or 0),
        'summary': {
            'activeCount': active_count, 'authorizedCount': authorized_count,
            'configuredCount': configured_count, 'waitingGroups': waiting_count,
            'attentionCount': attention_count, 'attentionItemCount': attention_item_count,
            'text': ('本机有 %d 项正在运行，%d 项已授权，%d 组需要处理'
                     % (active_count, authorized_count, attention_count)),
        },
        'groups': groups,
        'delivery': {
            'mode': delivery['mode'], 'desktop': delivery['desktop'],
            'epaper': delivery['epaper'], 'quietEnabled': delivery['quietEnabled'],
            'quietStart': delivery['quietStart'], 'quietEnd': delivery['quietEnd'],
            'pendingAttention': pending_attention,
        },
        'contract': {
            'readOnly': True, 'networkProbe': False, 'aiInvocation': False,
            'profileMutation': False, 'automaticTrading': False,
            'detailLimitPerGroup': 20,
        },
        'boundary': '只读汇总本机已保存授权与运行缓存；不连接交易账户、不执行交易，也不会因查询而开启服务或访问新来源。',
    }


def preview_ai_service_settings(body):
    if not preview_ai_service_preferences:
        raise ValueError('AI 主动服务管理模块不可用')
    profile = load_profile()
    data = profile.get('data') if isinstance(profile.get('data'), dict) else {}
    plan = preview_ai_service_preferences(
        _ai_service_preferences(data), body if isinstance(body, dict) else {},
        int(profile.get('revision') or 0), now_bj())
    if plan.get('ready'):
        with _ai_service_plan_lock:
            _ai_service_plans.clear()
            _ai_service_plans[plan['planId']] = dict(plan)
    return {'preview': plan, 'status': ai_service_management_status(profile)}


def confirm_ai_service_settings(plan_id, expected_revision, confirmations=None):
    if not validate_ai_service_plan:
        raise ValueError('AI 主动服务管理模块不可用')
    with _ai_service_plan_lock:
        plan = _ai_service_plans.get(str(plan_id or ''))
    if not plan:
        raise ValueError('AI 服务调整预览不存在或已经失效，请重新预览')
    with _profile_lock:
        current = _read_profile_unlocked()
        revision = int(current.get('revision') or 0)
        if revision != int(expected_revision or 0):
            raise ValueError('用户档案已变化，请重新预览 AI 服务设置')
        preferences = validate_ai_service_plan(
            plan, plan_id, revision, confirmations, now_bj())
        preferences['updatedAt'] = now_bj().isoformat(timespec='seconds')
        data = current['data']
        data['ai_research_preferences'] = preferences

        # Lowering the limit cancels only not-yet-started work. Pausing also
        # makes the worker discard any in-flight response at commit time.
        jobs = [dict(row) for row in (data.get('ai_research_jobs') or [])
                if isinstance(row, dict)]
        day = now_bj().date().isoformat()
        counted = {'running', 'completed_draft', 'failed_provider', 'interrupted',
                   'discarded_after_revocation', 'dismissed'}
        used = sum(1 for row in jobs if str(row.get('createdAt') or '')[:10] == day
                   and row.get('status') in counted)
        remaining = max(0, int(preferences.get('dailyLimit') or 0) - used)
        for row in sorted((job for job in jobs if job.get('status') == 'queued'),
                          key=lambda job: str(job.get('createdAt') or '')):
            if not preferences.get('paused') and remaining > 0:
                remaining -= 1
                continue
            row.update(status='cancelled', errorCode='global_ai_paused',
                       finishedAt=now_bj().isoformat(timespec='seconds'))
        data['ai_research_jobs'] = jobs[-PROFILE_LIST_LIMITS['ai_research_jobs']:]
        saved = _write_profile_unlocked(current)
    with _ai_service_plan_lock:
        _ai_service_plans.pop(str(plan_id or ''), None)
    _ai_research_wake.set()
    return {'status': ai_service_management_status(saved), 'profile': saved}


def research_suggestions_status(current=None):
    profile = current if isinstance(current, dict) else load_profile()
    data = profile.get('data') if isinstance(profile.get('data'), dict) else {}
    if build_research_suggestion_snapshot is None:
        return {
            'modelVersion': RESEARCH_SUGGESTION_MODEL_VERSION,
            'items': [], 'visible': [], 'summary': {'total': 0, 'pending': 0},
            'error': '主动研究建议模型不可用',
        }
    hypotheses = (hypothesis_snapshot(data.get('research_hypotheses') or [], now_bj()).get('items')
                  if hypothesis_snapshot is not None else [])
    return build_research_suggestion_snapshot(
        data, hypotheses, data.get('research_suggestions') or [], now_bj())


def _record_research_suggestion_progress(current, suggestion_id, action, draft=None):
    """Persist an explicit handoff step without accepting or executing it."""
    snapshot = research_suggestions_status(current)
    rows = [dict(row) for row in (snapshot.get('items') or []) if isinstance(row, dict)]
    index = next((i for i, row in enumerate(rows)
                  if str(row.get('id') or '') == suggestion_id), -1)
    if index < 0:
        raise ValueError('这条研究建议已经变化，请刷新后重试')
    proposed = rows[index].get('proposedDraft') or {}
    if draft is not None and (research_suggestion_draft_fingerprint(proposed) !=
                              research_suggestion_draft_fingerprint(draft)):
        raise ValueError('研究草稿已编辑；后续将作为独立流程，不再更新原建议阶段')
    rows[index] = mutate_research_suggestion_item(rows[index], action, now_bj())
    current['data']['research_suggestions'] = rows[-PROFILE_LIST_LIMITS['research_suggestions']:]
    return rows[index]


def mutate_research_suggestion(action, payload=None):
    body = payload if isinstance(payload, dict) else {}
    clean_action = str(action or '').strip()
    live = research_suggestions_status()
    suggestion_id = str(body.get('suggestionId') or '').strip()[:180]
    if clean_action == 'refresh':
        with _profile_lock:
            current = _read_profile_unlocked()
            refreshed = research_suggestions_status(current)
            current['data']['research_suggestions'] = refreshed.get('items') or []
            saved = _write_profile_unlocked(current)
        return {'suggestions': research_suggestions_status(saved)}
    item = next((row for row in (live.get('items') or [])
                 if str(row.get('id') or '') == suggestion_id), None)
    if not item:
        raise ValueError('这条研究建议已经变化，请刷新后重试')
    if clean_action == 'prepare':
        if item.get('state') not in {'pending', 'dismissed'}:
            raise ValueError('这条研究建议当前不能载入')
        with _profile_lock:
            current = _read_profile_unlocked()
            updated = _record_research_suggestion_progress(
                current, suggestion_id, 'prepare')
            saved = _write_profile_unlocked(current)
        return {'suggestion': updated, 'draft': updated.get('proposedDraft') or {},
                'suggestions': research_suggestions_status(saved), 'previewRequired': True,
                'automaticPreview': False, 'automaticExternalAccess': False}
    if clean_action not in {'dismiss', 'restore'}:
        raise ValueError('不支持的研究建议操作')
    updated = mutate_research_suggestion_item(item, clean_action, now_bj())
    with _profile_lock:
        current = _read_profile_unlocked()
        snapshot = research_suggestions_status(current)
        rows = [dict(row) for row in (snapshot.get('items') or []) if isinstance(row, dict)]
        index = next((i for i, row in enumerate(rows)
                      if str(row.get('id') or '') == suggestion_id), -1)
        if index < 0:
            raise ValueError('这条研究建议已经变化，请刷新后重试')
        rows[index] = updated
        current['data']['research_suggestions'] = rows[-PROFILE_LIST_LIMITS['research_suggestions']:]
        saved = _write_profile_unlocked(current)
    return {'updated': updated, 'suggestions': research_suggestions_status(saved)}


def preview_research_workflow(draft):
    if preview_workflow is None:
        raise ValueError('研究流程模型不可用')
    return preview_workflow(draft, research_workflow_environment(), now_bj())


def preview_research_request(text):
    """Build a read-only, editable workflow preview from a plain-language request."""
    if preview_research_intent is None:
        raise ValueError('研究意图预览模块不可用')
    profile = load_profile()
    data = profile.get('data') if isinstance(profile.get('data'), dict) else {}
    # Seed the product's explicitly supported demo/focus security locally.  This
    # avoids a network lookup during the zero-access preview path.
    known = [{'code': '601138', 'name': '工业富联'}]
    for row in data.get('watchlist') or []:
        if isinstance(row, dict):
            known.append({'code': row.get('code'), 'name': row.get('name')})
    for collection in ('research_workflows', 'research_hypotheses'):
        for row in data.get(collection) or []:
            if not isinstance(row, dict):
                continue
            target = row.get('target') if isinstance(row.get('target'), dict) else {}
            known.append({'code': target.get('code') or row.get('code'),
                          'name': target.get('name') or row.get('name')})
    return preview_research_intent(text, known, research_workflow_environment(), now_bj())


_WORKFLOW_TIMING_QUESTION = re.compile(
    r'买卖点|买点|卖点|入场|离场|建仓|减仓|加仓|止损|目标价|'
    r'支撑位|压力位|趋势|量价|price\s*target', re.I)


def _workflow_needs_price_history(item):
    return bool(_WORKFLOW_TIMING_QUESTION.search(str((item or {}).get('question') or '')))


def _workflow_history_rows(payload, limit=90):
    clean = []
    for row in (payload or {}).get('rows') or []:
        if not isinstance(row, dict):
            continue
        date_value = str(row.get('date') or '')[:20]
        try:
            close = float(row.get('close'))
        except (TypeError, ValueError):
            continue
        clean.append({
            'date': date_value, 'open': row.get('open'), 'close': close,
            'high': row.get('high'), 'low': row.get('low'),
            'volume': row.get('volume'), 'amount': row.get('amount'),
        })
    return clean[-max(20, min(int(limit), 120)):]


def _workflow_series_metrics(history, benchmark=None):
    rows = [row for row in history or [] if isinstance(row, dict)]
    closes = [float(row['close']) for row in rows if row.get('close') is not None]
    if len(closes) < 2:
        return {}
    lows = [float(row['low']) for row in rows if row.get('low') is not None]
    highs = [float(row['high']) for row in rows if row.get('high') is not None]
    volume_count = sum(float(row.get('volume') or 0) > 0 for row in rows)
    amount_count = sum(float(row.get('amount') or 0) > 0 for row in rows)
    metrics = {
        'observations': len(rows), 'startDate': rows[0].get('date'),
        'endDate': rows[-1].get('date'),
        'returnPct': round((closes[-1] / closes[0] - 1) * 100, 2) if closes[0] else None,
        'rangeLow': min(lows) if lows else None, 'rangeHigh': max(highs) if highs else None,
        'volumeCoverage': round(volume_count / len(rows), 4),
        'amountCoverage': round(amount_count / len(rows), 4),
    }
    if calculate_technical_indicators:
        metrics['technicalIndicators'] = calculate_technical_indicators(rows)
    benchmark_rows = [row for row in benchmark or [] if isinstance(row, dict)]
    benchmark_by_date = {str(row.get('date') or ''): row for row in benchmark_rows}
    common = [(row, benchmark_by_date.get(str(row.get('date') or ''))) for row in rows]
    common = [(stock, index) for stock, index in common
              if isinstance(index, dict) and index.get('close') is not None]
    if len(common) >= 10:
        stock_start, stock_end = float(common[0][0]['close']), float(common[-1][0]['close'])
        index_start, index_end = float(common[0][1]['close']), float(common[-1][1]['close'])
        stock_return = (stock_end / stock_start - 1) * 100 if stock_start else None
        index_return = (index_end / index_start - 1) * 100 if index_start else None
        if stock_return is not None and index_return is not None:
            relative_series = []
            for stock_row, index_row in common:
                stock_close, index_close = float(stock_row['close']), float(index_row['close'])
                stock_index = stock_close / stock_start * 100 if stock_start else None
                benchmark_index = index_close / index_start * 100 if index_start else None
                if stock_index is None or benchmark_index is None:
                    continue
                relative_series.append({
                    'date': stock_row.get('date'),
                    'stockIndex': round(stock_index, 4),
                    'benchmarkIndex': round(benchmark_index, 4),
                    'excessPct': round(stock_index - benchmark_index, 4),
                })
            metrics['relativeStrength'] = {
                'benchmarkCode': '000001', 'benchmarkName': '上证指数',
                'observations': len(common), 'startDate': common[0][0].get('date'),
                'endDate': common[-1][0].get('date'),
                'stockReturnPct': round(stock_return, 2),
                'benchmarkReturnPct': round(index_return, 2),
                'excessReturnPct': round(stock_return - index_return, 2),
                'series': relative_series,
            }
    return metrics


def _workflow_history_payload(code, *, local_only=False, count=90):
    price_payload = (tdx_read_kline(code, count, 101, 1) if local_only
                     else kline_with_fallback(code, 101, 1, count))
    history = _workflow_history_rows(price_payload, count)
    benchmark = []
    benchmark_payload = None
    if not local_only:
        benchmark_payload = sh_index_kline(count)
        benchmark = _workflow_history_rows(benchmark_payload, count)
    source_name = str(price_payload.get('source_name') or price_payload.get('source') or '')[:120]
    benchmark_source = str((benchmark_payload or {}).get('source_name') or
                           (benchmark_payload or {}).get('source') or '')[:120]
    return {
        'history': history,
        'historySource': source_name,
        'historyLineage': {'upstream': source_name},
        'historyMetrics': _workflow_series_metrics(history, benchmark),
        'benchmark': {
            'code': '000001', 'name': '上证指数', 'history': benchmark,
            'source': {'upstream': benchmark_source},
        } if benchmark else None,
    }


def _workflow_quote_result(source_id, quote, fetched_at, history_payload=None,
                           history_error=''):
    price = quote.get('price')
    previous = quote.get('prev_close')
    pct = quote.get('pct')
    if pct is None:
        try:
            pct = round((float(price) / float(previous) - 1) * 100, 2) if float(previous) else None
        except (TypeError, ValueError, ZeroDivisionError):
            pct = None
    upstream = str(quote.get('source_name') or quote.get('source') or '')[:120]
    evidence = {
        'code': quote.get('code'), 'name': quote.get('name'), 'price': price,
        'prevClose': previous, 'pct': pct, 'high': quote.get('high'),
        'low': quote.get('low'), 'amount': quote.get('amount'),
        'source': quote.get('source'), 'sourceName': quote.get('source_name'),
    }
    if isinstance(history_payload, dict):
        evidence.update({key: value for key, value in history_payload.items() if value is not None})
    if history_error:
        evidence['historyError'] = str(history_error)[:240]
    observations = ((evidence.get('historyMetrics') or {}).get('observations')
                    if isinstance(evidence.get('historyMetrics'), dict) else 0)
    history_note = '；连续日 K %d 条' % observations if observations else ''
    return {
        'sourceId': source_id, 'status': 'degraded' if history_error else 'ok',
        'fetchedAt': fetched_at,
        'upstream': upstream,
        'summary': '%s %s，现价 %s，涨跌幅 %s%%%s' % (
            quote.get('code') or '', quote.get('name') or '',
            '--' if price is None else price, '--' if pct is None else pct, history_note),
        'error': str(history_error)[:240],
        'evidence': [evidence],
    }


def collect_research_workflow_sources(item):
    """Run only the sources frozen in a user-confirmed active workflow."""
    target = item.get('target') if isinstance(item.get('target'), dict) else {}
    code = normalize_code(str(target.get('code') or ''))
    needs_history = _workflow_needs_price_history(item)
    results = []
    for source_id in item.get('sources') or []:
        fetched_at = now_bj().isoformat(timespec='seconds')
        try:
            if source_id == 'official_disclosures':
                data = cninfo_disclosures(code, 8)
                rows = data.get('items') or []
                results.append({
                    'sourceId': source_id, 'status': 'ok', 'fetchedAt': fetched_at,
                    'upstream': '巨潮资讯',
                    'summary': '读取 %d 条最近公告；官方索引共 %s 条。' % (
                        len(rows), data.get('total') if data.get('total') is not None else '--'),
                    'evidence': [{
                        'id': row.get('id'), 'title': row.get('title'), 'date': row.get('date'),
                        'publishedAt': row.get('published_at'), 'url': row.get('pdf_url'),
                        'focus': row.get('focus') is True,
                    } for row in rows[:8]],
                })
            elif source_id == 'market_quote':
                quote = quote_with_fallback(code)
                history, history_error = None, ''
                if needs_history:
                    try:
                        history = _workflow_history_payload(code, local_only=False, count=90)
                    except Exception as exc:
                        history_error = '连续 K 线读取失败：%s' % exc
                results.append(_workflow_quote_result(
                    source_id, quote, fetched_at, history, history_error))
            elif source_id == 'tdx_local':
                quote = tdx_read_quote(code)
                history, history_error = None, ''
                if needs_history:
                    try:
                        history = _workflow_history_payload(code, local_only=True, count=90)
                    except Exception as exc:
                        history_error = 'TQ-Local 连续 K 线读取失败：%s' % exc
                results.append(_workflow_quote_result(
                    source_id, quote, fetched_at, history, history_error))
            elif source_id == 'akshare_macro':
                snapshot = akshare_research_snapshot(refresh=True)
                summary = snapshot.get('summary') or {}
                results.append({
                    'sourceId': source_id,
                    'status': 'ok' if snapshot.get('status') == 'ok' else 'degraded',
                    'fetchedAt': fetched_at, 'upstream': 'AKShare（逐项保留最终上游）',
                    'summary': '研究指标 %s 项，当前 %s，陈旧 %s，不可用 %s。' % (
                        summary.get('metrics', 0), summary.get('current', 0),
                        summary.get('stale', 0), summary.get('unavailable', 0)),
                    'evidence': snapshot.get('modules') or [],
                    'error': '; '.join(str(row.get('error') or '')
                                      for row in (snapshot.get('errors') or [])[:5]),
                })
            elif source_id == 'event_news':
                config = load_event_service_config()
                if not config.get('enabled'):
                    raise ValueError('事件影响雷达尚未单独授权')
                snapshot = event_service_status(include_impact=True)
                impact = snapshot.get('impact') if isinstance(snapshot.get('impact'), dict) else {}
                events = impact.get('items') if isinstance(impact.get('items'), list) else []
                results.append({
                    'sourceId': source_id, 'status': 'ok', 'fetchedAt': fetched_at,
                    'upstream': '已授权事件影响服务',
                    'summary': '读取 %d 条可追踪事件路径。' % len(events),
                    'evidence': events[:10],
                })
            else:
                raise ValueError('未知研究来源')
        except Exception as exc:
            results.append({
                'sourceId': source_id, 'status': 'unavailable', 'fetchedAt': fetched_at,
                'upstream': '', 'summary': '本次读取失败，不影响其他来源。',
                'evidence': [], 'error': str(exc)[:240],
            })
    return results


def _research_watch_attention(workflow, change, timestamp, repair=False):
    watch = workflow.get('watch') if isinstance(workflow.get('watch'), dict) else {}
    fingerprint = str(change.get('fingerprint') or 'repair')[:40]
    workflow_id = str(workflow.get('id') or '')[:120]
    target = workflow.get('target') if isinstance(workflow.get('target'), dict) else {}
    name = str(workflow.get('title') or target.get('name') or target.get('code') or '研究流程')[:120]
    count = len(change.get('changes') or [])
    return {
        'id': 'research-watch:%s:%s' % (workflow_id, fingerprint),
        'fingerprint': 'research-watch:%s:%s' % (workflow_id, fingerprint),
        'kind': 'research_watch', 'priority': 'medium',
        'delivery': str(watch.get('delivery') or 'center_only'),
        'page': 'strategy', 'createdAt': timestamp,
        'expiresAt': timestamp + 14 * 24 * 60 * 60 * 1000,
        'title': ('研究值守需要检查：' if repair else '研究值守发现变化：') + name,
        'detail': (('连续读取失败，相关来源已暂停，请检查来源状态。' if repair else
                    '已发现 %d 项来源状态或候选证据集合变化，请核对事实差异。' % count)),
        'reason': ('你曾逐流程授权值守；失败只生成一次修复事项' if repair else
                   '你曾逐流程授权值守；无实质变化时不会提醒'),
        'workflowId': workflow_id, 'watchChange': change,
    }


def _ai_research_draft_attention(workflow, job, timestamp):
    workflow_id = str((workflow or {}).get('id') or '')[:120]
    target = (workflow or {}).get('target') if isinstance((workflow or {}).get('target'), dict) else {}
    name = str((workflow or {}).get('title') or target.get('name') or target.get('code') or '研究流程')[:120]
    job_id = str((job or {}).get('id') or '')[:180]
    return {
        'id': 'ai-research-draft:' + job_id,
        'fingerprint': 'ai-research-draft:' + job_id,
        'kind': 'ai_research_draft', 'priority': 'medium', 'delivery': 'center_only',
        'page': 'strategy', 'createdAt': timestamp,
        'expiresAt': timestamp + 14 * 24 * 60 * 60 * 1000,
        'title': 'AI 研判草稿待核验：' + name,
        'detail': 'DeepSeek 已基于冻结公告片段生成未核验草稿；请先核对原始证据。',
        'reason': '你曾为这条研究流程单独授权限额 AI 值班',
        'workflowId': workflow_id, 'jobId': job_id,
        'runId': str((job or {}).get('runId') or '')[:180],
        'notEvidence': True, 'automaticConclusion': False,
    }


def _queue_ai_research_job_unlocked(current, workflow, run, change, current_time):
    """Queue inside the watch commit; never performs network I/O."""
    if not create_ai_research_job:
        return None, 'unavailable'
    data = current.get('data') if isinstance(current.get('data'), dict) else {}
    delegations = [dict(row) for row in (data.get('ai_research_delegations') or [])
                   if isinstance(row, dict) and row.get('workflowId')]
    index = next((i for i, row in enumerate(delegations)
                  if str(row.get('workflowId') or '') == str(workflow.get('id') or '')), -1)
    if index < 0:
        return None, 'not_authorized'
    provider = ai_research_provider_status(load_config()) if ai_research_provider_status else {'ready': False}
    if not provider.get('ready') or ai_research_delegation_state(
            delegations[index], workflow, current_time, provider) != 'active':
        delegations[index]['lastBlockedReason'] = 'provider_or_authorization_changed'
        data['ai_research_delegations'] = delegations[-PROFILE_LIST_LIMITS['ai_research_delegations']:]
        return None, 'delegation_inactive'
    jobs = [dict(row) for row in (data.get('ai_research_jobs') or [])
            if isinstance(row, dict) and row.get('id')]
    preferences = _ai_service_preferences(data)
    if preferences.get('paused'):
        delegations[index]['lastBlockedReason'] = 'global_ai_paused'
        delegations[index]['lastBlockedAt'] = current_time.isoformat(timespec='seconds')
        data['ai_research_delegations'] = delegations[-PROFILE_LIST_LIMITS['ai_research_delegations']:]
        return None, 'global_ai_paused'
    job, reason = create_ai_research_job(
        delegations[index], workflow, run, change, jobs, current_time,
        preferences.get('dailyLimit', 3))
    if job:
        jobs.append(job)
        delegations[index]['lastJobId'] = job['id']
        delegations[index]['lastBlockedReason'] = None
    elif reason not in {'ineligible_change', 'duplicate'}:
        delegations[index]['lastBlockedReason'] = reason
        delegations[index]['lastBlockedAt'] = current_time.isoformat(timespec='seconds')
    data['ai_research_delegations'] = delegations[-PROFILE_LIST_LIMITS['ai_research_delegations']:]
    data['ai_research_jobs'] = jobs[-PROFILE_LIST_LIMITS['ai_research_jobs']:]
    return job, reason


def _filter_ai_research_citations(draft, job):
    allowed = {'official_disclosures'}
    for source in job.get('frozenEvidence') or []:
        allowed.add(str(source.get('sourceId') or ''))
        for row in source.get('evidence') or []:
            if isinstance(row, dict):
                allowed.update(str(row.get(key) or '') for key in ('id', 'title') if row.get(key))
    value = dict(draft or {})
    value['citations'] = [row for row in (value.get('citations') or [])
                          if any(token and token in str(row) for token in allowed)][:12]
    return value


def _manual_ai_research_job(workflow, run, current_time, request_id=''):
    """Build a bounded one-shot job from the latest server-side frozen run."""
    frozen = []
    for result in (run or {}).get('results') or []:
        if not isinstance(result, dict):
            continue
        refs = []
        for evidence in (result.get('evidence') or [])[:12]:
            if not isinstance(evidence, dict):
                continue
            ref = {}
            for name, limit in (('id', 180), ('title', 500), ('date', 80),
                                ('publishedAt', 80), ('asOf', 80), ('source', 180),
                                ('summary', 800), ('detail', 1000), ('url', 500)):
                if evidence.get(name) is not None:
                    ref[name] = str(evidence.get(name) or '')[:limit]
            refs.append(ref)
        frozen.append({
            'sourceId': str(result.get('sourceId') or '')[:120],
            'status': str(result.get('status') or '')[:40],
            'upstream': str(result.get('upstream') or '')[:180],
            'summary': str(result.get('summary') or '')[:1000],
            'evidence': refs,
        })
    # The result card contains deterministic calculations derived from the same
    # frozen run (for example 90-day range, volume coverage and relative
    # strength). Attach them back to their original source so the model does not
    # incorrectly report already-computed evidence as missing.
    result_card = (run or {}).get('resultCard') if isinstance((run or {}).get('resultCard'), dict) else {}
    for fact in result_card.get('keyFacts') or []:
        if not isinstance(fact, dict):
            continue
        source_id = str(fact.get('sourceId') or '')[:120]
        target_source = next((row for row in frozen if row.get('sourceId') == source_id), None)
        if not target_source or len(target_source['evidence']) >= 16:
            continue
        evidence_id = str(fact.get('evidenceId') or ('result-fact:' + source_id))[:180]
        if any(str(row.get('id') or '') == evidence_id for row in target_source['evidence']):
            continue
        target_source['evidence'].append({
            'id': evidence_id,
            'title': str(fact.get('title') or '研究结果事实')[:500],
            'summary': str(fact.get('detail') or '')[:1200],
            'asOf': str(fact.get('asOf') or '')[:80],
            'url': str(fact.get('url') or '')[:500],
            'derivedBy': 'DeepPulse deterministic result card',
        })
    technical = (result_card.get('technicalAnalysis')
                 if isinstance(result_card.get('technicalAnalysis'), dict) else {})
    if technical.get('status') == 'ready':
        source_id = str(technical.get('sourceId') or 'market_quote')[:120]
        target_source = next((row for row in frozen if row.get('sourceId') == source_id), None)
        if target_source and len(target_source['evidence']) < 16:
            technical_ref = {
                key: technical.get(key) for key in (
                    'modelVersion', 'status', 'observations', 'asOf', 'lastClose',
                    'movingAverages', 'volume', 'rsi14', 'atr14', 'atrPct',
                    'macd', 'bollinger', 'referenceLevels', 'methods', 'boundary')
                if technical.get(key) is not None
            }
            target_source['evidence'].append({
                'id': 'technical-indicators:' + str(run.get('id') or '')[:120],
                'title': '冻结日K的本地技术指标计算',
                'summary': json.dumps(technical_ref, ensure_ascii=False,
                                      sort_keys=True, separators=(',', ':'))[:6000],
                'asOf': str(technical.get('asOf') or run.get('ranAt') or '')[:80],
                'derivedBy': str(technical.get('modelVersion') or
                                 TECHNICAL_INDICATORS_MODEL_VERSION),
                'notTradingSignal': True,
            })
    token = re.sub(r'[^a-zA-Z0-9_-]', '', str(request_id or ''))[:48] or secrets.token_hex(12)
    job_id = 'ai-job:manual:' + hashlib.sha256(
        ('%s|%s|%s' % (workflow.get('id'), run.get('id'), token)).encode('utf-8')).hexdigest()[:24]
    return {
        'id': job_id, 'idempotencyKey': job_id, 'modelVersion': AI_RESEARCH_DUTY_MODEL_VERSION,
        'workflowId': str(workflow.get('id') or ''), 'delegationId': None,
        'trigger': 'manual_answer', 'triggerKinds': ['explicit_user_request'],
        'promptVersion': 'research-answer-v1', 'maxTokens': 1400,
        'runId': str(run.get('id') or ''),
        'evidenceAsOf': str(run.get('ranAt') or current_time.isoformat(timespec='seconds')),
        'sourceEvidenceIds': [row.get('sourceId') for row in frozen if row.get('sourceId')],
        'frozenEvidence': frozen, 'question': str(workflow.get('question') or '')[:1200],
        'target': dict(workflow.get('target') or {}),
        'createdAt': current_time.isoformat(timespec='seconds'),
        'startedAt': current_time.isoformat(timespec='seconds'),
        'status': 'running', 'attempts': 1, 'delivery': 'inline_only',
        'explicitUserRequest': True, 'notEvidence': True,
        'automaticConclusion': False, 'automaticTradingAction': False,
    }


def generate_workflow_ai_answer(workflow_id, request_id='', provider=None, now=None):
    """Generate and persist one explicit inline answer without enabling background duty."""
    if not all((build_ai_research_messages, parse_ai_research_draft)):
        raise ValueError('AI 研判模块当前不可用')
    current_time = now if isinstance(now, datetime) else now_bj()
    provider_state = ai_research_provider_status(load_config()) if ai_research_provider_status else {'ready': False}
    if not provider_state.get('ready'):
        raise ValueError(str(provider_state.get('reason') or '请先连接并验证 DeepSeek API'))
    existing_job = None
    with _profile_lock:
        current = _read_profile_unlocked()
        workflows = [row for row in (current['data'].get('research_workflows') or [])
                     if isinstance(row, dict)]
        workflow = next((row for row in workflows
                         if str(row.get('id') or '') == str(workflow_id or '')), None)
        if not workflow or not (workflow.get('runs') or []):
            raise ValueError('请先执行一次研究流程，形成可冻结的事实底稿')
        run = (workflow.get('runs') or [])[-1]
        job = _manual_ai_research_job(workflow, run, current_time, request_id)
        jobs = [dict(row) for row in (current['data'].get('ai_research_jobs') or [])
                if isinstance(row, dict) and row.get('id')]
        existing = next((row for row in jobs if row.get('id') == job['id']), None)
        if existing:
            existing_job = existing
        else:
            if any(row.get('workflowId') == workflow.get('id') and row.get('trigger') == 'manual_answer'
                   and row.get('status') == 'running' for row in jobs):
                raise ValueError('这条研究流程已有一份 AI 研判正在生成')
            jobs.append(job)
            current['data']['ai_research_jobs'] = jobs[-PROFILE_LIST_LIMITS['ai_research_jobs']:]
            _write_profile_unlocked(current)
    if existing_job:
        return {'job': existing_job, 'workflows': research_workflows_status()}

    response = None
    draft = None
    error_code = None
    try:
        response = (provider or ai_research_llm)(build_ai_research_messages(job), job['maxTokens'])
        draft = _filter_ai_research_citations(parse_ai_research_draft(response.get('content')), job)
    except (ValueError, json.JSONDecodeError):
        error_code = 'invalid_output'
    except Exception:
        error_code = 'provider_failed'

    with _profile_lock:
        current = _read_profile_unlocked()
        data = current['data']
        jobs = [dict(row) for row in (data.get('ai_research_jobs') or []) if isinstance(row, dict)]
        index = next((i for i, row in enumerate(jobs) if row.get('id') == job['id']), -1)
        if index < 0:
            raise ValueError('研究流程已变化，本次 AI 返回未保存')
        live_workflow = next((row for row in (data.get('research_workflows') or [])
                             if isinstance(row, dict) and row.get('id') == workflow.get('id')), None)
        saved_job = jobs[index]
        saved_job['finishedAt'] = current_time.isoformat(timespec='seconds')
        if not live_workflow or not any(row.get('id') == run.get('id') for row in live_workflow.get('runs') or []):
            saved_job.update(status='discarded_after_revocation', errorCode='workflow_changed')
            saved_job.pop('output', None)
        elif error_code:
            saved_job.update(status='failed_provider', errorCode=error_code)
        else:
            saved_job.update(status='completed_draft', errorCode=None,
                             model=str(response.get('model') or '')[:120],
                             usage=response.get('usage') or {}, output=draft,
                             reviewStatus='pending_review', notEvidence=True,
                             automaticConclusion=False, automaticCompletion=False,
                             automaticTradingAction=False)
        jobs[index] = saved_job
        data['ai_research_jobs'] = jobs[-PROFILE_LIST_LIMITS['ai_research_jobs']:]
        saved = _write_profile_unlocked(current)
    return {'job': saved_job, 'workflows': research_workflows_status(saved)}


def process_ai_research_jobs_once(now=None, provider=None):
    """Claim under lock, call provider without lock, then conditionally commit."""
    if not all((ai_research_delegation_state, build_ai_research_messages, parse_ai_research_draft)):
        return {'state': 'unavailable', 'processed': 0}
    current_time = now if isinstance(now, datetime) else now_bj()
    caller = provider or ai_research_llm
    lease = secrets.token_hex(12)
    claimed = None
    jobs_changed = False
    with _profile_lock:
        current = _read_profile_unlocked()
        data = current['data']
        service_preferences = _ai_service_preferences(data)
        workflows = [row for row in (data.get('research_workflows') or []) if isinstance(row, dict)]
        delegations = [dict(row) for row in (data.get('ai_research_delegations') or []) if isinstance(row, dict)]
        jobs = [dict(row) for row in (data.get('ai_research_jobs') or []) if isinstance(row, dict)]
        for index, job in enumerate(jobs):
            if job.get('status') != 'queued':
                continue
            workflow = next((row for row in workflows if str(row.get('id') or '') == str(job.get('workflowId') or '')), None)
            delegation = next((row for row in delegations if str(row.get('id') or '') == str(job.get('delegationId') or '')), None)
            provider_state = ai_research_provider_status(load_config()) if ai_research_provider_status else {'ready': False}
            if service_preferences.get('paused') or int(service_preferences.get('dailyLimit') or 0) <= 0:
                job.update(status='cancelled', finishedAt=current_time.isoformat(timespec='seconds'),
                           errorCode='global_ai_paused')
                jobs[index] = job
                jobs_changed = True
                continue
            if (not workflow or not delegation or not provider_state.get('ready') or
                    ai_research_delegation_state(delegation, workflow, current_time, provider_state) != 'active'):
                job.update(status='cancelled', finishedAt=current_time.isoformat(timespec='seconds'),
                           errorCode='authorization_inactive')
                jobs[index] = job
                jobs_changed = True
                continue
            job.update(status='running', startedAt=current_time.isoformat(timespec='seconds'),
                       attempts=1, leaseToken=lease, delegationRevision=delegation.get('revision'))
            jobs[index] = job
            claimed = dict(job)
            jobs_changed = True
            break
        if jobs_changed:
            data['ai_research_jobs'] = jobs[-PROFILE_LIST_LIMITS['ai_research_jobs']:]
            _write_profile_unlocked(current)
    if not claimed:
        return {'state': 'idle', 'processed': 0}

    response = None
    draft = None
    error_code = None
    try:
        response = caller(build_ai_research_messages(claimed), claimed.get('maxTokens') or 900)
        draft = _filter_ai_research_citations(parse_ai_research_draft(response.get('content')), claimed)
    except (ValueError, json.JSONDecodeError):
        error_code = 'invalid_output'
    except Exception:
        error_code = 'provider_failed'

    with _profile_lock:
        current = _read_profile_unlocked()
        data = current['data']
        service_preferences = _ai_service_preferences(data)
        jobs = [dict(row) for row in (data.get('ai_research_jobs') or []) if isinstance(row, dict)]
        index = next((i for i, row in enumerate(jobs)
                      if row.get('id') == claimed.get('id') and row.get('leaseToken') == lease), -1)
        if index < 0:
            return {'state': 'superseded', 'processed': 1}
        workflows = [row for row in (data.get('research_workflows') or []) if isinstance(row, dict)]
        delegations = [dict(row) for row in (data.get('ai_research_delegations') or []) if isinstance(row, dict)]
        workflow = next((row for row in workflows if str(row.get('id') or '') == str(claimed.get('workflowId') or '')), None)
        delegation = next((row for row in delegations if str(row.get('id') or '') == str(claimed.get('delegationId') or '')), None)
        provider_state = ai_research_provider_status(load_config()) if ai_research_provider_status else {'ready': False}
        active = (not service_preferences.get('paused') and workflow and delegation and provider_state.get('ready')
                  and delegation.get('revision') == claimed.get('delegationRevision')
                  and ai_research_delegation_state(delegation, workflow, current_time, provider_state) == 'active')
        job = jobs[index]
        job.pop('leaseToken', None)
        job['finishedAt'] = current_time.isoformat(timespec='seconds')
        if not active:
            job.update(status='discarded_after_revocation',
                       errorCode=('global_ai_paused' if service_preferences.get('paused')
                                  else 'authorization_changed'))
        elif error_code:
            job.update(status='failed_provider', errorCode=error_code)
        else:
            job.update(status='completed_draft', errorCode=None,
                       model=str(response.get('model') or '')[:120], usage=response.get('usage') or {},
                       output=draft, notEvidence=True, automaticConclusion=False,
                       automaticCompletion=False, automaticTradingAction=False)
            delegation['lastVerifiedAt'] = current_time.isoformat(timespec='seconds')
            delegation['lastJobId'] = job['id']
            d_index = next((i for i, row in enumerate(delegations)
                            if row.get('id') == delegation.get('id')), -1)
            if d_index >= 0:
                delegations[d_index] = delegation
            inbox = [dict(row) for row in (data.get('attention_inbox') or [])
                     if isinstance(row, dict) and row.get('id')]
            attention = _ai_research_draft_attention(
                workflow, job, int(current_time.timestamp() * 1000))
            if not any(row.get('id') == attention['id'] for row in inbox):
                inbox.append(attention)
            data['attention_inbox'] = inbox[-PROFILE_LIST_LIMITS['attention_inbox']:]
        jobs[index] = job
        data['ai_research_jobs'] = jobs[-PROFILE_LIST_LIMITS['ai_research_jobs']:]
        data['ai_research_delegations'] = delegations[-PROFILE_LIST_LIMITS['ai_research_delegations']:]
        _write_profile_unlocked(current)
    return {'state': job.get('status'), 'processed': 1, 'jobId': job.get('id')}


def process_research_watches_once(now=None, collector=None, workflow_id='', force=False):
    """Run at most one due watch. No opt-in means no source access."""
    if not all((research_watch_is_due, research_watch_state, record_workflow_run,
                research_watch_material_change, research_watch_next_check)):
        return {'state': 'unavailable', 'checked': 0, 'published': 0}
    current_time = now if isinstance(now, datetime) else now_bj()
    selected = None
    with _profile_lock:
        current = _read_profile_unlocked()
        rows = [dict(row) for row in (current['data'].get('research_workflows') or [])
                if isinstance(row, dict) and row.get('id')]
        changed = False
        for index, row in enumerate(rows):
            watch = dict(row.get('watch') or {})
            if not watch:
                continue
            state_name = research_watch_state(row, current_time)
            if state_name in {'expired', 'reauthorization_required', 'workflow_inactive', 'invalid'}:
                if watch.get('enabled') or watch.get('status') != state_name:
                    watch.update(enabled=False, status=state_name, nextCheckAt=None)
                    row['watch'] = watch
                    rows[index] = row
                    changed = True
                continue
            if not force and state_name == 'active':
                try:
                    scheduled = datetime.fromisoformat(str(watch.get('nextCheckAt') or '').replace('Z', '+00:00'))
                    scheduled = scheduled.astimezone(BJC) if scheduled.tzinfo else scheduled.replace(tzinfo=BJC)
                    if current_time - scheduled > timedelta(hours=6):
                        watch.update(lastMissedAt=scheduled.isoformat(timespec='seconds'),
                                     nextCheckAt=research_watch_next_check(
                                         current_time, watch.get('frequency') or 'close'))
                        row['watch'] = watch
                        rows[index] = row
                        changed = True
                        continue
                except ValueError:
                    pass
            matches = not workflow_id or str(row.get('id') or '') == str(workflow_id)
            if selected is None and matches and state_name == 'active' and (force or research_watch_is_due(row, current_time)):
                selected = dict(row)
        if changed:
            current['data']['research_workflows'] = rows[-PROFILE_LIST_LIMITS['research_workflows']:]
            _write_profile_unlocked(current)
    if not selected:
        return {'state': 'idle', 'checked': 0, 'published': 0}

    watch = selected.get('watch') or {}
    paused_sources = set(watch.get('pausedSources') or [])
    allowed_sources = [source for source in (watch.get('sources') or []) if source not in paused_sources]
    if not allowed_sources:
        return {'state': 'paused_no_sources', 'checked': 0, 'published': 0}
    collection_target = dict(selected)
    collection_target['sources'] = allowed_sources
    source_loader = collector or collect_research_workflow_sources
    source_results = source_loader(collection_target)
    timestamp = int(current_time.timestamp() * 1000)

    with _profile_lock:
        current = _read_profile_unlocked()
        rows = [dict(row) for row in (current['data'].get('research_workflows') or [])
                if isinstance(row, dict) and row.get('id')]
        index = next((i for i, row in enumerate(rows)
                      if str(row.get('id') or '') == str(selected.get('id') or '')), -1)
        if index < 0 or research_watch_state(rows[index], current_time) != 'active':
            return {'state': 'cancelled', 'checked': 0, 'published': 0}
        live = rows[index]
        live_watch = dict(live.get('watch') or {})
        if live_watch.get('methodFingerprint') != watch.get('methodFingerprint'):
            return {'state': 'reauthorization_required', 'checked': 0, 'published': 0}
        previous = (live.get('runs') or [])[-1] if (live.get('runs') or []) else None
        updated, run = record_workflow_run(live, source_results, current_time)
        run['trigger'] = 'watch'
        change = research_watch_material_change(previous, run) if previous else {
            'modelVersion': RESEARCH_WATCH_MODEL_VERSION, 'changed': False,
            'changes': [], 'fingerprint': '', 'automaticConclusion': False,
            'automaticTradingAction': False,
            'boundary': '首次值守只建立基线，不产生变化提醒。',
        }
        live_watch = dict(updated.get('watch') or live_watch)
        failures = dict(live_watch.get('sourceFailures') or {})
        newly_paused = []
        for result in source_results:
            source_id = str(result.get('sourceId') or '')
            if not source_id:
                continue
            failures[source_id] = 0 if result.get('status') == 'ok' else int(failures.get(source_id) or 0) + 1
            if failures[source_id] >= 3 and source_id not in paused_sources:
                paused_sources.add(source_id)
                newly_paused.append(source_id)
        live_watch.update(
            lastCheckedAt=current_time.isoformat(timespec='seconds'),
            nextCheckAt=research_watch_next_check(current_time, live_watch.get('frequency') or 'close'),
            sourceFailures=failures, pausedSources=sorted(paused_sources),
        )
        published = 0
        inbox = [row for row in (current['data'].get('attention_inbox') or [])
                 if isinstance(row, dict) and row.get('id')]
        if change.get('changed') and change.get('fingerprint') != live_watch.get('lastChangeFingerprint'):
            live_watch.update(lastChangeAt=current_time.isoformat(timespec='seconds'),
                              lastChangeFingerprint=change.get('fingerprint'), lastChange=change)
            item = _research_watch_attention(updated, change, timestamp)
            if not any(row.get('id') == item['id'] for row in inbox):
                inbox.append(item)
                published += 1
            ai_job, _ai_reason = _queue_ai_research_job_unlocked(
                current, updated, run, change, current_time)
            if ai_job:
                _ai_research_wake.set()
        if newly_paused:
            repair_change = {
                'modelVersion': RESEARCH_WATCH_MODEL_VERSION,
                'changed': True, 'changes': [{'sourceId': source, 'kind': 'paused_after_failures'} for source in newly_paused],
                'fingerprint': 'repair-' + hashlib.sha256('|'.join(sorted(newly_paused)).encode()).hexdigest()[:16],
                'automaticConclusion': False, 'automaticTradingAction': False,
            }
            repair_item = _research_watch_attention(updated, repair_change, timestamp, repair=True)
            if not any(row.get('id') == repair_item['id'] for row in inbox):
                inbox.append(repair_item)
                published += 1
        if len(paused_sources) >= len(live_watch.get('sources') or []):
            live_watch.update(enabled=False, status='paused_error', nextCheckAt=None)
        updated['watch'] = live_watch
        rows[index] = updated
        current['data']['research_workflows'] = rows[-PROFILE_LIST_LIMITS['research_workflows']:]
        current['data']['attention_inbox'] = inbox[-PROFILE_LIST_LIMITS['attention_inbox']:]
        saved = _write_profile_unlocked(current)
    return {'state': 'checked', 'checked': 1, 'published': published,
            'run': run, 'change': change, 'workflows': research_workflows_status(saved)}


def mutate_research_workflow(action, payload=None):
    body = payload if isinstance(payload, dict) else {}
    clean_action = str(action or '').strip()
    if clean_action == 'preview':
        preview = preview_research_workflow(body.get('draft'))
        suggestion_id = str(body.get('suggestionId') or '').strip()[:180]
        suggestions = None
        if suggestion_id:
            with _profile_lock:
                current = _read_profile_unlocked()
                _record_research_suggestion_progress(
                    current, suggestion_id, 'preview', body.get('draft'))
                saved = _write_profile_unlocked(current)
            suggestions = research_suggestions_status(saved)
        return {'preview': preview, 'suggestions': suggestions}
    if clean_action == 'confirm':
        live_preview = preview_research_workflow(body.get('draft'))
        if str(body.get('previewId') or '') != live_preview.get('previewId'):
            raise ValueError('研究草稿已变化，请重新预览后确认')
        created = create_workflow(live_preview, body.get('confirmations'), now_bj())
        origin_id = str(body.get('originWorkflowId') or '').strip()[:180]
        origin_kind = str(body.get('originKind') or '').strip()[:30]
        suggestion_id = str(body.get('suggestionId') or '').strip()[:180]
        with _profile_lock:
            current = _read_profile_unlocked()
            rows = [row for row in (current['data'].get('research_workflows') or [])
                    if isinstance(row, dict) and row.get('id')]
            origin = next((row for row in rows if str(row.get('id') or '') == origin_id), None)
            if origin_id and not origin:
                raise ValueError('来源研究流程已不存在，请重新载入后再创建')
            created = attach_workflow_lineage(created, origin, rows, origin_kind)
            suggestions = []
            if suggestion_id:
                suggestion_state = research_suggestions_status(current)
                suggestions = [dict(row) for row in (suggestion_state.get('items') or [])
                               if isinstance(row, dict)]
                suggestion_index = next((i for i, row in enumerate(suggestions)
                                         if str(row.get('id') or '') == suggestion_id), -1)
                if suggestion_index < 0:
                    raise ValueError('来源研究建议已经变化，请不带建议来源重新预览')
                proposed = suggestions[suggestion_index].get('proposedDraft') or {}
                if (research_suggestion_draft_fingerprint(proposed) !=
                        research_suggestion_draft_fingerprint(live_preview.get('draft') or {})):
                    raise ValueError('建议草稿已被编辑，请重新预览后作为独立流程创建')
                suggestions[suggestion_index] = mutate_research_suggestion_item(
                    suggestions[suggestion_index], 'accept', now_bj(), created.get('id'))
                current['data']['research_suggestions'] = suggestions[-PROFILE_LIST_LIMITS['research_suggestions']:]
            rows.append(created)
            current['data']['research_workflows'] = rows[-PROFILE_LIST_LIMITS['research_workflows']:]
            saved = _write_profile_unlocked(current)
        return {'created': created, 'workflows': research_workflows_status(saved),
                'suggestions': research_suggestions_status(saved)}

    workflow_id = str(body.get('workflowId') or '').strip()[:180]
    if not workflow_id:
        raise ValueError('研究流程 ID 是必需的')
    if clean_action == 'ai_answer':
        return generate_workflow_ai_answer(
            workflow_id, str(body.get('requestId') or '')[:64])
    if clean_action in {'delete_preview', 'delete_confirm'}:
        def build_delete_preview(profile):
            data = profile.get('data') if isinstance(profile.get('data'), dict) else {}
            workflows = [row for row in (data.get('research_workflows') or [])
                         if isinstance(row, dict) and row.get('id')]
            workflow = next((row for row in workflows
                             if str(row.get('id') or '') == workflow_id), None)
            if not workflow:
                raise ValueError('研究流程不存在，可能已经被删除')
            attention = [row for row in (data.get('attention_inbox') or [])
                         if isinstance(row, dict)
                         and str(row.get('workflowId') or '') == workflow_id]
            jobs = [row for row in (data.get('ai_research_jobs') or [])
                    if isinstance(row, dict)
                    and str(row.get('workflowId') or '') == workflow_id]
            delegations = [row for row in (data.get('ai_research_delegations') or [])
                           if isinstance(row, dict)
                           and str(row.get('workflowId') or '') == workflow_id]
            runs = [row for row in (workflow.get('runs') or []) if isinstance(row, dict)]
            evidence_count = sum(
                len(result.get('evidence') or [])
                for run in runs for result in (run.get('results') or [])
                if isinstance(result, dict))
            active_jobs = sum(1 for row in jobs if row.get('status') in {'queued', 'running'})
            revision = int(profile.get('revision') or 0)
            fingerprint_source = {
                'workflowId': workflow_id,
                'updatedAt': workflow.get('updatedAt'),
                'status': workflow.get('status'),
                'runIds': [str(row.get('id') or '') for row in runs],
                'jobIds': [str(row.get('id') or '') for row in jobs],
                'attentionIds': [str(row.get('id') or '') for row in attention],
                'revision': revision,
            }
            preview_id = 'workflow-delete:' + hashlib.sha256(
                json.dumps(fingerprint_source, ensure_ascii=False, sort_keys=True,
                           separators=(',', ':')).encode('utf-8')).hexdigest()[:24]
            kind = 'template' if workflow.get('kind') == 'template' else 'workflow'
            consequences = [
                '移除这张%s卡片' % ('模板' if kind == 'template' else '研究流程'),
            ]
            if runs:
                consequences.append('永久删除 %d 次执行记录和其中 %d 条候选证据' % (
                    len(runs), evidence_count))
            if jobs:
                consequences.append('永久删除 %d 份 AI 草稿或调用记录' % len(jobs))
            if attention:
                consequences.append('清理 %d 条由该流程产生的提醒' % len(attention))
            if delegations:
                consequences.append('撤销该流程的 AI 值班授权')
            if active_jobs:
                consequences.append('停止 %d 个排队或运行中的 AI 任务；在途返回不会保存' % active_jobs)
            return {
                'modelVersion': 'research-workflow-delete-v1',
                'previewId': preview_id,
                'profileRevision': revision,
                'workflowId': workflow_id,
                'title': str(workflow.get('title') or '未命名研究流程')[:180],
                'kind': kind,
                'status': str(workflow.get('status') or ''),
                'runCount': len(runs),
                'evidenceCount': evidence_count,
                'aiJobCount': len(jobs),
                'activeAiJobCount': active_jobs,
                'attentionCount': len(attention),
                'hasHistory': bool(runs or jobs),
                'consequences': consequences,
                'confirmationId': 'confirm:delete-workflow',
                'irreversible': True,
                'boundary': '删除不会改变自选、复盘日记或其他研究流程；本操作不可撤销。',
            }

        profile = load_profile()
        preview = build_delete_preview(profile)
        if clean_action == 'delete_preview':
            return {'preview': preview, 'workflows': research_workflows_status(profile)}
        if int(body.get('expectedRevision') or -1) != int(profile.get('revision') or 0):
            raise ValueError('用户档案已经变化，请重新预览删除范围')
        if str(body.get('previewId') or '') != preview.get('previewId'):
            raise ValueError('流程内容或关联记录已经变化，请重新预览删除范围')
        confirmations = {str(row or '').strip() for row in (body.get('confirmations') or [])}
        if preview['confirmationId'] not in confirmations:
            raise ValueError('请先确认永久删除范围')
        with _profile_lock:
            current = _read_profile_unlocked()
            if int(body.get('expectedRevision') or -1) != int(current.get('revision') or 0):
                raise ValueError('用户档案已经变化，请重新预览删除范围')
            live_preview = build_delete_preview(current)
            if live_preview.get('previewId') != preview.get('previewId'):
                raise ValueError('流程内容或关联记录已经变化，请重新预览删除范围')
            data = current['data']
            removed_attention = [row for row in (data.get('attention_inbox') or [])
                                 if isinstance(row, dict)
                                 and str(row.get('workflowId') or '') == workflow_id]
            removed_attention_ids = {str(row.get('id') or '') for row in removed_attention}
            data['research_workflows'] = [row for row in (data.get('research_workflows') or [])
                                          if not (isinstance(row, dict)
                                                  and str(row.get('id') or '') == workflow_id)]
            for key in ('ai_research_delegations', 'ai_research_jobs',
                        'research_workflow_receipts'):
                data[key] = [row for row in (data.get(key) or [])
                             if not (isinstance(row, dict)
                                     and str(row.get('workflowId') or '') == workflow_id)]
            data['attention_inbox'] = [row for row in (data.get('attention_inbox') or [])
                                       if not (isinstance(row, dict)
                                               and str(row.get('workflowId') or '') == workflow_id)]
            data['attention_feedback'] = [row for row in (data.get('attention_feedback') or [])
                                          if not (isinstance(row, dict)
                                                  and str(row.get('itemId') or '') in removed_attention_ids)]
            dispositions = []
            for row in (data.get('attention_disposition_receipts') or []):
                if not isinstance(row, dict):
                    continue
                target = row.get('target') if isinstance(row.get('target'), dict) else {}
                member_ids = {str(value or '') for value in (row.get('memberIds') or [])}
                references_workflow = (
                    str(target.get('entityId') or '') == workflow_id
                    or str(row.get('workflowId') or '') == workflow_id
                    or bool(member_ids & removed_attention_ids))
                if not references_workflow:
                    dispositions.append(row)
            data['attention_disposition_receipts'] = dispositions
            timestamp = now_bj().isoformat(timespec='seconds')
            suggestions = []
            for row in (data.get('research_suggestions') or []):
                if not isinstance(row, dict):
                    continue
                item = dict(row)
                if str(item.get('workflowId') or '') == workflow_id:
                    item.update(state='dismissed', workflowId=None, dismissedAt=timestamp,
                                dismissReason='workflow_deleted')
                suggestions.append(item)
            data['research_suggestions'] = suggestions[-PROFILE_LIST_LIMITS['research_suggestions']:]
            saved = _write_profile_unlocked(current)
        _event_service_wake.set()
        _ai_research_wake.set()
        return {
            'deleted': live_preview,
            'workflows': research_workflows_status(saved),
            'suggestions': research_suggestions_status(saved),
        }
    if clean_action in {'ai_duty_preview', 'ai_duty_confirm'}:
        profile = load_profile()
        source = next((row for row in (profile.get('data') or {}).get('research_workflows') or []
                       if isinstance(row, dict) and str(row.get('id') or '') == workflow_id), None)
        if not source:
            raise ValueError('研究流程不存在')
        provider = (ai_research_provider_status(load_config()) if ai_research_provider_status
                    else {'ready': False, 'reason': 'AI 值班模块不可用'})
        preview = preview_ai_research_delegation(source, body.get('options'), provider, now_bj())
        preview['profileRevision'] = int(profile.get('revision') or 0)
        if clean_action == 'ai_duty_preview':
            return {'preview': preview, 'workflows': research_workflows_status(profile)}
        if str(body.get('previewId') or '') != preview.get('previewId'):
            raise ValueError('AI 值班范围已经变化，请重新预览后确认')
        with _profile_lock:
            current = _read_profile_unlocked()
            if int(body.get('expectedRevision') or -1) != int(current.get('revision') or 0):
                raise ValueError('用户档案已经变化，请重新预览 AI 值班范围')
            rows = [dict(row) for row in (current['data'].get('research_workflows') or [])
                    if isinstance(row, dict) and row.get('id')]
            workflow = next((row for row in rows if str(row.get('id') or '') == workflow_id), None)
            if not workflow:
                raise ValueError('研究流程不存在')
            live_provider = ai_research_provider_status(load_config())
            live_preview = preview_ai_research_delegation(workflow, body.get('options'), live_provider, now_bj())
            live_preview['profileRevision'] = int(current.get('revision') or 0)
            if live_preview.get('previewId') != preview.get('previewId'):
                raise ValueError('研究方法、来源或模型配置已经变化，请重新预览')
            delegation = confirm_ai_research_delegation(
                workflow, live_preview, body.get('confirmations'), now_bj())
            delegations = [dict(row) for row in (current['data'].get('ai_research_delegations') or [])
                           if isinstance(row, dict) and row.get('id') != delegation['id']]
            previous = next((row for row in (current['data'].get('ai_research_delegations') or [])
                             if isinstance(row, dict) and row.get('id') == delegation['id']), None)
            delegation['revision'] = int((previous or {}).get('revision') or 0) + 1
            delegations.append(delegation)
            current['data']['ai_research_delegations'] = delegations[-PROFILE_LIST_LIMITS['ai_research_delegations']:]
            saved = _write_profile_unlocked(current)
        return {'delegation': delegation, 'workflows': research_workflows_status(saved)}
    if clean_action in {'ai_duty_pause', 'ai_duty_resume', 'ai_duty_revoke'}:
        with _profile_lock:
            current = _read_profile_unlocked()
            delegations = [dict(row) for row in (current['data'].get('ai_research_delegations') or [])
                           if isinstance(row, dict)]
            index = next((i for i, row in enumerate(delegations)
                          if str(row.get('workflowId') or '') == workflow_id), -1)
            if index < 0:
                raise ValueError('AI 值班授权不存在')
            status = str(delegations[index].get('status') or '')
            if clean_action == 'ai_duty_pause' and status != 'active':
                raise ValueError('当前 AI 值班不能暂停')
            if clean_action == 'ai_duty_resume' and status != 'paused':
                raise ValueError('当前 AI 值班不能恢复，请重新预览授权')
            next_status = {'ai_duty_pause': 'paused', 'ai_duty_resume': 'active',
                           'ai_duty_revoke': 'revoked'}[clean_action]
            delegations[index].update(status=next_status,
                                      revision=int(delegations[index].get('revision') or 0) + 1,
                                      updatedAt=now_bj().isoformat(timespec='seconds'))
            if next_status == 'revoked':
                delegations[index]['revokedAt'] = now_bj().isoformat(timespec='seconds')
            current['data']['ai_research_delegations'] = delegations[-PROFILE_LIST_LIMITS['ai_research_delegations']:]
            saved = _write_profile_unlocked(current)
        _ai_research_wake.set()
        return {'delegation': delegations[index], 'workflows': research_workflows_status(saved)}
    if clean_action == 'ai_duty_test':
        with _profile_lock:
            current = _read_profile_unlocked()
            workflow = next((row for row in (current['data'].get('research_workflows') or [])
                             if isinstance(row, dict) and str(row.get('id') or '') == workflow_id), None)
            if not workflow or not (workflow.get('runs') or []):
                raise ValueError('请先让研究值守完成首次基线检查')
            run = (workflow.get('runs') or [])[-1]
            official = next((row for row in (run.get('results') or [])
                             if row.get('sourceId') == 'official_disclosures'), None)
            if not official or not (official.get('evidence') or []):
                raise ValueError('最近一次运行没有可用于格式测试的官方披露证据')
            fingerprint = hashlib.sha256(('manual|' + str(run.get('id') or '')).encode()).hexdigest()[:20]
            change = {'changed': True, 'fingerprint': fingerprint, 'changes': [{
                'sourceId': 'official_disclosures', 'kind': 'evidence_set',
                'previousCount': 0, 'currentCount': len(official.get('evidence') or []),
            }]}
            job, reason = _queue_ai_research_job_unlocked(current, workflow, run, change, now_bj())
            if not job:
                labels = {'duplicate': '这次基线已经完成过连接测试',
                          'workflow_budget': '这条流程今日 AI 次数已用完',
                          'global_budget': '今日全局 AI 值班次数已用完'}
                raise ValueError(labels.get(reason, '当前不能执行 AI 连接与格式测试'))
            jobs = current['data'].get('ai_research_jobs') or []
            for row in jobs:
                if row.get('id') == job.get('id'):
                    row['trigger'] = 'manual_test'
            saved = _write_profile_unlocked(current)
        _ai_research_wake.set()
        return {'job': job, 'workflows': research_workflows_status(saved)}
    if clean_action in {'ai_draft_evidence_open', 'ai_draft_verify', 'ai_draft_stage',
                        'ai_draft_dismiss', 'ai_draft_restore'}:
        job_id = str(body.get('jobId') or '').strip()[:180]
        with _profile_lock:
            current = _read_profile_unlocked()
            jobs = [dict(row) for row in (current['data'].get('ai_research_jobs') or []) if isinstance(row, dict)]
            index = next((i for i, row in enumerate(jobs)
                          if row.get('id') == job_id and str(row.get('workflowId') or '') == workflow_id), -1)
            allowed_status = {'dismissed'} if clean_action == 'ai_draft_restore' else {'completed_draft'}
            if index < 0 or jobs[index].get('status') not in allowed_status:
                raise ValueError('AI 草稿已变化，请刷新后重试')
            timestamp = now_bj().isoformat(timespec='seconds')
            if clean_action == 'ai_draft_evidence_open':
                jobs[index].update(reviewStatus='evidence_opened', evidenceOpenedAt=timestamp)
            elif clean_action == 'ai_draft_verify':
                if jobs[index].get('reviewStatus') not in {'evidence_opened', 'verified', 'staged'}:
                    raise ValueError('请先打开并核对原始证据')
                jobs[index].update(reviewStatus='verified', humanVerifiedAt=timestamp)
            elif clean_action == 'ai_draft_stage':
                jobs[index].update(reviewStatus='staged', stagedAt=timestamp)
            elif clean_action == 'ai_draft_dismiss':
                jobs[index].update(status='dismissed', dismissedAt=timestamp)
            elif clean_action == 'ai_draft_restore':
                jobs[index].update(status='completed_draft', restoredAt=timestamp)
                jobs[index].pop('dismissedAt', None)
            current['data']['ai_research_jobs'] = jobs[-PROFILE_LIST_LIMITS['ai_research_jobs']:]
            saved = _write_profile_unlocked(current)
        return {'job': jobs[index], 'workflows': research_workflows_status(saved)}
    if clean_action in {'watch_preview', 'watch_confirm'}:
        profile = load_profile()
        context_ref = body.get('contextRef') if isinstance(body.get('contextRef'), dict) else None
        if context_ref:
            task_result = _research_result_context(context_ref, profile)
            if task_result.get('workflowId') != workflow_id:
                raise ValueError('研究结果与目标流程不一致')
        source = next((row for row in (profile.get('data') or {}).get('research_workflows') or []
                       if isinstance(row, dict) and str(row.get('id') or '') == workflow_id), None)
        if not source:
            raise ValueError('研究流程不存在')
        preview = preview_research_watch(source, body.get('options'), now_bj())
        watch_fingerprint = _research_watch_scope_fingerprint(source)
        if clean_action == 'watch_preview':
            return {'preview': {**preview, 'watchStateFingerprint': watch_fingerprint},
                    'workflows': research_workflows_status(profile)}
        if str(body.get('previewId') or '') != preview.get('previewId'):
            raise ValueError('值守范围已经变化，请重新预览后确认')
        with _profile_lock:
            current = _read_profile_unlocked()
            if context_ref:
                live_task = _research_result_context(context_ref, current)
                if live_task.get('workflowId') != workflow_id:
                    raise ValueError('研究结果与目标流程不一致')
            rows = [dict(row) for row in (current['data'].get('research_workflows') or [])
                    if isinstance(row, dict) and row.get('id')]
            index = next((i for i, row in enumerate(rows)
                          if str(row.get('id') or '') == workflow_id), -1)
            if index < 0:
                raise ValueError('研究流程不存在')
            live_preview = preview_research_watch(rows[index], body.get('options'), now_bj())
            if live_preview.get('previewId') != preview.get('previewId'):
                raise ValueError('研究方法已经变化，请重新预览值守范围')
            request_id = str(body.get('clientRequestId') or '').strip()[:100]
            request_signature = _chat_hash({
                'kind': 'watch_authorization', 'workflowId': workflow_id,
                'previewId': live_preview.get('previewId'),
                'contextRef': context_ref, 'confirmations': sorted(body.get('confirmations') or []),
            })
            receipts = [row for row in (current['data'].get('research_workflow_receipts') or [])
                        if isinstance(row, dict)]
            replay = next((row for row in reversed(receipts)
                           if request_id and row.get('kind') == 'watch_authorization'
                           and row.get('clientRequestId') == request_id), None)
            if replay:
                if replay.get('requestSignature') != request_signature:
                    raise ValueError('相同请求编号的值守范围不一致')
                return {'updated': rows[index], 'receipt': replay, 'noChange': True,
                        'workflows': None}
            expected_watch = str(body.get('watchStateFingerprint') or '')
            if expected_watch and expected_watch != _research_watch_scope_fingerprint(rows[index]):
                raise ValueError('值守状态已经变化，请重新核对约定')
            rows[index] = confirm_research_watch(rows[index], live_preview,
                                                 body.get('confirmations'), now_bj())
            current['data']['research_workflows'] = rows[-PROFILE_LIST_LIMITS['research_workflows']:]
            receipt = {
                'id': 'workflow-watch:' + secrets.token_urlsafe(14),
                'kind': 'watch_authorization', 'workflowId': workflow_id,
                'clientRequestId': request_id or None,
                'requestSignature': request_signature,
                'previewId': live_preview.get('previewId'),
                'authorizedAt': now_bj().isoformat(timespec='seconds'),
                'nextCheckAt': (rows[index].get('watch') or {}).get('nextCheckAt'),
                'expiresAt': (rows[index].get('watch') or {}).get('expiresAt'),
                'status': 'active',
            }
            receipts.append(receipt)
            current['data']['research_workflow_receipts'] = receipts[
                -PROFILE_LIST_LIMITS['research_workflow_receipts']:]
            saved = _write_profile_unlocked(current)
        _event_service_wake.set()
        return {'updated': rows[index], 'receipt': receipt, 'noChange': False,
                'workflows': research_workflows_status(saved)}
    if clean_action in {'watch_pause', 'watch_resume', 'watch_stop'}:
        with _profile_lock:
            current = _read_profile_unlocked()
            rows = [dict(row) for row in (current['data'].get('research_workflows') or [])
                    if isinstance(row, dict) and row.get('id')]
            index = next((i for i, row in enumerate(rows)
                          if str(row.get('id') or '') == workflow_id), -1)
            if index < 0 or not isinstance(rows[index].get('watch'), dict):
                raise ValueError('研究值守不存在')
            watch = dict(rows[index]['watch'])
            if clean_action == 'watch_pause':
                if research_watch_state(rows[index], now_bj()) != 'active':
                    raise ValueError('当前值守不能暂停')
                watch.update(enabled=False, status='paused', nextCheckAt=None)
            elif clean_action == 'watch_resume':
                if research_watch_state(rows[index], now_bj()) not in {'paused'}:
                    raise ValueError('当前值守不能恢复，请重新预览授权')
                watch.update(enabled=True, status='active',
                             nextCheckAt=research_watch_next_check(now_bj(), watch.get('frequency') or 'close'))
            else:
                watch.update(enabled=False, status='stopped', nextCheckAt=None,
                             stoppedAt=now_bj().isoformat(timespec='seconds'))
            rows[index]['watch'] = watch
            rows[index]['updatedAt'] = now_bj().isoformat(timespec='seconds')
            current['data']['research_workflows'] = rows[-PROFILE_LIST_LIMITS['research_workflows']:]
            saved = _write_profile_unlocked(current)
        _event_service_wake.set()
        return {'updated': rows[index], 'workflows': research_workflows_status(saved)}
    if clean_action == 'watch_check':
        result = process_research_watches_once(now_bj(), workflow_id=workflow_id, force=True)
        if not result.get('checked'):
            raise ValueError('当前研究值守不能立即检查')
        return result
    if clean_action == 'run':
        profile = load_profile()
        source = next((row for row in (profile.get('data') or {}).get('research_workflows') or []
                       if isinstance(row, dict) and str(row.get('id') or '') == workflow_id), None)
        if not source:
            raise ValueError('研究流程不存在')
        source_results = collect_research_workflow_sources(source)
        with _profile_lock:
            current = _read_profile_unlocked()
            rows = [dict(row) for row in (current['data'].get('research_workflows') or [])
                    if isinstance(row, dict) and row.get('id')]
            index = next((i for i, row in enumerate(rows)
                          if str(row.get('id') or '') == workflow_id), -1)
            if index < 0:
                raise ValueError('研究流程不存在')
            rows[index], run = record_workflow_run(rows[index], source_results, now_bj())
            run['trigger'] = 'manual'
            current['data']['research_workflows'] = rows[-PROFILE_LIST_LIMITS['research_workflows']:]
            saved = _write_profile_unlocked(current)
        return {'run': run, 'workflows': research_workflows_status(saved)}

    with _profile_lock:
        current = _read_profile_unlocked()
        rows = [dict(row) for row in (current['data'].get('research_workflows') or [])
                if isinstance(row, dict) and row.get('id')]
        index = next((i for i, row in enumerate(rows)
                      if str(row.get('id') or '') == workflow_id), -1)
        if index < 0:
            raise ValueError('研究流程不存在')
        rows[index] = mutate_workflow(rows[index], clean_action, now_bj())
        if clean_action in {'pause', 'complete'} and isinstance(rows[index].get('watch'), dict):
            watch = dict(rows[index]['watch'])
            watch.update(enabled=False, status='workflow_inactive', nextCheckAt=None)
            rows[index]['watch'] = watch
        current['data']['research_workflows'] = rows[-PROFILE_LIST_LIMITS['research_workflows']:]
        saved = _write_profile_unlocked(current)
    return {'updated': rows[index], 'workflows': research_workflows_status(saved)}


def research_hypotheses_status(current=None):
    """Return the hypothesis lifecycle with time-derived review state."""
    profile = current if isinstance(current, dict) else load_profile()
    data = profile.get('data') or {}
    if hypothesis_snapshot is None:
        return {
            'modelVersion': HYPOTHESIS_MODEL_VERSION, 'items': [],
            'summary': {'total': 0, 'observing': 0, 'review_due': 0,
                        'completed': 0, 'archived': 0},
            'error': '研究假设模型不可用',
        }
    result = hypothesis_snapshot(data.get('research_hypotheses') or [], now_bj())
    items = [_repair_hypothesis_display(row) for row in (result.get('items') or [])]
    result['items'] = items
    result['summary']['candidateEvidence'] = sum(
        len(row.get('evidenceCandidates') or []) for row in items)
    evidence_authorized = normalize_event_service_config(data.get('event_service'))['enabled']
    with _event_service_lock:
        result['evidenceService'] = {
            'modelVersion': HYPOTHESIS_EVIDENCE_MODEL_VERSION,
            'automaticCollectionAuthorized': evidence_authorized,
            'intervalSeconds': HYPOTHESIS_EVIDENCE_INTERVAL_SECONDS,
            'lastCheckedAt': _event_service_runtime.get('last_evidence_check_at'),
            'lastError': _event_service_runtime.get('last_evidence_error'),
            'automaticConclusion': False,
        }
    return result


def research_memory_status(current=None):
    """Return memories derived only from user-confirmed hypothesis reviews."""
    profile = current if isinstance(current, dict) else load_profile()
    data = profile.get('data') if isinstance(profile.get('data'), dict) else profile
    data = data if isinstance(data, dict) else {}
    if build_research_memory_snapshot is None:
        return {
            'modelVersion': RESEARCH_MEMORY_MODEL_VERSION,
            'items': [], 'relatedByHypothesis': {},
            'summary': {'total': 0, 'visible': 0, 'hidden': 0,
                        'withLesson': 0, 'withDataGaps': 0},
            'error': '研究记忆模型不可用',
        }
    return build_research_memory_snapshot(
        data.get('research_hypotheses') or [],
        data.get('research_memory_preferences'))


def mutate_research_memory(action, payload=None):
    """Update only memory presentation preferences; source reviews stay immutable."""
    if build_research_memory_snapshot is None or normalize_research_memory_preferences is None:
        raise ValueError('研究记忆模型不可用')
    clean_action = str(action or '').strip()
    body = payload if isinstance(payload, dict) else {}
    with _profile_lock:
        current = _read_profile_unlocked()
        data = current['data']
        prefs = normalize_research_memory_preferences(data.get('research_memory_preferences'))
        live = build_research_memory_snapshot(data.get('research_hypotheses') or [], prefs)
        valid_ids = {str(row.get('id') or '') for row in (live.get('items') or [])}
        if clean_action == 'set_enabled':
            prefs['enabled'] = body.get('enabled') is True
        else:
            memory_id = str(body.get('memoryId') or '').strip()[:180]
            if memory_id not in valid_ids:
                raise ValueError('研究记忆不存在')
            hidden = list(prefs.get('hiddenMemoryIds') or [])
            notes = dict(prefs.get('notes') or {})
            if clean_action == 'hide':
                if memory_id not in hidden:
                    hidden.append(memory_id)
            elif clean_action == 'restore':
                hidden = [value for value in hidden if value != memory_id]
            elif clean_action == 'update_lesson':
                lesson = str(body.get('lesson') or '').strip()[:1000]
                if lesson:
                    notes[memory_id] = lesson
                else:
                    notes.pop(memory_id, None)
            elif clean_action == 'reset_lesson':
                notes.pop(memory_id, None)
            else:
                raise ValueError('不支持的研究记忆操作')
            prefs['hiddenMemoryIds'] = hidden[-300:]
            prefs['notes'] = dict(list(notes.items())[-200:])
        data['research_memory_preferences'] = prefs
        saved = _write_profile_unlocked(current)
    return {'profileRevision': saved.get('revision'),
            'memory': research_memory_status(saved)}


def normalize_research_cockpit_preferences(source=None):
    """Keep only explicit, bounded user controls for the research queue."""
    value = source if isinstance(source, dict) else {}
    overrides = value.get('overrides') if isinstance(value.get('overrides'), dict) else {}
    clean = {}
    for item_id, row in list(overrides.items())[-100:]:
        if not isinstance(row, dict):
            continue
        clean_id = str(item_id or '').strip()[:180]
        if not clean_id:
            continue
        try:
            adjustment = max(-30, min(30, int(row.get('adjustment') or 0)))
        except Exception:
            adjustment = 0
        clean[clean_id] = {
            'adjustment': adjustment,
            'pinned': row.get('pinned') is True,
            'snoozedUntil': str(row.get('snoozedUntil') or '')[:40] or None,
            'updatedAt': str(row.get('updatedAt') or '')[:40] or None,
            'provenance': ('explicit_user' if row.get('provenance') == 'explicit_user'
                           else 'legacy_user_control'),
            'surface': str(row.get('surface') or '')[:40] or None,
        }
    continuity_raw = value.get('continuity') if isinstance(value.get('continuity'), dict) else {}
    active_task_key = str(continuity_raw.get('activeTaskKey') or '').strip()[:180]
    continuity = {
        'activeTaskKey': active_task_key or None,
        'activatedFingerprint': str(continuity_raw.get('activatedFingerprint') or '').strip()[:64] or None,
        'activatedAt': str(continuity_raw.get('activatedAt') or '')[:40] or None,
        'lastTouchedAt': str(continuity_raw.get('lastTouchedAt') or '')[:40] or None,
        'surface': str(continuity_raw.get('surface') or '')[:40] or None,
        'provenance': ('explicit_user' if continuity_raw.get('provenance') == 'explicit_user'
                       else 'product_default'),
    }
    global_raw = value.get('global') if isinstance(value.get('global'), dict) else {}
    resume_mode = str(global_raw.get('resumeMode') or '')
    if resume_mode not in {'explicit_only', 'off'}:
        resume_mode = 'explicit_only'
    global_preferences = {
        'resumeMode': resume_mode,
        'provenance': ('explicit_user' if global_raw.get('provenance') == 'explicit_user'
                       else 'product_default'),
        'updatedAt': str(global_raw.get('updatedAt') or '')[:40] or None,
    }
    return {'schema': 2, 'overrides': clean, 'continuity': continuity,
            'global': global_preferences}


def _cockpit_task_identity(item, material_state=None):
    source_type = str(item.get('sourceType') or '')[:40]
    source_id = str(item.get('sourceId') or '')[:160]
    entity_type = {
        'hypothesis': 'research_hypothesis',
        'workflow': 'research_workflow',
        'attention': 'attention_group',
        'data_health': 'data_component',
        'research_suggestion': 'research_suggestion',
        'watchlist': 'watchlist_item',
        'service_effect': 'service_recommendation',
    }.get(source_type, source_type or 'research_item')
    stable_material = material_state if isinstance(material_state, dict) and material_state else {
        'status': (item.get('evidence') or {}).get('status'),
        'nextActionType': (item.get('nextAction') or {}).get('type'),
    }
    entity_ref = {'type': entity_type, 'id': source_id}
    fingerprint = _chat_hash({
        'identityVersion': 'research-task-v1',
        'entityRef': entity_ref,
        'materialState': stable_material,
        'nextActionType': (item.get('nextAction') or {}).get('type'),
    })
    return entity_ref, fingerprint


def _research_task_result(workflow, run=None):
    """Project one saved result card into a bounded UI/chat envelope.

    The workflow run remains the only source of truth. Raw evidence and any
    account-like fields are deliberately excluded from this projection.
    """
    source = workflow if isinstance(workflow, dict) else {}
    selected_run = run if isinstance(run, dict) else None
    if selected_run is None:
        values = [row for row in (source.get('runs') or []) if isinstance(row, dict)]
        selected_run = values[-1] if values else {}
    card = selected_run.get('resultCard') if isinstance(selected_run.get('resultCard'), dict) else {}
    if not card:
        return None
    summary = card.get('summary') if isinstance(card.get('summary'), dict) else {}
    readiness = card.get('readiness') if isinstance(card.get('readiness'), dict) else {}
    target = card.get('target') if isinstance(card.get('target'), dict) else (
        source.get('target') if isinstance(source.get('target'), dict) else {})
    workflow_id = str(source.get('id') or card.get('workflowId') or '')[:180]
    run_id = str(selected_run.get('id') or card.get('runId') or '')[:180]
    fingerprint = _chat_hash({
        'modelVersion': 'research-task-result-v1',
        'workflowId': workflow_id,
        'runId': run_id,
        'contentHash': card.get('contentHash'),
        'cardVersion': card.get('modelVersion'),
    })
    technical = card.get('technicalAnalysis') if isinstance(card.get('technicalAnalysis'), dict) else {}
    return {
        'modelVersion': 'research-task-result-v1',
        'type': 'research_workflow_result',
        'taskKey': 'workflow:' + workflow_id,
        'workflowId': workflow_id,
        'runId': run_id,
        'resultFingerprint': fingerprint,
        'title': str(card.get('title') or source.get('title') or '研究结果')[:180],
        'question': str(card.get('question') or source.get('question') or '')[:800],
        'target': {
            'type': str(target.get('type') or '')[:30],
            'code': str(target.get('code') or '')[:20],
            'name': str(target.get('name') or '')[:100],
        },
        'dataAsOf': str(selected_run.get('ranAt') or card.get('generatedAt') or '')[:40],
        'readiness': {
            'status': str(readiness.get('status') or 'needs_review')[:40],
            'label': str(readiness.get('label') or '待核对')[:80],
            'headline': str(readiness.get('headline') or '研究结果已返回')[:240],
            'summary': str(readiness.get('summary') or '')[:600],
        },
        'summary': {
            key: max(0, int(summary.get(key) or 0)) for key in (
                'selectedSources', 'usableSources', 'degradedSources', 'evidenceItems',
                'staleItems', 'gapCount', 'sameUpstreamGroups')
        },
        'keyFacts': [{
            'sourceId': str(row.get('sourceId') or '')[:80],
            'title': str(row.get('title') or '')[:240],
            'detail': str(row.get('detail') or '')[:500],
            'asOf': str(row.get('asOf') or '')[:80],
        } for row in (card.get('keyFacts') or [])[:6] if isinstance(row, dict)],
        'technicalAnalysis': {
            'modelVersion': str(technical.get('modelVersion') or '')[:80],
            'status': str(technical.get('status') or '')[:40],
            'sourceId': str(technical.get('sourceId') or '')[:80],
            'observations': int(technical.get('observations') or 0),
            'asOf': str(technical.get('asOf') or '')[:40],
            'lastClose': technical.get('lastClose'),
            'movingAverages': [dict(row) for row in (technical.get('movingAverages') or [])[:5]
                               if isinstance(row, dict)],
            'volume': dict(technical.get('volume') or {})
                      if isinstance(technical.get('volume'), dict) else {},
            'rsi14': technical.get('rsi14'),
            'atr14': technical.get('atr14'),
            'atrPct': technical.get('atrPct'),
            'macd': dict(technical.get('macd') or {})
                    if isinstance(technical.get('macd'), dict) else {},
            'bollinger': dict(technical.get('bollinger') or {})
                         if isinstance(technical.get('bollinger'), dict) else {},
            'referenceLevels': [dict(row) for row in (technical.get('referenceLevels') or [])[:3]
                                if isinstance(row, dict)],
            'boundary': str(technical.get('boundary') or '')[:300],
        } if technical else {},
        'limitations': [str(value)[:300] for value in (card.get('limitations') or [])[:6]],
        'nextChecks': [str(value)[:300] for value in (card.get('nextChecks') or [])[:5]],
        'reviewState': str(card.get('reviewState') or 'waiting_for_user')[:40],
        'factsRequireReview': True,
        'automaticConclusion': False,
        'automaticCompletion': False,
        'automaticTradingAction': False,
        'contextRef': {
            'type': 'research_workflow_result',
            'workflowId': workflow_id,
            'runId': run_id,
            'resultFingerprint': fingerprint,
        },
        'targetRef': {
            'page': 'strategy', 'entityType': 'research_workflow',
            'entityId': workflow_id, 'runId': run_id, 'view': 'latest_result',
        },
        'boundary': '来源读取已经结束，但研究问题是否成立仍需人工判断；不包含账户、持仓、委托或交易动作。',
    }


def _cockpit_nudge_eligible(item):
    return bool(
        (item.get('sourceType') == 'attention' and item.get('attentionPriority') == 'high')
        or (item.get('sourceType') == 'hypothesis'
            and (item.get('nextAction') or {}).get('type') == 'review')
        or (item.get('sourceType') == 'workflow'
            and (item.get('nextAction') or {}).get('type') in {'review_workflow', 'view_result'}))


def _compact_nudge_receipts(rows, live_fingerprints, limit=None, current=None):
    """Keep newest receipts plus each live task's acknowledgement or active snooze."""
    cap = int(limit or PROFILE_LIST_LIMITS['research_cockpit_nudge_receipts'])
    current_time = current if isinstance(current, datetime) else now_bj()
    values = [row for row in rows if isinstance(row, dict) and row.get('fingerprint')]
    required = {}
    for row in reversed(values):
        fingerprint = row.get('fingerprint')
        if fingerprint not in live_fingerprints or fingerprint in required:
            continue
        is_acknowledged = row.get('action') == 'acknowledge'
        is_active_snooze = (row.get('action') == 'snooze'
                            and _cockpit_snoozed(row.get('snoozedUntil'), current_time))
        if is_acknowledged or is_active_snooze:
            required[fingerprint] = row
    required_ids = {str(row.get('id') or row.get('clientRequestId') or '')
                    for row in required.values()}
    optional = [row for row in values
                if str(row.get('id') or row.get('clientRequestId') or '') not in required_ids]
    keep_optional = max(0, cap - len(required))
    return (optional[-keep_optional:] if keep_optional else []) + list(required.values())[-cap:]


def _cockpit_snoozed(value, current):
    if not value:
        return False
    try:
        parsed = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=BJC)
        return parsed.astimezone(BJC) > current
    except Exception:
        return False


def _cockpit_readable(value, fallback, limit=180):
    text = str(value or '').strip()[:limit]
    text = text.replace('敏感行业：；', '敏感行业待确认；')
    suspicious = text.count('?') >= max(3, int(len(text) * 0.12)) or '�' in text
    return str(fallback or '')[:limit] if not text or suspicious else text


def research_cockpit_status(profile=None, current=None, diagnostics=None):
    """Compose an explainable daily research queue from explicit local state."""
    now = (current or now_bj()).astimezone(BJC)
    source = profile if isinstance(profile, dict) else load_profile()
    data = source.get('data') if isinstance(source.get('data'), dict) else source
    data = data if isinstance(data, dict) else {}
    preferences = normalize_research_cockpit_preferences(
        data.get('research_cockpit_preferences'))
    nudge_receipts = [row for row in (data.get('research_cockpit_nudge_receipts') or [])
                      if isinstance(row, dict) and row.get('fingerprint')]
    overrides = preferences['overrides']
    hypothesis_state = (hypothesis_snapshot(data.get('research_hypotheses') or [], now)
                        if hypothesis_snapshot is not None else {
                            'items': [], 'summary': {'observing': 0, 'review_due': 0,
                                                     'completed': 0, 'archived': 0}})
    hypotheses = hypothesis_state.get('items') or []
    suggestion_state = (build_research_suggestion_snapshot(
        data, hypotheses, data.get('research_suggestions') or [], now)
        if build_research_suggestion_snapshot is not None else {
            'items': [], 'summary': {'pending': 0, 'accepted': 0}})
    suggestions = suggestion_state.get('items') or []
    pending_suggestions_by_watch = {
        str(row.get('sourceId') or ''): row for row in suggestions
        if row.get('sourceType') == 'watchlist' and row.get('state') == 'pending'
    }
    dismissed_suggestion_codes = {
        str(row.get('sourceId') or '') for row in suggestions
        if row.get('sourceType') == 'watchlist' and row.get('state') == 'dismissed'
    }
    workflow_state = (workflow_snapshot(data.get('research_workflows') or [], now)
                      if workflow_snapshot is not None else {'items': [], 'summary': {}})
    workflows = workflow_state.get('items') or []
    memory_state = (build_research_memory_snapshot(
        data.get('research_hypotheses') or [], data.get('research_memory_preferences'))
                    if build_research_memory_snapshot is not None else {
                        'summary': {'visible': 0}, 'relatedByHypothesis': {}})
    related_memories = memory_state.get('relatedByHypothesis') or {}
    open_hypotheses = [row for row in hypotheses
                       if row.get('effectiveStatus') in {'observing', 'review_due'}]
    active_watch_codes = {
        str(watch.get('code') or '')
        for row in open_hypotheses
        for watch in ((row.get('baseline') or {}).get('watchlist') or [])
        if isinstance(watch, dict) and watch.get('code')
    }
    active_workflow_codes = {
        str((row.get('target') or {}).get('code') or '')
        for row in workflows if row.get('effectiveStatus') in {'active', 'review_due', 'paused'}
        and isinstance(row.get('target'), dict) and (row.get('target') or {}).get('code')
    }
    items = []

    def append_item(item):
        item_id = str(item.get('id') or '')[:180]
        if not item_id:
            return
        control = overrides.get(item_id) or {}
        material_state = item.pop('nudgeMaterial', {})
        if not isinstance(item.get('target'), dict):
            if item.get('sourceType') == 'hypothesis':
                item['target'] = {'page': 'strategy', 'entityType': 'research_hypothesis',
                                  'entityId': str(item.get('sourceId') or ''), 'view': 'review'}
            elif item.get('sourceType') == 'workflow':
                item['target'] = {'page': 'strategy', 'entityType': 'research_workflow',
                                  'entityId': str(item.get('sourceId') or ''),
                                  'runId': str((item.get('nextAction') or {}).get('runId') or '')[:180],
                                  'view': 'latest_result'}
            elif item.get('sourceType') == 'attention':
                item['target'] = (item.get('nextAction') or {}).get('target')
            elif item.get('sourceType') == 'data_health':
                item['target'] = {'page': str((item.get('nextAction') or {}).get('page') or 'datasrc'),
                                  'entityType': 'data_component',
                                  'entityId': str(item.get('sourceId') or ''), 'view': 'diagnostics'}
            else:
                item['target'] = {'page': str((item.get('nextAction') or {}).get('page') or 'overview')}
        entity_ref, state_fingerprint = _cockpit_task_identity(item, material_state)
        nudge_fingerprint = state_fingerprint[:24]
        relevant_receipts = [row for row in nudge_receipts
                             if row.get('fingerprint') == nudge_fingerprint]
        latest_receipt = relevant_receipts[-1] if relevant_receipts else None
        nudge_state = 'new'
        if any(row.get('action') == 'acknowledge' for row in relevant_receipts):
            nudge_state = 'acknowledged'
        elif latest_receipt and latest_receipt.get('action') == 'snooze':
            nudge_state = ('snoozed' if _cockpit_snoozed(latest_receipt.get('snoozedUntil'), now)
                           else 'new')
        elif latest_receipt and latest_receipt.get('action') == 'open':
            nudge_state = 'seen'
        default_score = max(0, min(100, int(item.get('defaultScore') or 0)))
        adjustment = max(-30, min(30, int(control.get('adjustment') or 0)))
        score = max(0, min(100, default_score + adjustment))
        pinned = control.get('pinned') is True
        snoozed = _cockpit_snoozed(control.get('snoozedUntil'), now)
        level = 'now' if score >= 80 else ('next' if score >= 55 else 'later')
        items.append(dict(item, id=item_id, defaultScore=default_score,
                          adjustment=adjustment, score=score, level=level,
                          pinned=pinned, snoozed=snoozed,
                          snoozedUntil=control.get('snoozedUntil'),
                          userAdjusted=bool(adjustment or pinned or snoozed),
                          taskKey=item_id, entityRef=entity_ref,
                          stateFingerprint=state_fingerprint,
                          nudgeFingerprint=nudge_fingerprint,
                          nudgeState=nudge_state,
                          priorityBasis='transparent-rules-plus-explicit-user-adjustment'))

    for row in open_hypotheses:
        hypothesis_id = str(row.get('id') or '')
        due = row.get('effectiveStatus') == 'review_due'
        evidence = row.get('evidenceCandidates') or []
        watches = ((row.get('baseline') or {}).get('watchlist') or [])
        watch_codes = [str(watch.get('code') or '') for watch in watches
                       if isinstance(watch, dict) and watch.get('code')]
        fallback_title = ('复盘 %s 相关事件研究假设' % ' / '.join(watch_codes[:3])
                          if watch_codes else '复盘已保存的事件研究假设')
        unreadable_history = (
            not _readable_research_text(row.get('statement'))
            or not _readable_research_text((row.get('baseline') or {}).get('title')))
        reasons = [{'label': '你已明确保存这条研究假设', 'points': 30,
                    'basis': 'explicit-user-record'}]
        if due:
            reasons.append({'label': '预设观察窗口已经结束', 'points': 45,
                            'basis': 'registered-review-window'})
        else:
            reasons.append({'label': '仍在预设观察窗口内', 'points': 15,
                            'basis': 'registered-review-window'})
        if evidence:
            reasons.append({'label': '已有 %d 条候选证据待核对' % len(evidence),
                            'points': min(15, len(evidence) * 3),
                            'basis': 'timestamped-candidate-evidence'})
        if watches:
            reasons.append({'label': '关联 %d 只自选' % len(watches), 'points': 8,
                            'basis': 'explicit-watchlist-link'})
        score = 20 if unreadable_history else 15 + sum(int(reason['points']) for reason in reasons)
        append_item({
            'id': 'hypothesis:' + hypothesis_id, 'sourceType': 'hypothesis',
            'sourceId': hypothesis_id,
            'title': ('一条历史研究假设文字不可读' if unreadable_history
                      else _cockpit_readable(row.get('statement'), fallback_title)),
            'subtitle': (('%s；原始档案保持不变' % fallback_title)
                         if unreadable_history else _cockpit_readable(
                             (row.get('baseline') or {}).get('title'),
                             '创建于 %s' % str(row.get('createdAt') or '')[:10], 120)),
            'defaultScore': score, 'reasons': reasons,
            'evidence': {'available': len(evidence),
                         'status': '待复盘' if due else ('已开始收集' if evidence else '尚未收集'),
                         'missing': list((row.get('evidenceState') or {}).get('errors') or [])[:3]},
            'nextAction': {'type': 'inspect_history' if unreadable_history else ('review' if due else 'collect_evidence'),
                           'label': '查看可用信息' if unreadable_history else ('填写复盘结论' if due else ('核对候选证据' if evidence else '收集候选证据')),
                           'page': 'strategy'},
            'origin': '用户明确保存的研究假设',
            'dataAsOf': str(row.get('reviewAt') or row.get('createdAt') or '')[:40],
            'sourceLabel': '你明确保存的研究假设与候选证据',
            'displayQuality': ({'state': 'legacy_unreadable', 'rawRecordPreserved': True,
                                'inferredMeaning': False} if unreadable_history else {'state': 'readable'}),
            'nudgeMaterial': {
                'status': row.get('effectiveStatus'),
                'displayQuality': 'legacy_unreadable' if unreadable_history else 'readable',
                'reviewAt': row.get('reviewAt'),
                'evidenceIds': sorted(str(item.get('id') or item.get('contentHash') or '')
                                      for item in evidence if isinstance(item, dict)),
                'errors': sorted(str(value) for value in (row.get('evidenceState') or {}).get('errors') or []),
            },
            'memoryHints': list(related_memories.get(hypothesis_id) or [])[:3],
        })

    for row in workflows:
        status = row.get('effectiveStatus')
        if status not in {'active', 'review_due', 'paused'}:
            continue
        runs = list(row.get('runs') or [])
        latest = row.get('latestRun') if isinstance(row.get('latestRun'), dict) else (
            runs[-1] if runs else {})
        card = latest.get('resultCard') if isinstance(latest, dict) else {}
        card = card if isinstance(card, dict) else {}
        card_summary = card.get('summary') if isinstance(card.get('summary'), dict) else {}
        task_result = _research_task_result(row, latest) if card else None
        due = status == 'review_due'
        never_run = not runs
        paused = status == 'paused'
        manual_result = bool(task_result and latest.get('trigger') == 'manual')
        if due:
            score, label, action_type = 86, '填写研究复盘', 'review_workflow'
            evidence_status = '观察窗口已到期'
        elif never_run:
            score, label, action_type = 66, '检查后手动运行', 'open_workflow'
            evidence_status = '已创建，尚未读取来源'
        elif manual_result:
            usable = int(card_summary.get('usableSources') or 0)
            selected = int(card_summary.get('selectedSources') or 0)
            degraded = usable < selected or int(card_summary.get('gapCount') or 0) > 0
            score, label, action_type = (68 if degraded else 62), '查看本次研究结果', 'view_result'
            evidence_status = ('来源读取部分完成' if degraded else '来源读取完成')
        elif paused:
            score, label, action_type = 48, '查看已暂停流程', 'open_workflow'
            evidence_status = '已暂停'
        else:
            score, label, action_type = 58, '查看最新研究结果', 'open_workflow'
            evidence_status = '已运行，等待后续复盘'
        reasons = [{'label': '这是你明确创建的研究流程', 'points': 35,
                    'basis': 'explicit-user-created-workflow'}]
        if due:
            reasons.append({'label': '预设复盘窗口已经结束', 'points': 36,
                            'basis': 'registered-review-window'})
        elif never_run:
            reasons.append({'label': '尚未手动读取已确认来源', 'points': 16,
                            'basis': 'explicit-workflow-state'})
        elif runs:
            reasons.append({'label': '已有 %d 次手动运行记录' % len(runs), 'points': 8,
                            'basis': 'explicit-workflow-run'})
        gaps = [str(item.get('message') or '')[:120] for item in (card.get('gaps') or [])
                if isinstance(item, dict) and item.get('message')][:3]
        append_item({
            'id': 'workflow:' + str(row.get('id') or ''), 'sourceType': 'workflow',
            'sourceId': str(row.get('id') or ''),
            'title': str(row.get('title') or '研究流程')[:180],
            'subtitle': str(row.get('question') or '等待你继续研究')[:180],
            'defaultScore': score, 'reasons': reasons,
            'evidence': {
                'available': int(card_summary.get('evidenceItems') or 0),
                'status': evidence_status, 'missing': gaps,
            },
            'nextAction': {'type': action_type, 'label': label, 'page': 'strategy',
                           'workflowId': str(row.get('id') or ''),
                           'runId': str((latest or {}).get('id') or '')[:180]},
            'origin': '你明确创建的研究流程',
            'dataAsOf': str((latest or {}).get('ranAt') or (latest or {}).get('completedAt')
                            or (latest or {}).get('createdAt')
                            or row.get('createdAt') or '')[:40],
            'sourceLabel': '你明确创建的研究流程及已确认来源',
            'nudgeMaterial': {
                'status': status, 'reviewAt': row.get('reviewAt'),
                'latestRunId': (latest or {}).get('id'),
                'resultHash': card.get('contentHash'),
            },
            'handoff': {'stage': ('review_due' if due else 'created' if never_run else
                                  'paused' if paused else 'ran'),
                        'runCount': len(runs), 'workflowId': str(row.get('id') or '')},
            'taskResult': task_result,
        })

    now_ms = int(now.timestamp() * 1000)
    pending_raw_attention = [
        row for row in (data.get('attention_inbox') or [])
        if isinstance(row, dict) and not row.get('doneAt')
        and row.get('kind') in {'price', 'event'}
        and not (int(row.get('expiresAt') or 0) > 0 and now_ms >= int(row.get('expiresAt') or 0))
    ]
    triage = (build_attention_triage(pending_raw_attention, now_ms)
              if build_attention_triage is not None else {'groups': []})
    pending_attention = triage.get('groups') or []
    for row in pending_attention[:3]:
        if row.get('actionable') is False:
            continue
        high = row.get('priority') == 'high'
        grouped = row.get('type') == 'cluster'
        append_item({
            'id': 'attention:' + str(row.get('id') or ''), 'sourceType': 'attention',
            'sourceId': str(row.get('id') or ''),
            'title': _cockpit_readable(row.get('title'), '一条历史提醒需要核对'),
            'subtitle': _cockpit_readable(row.get('detail') or row.get('reason'), '提醒依据待核对'),
            'defaultScore': 72 if high else 58,
            'reasons': [{'label': '你尚未明确完成这个%s%s' % (
                             '高优先级' if high else '', '聚合主题' if grouped else '提醒'),
                         'points': 52 if high else 38, 'basis': 'explicit-pending-reminder'}],
            'evidence': {'available': int(row.get('count') or 1),
                         'status': '原始事件可展开核对' if grouped else '提醒事实待核对', 'missing': []},
            'nextAction': {'type': 'inspect', 'label': '查看提醒依据',
                           'page': str((row.get('target') or {}).get('page') or row.get('page') or 'overview')[:30],
                           'target': row.get('target')},
            'origin': '你开启的提醒或事件服务',
            'dataAsOf': (datetime.fromtimestamp(int(row.get('createdAt') or 0) / 1000, BJC)
                         .isoformat(timespec='seconds') if int(row.get('createdAt') or 0) > 0 else ''),
            'sourceLabel': ('、'.join(row.get('sources') or [])[:120]
                            or _cockpit_readable(row.get('reason'), '你明确开启的提醒规则', 120)),
            'attentionPriority': row.get('priority') or 'medium',
            'nudgeMaterial': {
                'targetFingerprint': (row.get('target') or {}).get('fingerprint'),
                'memberIds': sorted(str(value) for value in (row.get('memberIds') or [])),
            },
            'attentionMembers': list(row.get('memberIds') or [])[:24],
            'disposition': row.get('disposition'),
        })

    effect = routine_effectiveness_status(data)
    for row in effect.get('recommendations') or []:
        append_item({
            'id': 'service-effect:' + str(row.get('id') or ''), 'sourceType': 'service_effect',
            'sourceId': str(row.get('id') or ''), 'title': str(row.get('title') or '检查主动服务节奏')[:180],
            'subtitle': str(row.get('reason') or '')[:180], 'defaultScore': 60,
            'reasons': [{'label': '达到预设的明确反馈样本门槛', 'points': 40,
                         'basis': 'explicit-feedback-only'}],
            'evidence': {'available': 1, 'status': '等待你确认', 'missing': []},
            'nextAction': {'type': 'review_service', 'label': '检查节奏建议', 'page': 'overview'},
            'origin': '你的明确服务反馈',
        })

    report = diagnostics if isinstance(diagnostics, dict) else build_product_diagnostics(record=False)
    health_rows = [row for row in (report.get('components') or [])
                   if isinstance(row, dict) and row.get('state') in {'warn', 'error'}
                   and not row.get('optional')]
    for row in health_rows[:3]:
        is_error = row.get('state') == 'error'
        append_item({
            'id': 'health:' + str(row.get('id') or ''), 'sourceType': 'data_health',
            'sourceId': str(row.get('id') or ''),
            'title': '%s需要检查' % str(row.get('label') or '数据链路'),
            'subtitle': str(row.get('summary') or '')[:180],
            'defaultScore': 82 if is_error else 56,
            'reasons': [{'label': '研究输入存在%s' % ('阻断问题' if is_error else '质量提醒'),
                         'points': 62 if is_error else 36, 'basis': 'local-product-diagnostics'}],
            'evidence': {'available': 1, 'status': row.get('state'), 'missing': []},
            'nextAction': {'type': 'repair', 'label': str(row.get('action') or '查看数据健康')[:80],
                           'page': str(row.get('page') or 'datasrc')[:30]},
            'origin': '本机只读诊断',
        })

    watches = [row for row in (data.get('watchlist') or []) if isinstance(row, dict)]
    unmatched = [row for row in watches
                 if str(row.get('code') or '') not in active_watch_codes
                 and str(row.get('code') or '') not in active_workflow_codes
                 and str(row.get('code') or '') not in dismissed_suggestion_codes]
    unmatched.sort(key=lambda row: int(row.get('added') or 0), reverse=True)
    for row in unmatched[:5]:
        note = str(row.get('note') or '').strip()
        code = str(row.get('code') or '')
        suggestion = pending_suggestions_by_watch.get(code)
        journey = (suggestion or {}).get('journey') or {}
        if suggestion:
            append_item({
                'id': 'watch:' + code, 'sourceType': 'research_suggestion',
                'sourceId': str(suggestion.get('id') or ''),
                'title': str(suggestion.get('title') or '研究建议')[:180],
                'subtitle': str(suggestion.get('reason') or '')[:180],
                'defaultScore': 54 if journey.get('stage') in {'drafted', 'previewed'} else 46,
                'reasons': [
                    {'label': '来自你的自选列表', 'points': 25,
                     'basis': 'explicit-watchlist'},
                    {'label': '系统已按明确记录准备可编辑问题草稿', 'points': 16,
                     'basis': 'deterministic-research-suggestion'},
                ],
                'evidence': {
                    'available': 0, 'status': str(journey.get('label') or '待你决定'),
                    'missing': list(suggestion.get('evidenceGaps') or [])[:3],
                },
                'nextAction': {
                    'type': 'load_suggestion',
                    'label': ('继续研究草稿' if journey.get('stage') in {'drafted', 'previewed'}
                              else '载入研究草稿'),
                    'page': 'strategy', 'suggestionId': str(suggestion.get('id') or ''),
                },
                'origin': '你的自选与主动研究建议',
                'handoff': journey,
            })
            continue
        append_item({
            'id': 'watch:' + code, 'sourceType': 'watchlist',
            'sourceId': code,
            'title': '%s（%s）尚无研究假设' % (str(row.get('name') or row.get('code') or '自选'),
                                             str(row.get('code') or '--')),
            'subtitle': note[:180] or '这是明确关注项，但当前没有事件假设或观察窗口。',
            'defaultScore': 38 + (8 if note else 0),
            'reasons': [{'label': '来自你的自选列表', 'points': 25,
                         'basis': 'explicit-watchlist'},
                        *([{'label': '你已写下研究备注', 'points': 8,
                            'basis': 'explicit-user-note'}] if note else [])],
            'evidence': {'available': 0, 'status': '尚未建立研究路径', 'missing': ['事件假设', '观察窗口']},
            'nextAction': {'type': 'define_question', 'label': '补充研究问题', 'page': 'watch'},
            'origin': '你的自选列表',
        })

    items.sort(key=lambda row: (0 if row['pinned'] else 1, 1 if row['snoozed'] else 0,
                                -row['score'], row['title']))
    visible = [row for row in items if not row['snoozed']]
    all_nudge_candidates = [row for row in visible if _cockpit_nudge_eligible(row)]
    nudge_candidates = [row for row in all_nudge_candidates if row.get('nudgeState') == 'new']
    nudge_candidates.sort(key=lambda row: (
        0 if row.get('sourceType') == 'attention' else 1,
        str(row.get('dataAsOf') or ''), -int(row.get('score') or 0),
    ))
    nudge_item = nudge_candidates[0] if nudge_candidates else None
    nudge = None
    if nudge_item:
        nudge = {
            'state': nudge_item.get('nudgeState'),
            'itemId': nudge_item.get('id'),
            'taskKey': nudge_item.get('taskKey'),
            'fingerprint': nudge_item.get('nudgeFingerprint'),
            'stateFingerprint': nudge_item.get('stateFingerprint'),
            'kind': nudge_item.get('sourceType'),
            'sourceType': nudge_item.get('sourceType'),
            'sourceId': nudge_item.get('sourceId'),
            'title': nudge_item.get('title'),
            'reason': str(((nudge_item.get('reasons') or [{}])[0]).get('label') or '')[:180],
            'dataAsOf': nudge_item.get('dataAsOf'),
            'sourceLabel': nudge_item.get('sourceLabel') or nudge_item.get('origin'),
            'evidence': nudge_item.get('evidence'),
            'nextAction': nudge_item.get('nextAction'),
            'target': nudge_item.get('target'),
            'taskResult': nudge_item.get('taskResult'),
            'attentionMembers': nudge_item.get('attentionMembers'),
            'disposition': nudge_item.get('disposition'),
            'snoozedUntil': nudge_item.get('snoozedUntil'),
            'automaticAiCall': False,
            'automaticTradingActions': False,
            'contract': {
                'acknowledgeCompletesTask': False,
                'snoozeChangesSource': False,
                'tradingAllowed': False,
            },
        }
    disposed_nudges = [row for row in all_nudge_candidates if row.get('nudgeState') != 'new']
    disposed_nudges.sort(key=lambda row: (
        0 if row.get('sourceType') == 'attention' else 1,
        str(row.get('dataAsOf') or ''), -int(row.get('score') or 0),
    ))
    last_disposition = None
    if disposed_nudges:
        row = disposed_nudges[0]
        last_disposition = {
            'taskKey': row.get('taskKey'), 'fingerprint': row.get('stateFingerprint'),
            'state': row.get('nudgeState'), 'title': row.get('title'),
        }
    continuity_pref = preferences.get('continuity') or {}
    active_task_key = continuity_pref.get('activeTaskKey')
    active_item = next((row for row in items if row.get('taskKey') == active_task_key), None)
    continuity_status = 'none'
    resume_task = None
    if active_task_key and (preferences.get('global') or {}).get('resumeMode') == 'off':
        continuity_status = 'disabled'
    elif active_task_key and not active_item:
        continuity_status = 'source_closed'
    elif active_item:
        same_state = (active_item.get('stateFingerprint')
                      == continuity_pref.get('activatedFingerprint'))
        continuity_status = ('snoozed' if active_item.get('snoozed') else
                             'ready' if same_state else 'changed')
        resume_task = {
            'taskKey': active_item.get('taskKey'),
            'stateFingerprint': active_item.get('stateFingerprint'),
            'changed': not same_state,
            'kind': active_item.get('sourceType'),
            'title': active_item.get('title'),
            'reason': str(((active_item.get('reasons') or [{}])[0]).get('label') or '')[:180],
            'dataAsOf': active_item.get('dataAsOf'),
            'sourceLabel': active_item.get('sourceLabel') or active_item.get('origin'),
            'evidence': active_item.get('evidence'),
            'nextAction': active_item.get('nextAction'),
            'target': active_item.get('target'),
            'taskResult': active_item.get('taskResult'),
        }
    continuity = {
        'status': continuity_status,
        'activeTaskKey': active_task_key,
        'activatedFingerprint': continuity_pref.get('activatedFingerprint'),
        'currentFingerprint': active_item.get('stateFingerprint') if active_item else None,
        'changed': continuity_status == 'changed',
        'resumeTask': resume_task,
        'contract': {'derivedFromSource': True, 'completionOwnedBySource': True,
                     'aiCalled': False, 'tradingAllowed': False},
    }
    summary = {
        'total': len(items), 'now': sum(1 for row in visible if row['level'] == 'now'),
        'next': sum(1 for row in visible if row['level'] == 'next'),
        'later': sum(1 for row in visible if row['level'] == 'later'),
        'snoozed': sum(1 for row in items if row['snoozed']),
        'userAdjusted': sum(1 for row in items if row['userAdjusted']),
    }
    hypothesis_summary = hypothesis_state.get('summary') or {}
    return {
        'schema': 2, 'generatedAt': now.isoformat(timespec='seconds'),
        'summary': summary, 'focus': visible[:5], 'items': items[:30],
        'nudge': nudge, 'lastNudgeDisposition': last_disposition,
        'continuity': continuity,
        'map': {
            'watchlist': {'total': len(watches), 'withOpenHypothesis': len(active_watch_codes)},
            'hypotheses': {'observing': int(hypothesis_summary.get('observing') or 0),
                           'reviewDue': int(hypothesis_summary.get('review_due') or 0),
                           'candidateEvidence': sum(len(row.get('evidenceCandidates') or [])
                                                    for row in hypotheses)},
            'researchMemory': {'enabled': (memory_state.get('preferences') or {}).get('enabled') is not False,
                               'visible': int((memory_state.get('summary') or {}).get('visible') or 0)},
            'pendingReminders': len(pending_attention),
            'researchSuggestions': int((suggestion_state.get('summary') or {}).get('pending') or 0),
            'researchWorkflows': int((workflow_state.get('summary') or {}).get('total') or 0),
            'serviceSuggestions': len(effect.get('recommendations') or []),
            'healthAttention': len(health_rows),
        },
        'preferences': preferences,
        'method': 'transparent-rules-plus-explicit-user-adjustment',
        'boundary': ('只汇总你的自选、已保存假设、明确提醒反馈和本机数据健康；'
                     '优先级不是市场预测，不会推断未记录目标、自动改写假设或触发交易。'),
        'automaticGoalInference': False, 'automaticTradingActions': False,
    }


def _whale_desk_task(task, role, is_nudge=False):
    """Project one existing cockpit task without inventing a second priority model."""
    row = task if isinstance(task, dict) else {}
    if not row:
        return None
    task_key = str(row.get('taskKey') or row.get('itemId') or row.get('id') or '')[:180]
    if not task_key:
        return None
    evidence = row.get('evidence') if isinstance(row.get('evidence'), dict) else {}
    next_action = row.get('nextAction') if isinstance(row.get('nextAction'), dict) else {}
    target = row.get('target') if isinstance(row.get('target'), dict) else None
    task_result = row.get('taskResult') if isinstance(row.get('taskResult'), dict) else None
    return {
        'taskKey': task_key,
        'itemId': str(row.get('itemId') or row.get('id') or task_key)[:180],
        'role': str(role or 'focus')[:24],
        'isNudge': bool(is_nudge),
        'fingerprint': str(row.get('fingerprint') or row.get('nudgeFingerprint') or '')[:64] or None,
        'stateFingerprint': str(row.get('stateFingerprint') or '')[:64] or None,
        'sourceType': str(row.get('sourceType') or row.get('kind') or '')[:40] or None,
        'sourceId': str(row.get('sourceId') or '')[:180] or None,
        'sourceLabel': str(row.get('sourceLabel') or row.get('origin') or '本机研究记录')[:120],
        'title': _cockpit_readable(row.get('title'), '有一项研究任务需要处理'),
        'reason': _cockpit_readable(
            row.get('reason') or str(((row.get('reasons') or [{}])[0]).get('label') or ''),
            '这项任务来自你的明确关注。'),
        'dataAsOf': str(row.get('dataAsOf') or '')[:40] or None,
        'evidence': {
            'available': max(0, int(evidence.get('available') or 0)),
            'status': _cockpit_readable(evidence.get('status'), '等待核对', 80),
            'missing': [_cockpit_readable(item, '待补充', 100)
                        for item in (evidence.get('missing') or [])[:2]],
        },
        'nextAction': {
            'type': str(next_action.get('type') or 'view')[:40],
            'label': _cockpit_readable(next_action.get('label'), '查看详情', 80),
            'page': str(next_action.get('page') or 'overview')[:30],
            **({'workflowId': str(next_action.get('workflowId'))[:180]}
               if next_action.get('workflowId') else {}),
            **({'runId': str(next_action.get('runId'))[:180]}
               if next_action.get('runId') else {}),
            **({'suggestionId': str(next_action.get('suggestionId'))[:180]}
               if next_action.get('suggestionId') else {}),
        },
        'target': target,
        'taskResult': task_result,
        'changed': bool(row.get('changed')),
    }


def whale_service_desk_status(profile=None, current=None, diagnostics=None):
    """Build the read-only home/Whale projection from one saved-profile generation.

    Runtime caches are sampled after the profile and can advance independently, so
    each service keeps its own checked timestamp. This endpoint never probes a
    provider, fetches market data, invokes AI, or writes user state.
    """
    now = (current if isinstance(current, datetime) else now_bj()).astimezone(BJC)
    document = profile if isinstance(profile, dict) else load_profile()
    report = diagnostics if isinstance(diagnostics, dict) else build_product_diagnostics(record=False)
    cockpit = research_cockpit_status(document, now, report)
    inventory = service_inventory_status(now, document)

    nudge = cockpit.get('nudge') if isinstance(cockpit.get('nudge'), dict) else None
    continuity = cockpit.get('continuity') if isinstance(cockpit.get('continuity'), dict) else {}
    resume = continuity.get('resumeTask') if isinstance(continuity.get('resumeTask'), dict) else None
    focus = [row for row in (cockpit.get('focus') or []) if isinstance(row, dict)]
    if nudge and isinstance(nudge.get('taskResult'), dict):
        primary = _whale_desk_task(nudge, 'result', True)
    elif resume and continuity.get('status') in {'ready', 'changed'}:
        primary = _whale_desk_task(resume, 'continuity', False)
    elif nudge:
        primary = _whale_desk_task(nudge, 'nudge', True)
    else:
        # A ranked research queue is not itself an interruption-worthy event.
        # Keep ordinary focus items discoverable in the expanded queue only.
        primary = None

    groups = []
    for row in inventory.get('groups') or []:
        if not isinstance(row, dict):
            continue
        health = row.get('health') if isinstance(row.get('health'), dict) else {}
        groups.append({
            'id': str(row.get('id') or '')[:40],
            'label': str(row.get('label') or '主动服务')[:80],
            'status': str(row.get('status') or 'off')[:30],
            'statusLabel': str(row.get('statusLabel') or health.get('label') or '未开启')[:40],
            'activeCount': max(0, int(row.get('activeCount') or 0)),
            'attentionCount': max(0, int(row.get('attentionCount') or 0)),
            'configuredCount': max(0, int(row.get('configuredCount') or 0)),
            'summary': str(row.get('summary') or '')[:180],
            'nextAt': str(row.get('nextAt') or '')[:40] or None,
            'lastCheckedAt': str(row.get('lastCheckedAt') or '')[:40] or None,
            'health': {
                'state': str(health.get('state') or row.get('status') or 'off')[:30],
                'label': str(health.get('label') or row.get('statusLabel') or '未开启')[:40],
                'reason': str(health.get('reason') or '')[:180] or None,
            },
            'stateFingerprint': str(row.get('stateFingerprint') or '')[:64] or None,
        })
    issues = [row for row in groups if row['status'] in {'blocked', 'degraded'}]
    issues.sort(key=lambda row: (0 if row['status'] == 'blocked' else 1, row['label']))
    next_service = min((row for row in groups if row.get('nextAt')),
                       key=lambda row: row['nextAt'], default=None)
    attention_rows = []
    seen_attention = set()
    for row in cockpit.get('items') or []:
        if not isinstance(row, dict) or row.get('sourceType') != 'attention' or row.get('snoozed'):
            continue
        key = str(row.get('taskKey') or row.get('id') or '')[:180]
        if not key or key in seen_attention:
            continue
        seen_attention.add(key)
        projected = _whale_desk_task(row, 'attention', False)
        if projected:
            attention_rows.append(projected)
        if len(attention_rows) >= 3:
            break

    summary = inventory.get('summary') if isinstance(inventory.get('summary'), dict) else {}
    visible_fingerprint = _chat_hash({
        'primary': primary,
        'attention': attention_rows,
        'serviceSummary': summary,
        'services': groups,
    })
    return {
        'schema': 1,
        'modelVersion': 'whale-service-desk-v1',
        'asOf': now.isoformat(timespec='seconds'),
        'profileRevision': int(document.get('revision') or 0),
        'contentFingerprint': visible_fingerprint,
        'primaryTask': primary,
        'attention': {
            'pending': max(0, int((inventory.get('delivery') or {}).get('pendingAttention') or 0)),
            'top': attention_rows,
        },
        'services': {
            'summary': {
                'activeCount': max(0, int(summary.get('activeCount') or 0)),
                'configuredCount': max(0, int(summary.get('configuredCount') or 0)),
                'attentionCount': max(0, int(summary.get('attentionCount') or 0)),
                'text': str(summary.get('text') or '主动服务状态已核对')[:180],
            },
            'groups': groups,
            'issue': issues[0] if issues else None,
            'next': next_service,
            'delivery': inventory.get('delivery') or {},
        },
        'research': {
            'summary': cockpit.get('summary') or {},
            'focus': focus[:3],
            'items': cockpit.get('items') or [],
            'nudge': nudge,
            'continuity': continuity,
            'map': cockpit.get('map') or {},
            'preferences': cockpit.get('preferences') or {},
            'boundary': cockpit.get('boundary'),
        },
        'contract': {
            'readOnly': True,
            'profileMutation': False,
            'networkProbe': False,
            'marketFetch': False,
            'aiInvocation': False,
            'automaticTrading': False,
            'primaryTaskDerivedFromResearchCockpit': True,
        },
        'boundary': ('只读汇总同一份本机用户档案与现有运行缓存；不会因打开首页而访问新来源、'
                     '调用 AI、修改任务或执行交易。'),
    }


def mutate_research_cockpit(action, payload=None):
    """Apply reversible user controls without changing source research records."""
    body = payload if isinstance(payload, dict) else {}
    clean_action = str(action or '').strip()
    item_id = str(body.get('taskKey') or body.get('itemId') or '').strip()[:180]
    if not item_id:
        raise ValueError('研究任务标识不能为空')
    now = now_bj()
    diagnostics = build_product_diagnostics(record=False)
    with _profile_lock:
        current = _read_profile_unlocked()
        new_actions = {'activate_task', 'clear_active_task', 'set_task_preference'}
        request_id = ''
        fingerprint = ''
        request_signature = ''
        normalized_patch = {}
        receipts = []
        if clean_action in new_actions:
            request_id = str(body.get('clientRequestId') or '').strip()[:100]
            fingerprint = str(body.get('stateFingerprint') or '').strip()[:64]
            if not request_id:
                raise ValueError('请求标识不能为空')
            if clean_action == 'set_task_preference':
                patch_value = body.get('patch') if isinstance(body.get('patch'), dict) else {}
                allowed = {'priorityAdjustment', 'pinned', 'snoozePreset'}
                if not patch_value or set(patch_value) - allowed:
                    raise ValueError('请提供一项明确的研究队列调整')
                if 'priorityAdjustment' in patch_value:
                    adjustment = patch_value['priorityAdjustment']
                    if isinstance(adjustment, bool) or not isinstance(adjustment, int):
                        raise ValueError('优先级调整必须是 -30 至 30 的整数')
                    if adjustment < -30 or adjustment > 30:
                        raise ValueError('优先级调整必须在 -30 至 30 之间')
                    normalized_patch['priorityAdjustment'] = adjustment
                if 'pinned' in patch_value:
                    if not isinstance(patch_value['pinned'], bool):
                        raise ValueError('置顶设置必须为明确的开或关')
                    normalized_patch['pinned'] = patch_value['pinned']
                if 'snoozePreset' in patch_value:
                    preset = str(patch_value.get('snoozePreset') or '')
                    if preset not in {'clear', 'one_hour', 'tomorrow_0900'}:
                        raise ValueError('不支持的稍后设置')
                    normalized_patch['snoozePreset'] = preset
            request_signature = _chat_hash({
                'action': clean_action, 'taskKey': item_id,
                'stateFingerprint': fingerprint, 'patch': normalized_patch,
            })
            receipts = [value for value in
                        (current['data'].get('research_cockpit_action_receipts') or [])
                        if isinstance(value, dict)]
            replay = next((value for value in receipts
                           if value.get('clientRequestId') == request_id), None)
            if replay:
                legacy_match = (replay.get('action') == clean_action
                                and replay.get('taskKey') == item_id
                                and str(replay.get('stateFingerprint') or '') == fingerprint)
                if ((replay.get('requestSignature') and
                     replay.get('requestSignature') != request_signature)
                        or (not replay.get('requestSignature') and not legacy_match)):
                    raise ValueError('这个请求标识已经用于另一项研究操作')
                return {'profile': current, 'receipt': replay,
                        'cockpit': research_cockpit_status(
                            current, current=now, diagnostics=diagnostics)}
        live = research_cockpit_status(current, current=now, diagnostics=diagnostics)
        live_item = next((row for row in live.get('items') or []
                          if row.get('taskKey') == item_id), None)
        if clean_action != 'clear_active_task' and not live_item:
            raise ValueError('该研究任务已变化，请刷新后重试')
        prefs = normalize_research_cockpit_preferences(
            current['data'].get('research_cockpit_preferences'))
        overrides = prefs['overrides']
        row = dict(overrides.get(item_id) or {
            'adjustment': 0, 'pinned': False, 'snoozedUntil': None})
        receipt = None
        changed = True
        if clean_action in new_actions:
            if clean_action != 'clear_active_task':
                if not fingerprint or fingerprint != live_item.get('stateFingerprint'):
                    raise ValueError('该研究任务已有新变化，请刷新后继续')
            continuity = dict(prefs.get('continuity') or {})
            if clean_action == 'activate_task':
                next_value = {
                    'activeTaskKey': item_id, 'activatedFingerprint': fingerprint,
                    'activatedAt': now.isoformat(timespec='seconds'),
                    'lastTouchedAt': now.isoformat(timespec='seconds'),
                    'surface': str(body.get('surface') or 'web')[:40],
                    'provenance': 'explicit_user',
                }
                changed = any(continuity.get(key) != value for key, value in next_value.items())
                prefs['continuity'] = next_value
            elif clean_action == 'clear_active_task':
                if continuity.get('activeTaskKey') not in {None, item_id}:
                    raise ValueError('当前正在继续的是另一项任务')
                changed = bool(continuity.get('activeTaskKey'))
                prefs['continuity'] = {
                    'activeTaskKey': None, 'activatedFingerprint': None,
                    'activatedAt': None, 'lastTouchedAt': now.isoformat(timespec='seconds'),
                    'surface': str(body.get('surface') or 'web')[:40],
                    'provenance': 'explicit_user',
                }
            else:
                if 'priorityAdjustment' in normalized_patch:
                    row['adjustment'] = normalized_patch['priorityAdjustment']
                if 'pinned' in normalized_patch:
                    row['pinned'] = normalized_patch['pinned']
                preset = normalized_patch.get('snoozePreset')
                if preset == 'clear':
                    row['snoozedUntil'] = None
                elif preset in {'one_hour', 'tomorrow_0900'}:
                    until = (now + timedelta(hours=1) if preset == 'one_hour'
                             else (now + timedelta(days=1)).replace(
                                 hour=9, minute=0, second=0, microsecond=0))
                    row['snoozedUntil'] = until.isoformat(timespec='seconds')
                elif preset not in {None, ''}:
                    raise ValueError('不支持的稍后设置')
                row['updatedAt'] = now.isoformat(timespec='seconds')
                row['provenance'] = 'explicit_user'
                row['surface'] = str(body.get('surface') or 'web')[:40]
                old_row = overrides.get(item_id) or {}
                changed = row != old_row
                overrides[item_id] = row
                prefs['overrides'] = dict(list(overrides.items())[-100:])
            receipt = {
                'id': 'cockpit-' + _chat_hash({'requestId': request_id})[:24],
                'clientRequestId': request_id, 'action': clean_action,
                'taskKey': item_id, 'stateFingerprint': fingerprint,
                'requestSignature': request_signature,
                'actedAt': now.isoformat(timespec='seconds'), 'noChange': not changed,
                'snoozedUntil': (row.get('snoozedUntil')
                                  if clean_action == 'set_task_preference' else None),
                'contract': {'sourceTaskChanged': False, 'sourceAccessed': False,
                             'aiCalled': False, 'accountAccess': False,
                             'tradingAllowed': False},
            }
            if changed:
                current['data']['research_cockpit_preferences'] = prefs
            current['data']['research_cockpit_action_receipts'] = (
                receipts + [receipt])[-PROFILE_LIST_LIMITS['research_cockpit_action_receipts']:]
            saved = _write_profile_unlocked(current)
        elif clean_action == 'raise_priority':
            row['adjustment'] = min(30, int(row.get('adjustment') or 0) + 10)
        elif clean_action == 'lower_priority':
            row['adjustment'] = max(-30, int(row.get('adjustment') or 0) - 10)
        elif clean_action == 'toggle_pin':
            row['pinned'] = not bool(row.get('pinned'))
        elif clean_action == 'snooze':
            until = now_bj() + timedelta(days=1)
            row['snoozedUntil'] = until.replace(hour=8, minute=30, second=0,
                                                 microsecond=0).isoformat(timespec='seconds')
        elif clean_action == 'reset':
            overrides.pop(item_id, None)
            row = None
        else:
            raise ValueError('不支持的研究队列操作')
        if clean_action not in {'activate_task', 'clear_active_task', 'set_task_preference'}:
            if row is not None:
                row['updatedAt'] = now.isoformat(timespec='seconds')
                row['provenance'] = 'explicit_user'
                overrides[item_id] = row
            prefs['overrides'] = dict(list(overrides.items())[-100:])
            current['data']['research_cockpit_preferences'] = prefs
            saved = _write_profile_unlocked(current)
    return {'profile': saved, 'receipt': receipt,
            'cockpit': research_cockpit_status(
                saved, current=now, diagnostics=diagnostics)}


def mutate_research_cockpit_nudge(action, payload=None):
    """Atomically open, acknowledge or snooze one exact material nudge.

    These receipts only control whether the same nudge may surface again. They never
    resolve, edit or execute the underlying research task.
    """
    body = payload if isinstance(payload, dict) else {}
    clean_action = str(action or '').strip()
    if clean_action not in {'open_nudge', 'acknowledge_nudge', 'snooze_nudge'}:
        raise ValueError('不支持的鲸小财提示操作')
    fingerprint = str(body.get('fingerprint') or '').strip()[:64]
    request_id = str(body.get('clientRequestId') or '').strip()[:100]
    if not fingerprint or not request_id:
        raise ValueError('提示指纹与请求标识不能为空')
    now = now_bj()
    requested_action = ({'open_nudge': 'open', 'acknowledge_nudge': 'acknowledge',
                         'snooze_nudge': 'snooze'})[clean_action]
    resume_preset = None
    normalized_resume_at = None
    parsed_custom_until = None
    if requested_action == 'snooze':
        resume_preset = str(body.get('resumePreset') or 'tomorrow_0900')
        if resume_preset not in {'one_hour', 'tomorrow_0900', 'custom'}:
            raise ValueError('不支持的继续时间')
        if resume_preset == 'custom':
            try:
                parsed_custom_until = datetime.fromisoformat(
                    str(body.get('resumeAt') or '').replace('Z', '+00:00'))
                if parsed_custom_until.tzinfo is None:
                    parsed_custom_until = parsed_custom_until.replace(tzinfo=BJC)
                parsed_custom_until = parsed_custom_until.astimezone(BJC)
            except Exception as exc:
                raise ValueError('请选择有效的继续时间') from exc
            if (parsed_custom_until < now + timedelta(minutes=10)
                    or parsed_custom_until > now + timedelta(days=30)):
                raise ValueError('继续时间需在 10 分钟至 30 天之间')
            normalized_resume_at = parsed_custom_until.isoformat(timespec='seconds')
    request_signature = _chat_hash({
        'action': clean_action, 'fingerprint': fingerprint,
        'resumePreset': resume_preset, 'resumeAt': normalized_resume_at,
    })
    diagnostics = build_product_diagnostics(record=False)
    with _profile_lock:
        current = _read_profile_unlocked()
        receipts = [row for row in (current['data'].get('research_cockpit_nudge_receipts') or [])
                    if isinstance(row, dict)]
        replay = next((row for row in receipts if row.get('clientRequestId') == request_id), None)
        if replay:
            legacy_match = (replay.get('fingerprint') == fingerprint
                            and replay.get('action') == requested_action)
            if ((replay.get('requestSignature') and
                 replay.get('requestSignature') != request_signature)
                    or (not replay.get('requestSignature') and not legacy_match)):
                raise ValueError('这个请求标识已经用于另一项提示操作')
            saved = current
            receipt = replay
        else:
            live = research_cockpit_status(current, current=now, diagnostics=diagnostics)
            live_item = next((row for row in (live.get('items') or [])
                              if row.get('nudgeFingerprint') == fingerprint
                              and _cockpit_nudge_eligible(row)), None)
            if not live_item:
                raise ValueError('这条提示的事实已经变化，请刷新后再处理')
            acknowledged = next((row for row in reversed(receipts)
                                 if row.get('fingerprint') == fingerprint
                                 and row.get('action') == 'acknowledge'), None)
            if acknowledged:
                raise ValueError('这项提示已确认，原研究任务仍保留')
            else:
                action_name = requested_action
                snoozed_until = None
                if action_name == 'snooze':
                    preset = resume_preset
                    if preset == 'one_hour':
                        until = now + timedelta(hours=1)
                    elif preset == 'tomorrow_0900':
                        until = (now + timedelta(days=1)).replace(
                            hour=9, minute=0, second=0, microsecond=0)
                    else:
                        until = parsed_custom_until
                    snoozed_until = until.isoformat(timespec='seconds')
                before = int(current.get('revision') or 0)
                receipt = {
                    'id': 'nudge-' + _chat_hash({'requestId': request_id})[:24],
                    'clientRequestId': request_id, 'fingerprint': fingerprint,
                    'itemId': live_item.get('taskKey'), 'action': action_name,
                    'requestSignature': request_signature,
                    'actedAt': now.isoformat(timespec='seconds'),
                    'snoozedUntil': snoozed_until,
                    'resumePreset': str(body.get('resumePreset') or 'tomorrow_0900')
                                    if action_name == 'snooze' else None,
                    'surface': str(body.get('surface') or 'web')[:40],
                    'profileRevisionBefore': before, 'profileRevisionAfter': before + 1,
                    'contract': {'sourceTaskChanged': False, 'taskCompleted': False,
                                 'aiCalled': False, 'tradingAllowed': False},
                }
                live_fingerprints = {str(row.get('nudgeFingerprint') or '')
                                     for row in (live.get('items') or [])
                                     if row.get('nudgeFingerprint')}
                current['data']['research_cockpit_nudge_receipts'] = _compact_nudge_receipts(
                    receipts + [receipt], live_fingerprints, current=now)
                saved = _write_profile_unlocked(current)
    return {
        'profileRevision': int(saved.get('revision') or 0), 'receipt': receipt,
        'cockpit': research_cockpit_status(saved, current=now, diagnostics=diagnostics),
    }


def refresh_hypothesis_evidence(item_id=None, current=None, quote_loader=None,
                                 benchmark_loader=None, disclosure_loader=None):
    """Collect timestamped evidence candidates without changing hypothesis outcomes."""
    if collect_candidate_evidence is None or hypothesis_snapshot is None:
        raise ValueError('研究假设证据采集模型不可用')
    current_time = current if isinstance(current, datetime) else now_bj()
    with _profile_lock:
        profile = _read_profile_unlocked()
        rows = [dict(row) for row in (profile['data'].get('research_hypotheses') or [])
                if isinstance(row, dict) and row.get('id')]
    live = hypothesis_snapshot(rows, current_time).get('items') or []
    selected = [row for row in live if row.get('effectiveStatus') in {'observing', 'review_due'}
                and (not item_id or row.get('id') == item_id)][:8]
    if item_id and not selected:
        raise ValueError('研究假设不存在或已结束')
    quote_fn = quote_loader or quote_with_fallback
    benchmark_fn = benchmark_loader or (lambda: cached('indices', 5, em_indices_any))
    disclosure_fn = disclosure_loader or (
        lambda code: cached('disclosures_' + normalize_code(code), 300,
                            lambda: cninfo_disclosures(code, 12)))
    updates, errors = {}, []
    before = sum(len(row.get('evidenceCandidates') or []) for row in selected)
    for row in selected:
        try:
            updates[row['id']] = collect_candidate_evidence(
                row, quote_fn, benchmark_fn, disclosure_fn, current_time)
        except Exception as exc:
            errors.append('%s: %s' % (row.get('id'), str(exc)[:220]))
    if updates:
        with _profile_lock:
            latest = _read_profile_unlocked()
            merged = []
            for row in (latest['data'].get('research_hypotheses') or []):
                update = updates.get(row.get('id')) if isinstance(row, dict) else None
                if update:
                    preserved = dict(row)
                    for key in ('marketBaseline', 'evidenceCandidates', 'evidenceState', 'evidenceContract'):
                        if key in update:
                            preserved[key] = update[key]
                    row = preserved
                merged.append(row)
            latest['data']['research_hypotheses'] = merged[-PROFILE_LIST_LIMITS['research_hypotheses']:]
            saved = _write_profile_unlocked(latest)
    else:
        saved = load_profile()
    snapshot = research_hypotheses_status(saved)
    after = sum(len(row.get('evidenceCandidates') or []) for row in
                (snapshot.get('items') or []) if not item_id or row.get('id') == item_id)
    return {
        'checked': len(selected), 'added': max(0, after - before), 'errors': errors,
        'hypotheses': snapshot, 'automaticConclusion': False,
    }


def mutate_research_hypothesis(action, payload=None):
    """Atomically create, review, archive or delete one research hypothesis."""
    if hypothesis_snapshot is None or create_hypothesis is None:
        raise ValueError('研究假设模型不可用')
    clean_action = str(action or '').strip()
    body = payload if isinstance(payload, dict) else {}
    if clean_action == 'refresh_evidence':
        return refresh_hypothesis_evidence(str(body.get('id') or '').strip()[:160] or None)
    with _profile_lock:
        current = _read_profile_unlocked()
        rows = [row for row in (current['data'].get('research_hypotheses') or [])
                if isinstance(row, dict) and row.get('id')]
        target = None
        created = False
        if clean_action == 'create':
            event_item = body.get('eventItem') or {}
            event_id = str((event_item.get('event') or {}).get('id') or '').strip()
            live = hypothesis_snapshot(rows, now_bj()).get('items') or []
            target = next((row for row in live
                           if str((row.get('baseline') or {}).get('eventId') or '') == event_id
                           and row.get('effectiveStatus') in {'observing', 'review_due'}), None)
            if target is None:
                target = create_hypothesis(event_item, body.get('horizonDays') or 5,
                                           body.get('note') or '', now_bj())
                rows.append(target)
                created = True
        else:
            item_id = str(body.get('id') or '').strip()[:160]
            index = next((idx for idx, row in enumerate(rows) if row.get('id') == item_id), -1)
            if index < 0:
                raise ValueError('研究假设不存在')
            if clean_action == 'review':
                target = review_hypothesis(rows[index], body.get('outcome'),
                                           body.get('note') or '', now_bj(),
                                           body.get('falsifierHits') or [],
                                           body.get('dataGaps') or [])
                rows[index] = target
            elif clean_action == 'archive':
                target = dict(rows[index])
                target['status'] = 'archived'
                target['archivedAt'] = now_bj().isoformat(timespec='seconds')
                rows[index] = target
            elif clean_action == 'delete':
                target = rows.pop(index)
            else:
                raise ValueError('unsupported hypothesis action')
        current['data']['research_hypotheses'] = rows[-PROFILE_LIST_LIMITS['research_hypotheses']:]
        saved = _write_profile_unlocked(current)
        return {
            'profileRevision': saved.get('revision'), 'item': target,
            'created': created, 'hypotheses': research_hypotheses_status(saved),
        }


def publish_due_hypothesis_reminders(now=None):
    """Publish one local reminder per due hypothesis; no external source access."""
    if hypothesis_snapshot is None:
        return 0
    current_time = now if isinstance(now, datetime) else now_bj()
    timestamp = int(current_time.timestamp() * 1000)
    with _profile_lock:
        current = _read_profile_unlocked()
        snapshot = hypothesis_snapshot(current['data'].get('research_hypotheses') or [], current_time)
        due = [row for row in snapshot.get('items') or []
               if row.get('effectiveStatus') == 'review_due']
        receipts = [row for row in (current['data'].get('hypothesis_receipts') or [])
                    if isinstance(row, dict) and row.get('id')]
        receipt_ids = {row['id'] for row in receipts}
        inbox = [row for row in (current['data'].get('attention_inbox') or [])
                 if isinstance(row, dict) and row.get('id')]
        published = 0
        for row in due:
            receipt_id = 'hypothesis-due:' + str(row.get('id') or '')[:100]
            if receipt_id in receipt_ids:
                continue
            baseline = row.get('baseline') or {}
            inbox = [item for item in inbox if item.get('id') != receipt_id]
            inbox.append({
                'id': receipt_id, 'fingerprint': receipt_id,
                'kind': 'hypothesis_review', 'priority': 'medium', 'delivery': 'digest',
                'page': 'strategy', 'createdAt': timestamp,
                'expiresAt': timestamp + 14 * 24 * 60 * 60 * 1000,
                'title': '研究假设到期：' + str(baseline.get('title') or '待复盘事件')[:120],
                'detail': '观察窗口已结束。请按预先登记的证据与反证条件复盘，不要用事后信息改写原假设。',
                'reason': '你曾主动保存这条研究假设，并选择了 %s 个工作日观察窗口' % (
                    row.get('horizonTradingDays') or '--'),
                'hypothesisId': row.get('id'), 'reviewDueAt': row.get('reviewDueAt'),
            })
            receipts.append({'id': receipt_id, 'hypothesisId': row.get('id'),
                             'publishedAt': current_time.isoformat(timespec='seconds')})
            receipt_ids.add(receipt_id)
            published += 1
        if published:
            current['data']['attention_inbox'] = inbox[-PROFILE_LIST_LIMITS['attention_inbox']:]
            current['data']['hypothesis_receipts'] = receipts[-PROFILE_LIST_LIMITS['hypothesis_receipts']:]
            _write_profile_unlocked(current)
        return published


def publish_due_research_workflow_reminders(now=None):
    """Publish one local reminder for each explicitly enabled due workflow."""
    if workflow_snapshot is None:
        return 0
    current_time = now if isinstance(now, datetime) else now_bj()
    timestamp = int(current_time.timestamp() * 1000)
    with _profile_lock:
        current = _read_profile_unlocked()
        snapshot = workflow_snapshot(current['data'].get('research_workflows') or [], current_time)
        due = [row for row in snapshot.get('items') or []
               if row.get('effectiveStatus') == 'review_due'
               and row.get('reminderEnabled') is True]
        receipts = [row for row in (current['data'].get('research_workflow_receipts') or [])
                    if isinstance(row, dict) and row.get('id')]
        receipt_ids = {row['id'] for row in receipts}
        inbox = [row for row in (current['data'].get('attention_inbox') or [])
                 if isinstance(row, dict) and row.get('id')]
        published = 0
        for row in due:
            receipt_id = 'workflow-due:' + str(row.get('id') or '')[:120]
            if receipt_id in receipt_ids:
                continue
            target = row.get('target') if isinstance(row.get('target'), dict) else {}
            target_name = target.get('name') or target.get('code') or '研究对象'
            inbox = [item for item in inbox if item.get('id') != receipt_id]
            inbox.append({
                'id': receipt_id, 'fingerprint': receipt_id,
                'kind': 'research_workflow_review', 'priority': 'medium',
                'delivery': 'digest', 'page': 'strategy', 'createdAt': timestamp,
                'expiresAt': timestamp + 14 * 24 * 60 * 60 * 1000,
                'title': '研究流程到期：' + str(row.get('title') or target_name)[:120],
                'detail': '预设复盘窗口已结束。请检查已收集证据、数据缺口和反证条件。',
                'reason': '你创建该流程时明确开启了本机到期提醒',
                'workflowId': row.get('id'), 'reviewDueAt': row.get('dueAt'),
            })
            receipts.append({
                'id': receipt_id, 'workflowId': row.get('id'),
                'publishedAt': current_time.isoformat(timespec='seconds'),
            })
            receipt_ids.add(receipt_id)
            published += 1
        if published:
            current['data']['attention_inbox'] = inbox[-PROFILE_LIST_LIMITS['attention_inbox']:]
            current['data']['research_workflow_receipts'] = receipts[
                -PROFILE_LIST_LIMITS['research_workflow_receipts']:]
            _write_profile_unlocked(current)
        return published


def _ai_research_loop():
    while not _ai_research_stop.is_set():
        try:
            result = process_ai_research_jobs_once(now_bj())
            if result.get('processed'):
                continue
        except Exception as exc:
            log('ai research duty -> %s' % type(exc).__name__)
        _ai_research_wake.wait(30)
        _ai_research_wake.clear()


def start_ai_research_worker():
    global _ai_research_thread
    if _ai_research_thread and _ai_research_thread.is_alive():
        return
    with _profile_lock:
        current = _read_profile_unlocked()
        jobs = [dict(row) for row in (current['data'].get('ai_research_jobs') or [])
                if isinstance(row, dict)]
        changed = False
        for job in jobs:
            if job.get('status') == 'running':
                job.pop('leaseToken', None)
                job.update(status='interrupted', errorCode='service_restarted',
                           finishedAt=now_bj().isoformat(timespec='seconds'))
                changed = True
        if changed:
            current['data']['ai_research_jobs'] = jobs[-PROFILE_LIST_LIMITS['ai_research_jobs']:]
            _write_profile_unlocked(current)
    _ai_research_stop.clear()
    _ai_research_thread = threading.Thread(target=_ai_research_loop,
                                           name='deeppulse-ai-research-duty', daemon=True)
    _ai_research_thread.start()


def stop_ai_research_worker():
    _ai_research_stop.set()
    _ai_research_wake.set()
    thread = _ai_research_thread
    if thread and thread.is_alive():
        thread.join(timeout=2)


def _event_service_loop():
    with _event_service_lock:
        _event_service_runtime['thread_running'] = True
    while not _event_service_stop.is_set():
        try:
            publish_due_hypothesis_reminders(now_bj())
        except Exception as exc:
            log('hypothesis due reminder -> %s' % exc)
        try:
            publish_due_research_workflow_reminders(now_bj())
        except Exception as exc:
            log('research workflow due reminder -> %s' % exc)
        try:
            process_research_watches_once(now_bj())
        except Exception as exc:
            log('research watch -> %s' % exc)
        cfg = load_event_service_config()
        if cfg['enabled']:
            with _event_service_lock:
                last_evidence_at = _event_service_runtime.get('last_evidence_check_at')
            evidence_due = True
            if last_evidence_at:
                try:
                    last_evidence = datetime.fromisoformat(str(last_evidence_at).replace('Z', '+00:00'))
                    evidence_due = (now_bj() - last_evidence.astimezone(BJC)).total_seconds() >= HYPOTHESIS_EVIDENCE_INTERVAL_SECONDS
                except ValueError:
                    evidence_due = True
            if evidence_due:
                checked_at = now_bj()
                try:
                    evidence_result = refresh_hypothesis_evidence(current=checked_at)
                    with _event_service_lock:
                        _event_service_runtime.update(
                            last_evidence_check_at=checked_at.isoformat(timespec='seconds'),
                            last_evidence_error='; '.join(evidence_result.get('errors') or []) or None,
                            evidence_checks=int(_event_service_runtime.get('evidence_checks') or 0) + 1,
                            evidence_candidates=int(_event_service_runtime.get('evidence_candidates') or 0)
                            + int(evidence_result.get('added') or 0),
                        )
                except Exception as exc:
                    with _event_service_lock:
                        _event_service_runtime.update(
                            last_evidence_check_at=checked_at.isoformat(timespec='seconds'),
                            last_evidence_error=str(exc)[:240],
                            evidence_checks=int(_event_service_runtime.get('evidence_checks') or 0) + 1,
                        )
        wait_seconds = 30 if not cfg['enabled'] else cfg['interval_seconds']
        checked_at = now_bj()
        if not cfg['enabled']:
            with _event_service_lock:
                _event_service_runtime.update(state='disabled', next_check_at=None, last_error=None)
        else:
            try:
                result = process_event_service_once(checked_at)
                snapshot = result.get('snapshot') or {}
                with _event_service_lock:
                    _event_service_runtime.update(
                        state=result['state'], last_check_at=checked_at.isoformat(timespec='seconds'),
                        last_success_at=(checked_at.isoformat(timespec='seconds')
                                         if snapshot.get('sources') else _event_service_runtime.get('last_success_at')),
                        next_check_at=(checked_at + timedelta(seconds=wait_seconds)).isoformat(timespec='seconds'),
                        last_error='; '.join(snapshot.get('errors') or []) or None,
                        checks=int(_event_service_runtime.get('checks') or 0) + 1,
                        published_count=int(_event_service_runtime.get('published_count') or 0)
                        + int(result.get('published') or 0),
                        latest_summary=(snapshot.get('impact') or {}).get('summary'),
                    )
            except Exception as exc:
                with _event_service_lock:
                    _event_service_runtime.update(
                        state='error', last_check_at=checked_at.isoformat(timespec='seconds'),
                        next_check_at=None, last_error=str(exc)[:240])
        _event_service_wake.wait(wait_seconds)
        _event_service_wake.clear()
    with _event_service_lock:
        _event_service_runtime.update(thread_running=False, state='stopped', next_check_at=None)


def start_event_service():
    global _event_service_thread
    if _event_service_thread and _event_service_thread.is_alive():
        return
    _event_service_stop.clear()
    _event_service_thread = threading.Thread(target=_event_service_loop,
                                             name='deeppulse-event-impact', daemon=True)
    _event_service_thread.start()


def stop_event_service():
    _event_service_stop.set()
    _event_service_wake.set()
    thread = _event_service_thread
    if thread and thread.is_alive():
        thread.join(timeout=3)


# ---------------------------------------------------------------- 墨水屏设备网关（ESP32 只读终端）

EPAPER_WIDTH = 800
EPAPER_HEIGHT = 480
EPAPER_FRAME_BYTES = EPAPER_WIDTH * EPAPER_HEIGHT // 8
DEVICE_DEFAULT_PORT = 8988
DEVICE_ALERT_TTL_SECONDS = 15 * 60
DEVICE_MODES = ('focus', 'overview', 'emotion', 'watch', 'hotspot', 'event', 'research', 'alert')
DEVICE_REFRESH_POLICIES = ('stable', 'smart', 'fast')
_device_config_lock = threading.Lock()
_device_gateway_lock = threading.Lock()
_device_gateway_server = None
_device_gateway_thread = None
_device_runtime = {
    'running': False, 'started_at': None, 'last_seen': None, 'last_ip': None,
    'last_user_agent': None, 'requests': 0, 'last_frame_sha256': None,
    'last_error': None,
}


def _new_device_token():
    return secrets.token_urlsafe(24)


def _device_defaults():
    return {
        'schema': 1,
        'enabled': False,
        'port': DEVICE_DEFAULT_PORT,
        'device_name': 'DeepPulse E-Paper',
        'model': 'waveshare-7in5-v2',
        'mode': 'focus',
        'focus_code': '000001',
        'focus_name': '平安银行',
        'poll_seconds': 30,
        'display_seconds': 180,
        'partial_before_full': 6,
        'refresh_policy': 'smart',
        'token': _new_device_token(),
        'revision': 0,
        'updated_at': None,
    }


def normalize_device_config(value, current=None):
    """Normalize the local-only device configuration and preserve its pairing token."""
    base = dict(_device_defaults())
    if isinstance(current, dict):
        base.update(current)
    if not isinstance(value, dict):
        value = {}
    clean = dict(base)
    if 'enabled' in value:
        clean['enabled'] = bool(value.get('enabled'))
    clean['port'] = DEVICE_DEFAULT_PORT
    if 'device_name' in value:
        name = str(value.get('device_name') or '').strip()[:40]
        clean['device_name'] = name or 'DeepPulse E-Paper'
    if 'mode' in value:
        mode = str(value.get('mode') or '').strip().lower()
        clean['mode'] = mode if mode in DEVICE_MODES else 'focus'
    if 'focus_code' in value:
        code = normalize_code(str(value.get('focus_code') or ''))
        if len(code) != 6:
            raise ValueError('device focus_code must be a 6-digit security code')
        clean['focus_code'] = code
    if 'focus_name' in value:
        clean['focus_name'] = str(value.get('focus_name') or '').strip()[:30]
    if 'refresh_policy' in value:
        policy = str(value.get('refresh_policy') or '').strip().lower()
        clean['refresh_policy'] = policy if policy in DEVICE_REFRESH_POLICIES else 'smart'
    for key, low, high in (
            ('poll_seconds', 15, 300),
            ('display_seconds', 60, 1800),
            ('partial_before_full', 2, 20)):
        if key in value:
            try:
                clean[key] = max(low, min(high, int(value.get(key))))
            except Exception:
                raise ValueError('device %s must be an integer' % key)
    token = str(base.get('token') or '')
    clean['token'] = token if len(token) >= 24 else _new_device_token()
    clean['schema'] = 1
    clean['revision'] = int(base.get('revision') or 0)
    clean['updated_at'] = base.get('updated_at')
    return clean


def load_device_config(persist=False):
    with _device_config_lock:
        try:
            with open(DEVICE_CONFIG_FILE, 'r', encoding='utf-8') as f:
                raw = json.load(f)
        except Exception:
            raw = {}
        # The persisted file is trusted to supply the current pairing token;
        # API patches never get that privilege and therefore cannot set it.
        clean = normalize_device_config(raw, raw)
        if persist and clean != raw:
            temp_file = DEVICE_CONFIG_FILE + '.tmp'
            with open(temp_file, 'w', encoding='utf-8') as f:
                json.dump(clean, f, ensure_ascii=False, indent=1)
            os.replace(temp_file, DEVICE_CONFIG_FILE)
        return clean


def save_device_config(patch, rotate_token=False):
    if not isinstance(patch, dict):
        raise ValueError('device config patch must be an object')
    with _device_config_lock:
        try:
            with open(DEVICE_CONFIG_FILE, 'r', encoding='utf-8') as f:
                raw = json.load(f)
                current = normalize_device_config(raw, raw)
        except Exception:
            current = _device_defaults()
        clean = normalize_device_config(patch, current)
        if rotate_token:
            clean['token'] = _new_device_token()
        clean['revision'] = int(current.get('revision') or 0) + 1
        clean['updated_at'] = now_bj().isoformat(timespec='seconds')
        temp_file = DEVICE_CONFIG_FILE + '.tmp'
        with open(temp_file, 'w', encoding='utf-8') as f:
            json.dump(clean, f, ensure_ascii=False, indent=1)
        os.replace(temp_file, DEVICE_CONFIG_FILE)
    sync_device_gateway(clean)
    return clean


def _local_ipv4_addresses():
    values = []
    try:
        for row in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = row[4][0]
            if ip and not ip.startswith('127.') and ip not in values:
                values.append(ip)
    except Exception:
        pass
    return values


def device_token_matches(candidate, config=None):
    expected = str((config or load_device_config()).get('token') or '')
    actual = str(candidate or '')
    return bool(expected and actual and hmac.compare_digest(expected, actual))


def device_gateway_status(config=None, include_token=True):
    cfg = dict(config or load_device_config())
    with _device_gateway_lock:
        runtime = dict(_device_runtime)
    result = {
        'enabled': bool(cfg.get('enabled')),
        'running': bool(runtime.get('running')),
        'port': cfg.get('port'),
        'addresses': _local_ipv4_addresses(),
        'endpoint_path': '/device/v1/frame.bin',
        'state_path': '/device/v1/state',
        'last_seen': runtime.get('last_seen'),
        'last_ip': runtime.get('last_ip'),
        'last_user_agent': runtime.get('last_user_agent'),
        'requests': runtime.get('requests') or 0,
        'last_frame_sha256': runtime.get('last_frame_sha256'),
        'last_error': runtime.get('last_error'),
    }
    if include_token:
        result['token'] = cfg.get('token')
    return result


def _market_session_label(now=None):
    current = now or now_bj()
    hm = current.hour * 100 + current.minute
    if current.weekday() >= 5:
        return 'CLOSED'
    if 930 <= hm <= 1130 or 1300 <= hm <= 1500:
        return 'OPEN'
    if 1130 < hm < 1300:
        return 'BREAK'
    if hm < 930:
        return 'PRE'
    return 'CLOSED'


def build_device_state(config=None, demo='', delivery_item=None):
    """Build a compact, read-only hardware snapshot from DeepPulse's normalized data."""
    cfg = dict(config or load_device_config())
    code = cfg.get('focus_code') or '000001'
    name = cfg.get('focus_name') or code
    try:
        emotion = assemble_emotion()
    except Exception as exc:
        emotion = {'date': None, 'engine': {'degraded': True, 'flags': [], 'missing': [str(exc)[:80]]}}
    engine = emotion.get('engine') or {}
    try:
        indices = cached('indices', 5, em_indices_any)
    except Exception:
        indices = []
    try:
        quote = cached('quote_' + code, 4, lambda: quote_with_fallback(code))
        name = quote.get('name') or name
    except Exception:
        quote = {'code': code, 'name': name, 'price': None, 'pct': None}
    try:
        kline = cached('device_kline_' + code, 60,
                       lambda: kline_with_fallback(code, 101, 1, 80))
    except Exception:
        kline = {'rows': []}
    profile = load_profile().get('data') or {}
    preview_mode = demo if demo in DEVICE_MODES else ''
    now_ms = int(time.time() * 1000)
    triggered = [row for row in (profile.get('alerts') or [])
                 if row.get('triggered') and row.get('triggered_at')
                 and 0 <= now_ms - int(row.get('triggered_at') or 0)
                 <= DEVICE_ALERT_TTL_SECONDS * 1000]
    triggered.sort(key=lambda row: row.get('triggered_at') or row.get('ts') or 0, reverse=True)
    alert = triggered[0] if triggered else None
    if preview_mode == 'alert':
        alert = {
            'demo': True, 'code': code, 'name': name,
            'dir': 'up', 'price': quote.get('price') or 12.80,
            'triggered_at': int(time.time() * 1000),
        }
    if isinstance(delivery_item, dict) and delivery_item.get('id'):
        detail = str(delivery_item.get('detail') or '')
        code_match = re.search(r'(?<!\d)(\d{6})(?!\d)', detail)
        if delivery_item.get('kind') == 'digest':
            short_id = hashlib.sha256(str(delivery_item.get('id')).encode('utf-8')).hexdigest()[:4].upper()
            alert = {
                'attention': True, 'digest': True, 'kind': 'digest',
                'priority': str(delivery_item.get('priority') or 'medium')[:12],
                'member_count': int(delivery_item.get('memberCount') or 0),
                'category_counts': dict(delivery_item.get('categoryCounts') or {}),
                'digest_code': 'DP-' + short_id,
                'triggered_at': int(delivery_item.get('windowEnd') or time.time() * 1000),
            }
        else:
            alert = {
                'attention': True,
                'kind': str(delivery_item.get('kind') or 'system')[:16],
                'code': code_match.group(1) if code_match else code,
                'name': name,
                'dir': 'up',
                'price': quote.get('price'),
                'triggered_at': int(delivery_item.get('createdAt') or time.time() * 1000),
            }
    flags = [str(row.get('text') or '') for row in (engine.get('flags') or []) if row.get('text')]
    tdx = emotion.get('tdx_local') or {}
    qmt_signal = qmt_signal_api.read() if qmt_signal_api else {
        'status': 'unavailable', 'readOnly': True, 'ordersEnabled': False,
    }
    watch = []
    if (preview_mode or cfg.get('mode')) == 'watch':
        candidates = list(profile.get('watchlist') or [])
        if not candidates:
            candidates = [{'code': code, 'name': name}]
        seen = set()
        for item in candidates:
            item_code = normalize_code(str(item.get('code') or ''))
            if len(item_code) != 6 or item_code in seen:
                continue
            seen.add(item_code)
            item_name = str(item.get('name') or item_code)
            try:
                item_quote = cached('quote_' + item_code, 4,
                                    lambda c=item_code: quote_with_fallback(c))
            except Exception:
                item_quote = {}
            watch.append({
                'code': item_code,
                'name': item_quote.get('name') or item_name,
                'price': item_quote.get('price'),
                'pct': item_quote.get('pct'),
            })
            if len(watch) >= 6:
                break

    hotspots, headlines = [], []
    if (preview_mode or cfg.get('mode')) == 'hotspot':
        try:
            hotspots = [
                {'code': row.get('code'), 'name': row.get('name'),
                 'price': row.get('price'), 'pct': row.get('pct')}
                for row in cached('sectors', 25, em_sectors)[:6]
                if row.get('code')
            ]
        except Exception:
            hotspots = []
        try:
            headlines = [
                {'time': row.get('time'), 'title': row.get('title'),
                 'source_name': row.get('source_name')}
                for row in cached('news', 90, em_news)[:3]
            ]
        except Exception:
            headlines = []

    event_radar = {'enabled': False, 'state': 'disabled', 'summary': {}, 'item': None}
    if (preview_mode or cfg.get('mode')) == 'event':
        try:
            snapshot = collect_event_impact(profile_data=profile)
            items = ((snapshot.get('impact') or {}).get('items') or [])
            event_radar = {
                'enabled': bool(snapshot.get('enabled')),
                'state': snapshot.get('state') or 'unavailable',
                'summary': (snapshot.get('impact') or {}).get('summary') or {},
                'item': items[0] if items else None,
                'errors': (snapshot.get('errors') or [])[:2],
            }
        except Exception as exc:
            event_radar = {'enabled': False, 'state': 'error', 'summary': {},
                           'item': None, 'errors': [str(exc)[:120]]}

    research_workflow = {'state': 'empty', 'summary': {}, 'boundary': 'RESEARCH ONLY'}
    if (preview_mode or cfg.get('mode')) == 'research':
        try:
            workflows = workflow_snapshot(profile.get('research_workflows') or [], now_bj())
            selected = next((row for row in (workflows.get('items') or [])
                             if isinstance((row.get('latestRun') or {}).get('resultCard'), dict)), None)
            if selected:
                latest = selected.get('latestRun') or {}
                card = latest.get('resultCard') or {}
                target = card.get('target') or {}
                research_workflow = {
                    'state': 'ready',
                    'workflow_id': str(selected.get('id') or '')[:180],
                    'run_id': str(latest.get('id') or '')[:180],
                    'title': str(card.get('title') or selected.get('title') or '')[:120],
                    'target': {
                        'code': str(target.get('code') or '')[:20],
                        'name': str(target.get('name') or '')[:80],
                    },
                    'ran_at': str(latest.get('ranAt') or '')[:50],
                    'effective_status': str(selected.get('effectiveStatus') or '')[:30],
                    'summary': dict(card.get('summary') or {}),
                    'review_state': str(card.get('reviewState') or 'waiting_for_user')[:30],
                    'boundary': 'NO AUTO CONCLUSION',
                }
        except Exception as exc:
            research_workflow = {
                'state': 'error', 'summary': {}, 'boundary': 'RESEARCH ONLY',
                'error': str(exc)[:120],
            }

    raw = engine.get('raw') or {}
    state = {
        'schema': 1,
        'generated_at': now_bj().isoformat(timespec='seconds'),
        'sequence': int(time.time()),
        'market_session': _market_session_label(),
        'data_date': emotion.get('date'),
        'device': {
            'name': cfg.get('device_name'), 'model': cfg.get('model'),
            'width': EPAPER_WIDTH, 'height': EPAPER_HEIGHT, 'bpp': 1,
            'mode': 'alert' if delivery_item or preview_mode == 'alert' or (
                alert and not preview_mode and cfg.get('mode') == 'alert')
            else preview_mode or cfg.get('mode'),
            'poll_seconds': cfg.get('poll_seconds'),
            'display_seconds': cfg.get('display_seconds'),
            'partial_before_full': cfg.get('partial_before_full'),
            'refresh_policy': cfg.get('refresh_policy'),
        },
        'emotion': {
            'temperature': engine.get('temp'), 'phase': engine.get('phase'),
            'coverage': engine.get('coverage'), 'confidence': engine.get('confidence'),
            'degraded': bool(engine.get('degraded')), 'risk': flags[0] if flags else '',
            'dimensions': [
                {'key': row.get('key'), 'name': row.get('name'),
                 'value': row.get('value'), 'coverage': row.get('coverage')}
                for row in (engine.get('dimensions') or [])[:6]
            ],
        },
        'focus': {
            'code': code, 'name': name, 'price': quote.get('price'), 'pct': quote.get('pct'),
            'open': quote.get('open'), 'high': quote.get('high'), 'low': quote.get('low'),
            'kline': (kline.get('rows') or [])[-60:],
        },
        'qmt_signal': qmt_signal,
        'indices': [
            {'code': row.get('code'), 'name': row.get('name'),
             'price': row.get('price'), 'pct': row.get('pct')}
            for row in indices[:5] if row.get('code')
        ],
        'market': {
            key: raw.get(key) for key in (
                'zt', 'dt', 'zb', 'zb_rate', 'height', 'lb_count',
                'up', 'down', 'flat', 'turnover_yi', 'vol_ratio', 'flow_yi')
        },
        'watch': watch,
        'hotspots': hotspots,
        'headlines': headlines,
        'event_radar': event_radar,
        'research_workflow': research_workflow,
        'alert': alert,
        'quality': {
            'tdx_status': tdx.get('status') or 'unavailable',
            'tdx_read_only': True,
            'qmt_status': qmt_signal.get('status') or 'unavailable',
            'qmt_read_only': True,
            'qmt_order_access': False,
            'missing': (engine.get('missing') or [])[:8],
            'stale': not bool(emotion.get('date')),
        },
        'disclaimer': 'RESEARCH ONLY',
    }
    return state


_FONT_5X7 = {
    ' ': (0, 0, 0, 0, 0, 0, 0), '!': (4, 4, 4, 4, 4, 0, 4),
    '-': (0, 0, 0, 31, 0, 0, 0), '.': (0, 0, 0, 0, 0, 6, 6),
    ':': (0, 6, 6, 0, 6, 6, 0), '/': (1, 2, 4, 8, 16, 0, 0),
    '+': (0, 4, 4, 31, 4, 4, 0), '%': (17, 2, 4, 8, 17, 0, 0),
    '0': (14, 17, 19, 21, 25, 17, 14), '1': (4, 12, 4, 4, 4, 4, 14),
    '2': (14, 17, 1, 2, 4, 8, 31), '3': (30, 1, 1, 14, 1, 1, 30),
    '4': (2, 6, 10, 18, 31, 2, 2), '5': (31, 16, 16, 30, 1, 1, 30),
    '6': (14, 16, 16, 30, 17, 17, 14), '7': (31, 1, 2, 4, 8, 8, 8),
    '8': (14, 17, 17, 14, 17, 17, 14), '9': (14, 17, 17, 15, 1, 1, 14),
    'A': (14, 17, 17, 31, 17, 17, 17), 'B': (30, 17, 17, 30, 17, 17, 30),
    'C': (14, 17, 16, 16, 16, 17, 14), 'D': (30, 17, 17, 17, 17, 17, 30),
    'E': (31, 16, 16, 30, 16, 16, 31), 'F': (31, 16, 16, 30, 16, 16, 16),
    'G': (14, 17, 16, 23, 17, 17, 15), 'H': (17, 17, 17, 31, 17, 17, 17),
    'I': (14, 4, 4, 4, 4, 4, 14), 'J': (7, 2, 2, 2, 2, 18, 12),
    'K': (17, 18, 20, 24, 20, 18, 17), 'L': (16, 16, 16, 16, 16, 16, 31),
    'M': (17, 27, 21, 21, 17, 17, 17), 'N': (17, 25, 21, 19, 17, 17, 17),
    'O': (14, 17, 17, 17, 17, 17, 14), 'P': (30, 17, 17, 30, 16, 16, 16),
    'Q': (14, 17, 17, 17, 21, 18, 13), 'R': (30, 17, 17, 30, 20, 18, 17),
    'S': (15, 16, 16, 14, 1, 1, 30), 'T': (31, 4, 4, 4, 4, 4, 4),
    'U': (17, 17, 17, 17, 17, 17, 14), 'V': (17, 17, 17, 17, 17, 10, 4),
    'W': (17, 17, 17, 21, 21, 21, 10), 'X': (17, 17, 10, 4, 10, 17, 17),
    'Y': (17, 17, 10, 4, 4, 4, 4), 'Z': (31, 1, 2, 4, 8, 16, 31),
}


def _epd_pixel(frame, x, y, black=True):
    x, y = int(x), int(y)
    if x < 0 or y < 0 or x >= EPAPER_WIDTH or y >= EPAPER_HEIGHT:
        return
    index = y * (EPAPER_WIDTH // 8) + x // 8
    mask = 0x80 >> (x % 8)
    if black:
        frame[index] &= ~mask
    else:
        frame[index] |= mask


def _epd_line(frame, x0, y0, x1, y1, black=True):
    x0, y0, x1, y1 = map(int, (x0, y0, x1, y1))
    dx, sx = abs(x1 - x0), 1 if x0 < x1 else -1
    dy, sy = -abs(y1 - y0), 1 if y0 < y1 else -1
    err = dx + dy
    while True:
        _epd_pixel(frame, x0, y0, black)
        if x0 == x1 and y0 == y1:
            break
        e2 = 2 * err
        if e2 >= dy:
            err += dy
            x0 += sx
        if e2 <= dx:
            err += dx
            y0 += sy


def _epd_rect(frame, x, y, w, h, fill=False, black=True):
    if fill:
        for yy in range(int(y), int(y + h)):
            _epd_line(frame, x, yy, x + w - 1, yy, black)
        return
    _epd_line(frame, x, y, x + w - 1, y, black)
    _epd_line(frame, x, y + h - 1, x + w - 1, y + h - 1, black)
    _epd_line(frame, x, y, x, y + h - 1, black)
    _epd_line(frame, x + w - 1, y, x + w - 1, y + h - 1, black)


def _epd_bar(frame, x, y, w, h, value):
    """Draw a bounded 0-100 bar that stays legible on a 1-bit panel."""
    _epd_rect(frame, x, y, w, h, fill=False)
    try:
        ratio = max(0.0, min(100.0, float(value))) / 100.0
    except Exception:
        ratio = 0.0
    fill_w = int((w - 4) * ratio)
    if fill_w > 0:
        _epd_rect(frame, x + 2, y + 2, fill_w, max(1, h - 4), fill=True)


def _epd_text(frame, x, y, text, scale=2, invert=False):
    cursor = int(x)
    for char in str(text or '').upper():
        rows = _FONT_5X7.get(char, _FONT_5X7[' '])
        for yy, bits in enumerate(rows):
            for xx in range(5):
                on = bool(bits & (1 << (4 - xx)))
                if on:
                    _epd_rect(frame, cursor + xx * scale, y + yy * scale,
                              scale, scale, fill=True, black=not invert)
        cursor += 6 * scale
    return cursor


def _epd_float(value, digits=2, signed=False):
    try:
        number = float(value)
    except Exception:
        return '--'
    prefix = '+' if signed and number > 0 else ''
    return prefix + ('%%.%df' % digits) % number


def _phase_ascii(value):
    text = str(value or '')
    for key, label in (
            ('冰', 'ICE'), ('修复', 'RECOVER'), ('发酵', 'BREW'),
            ('高潮', 'HIGH'), ('亢奋', 'CLIMAX')):
        if key in text:
            return label
    return re.sub(r'[^A-Za-z0-9-]', '', text).upper()[:10] or '--'


def render_epaper_frame(state):
    """Render the exact 800x480 1-bit frame consumed by the ESP32 firmware."""
    frame = bytearray([0xFF]) * EPAPER_FRAME_BYTES
    focus = state.get('focus') or {}
    emotion = state.get('emotion') or {}
    alert = state.get('alert')
    mode = (state.get('device') or {}).get('mode') or 'focus'
    generated = str(state.get('generated_at') or '')

    _epd_rect(frame, 0, 0, EPAPER_WIDTH, 48, fill=True, black=True)
    _epd_text(frame, 16, 11, 'DEEPPULSE', 3, invert=True)
    _epd_text(frame, 592, 14, generated[11:16] or '--:--', 2, invert=True)
    _epd_text(frame, 680, 14, state.get('market_session') or '--', 2, invert=True)

    if mode == 'alert' and alert:
        _epd_rect(frame, 18, 70, 764, 380, fill=False)
        if alert.get('digest'):
            important = alert.get('priority') == 'high'
            _epd_text(frame, 48, 92, 'IMPORTANT DIGEST' if important else 'MARKET DIGEST', 4)
            _epd_text(frame, 50, 156, str(alert.get('member_count') or 0), 9)
            _epd_text(frame, 220, 190, 'UPDATES', 4)
            labels = {'phase': 'PHASE', 'move': 'MOVE', 'event': 'EVENT',
                      'research_watch': 'WATCH', 'research_workflow_review': 'RESEARCH',
                      'hypothesis_review': 'REVIEW', 'routine': 'ROUTINE', 'system': 'SYSTEM'}
            counts = alert.get('category_counts') or {}
            for index, (kind, count) in enumerate(sorted(counts.items())[:4]):
                x = 50 + (index % 2) * 330
                y = 286 + (index // 2) * 48
                _epd_text(frame, x, y, labels.get(kind, 'OTHER') + ' ' + str(count), 3)
            _epd_text(frame, 50, 400, str(alert.get('digest_code') or 'DP----') + '  RESEARCH ONLY', 2)
            return bytes(frame)
        _epd_text(frame, 48, 92, 'ALERT' + (' DEMO' if alert.get('demo') else ''), 6)
        _epd_text(frame, 50, 180, alert.get('code') or focus.get('code') or '--', 5)
        if alert.get('attention'):
            _epd_text(frame, 50, 250, str(alert.get('kind') or 'SYSTEM').upper()[:16], 4)
            _epd_text(frame, 50, 340, 'OPEN DEEPPULSE FOR DETAILS', 3)
            _epd_text(frame, 50, 400, 'RESEARCH ONLY', 2)
            return bytes(frame)
        direction = 'UP >=' if alert.get('dir') == 'up' else 'DOWN <='
        _epd_text(frame, 50, 250, direction, 4)
        _epd_text(frame, 390, 242, _epd_float(alert.get('price'), 2), 6)
        _epd_text(frame, 50, 340, 'RULE TRIGGERED - VERIFY DATA', 3)
        _epd_text(frame, 50, 400, 'RESEARCH ONLY', 2)
        return bytes(frame)

    if mode == 'emotion':
        market = state.get('market') or {}
        quality = state.get('quality') or {}
        _epd_rect(frame, 18, 70, 250, 306, fill=False)
        _epd_text(frame, 38, 90, 'CYCLE TEMP', 3)
        _epd_text(frame, 62, 137,
                  str(emotion.get('temperature')
                      if emotion.get('temperature') is not None else '--'), 9)
        _epd_text(frame, 38, 225, 'PHASE ' + _phase_ascii(emotion.get('phase')), 2)
        _epd_text(frame, 38, 264,
                  'CONF ' + _epd_float(emotion.get('confidence'), 0) + '%', 2)
        _epd_text(frame, 38, 303,
                  'COVER ' + _epd_float(emotion.get('coverage'), 0) + '%', 2)
        _epd_text(frame, 38, 342,
                  'DATA ' + ('STALE' if quality.get('stale') else 'OK'), 2)

        _epd_rect(frame, 285, 70, 497, 306, fill=False)
        _epd_text(frame, 305, 88, '6D STRUCTURE', 3)
        labels = {
            'earning': 'EARN', 'loss_control': 'DEFENSE',
            'continuity': 'CONT', 'breadth': 'BREADTH',
            'liquidity': 'LIQ', 'quality': 'QUALITY',
        }
        for index, row in enumerate((emotion.get('dimensions') or [])[:6]):
            y = 132 + index * 38
            value = row.get('value')
            _epd_text(frame, 305, y, labels.get(row.get('key'), row.get('key') or '--'), 2)
            _epd_text(frame, 420, y, str(value if value is not None else '--'), 2)
            _epd_bar(frame, 474, y + 1, 280, 15, value)

        _epd_rect(frame, 18, 394, 764, 66, fill=False)
        metrics = (
            ('ZT', market.get('zt')), ('DT', market.get('dt')),
            ('BREAK', (float(market.get('zb_rate')) * 100
                       if market.get('zb_rate') is not None else None)),
            ('HIGH', market.get('height')), ('UP', market.get('up')),
            ('DOWN', market.get('down')),
        )
        for index, (label, value) in enumerate(metrics):
            x = 34 + index * 124
            suffix = '%' if label == 'BREAK' and value is not None else ''
            _epd_text(frame, x, 410, label, 1)
            _epd_text(frame, x, 430, _epd_float(value, 0) + suffix, 2)
        return bytes(frame)

    if mode == 'watch':
        rows = state.get('watch') or []
        _epd_text(frame, 18, 68, 'WATCHLIST PULSE', 3)
        _epd_rect(frame, 18, 106, 548, 316, fill=False)
        _epd_text(frame, 34, 121, 'CODE', 2)
        _epd_text(frame, 235, 121, 'PRICE', 2)
        _epd_text(frame, 414, 121, 'CHG', 2)
        _epd_line(frame, 18, 151, 565, 151)
        for index, row in enumerate(rows[:6]):
            y = 168 + index * 41
            _epd_text(frame, 34, y, row.get('code') or '------', 2)
            _epd_text(frame, 235, y, _epd_float(row.get('price'), 2), 2)
            _epd_text(frame, 414, y, _epd_float(row.get('pct'), 2, True) + '%', 2)
            if index < 5:
                _epd_line(frame, 28, y + 28, 555, y + 28)
        if not rows:
            _epd_text(frame, 115, 260, 'WATCHLIST EMPTY', 3)

        quality = state.get('quality') or {}
        _epd_rect(frame, 584, 70, 198, 352, fill=False)
        _epd_text(frame, 602, 88, 'TEMP', 3)
        _epd_text(frame, 602, 130,
                  str(emotion.get('temperature')
                      if emotion.get('temperature') is not None else '--'), 7)
        _epd_text(frame, 602, 202, 'PHASE', 2)
        _epd_text(frame, 602, 232, _phase_ascii(emotion.get('phase')), 2)
        _epd_text(frame, 602, 278,
                  'CONF ' + _epd_float(emotion.get('confidence'), 0) + '%', 2)
        _epd_text(frame, 602, 320,
                  'DATA ' + ('STALE' if quality.get('stale') else 'OK'), 2)
        _epd_text(frame, 602, 374, 'RESEARCH', 2)
        _epd_text(frame, 602, 397, 'ONLY', 2)
        return bytes(frame)

    if mode == 'hotspot':
        market = state.get('market') or {}
        rows = state.get('hotspots') or []
        _epd_text(frame, 18, 68, 'HOT RADAR', 3)
        _epd_rect(frame, 18, 106, 520, 316, fill=False)
        for index, row in enumerate(rows[:6]):
            y = 126 + index * 45
            pct = row.get('pct')
            _epd_text(frame, 34, y, str(index + 1), 2)
            _epd_text(frame, 70, y, row.get('code') or '------', 2)
            _epd_text(frame, 230, y, _epd_float(pct, 2, True) + '%', 2)
            strength = max(0.0, min(100.0, 50.0 + (float(pct) * 7
                                                   if pct is not None else 0.0)))
            _epd_bar(frame, 365, y + 1, 150, 15, strength)
        if not rows:
            _epd_text(frame, 110, 260, 'HOTSPOT DATA WAIT', 3)

        _epd_rect(frame, 556, 70, 226, 352, fill=False)
        _epd_text(frame, 574, 88, 'MARKET', 3)
        values = (
            ('ZT', market.get('zt')), ('DT', market.get('dt')),
            ('BREAK', (float(market.get('zb_rate')) * 100
                       if market.get('zb_rate') is not None else None)),
            ('HIGH', market.get('height')), ('FLOW', market.get('flow_yi')),
        )
        for index, (label, value) in enumerate(values):
            y = 135 + index * 48
            suffix = '%' if label == 'BREAK' and value is not None else ''
            _epd_text(frame, 574, y, label, 2)
            _epd_text(frame, 670, y, _epd_float(value, 0) + suffix, 2)
        _epd_text(frame, 574, 390, 'RESEARCH ONLY', 2)
        return bytes(frame)

    if mode == 'event':
        radar = state.get('event_radar') or {}
        item = radar.get('item') or {}
        event = item.get('event') or {}
        quality = item.get('quality') or {}
        watches = item.get('watchlist') or []
        sectors = item.get('sectors') or []
        _epd_text(frame, 18, 68, 'EVENT IMPACT RADAR', 3)
        _epd_rect(frame, 18, 106, 520, 316, fill=False)
        if not radar.get('enabled'):
            _epd_text(frame, 72, 188, 'EVENT SERVICE OFF', 4)
            _epd_text(frame, 72, 260, 'ENABLE IN DESKTOP', 3)
        elif not item:
            _epd_text(frame, 92, 210, 'WAITING FOR EVENTS', 3)
            _epd_text(frame, 92, 265, 'NO VERIFIED PATH', 2)
        else:
            _epd_text(frame, 36, 128, 'TYPE ' + str(event.get('type') or '--').upper()[:12], 2)
            _epd_text(frame, 36, 166, 'TIME ' + str(event.get('scheduledAt') or '--')[11:16], 2)
            _epd_text(frame, 36, 204, 'IMPORTANCE ' + str(event.get('importance') or '--'), 2)
            _epd_text(frame, 36, 242, 'QUALITY ' + str(quality.get('score') or '--'), 2)
            _epd_text(frame, 36, 280, 'SECTORS ' + str(len(sectors)), 2)
            _epd_text(frame, 36, 318, 'WATCH MATCH ' + str(len(watches)), 2)
            codes = ' '.join(str(row.get('code') or '') for row in watches[:3]) or 'NONE'
            _epd_text(frame, 36, 365, codes[:26], 2)
        _epd_rect(frame, 556, 70, 226, 352, fill=False)
        summary = radar.get('summary') or {}
        _epd_text(frame, 574, 88, 'TODAY', 3)
        for index, (label, value) in enumerate((
                ('EVENTS', summary.get('events')), ('LINKED', summary.get('linkedEvents')),
                ('MATCH', summary.get('watchMatches')), ('HIGH', summary.get('highImportance')))):
            y = 142 + index * 54
            _epd_text(frame, 574, y, label, 2)
            _epd_text(frame, 698, y, str(value if value is not None else '--'), 2)
        _epd_text(frame, 574, 376, 'NOT CAUSAL', 2)
        _epd_text(frame, 574, 402, 'RESEARCH ONLY', 2)
        return bytes(frame)

    if mode == 'research':
        workflow = state.get('research_workflow') or {}
        summary = workflow.get('summary') or {}
        target = workflow.get('target') or {}
        _epd_text(frame, 18, 68, 'RESEARCH RESULT', 3)
        _epd_rect(frame, 18, 106, 520, 316, fill=False)
        if workflow.get('state') != 'ready':
            _epd_text(frame, 72, 190, 'WAITING FOR FIRST RUN', 3)
            _epd_text(frame, 72, 252, 'CREATE IN STRATEGY', 3)
            _epd_text(frame, 72, 312, 'THEN RUN MANUALLY', 2)
        else:
            _epd_text(frame, 36, 128,
                      'TARGET ' + (target.get('code') or 'CUSTOM'), 3)
            _epd_text(frame, 36, 174,
                      'STATUS ' + str(workflow.get('effective_status') or '--').upper()[:14], 2)
            _epd_text(frame, 36, 214,
                      'SOURCES ' + str(summary.get('usableSources', 0)) + '/' +
                      str(summary.get('selectedSources', 0)), 2)
            _epd_text(frame, 36, 254,
                      'EVIDENCE ' + str(summary.get('evidenceItems', 0)), 2)
            _epd_text(frame, 36, 294,
                      'GAPS ' + str(summary.get('gapCount', 0)), 2)
            _epd_text(frame, 36, 334,
                      'STALE ' + str(summary.get('staleItems', 0)), 2)
            _epd_text(frame, 36, 374,
                      'SAME UPSTREAM ' + str(summary.get('sameUpstreamGroups', 0)), 2)

        _epd_rect(frame, 556, 70, 226, 352, fill=False)
        _epd_text(frame, 574, 88, 'REVIEW', 3)
        metrics = (
            ('USABLE', summary.get('usableSources')),
            ('DEGRADED', summary.get('degradedSources')),
            ('GAPS', summary.get('gapCount')),
            ('STALE', summary.get('staleItems')),
            ('SAME SRC', summary.get('sameUpstreamGroups')),
        )
        for index, (label, value) in enumerate(metrics):
            y = 138 + index * 46
            _epd_text(frame, 574, y, label, 2)
            _epd_text(frame, 718, y, str(value if value is not None else '--'), 2)
        _epd_text(frame, 574, 382, 'NO AUTO', 2)
        _epd_text(frame, 574, 405, 'CONCLUSION', 2)
        _epd_text(frame, 18, 442, 'RESEARCH ONLY - VERIFY EVIDENCE AND GAPS', 2)
        return bytes(frame)

    if mode == 'overview':
        quality = state.get('quality') or {}
        _epd_rect(frame, 18, 70, 292, 306, fill=False)
        _epd_text(frame, 42, 92, 'MARKET TEMP', 3)
        _epd_text(frame, 62, 145,
                  str(emotion.get('temperature')
                      if emotion.get('temperature') is not None else '--'), 10)
        _epd_text(frame, 42, 250, 'PHASE ' + _phase_ascii(emotion.get('phase')), 2)
        _epd_text(frame, 42, 288,
                  'CONF ' + _epd_float(emotion.get('confidence'), 0) + '%', 2)
        _epd_text(frame, 42, 326,
                  'DATA ' + ('STALE' if quality.get('stale') else 'OK'), 2)

        _epd_rect(frame, 330, 70, 452, 306, fill=False)
        _epd_text(frame, 350, 90, 'INDEX PULSE', 3)
        names = ('SH', 'SZ', 'CY', 'STAR', 'BJ')
        for index, row in enumerate((state.get('indices') or [])[:5]):
            y = 135 + index * 43
            _epd_text(frame, 352, y, names[index], 2)
            _epd_text(frame, 445, y, _epd_float(row.get('price'), 2), 2)
            _epd_text(frame, 635, y, _epd_float(row.get('pct'), 2, True) + '%', 2)

        _epd_rect(frame, 18, 394, 764, 66, fill=False)
        _epd_text(frame, 34, 408,
                  'FOCUS ' + (focus.get('code') or '------') + ' ' +
                  _epd_float(focus.get('price'), 2), 2)
        _epd_text(frame, 452, 408,
                  'CHG ' + _epd_float(focus.get('pct'), 2, True) + '%', 2)
        _epd_text(frame, 34, 435, 'RESEARCH ONLY - VERIFY DATA', 2)
        return bytes(frame)

    _epd_text(frame, 18, 64, (focus.get('code') or '------') + ' KLINE', 3)
    _epd_text(frame, 18, 93, 'PRICE ' + _epd_float(focus.get('price'), 2), 2)
    _epd_text(frame, 245, 93, 'CHG ' + _epd_float(focus.get('pct'), 2, True) + '%', 2)

    # Let the chart use the full remaining height.  The former 66px index
    # footer became an empty bordered strip whenever index data was missing.
    # Market context now lives in the always-populated right rail instead.
    chart_x, chart_y, chart_w, chart_h = 20, 126, 550, 334
    _epd_rect(frame, chart_x, chart_y, chart_w, chart_h, fill=False)
    for ratio in (0.25, 0.5, 0.75):
        yy = chart_y + int(chart_h * ratio)
        for xx in range(chart_x + 1, chart_x + chart_w - 1, 6):
            _epd_pixel(frame, xx, yy)
    rows = focus.get('kline') or []
    valid = [row for row in rows if isinstance(row, dict) and all(
        row.get(key) is not None for key in ('open', 'close', 'high', 'low'))]
    if valid:
        lows = [float(row['low']) for row in valid]
        highs = [float(row['high']) for row in valid]
        if lows and highs:
            lo, hi = min(lows), max(highs)
            span = max(hi - lo, 0.01)
            step = max(3, (chart_w - 12) // max(1, len(valid)))
            candle_w = max(1, min(5, step - 1))
            for index, row in enumerate(valid[-60:]):
                try:
                    open_v = float(row['open'])
                    close_v = float(row['close'])
                    high_v = float(row['high'])
                    low_v = float(row['low'])
                except Exception:
                    continue
                xx = chart_x + 7 + index * step
                to_y = lambda value: chart_y + chart_h - 6 - int((value - lo) / span * (chart_h - 12))
                y_high, y_low = to_y(high_v), to_y(low_v)
                y_open, y_close = to_y(open_v), to_y(close_v)
                _epd_line(frame, xx, y_high, xx, y_low)
                top, bottom = min(y_open, y_close), max(y_open, y_close)
                height = max(2, bottom - top + 1)
                _epd_rect(frame, xx - candle_w // 2, top, candle_w, height,
                          fill=close_v < open_v)
    else:
        _epd_text(frame, 145, 230, 'WAITING FOR KLINE', 3)

    panel_x = 588
    _epd_rect(frame, panel_x, 64, 194, 396, fill=False)
    _epd_text(frame, panel_x + 18, 82, 'TEMP', 3)
    _epd_text(frame, panel_x + 18, 122,
              str(emotion.get('temperature') if emotion.get('temperature') is not None else '--'), 7)
    _epd_text(frame, panel_x + 18, 186, 'PHASE ' + _phase_ascii(emotion.get('phase')), 2)
    _epd_text(frame, panel_x + 18, 216,
              'CONF ' + _epd_float(emotion.get('confidence'), 0) + '%', 2)
    quality = state.get('quality') or {}
    qmt = state.get('qmt_signal') or {}
    _epd_text(frame, panel_x + 18, 246,
              'QMT ' + str(qmt.get('signal') or quality.get('qmt_status') or '--')[:13], 1)
    _epd_text(frame, panel_x + 18, 263,
              'MA5 ' + _epd_float(qmt.get('ma5'), 2) + ' MA20 ' + _epd_float(qmt.get('ma20'), 2), 1)
    _epd_line(frame, panel_x + 14, 282, panel_x + 179, 282)

    indices = state.get('indices') or []
    names = ('SH', 'SZ', 'CY', 'STAR', 'BJ')
    if indices:
        _epd_text(frame, panel_x + 18, 294, 'INDEX PULSE', 2)
        pulse_rows = [
            (names[index], _epd_float(row.get('pct'), 2, True) + '%')
            for index, row in enumerate(indices[:5])
        ]
    else:
        market = state.get('market') or {}
        _epd_text(frame, panel_x + 18, 294, 'MARKET PULSE', 2)
        pulse_rows = [
            ('ZT', _epd_float(market.get('zt'), 0)),
            ('DT', _epd_float(market.get('dt'), 0)),
            ('UP', _epd_float(market.get('up'), 0)),
            ('DOWN', _epd_float(market.get('down'), 0)),
            ('FLOW', _epd_float(market.get('flow_yi'), 0)),
        ]
    for index, (label, value) in enumerate(pulse_rows[:5]):
        y = 320 + index * 27
        _epd_text(frame, panel_x + 18, y, label, 1)
        _epd_text(frame, panel_x + 72, y - 2, value, 2)
    _epd_text(frame, panel_x + 18, 448, 'RESEARCH ONLY', 1)
    return bytes(frame)


def epaper_frame_to_bmp(frame):
    if len(frame) != EPAPER_FRAME_BYTES:
        raise ValueError('invalid e-paper frame length')
    pixel_offset = 14 + 40 + 8
    file_size = pixel_offset + len(frame)
    file_header = struct.pack('<2sIHHI', b'BM', file_size, 0, 0, pixel_offset)
    info_header = struct.pack('<IiiHHIIIIII', 40, EPAPER_WIDTH, -EPAPER_HEIGHT,
                              1, 1, 0, len(frame), 2835, 2835, 2, 0)
    palette = b'\x00\x00\x00\x00\xff\xff\xff\x00'
    return file_header + info_header + palette + frame


def epaper_content_sha256(frame):
    """Hash decision content while ignoring the volatile header clock/session area."""
    if len(frame) != EPAPER_FRAME_BYTES:
        raise ValueError('invalid e-paper frame length')
    normalized = bytearray(frame)
    row_bytes = EPAPER_WIDTH // 8
    volatile_x_byte = 560 // 8
    for y in range(48):
        start = y * row_bytes + volatile_x_byte
        normalized[start:(y + 1) * row_bytes] = b'\xff' * (row_bytes - volatile_x_byte)
    return hashlib.sha256(normalized).hexdigest()


def device_frame_payload(config=None, demo='', delivery_item=None):
    state = build_device_state(config, demo, delivery_item)
    frame = render_epaper_frame(state)
    digest = hashlib.sha256(frame).hexdigest()
    content_digest = epaper_content_sha256(frame)
    state['frame'] = {
        'bytes': len(frame), 'sha256': digest, 'content_sha256': content_digest,
        'content_type': 'application/vnd.deeppulse.epaper-1bpp',
        'white_bit': 1, 'bit_order': 'msb-first',
    }
    return state, frame, digest


# ---------------------------------------------------------------- 情绪历史记忆

_history_lock = threading.Lock()


def load_history():
    with _history_lock:
        try:
            with open(HISTORY_FILE, 'r', encoding='utf-8') as f:
                j = json.load(f)
            return j.get('snapshots') or []
        except Exception:
            return []


def save_snapshot(snap):
    with _history_lock:
        try:
            with open(HISTORY_FILE, 'r', encoding='utf-8') as f:
                j = json.load(f)
        except Exception:
            j = {'snapshots': []}
        snaps = j.get('snapshots') or []
        snaps = [s for s in snaps if s.get('date') != snap.get('date')]
        snaps.append(snap)
        snaps.sort(key=lambda s: s['date'])
        j['snapshots'] = snaps[-500:]
        with open(HISTORY_FILE, 'w', encoding='utf-8') as f:
            json.dump(j, f, ensure_ascii=False, indent=1)


def record_if_due(engine):
    """交易日收盘后自动把当日情绪快照写入记忆（同一交易日只记一次）。
    关键指标缺失较多时不记录，避免把失真温度写入历史。"""
    d = engine.get('date')
    if not d:
        return False
    if len(engine.get('missing') or []) > 3:
        return False
    snaps = load_history()
    if any(s.get('date') == d for s in snaps):
        return False
    now = now_bj()
    # 盘中不自动记录（防止把未收盘数据写入历史）；收盘后或历史日期则记录
    intraday = now.strftime('%H:%M') < '15:05'
    if d < today_str():
        intraday = False
    if intraday:
        return False
    save_snapshot(engine)
    log('snapshot recorded: %s (temp=%s %s)' % (d, engine.get('temp'), engine.get('phase')))
    return True


# ---------------------------------------------------------------- 综合数据装配

def assemble_emotion(force_record=False):
    """聚合情绪全景：池子 + 宽度 + 指数 + 资金 + 引擎评分 + 历史"""
    pools = {}
    for kind in ('ZT', 'DT', 'ZB'):
        try:
            pools[kind] = cached('pool_' + kind, 45, lambda k=kind: em_pool(k))
        except Exception as e:
            pools[kind] = {'error': str(e), 'total': 0, 'pool': [], 'qdate': ''}
    try:
        breadth = cached('breadth', 45, em_breadth)
    except Exception as e:
        breadth = {'error': str(e), 'bins': {}, 'up': 0, 'down': 0, 'flat': 0, 'total': 0}
    try:
        indices = cached('indices', 5, em_indices_any)
    except Exception as e:
        indices = [{'error': str(e)}]
    try:
        def _flow_any(secid):
            for host in ('push2.eastmoney.com', 'push2delay.eastmoney.com'):
                if not _host_ok(host):
                    continue
                try:
                    return em_flow(secid, 30, host)
                except Exception:
                    _mark_host_down(host)
            raise UpstreamError('flow unavailable')
        flow_sh = cached('flow_sh', 90, lambda: _flow_any('1.000001'))
        flow_sz = cached('flow_sz', 90, lambda: _flow_any('0.399001'))
        flows = {'sh': flow_sh, 'sz': flow_sz}
    except Exception as e:
        flows = {'error': str(e)}
    try:
        bk = {'zt': cached('bk_zt', 45, lambda: em_quote_any('90.BK0815')),
              'lb': cached('bk_lb', 45, lambda: em_quote_any('90.BK0816'))}
    except Exception:
        bk = {}
    try:
        sh_k = cached('sh_kline60', 300, sh_index_kline)
    except Exception:
        sh_k = {'rows': []}
    try:
        tdx_verification = cached('tdx_emotion', 60, tdx_emotion_verification)
    except Exception as e:
        status = tdx_status(probe=False)
        tdx_verification = {
            'status': status.get('status') or 'unavailable',
            'source': 'tdx_local', 'source_name': '通达信 TQ-Local',
            'read_only': True, 'fields': {}, 'error': str(e)[:240],
        }

    qdate = pools['ZT'].get('qdate') or breadth.get('qdate') or ''
    try:
        if not pools['ZT'].get('error'):
            record_sector_snapshot(qdate, pools['ZT'].get('pool') or [])
    except Exception as e:
        log('sector snapshot fail: %s' % e)
    if len(qdate) == 8:
        qdate = '%s-%s-%s' % (qdate[:4], qdate[4:6], qdate[6:])
    raw = {'date': qdate, 'server_time': now_bj().strftime('%Y-%m-%d %H:%M:%S'),
           'pool_error': bool(pools['ZT'].get('error') or pools['DT'].get('error')
                              or pools['ZB'].get('error')),
           'bk_ok': bool((bk.get('zt') or {}).get('pct') is not None
                         and (bk.get('lb') or {}).get('pct') is not None),
           'flow_ok': (isinstance(flows.get('sh'), list) and len(flows.get('sh') or []) > 0
                       and isinstance(flows.get('sz'), list)),
           'kline_ok': len(sh_k.get('rows') or []) >= 20,
           'zt': pools['ZT'].get('total') or 0,
           'dt': pools['DT'].get('total') or 0,
           'zb': pools['ZB'].get('total') or 0,
           'zt_pool': pools['ZT'].get('pool') or [],
           'breadth': breadth, 'indices': indices, 'flows': flows,
           'bk': bk, 'sh_kline': sh_k.get('rows') or [],
    }
    degraded = bool(pools['ZT'].get('error') or pools['DT'].get('error')
                    or pools['ZB'].get('error') or not bk or not sh_k.get('rows')
                    or flows.get('error'))
    history = load_history()[-240:]
    engine = compute_emotion(raw, history) if compute_emotion else {
        'date': qdate, 'temp': None, 'phase': '数据不可用', 'signals': [],
        'advice': {}, 'risks': [], 'narrative': ''}
    engine['degraded'] = bool(degraded or engine.get('degraded'))
    engine['source_verification'] = {
        'tdx_local': {
            'status': tdx_verification.get('status'),
            'fields_available': len(tdx_verification.get('fields') or {}),
            'read_only': True,
        }
    }
    if force_record or (qdate and not pools['ZT'].get('error')):
        try:
            record_if_due(engine)
        except Exception as e:
            log('record fail: %s' % e)
    history = load_history()[-240:]
    return {'date': qdate, 'server_time': now_bj().strftime('%Y-%m-%d %H:%M:%S'),
            'pools': pools, 'breadth': breadth, 'indices': indices,
            'flows': flows, 'bk': bk, 'tdx_local': tdx_verification,
            'engine': engine, 'history': history,
            'updated': int(time.time())}


# ---------------------------------------------------------------- 产品诊断（白名单输出，不包含令牌、密钥、路径、IP 或用户内容）

def update_desktop_heartbeat(value=None):
    source = value if isinstance(value, dict) else {}
    clean = {
        'last_seen': now_bj().isoformat(timespec='seconds'),
        'app_version': str(source.get('appVersion') or '')[:32] or None,
        'product_version': str(source.get('productVersion') or '')[:80] or None,
        'service_ownership': (str(source.get('serviceOwnership') or '')[:16]
                              if source.get('serviceOwnership') in ('owned', 'attached') else None),
        'process_lifetime_protected': source.get('processLifetimeProtected') is True,
    }
    with _desktop_heartbeat_lock:
        _desktop_heartbeat.update(clean)
        return dict(_desktop_heartbeat)


def _heartbeat_age_seconds(value):
    try:
        parsed = datetime.fromisoformat(str(value))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=BJC)
        return max(0, int((now_bj() - parsed.astimezone(BJC)).total_seconds()))
    except Exception:
        return None


def _diagnostic_snapshot(report):
    return {
        'at': report.get('generatedAt'),
        'overall': report.get('overall'),
        'components': {
            str(row.get('id')): str(row.get('state'))
            for row in (report.get('components') or []) if row.get('id')
        },
    }


def load_diagnostics_history():
    with _diagnostics_history_lock:
        try:
            with open(DIAGNOSTICS_HISTORY_FILE, 'r', encoding='utf-8') as handle:
                rows = json.load(handle)
        except Exception:
            return []
    if not isinstance(rows, list):
        return []
    clean = []
    for row in rows[-96:]:
        if not isinstance(row, dict) or not isinstance(row.get('components'), dict):
            continue
        clean.append({
            'at': str(row.get('at') or '')[:40],
            'overall': str(row.get('overall') or '')[:24],
            'components': {
                str(key)[:48]: str(value)[:16]
                for key, value in row['components'].items()
            },
        })
    return clean


def record_diagnostics_baseline(report):
    snapshot = _diagnostic_snapshot(report)
    with _diagnostics_history_lock:
        try:
            with open(DIAGNOSTICS_HISTORY_FILE, 'r', encoding='utf-8') as handle:
                rows = json.load(handle)
        except Exception:
            rows = []
        rows = rows if isinstance(rows, list) else []
        last = rows[-1] if rows and isinstance(rows[-1], dict) else None
        same = bool(last and last.get('overall') == snapshot['overall']
                    and last.get('components') == snapshot['components'])
        age = _heartbeat_age_seconds(last.get('at')) if last else None
        if same and age is not None and age < 30 * 60:
            return False
        rows = (rows + [snapshot])[-96:]
        temp_file = DIAGNOSTICS_HISTORY_FILE + '.tmp'
        with open(temp_file, 'w', encoding='utf-8') as handle:
            json.dump(rows, handle, ensure_ascii=False, indent=1)
        os.replace(temp_file, DIAGNOSTICS_HISTORY_FILE)
        return True


def _apply_diagnostic_trends(report, history):
    previous = history[-1].get('components', {}) if history else {}
    recovered = persistent = new_issues = 0
    for row in report.get('components') or []:
        before = previous.get(row['id'])
        current = row['state']
        if before is None:
            trend = 'first_observation'
        elif current == 'ok' and before != 'ok':
            trend = 'recovered'
            recovered += 1
        elif current in ('warn', 'error') and before == current:
            trend = 'persistent'
            persistent += 1
        elif current in ('warn', 'error') and before in ('ok', 'info'):
            trend = 'new_issue'
            new_issues += 1
        else:
            trend = 'stable'
        row['trend'] = trend
        row['previousState'] = before
    report['history'] = {
        'samples': len(history),
        'lastRecordedAt': history[-1].get('at') if history else None,
        'recovered': recovered,
        'persistent': persistent,
        'newIssues': new_issues,
    }
    return report


def build_product_diagnostics(record=True):
    """Return a secret-safe product report composed only from explicit fields."""
    components = []

    def add(component_id, label, state, summary, action='', page='datasrc', optional=False,
            repair_action=None, repair_label=None):
        components.append({
            'id': component_id, 'label': label, 'state': state,
            'summary': summary, 'action': action or None, 'page': page,
            'optional': bool(optional),
            'repairAction': repair_action,
            'repairLabel': repair_label,
        })

    add('data_service', '深脉数据服务', 'ok', '本地数据服务正在运行。')

    harness_ready = port_is_listening('127.0.0.1', 3080)
    add('harness', 'DeepSeek Harness', 'ok' if harness_ready else 'warn',
        '对话工作台已连接。' if harness_ready else '未检测到对话工作台。',
        '' if harness_ready else '重新打开深脉桌面 App；仅浏览器模式仍可使用数据页。',
        'overview', optional=True)

    with _desktop_heartbeat_lock:
        desktop = dict(_desktop_heartbeat)
    desktop_age = _heartbeat_age_seconds(desktop.get('last_seen'))
    desktop_ready = desktop_age is not None and desktop_age <= 120
    desktop_attached = desktop.get('service_ownership') == 'attached'
    desktop_lifetime_ok = desktop.get('process_lifetime_protected') is True
    desktop_state = 'ok' if (desktop_ready and (desktop_lifetime_ok or desktop_attached)) else ('warn' if desktop_ready else 'info')
    add('desktop_app', 'Windows 桌面 App', desktop_state,
        ('桌面窗口在线，后台服务已启用系统级生命周期保护。' if desktop_ready and desktop_lifetime_ok
         else '桌面窗口在线；当前连接外部启动的服务，App 不接管其生命周期。' if desktop_ready and desktop_attached
         else '桌面窗口在线，但后台服务生命周期保护未生效。' if desktop_ready
         else '最近未收到桌面端心跳；浏览器功能不受影响。'),
        ('' if desktop_ready and (desktop_lifetime_ok or desktop_attached)
         else '请重新启动 DeepSeekHarnessDesktop.exe；若仍未恢复，请导出诊断包。' if desktop_ready
         else '需要系统弹窗提醒时，请启动 DeepSeekHarnessDesktop.exe。'),
        'overview', optional=True)

    sources = source_catalog().get('items') or []
    source_by_id = {row.get('id'): row for row in sources}
    eastmoney = source_by_id.get('eastmoney') or {}
    tencent = source_by_id.get('tencent') or {}
    market_states = {eastmoney.get('status'), tencent.get('status')}
    eastmoney_ok = eastmoney.get('status') == 'ok' or eastmoney.get('latest_ok') is True
    tencent_ok = tencent.get('status') == 'ok' or tencent.get('latest_ok') is True
    if eastmoney_ok:
        market_state, market_summary, market_action = 'ok', '公开行情主链路最近访问正常。', ''
    elif market_states <= {'unobserved', None}:
        market_state, market_summary = 'info', '本次启动尚未访问公开行情链路。'
        market_action = '点击核对可完成一次只读行情请求。'
    elif (not eastmoney_ok and not tencent_ok
          and eastmoney.get('status') in ('degraded', 'unavailable')
          and tencent.get('status') in ('degraded', 'unavailable')):
        market_state, market_summary = 'error', '公开行情主源与备援最近均不可用。'
        market_action = '重新核对网络与公开行情链路。'
    else:
        market_state, market_summary = 'warn', '公开行情主链路降级，备援状态尚待确认。'
        market_action = '重新核对行情链路；系统会自动尝试备援。'
    add('market_sources', '公开行情链路', market_state, market_summary, market_action,
        'datasrc', optional=False, repair_action='recheck_market_sources', repair_label='重新核对')

    tdx = tdx_status(probe=False) or {}
    tdx_ready = bool(tdx.get('service_ready'))
    tdx_installed = bool(tdx.get('installed'))
    add('tdx_local', '通达信 TQ-Local', 'ok' if tdx_ready else 'info',
        ('本地只读行情增强已连接。' if tdx_ready else
         ('已安装但尚未连接本地行情服务。' if tdx_installed else '未启用可选的本地行情增强。')),
        '' if tdx_ready else '如需本地行情互证，请在数据源页点击“检测并接入”。',
        'datasrc', optional=True, repair_action='probe_tdx', repair_label='重新检测')

    akshare = akshare_status(probe=False) or {}
    ak_installed = bool(akshare.get('installed'))
    ak_ok = akshare.get('status') == 'ok'
    add('akshare', 'AKShare 补充层', 'ok' if ak_ok else 'info',
        ('公开数据补充层最近使用正常。' if ak_ok else
         ('已安装，等待需要时调用。' if ak_installed else '未安装可选的公开数据补充层。')),
        '' if (ak_ok or ak_installed) else '需要交易日历或宏观补充数据时再安装，不影响主行情。',
        'datasrc', optional=True, repair_action='probe_akshare', repair_label='核对日历')

    ai_provider = ai_provider_status()
    ai_state = 'ok' if ai_provider.get('verified') else ('warn' if ai_provider.get('configured') else 'info')
    add('ai_provider', 'DeepSeek 独立 API', ai_state,
        ('已通过合成连接与研究草稿结构验证。' if ai_provider.get('verified') else
         '配置已保存在本机，但尚未通过合成验证。' if ai_provider.get('configured') else
         '未配置可选的独立 API；本地智脑与 Harness 会话仍可使用。'),
        ('前往数据源页完成合成验证。' if ai_provider.get('configured') and not ai_provider.get('verified') else
         '需要后台 AI 值班时，再前往数据源页连接并验证。' if not ai_provider.get('configured') else ''),
        'datasrc', optional=not ai_provider.get('configured'))

    delivery = attention_delivery_status().get('channels') or {}
    failed = sum(int((row or {}).get('failed') or 0) for row in delivery.values())
    enabled_channels = sum(1 for row in delivery.values() if (row or {}).get('enabled'))
    add('notifications', '主动提醒', 'warn' if failed else ('ok' if enabled_channels else 'info'),
        (f'有 {failed} 条提醒投递失败。' if failed else
         ('提醒通道已开启。' if enabled_channels else '提醒通道尚未开启。')),
        ('前往提醒中心查看失败记录并重试。' if failed else
         ('按需在提醒中心开启桌面或墨水屏提醒。' if not enabled_channels else '')),
        'overview', optional=not enabled_channels)

    cfg = load_device_config()
    gateway = device_gateway_status(cfg, include_token=False)
    last_seen_age = _heartbeat_age_seconds(gateway.get('last_seen'))
    if not cfg.get('enabled'):
        device_state, device_summary = 'info', '墨水屏网关未开启。'
        device_action = '需要硬件联动时，在墨水屏页开启局域网网关。'
    elif not gateway.get('running'):
        device_state, device_summary = 'error', '墨水屏网关已启用但未运行。'
        device_action = '检查端口占用后，在墨水屏页重新保存网关设置。'
    elif last_seen_age is None:
        device_state, device_summary = 'warn', '网关运行中，但尚未收到设备请求。'
        device_action = '确认 ESP32 与电脑在同一局域网并核对配对令牌。'
    elif last_seen_age > 600:
        device_state, device_summary = 'warn', '墨水屏超过 10 分钟未联系本机。'
        device_action = '检查墨水屏供电、Wi-Fi 和电脑局域网连接。'
    else:
        device_state, device_summary, device_action = 'ok', '墨水屏最近已成功获取画面。', ''
    add('epaper', '墨水屏设备', device_state, device_summary, device_action,
        'epaper', optional=not cfg.get('enabled'),
        repair_action='restart_epaper_gateway' if cfg.get('enabled') else None,
        repair_label='重启网关' if cfg.get('enabled') else None)

    blocking = [row for row in components if row['state'] == 'error' and not row['optional']]
    warnings = [row for row in components if row['state'] == 'warn' and not row['optional']]
    overall = 'action_required' if blocking else ('attention' if warnings else 'ok')
    actions = [
        {'component': row['id'], 'label': row['label'], 'text': row['action'], 'page': row['page']}
        for row in components if row.get('action') and row['state'] in ('error', 'warn')
    ][:3]
    report = {
        'schema': 1, 'version': VERSION,
        'generatedAt': now_bj().isoformat(timespec='seconds'),
        'overall': overall,
        'summary': {
            'ok': sum(1 for row in components if row['state'] == 'ok'),
            'attention': sum(1 for row in components if row['state'] in ('warn', 'error')),
            'optional': sum(1 for row in components if row['optional'] and row['state'] != 'ok'),
        },
        'components': components, 'actions': actions,
        'privacy': '报告不包含 API 密钥、配对令牌、本机路径、IP 地址、自选股、提醒内容或聊天记录。',
    }
    history = load_diagnostics_history()
    _apply_diagnostic_trends(report, history)
    if record:
        try:
            record_diagnostics_baseline(report)
        except Exception as exc:
            log('diagnostics baseline save fail: %s' % str(exc)[:120])
    return report


DIAGNOSTIC_REPAIR_ACTIONS = {
    'recheck_market_sources', 'probe_tdx', 'probe_akshare', 'restart_epaper_gateway',
}


def repair_product_component(action):
    action = str(action or '').strip()
    if action not in DIAGNOSTIC_REPAIR_ACTIONS:
        raise ValueError('unsupported diagnostic repair action')
    ok = True
    if action == 'recheck_market_sources':
        cache_drop('indices')
        for host in ('push2.eastmoney.com', 'push2delay.eastmoney.com'):
            _clear_host_down(host)
        try:
            em_indices_any()
            message = '东方财富公开行情主链路已重新核对。'
        except Exception:
            try:
                tq_quote('000001')
                message = '公开行情主链路仍降级，腾讯备援可用。'
            except Exception:
                ok, message = False, '公开行情主源与备援仍不可用，请检查网络后稍后再试。'
    elif action == 'probe_tdx':
        result = tdx_status(probe=True, fresh=True)
        ok = bool(result.get('service_ready'))
        message = '通达信只读行情已重新连接。' if ok else '通达信仍未连接，请确认客户端和本地服务已启动。'
    elif action == 'probe_akshare':
        result = akshare_status(probe=True)
        ok = result.get('status') == 'ok'
        message = 'AKShare 交易日历核对成功。' if ok else 'AKShare 日历仍不可用，不影响主行情链路。'
    else:
        cfg = load_device_config()
        if not cfg.get('enabled'):
            ok, message = False, '墨水屏网关未开启，未执行任何操作。'
        else:
            stop_device_gateway()
            result = sync_device_gateway(cfg)
            ok = bool(result.get('running'))
            message = '墨水屏网关已重新启动。' if ok else '墨水屏网关仍未运行，请检查端口占用。'
    return {
        'action': action, 'ok': ok, 'message': message,
        'report': build_product_diagnostics(record=True),
    }


def build_diagnostics_archive(report=None):
    report = report or build_product_diagnostics()
    output = io.BytesIO()
    readme = (
        '深脉 DeepPulse 脱敏诊断包\r\n\r\n'
        '请将本压缩包发送给协助排查问题的人。\r\n'
        'diagnostics.json 只包含组件状态和修复提示，不包含密钥、令牌、IP、路径或个人研究内容。\r\n'
        '生成时间：%s\r\n版本：%s\r\n' % (report['generatedAt'], report['version'])
    )
    issue_lines = [
        '# DeepPulse 问题反馈', '',
        '- 版本：%s' % report['version'],
        '- 诊断时间：%s' % report['generatedAt'],
        '- 总体状态：%s' % report['overall'], '',
        '## 组件状态', '',
    ]
    for row in report.get('components') or []:
        issue_lines.append('- %s：%s；%s' % (row['label'], row['state'], row['summary']))
    issue_lines.extend([
        '', '## 问题描述', '', '<!-- 请描述你看到的现象和复现步骤，不要粘贴密钥或配对令牌。 -->', '',
        '本文件由深脉脱敏诊断自动生成。',
    ])
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('diagnostics.json', json.dumps(report, ensure_ascii=False, indent=2))
        archive.writestr('README-zh.txt', readme)
        archive.writestr('github-issue.md', '\n'.join(issue_lines))
    return output.getvalue()


# ---------------------------------------------------------------- HTTP 服务

class Handler(BaseHTTPRequestHandler):
    server_version = f'DeepPulse/{VERSION}'
    protocol_version = 'HTTP/1.1'

    # ---- 基础
    def log_message(self, fmt, *args):
        pass  # 静默，日志走 data/server.log

    def allowed_origin(self):
        origin = self.headers.get('Origin', '')
        if re.fullmatch(r'http://(?:127\.0\.0\.1|localhost):(?:3080|897[1-9]|8980)', origin):
            return origin
        return ''

    def add_cors_headers(self):
        origin = self.allowed_origin()
        if origin:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')

    def read_json_body(self, max_bytes=1024 * 1024):
        length = int(self.headers.get('Content-Length', 0) or 0)
        if length > max_bytes:
            raise ValueError('request body too large')
        try:
            return json.loads(self.rfile.read(length).decode('utf-8') or '{}')
        except Exception:
            return {}

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        # Rejections may happen before reading a POST body (origin, media type,
        # retired route, size limit). Never parse its remaining bytes as the
        # next HTTP/1.1 request on this connection.
        if code >= 400:
            self.close_connection = True
            self.send_header('Connection', 'close')
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        # 只允许本机 Harness 与深脉端口跨源访问，避免任意网页读取本机用户档案。
        self.add_cors_headers()
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def send_bytes(self, body, content_type, code=200, headers=None):
        self.send_response(code)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        for key, value in (headers or {}).items():
            self.send_header(str(key), str(value))
        self.add_cors_headers()
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def send_static(self, path):
        full = os.path.normpath(os.path.join(WEB, path))
        if not full.startswith(os.path.normpath(WEB)) or not os.path.isfile(full):
            self.send_error(404)
            return
        ctype = {
            '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
            '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
            '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
            '.json': 'application/json', '.woff2': 'font/woff2',
        }.get(os.path.splitext(full)[1].lower(), 'application/octet-stream')
        try:
            with open(full, 'rb') as f:
                body = f.read()
        except Exception:
            self.send_error(500)
            return
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        ext = os.path.splitext(path)[1].lower()
        # 脚本与样式没有内容哈希，版本升级后必须重新验证，避免新后端配旧前端。
        self.send_header('Cache-Control',
                         'no-cache' if ext in ('.html', '.js', '.mjs', '.css', '.json')
                         else 'public, max-age=3600')
        if ext == '.html':
            self.send_header('Clear-Site-Data', '"cache"')
        self.add_cors_headers()
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    # ---- 路由
    def do_GET(self):
        try:
            self.route_get()
        except Exception as e:
            log('GET %s -> %s' % (self.path, e))
            self.send_json({'ok': False, 'error': str(e)}, 502)

    def route_get(self):
        u = urllib.parse.urlparse(self.path)
        path = u.path
        qs = dict(urllib.parse.parse_qsl(u.query))
        if path == '/' or path == '':
            self.send_static('index.html')
        elif path == '/api/health':
            health = {'name': '深脉 DeepPulse', 'ts': int(time.time()),
                      'version': VERSION,
                      'time': now_bj().strftime('%Y-%m-%d %H:%M:%S'),
                      'capabilities': {
                          'tdx_local': tdx_status(probe=False),
                          'tdx_read_only': True,
                          'bridge_protocol': 3,
                          'emotion_context_full': True,
                          'proactive_brief': 1,
                          'profile_brief_receipts': 1,
                          'attention_center': 1,
                          'profile_attention': 1,
                          'attention_learning': 1,
                          'attention_triage': 1,
                          'attention_legacy_quarantine': 1,
                          'attention_center_only_boundary': 1,
                           'chat_answer_freshness': 1,
                           'chat_action_plan': 1,
                           'chat_action_receipts': 1,
                           'chat_action_reconciliation': 1,
                           'price_alert_action_plan': 1,
                           'service_object_action_plan': 1,
                           'whale_service_desk': 1,
                           'price_alert_authoritative_store': 1,
                           'price_alert_server_check': 1,
                           'attention_digest_navigation': 1,
                           'whale_research_intent_preview': 1,
                          'background_monitor': 1,
                          'market_routine': 1,
                          'routine_trial': 1,
                          'routine_trial_confirm': 1,
                          'routine_authorization_receipts': 1,
                          'akshare_enrichment': 1,
                          'akshare_research_snapshot': 1,
                          'akshare_research_packs': 1,
                          'akshare_interface_health': 1,
                          'source_lineage': 1,
                          'event_impact': 2,
                          'event_background_service': 1,
                          'event_relevance_learning': 1,
                          'event_relevance_preview': 1,
                          'event_relevance_delivery_filter': 1,
                          'research_hypotheses': 1,
                          'hypothesis_due_reminders': 1,
                          'hypothesis_evidence_candidates': 1,
                          'hypothesis_market_control': 1,
                          'unified_delivery': 1,
                          'delivery_digest_envelope': 1,
                          'desktop_system_notifications': 1,
                          'epaper_delivery_receipts': 1,
                          'notification_deep_links': 1,
                          'delivery_timeline': 1,
                          'product_diagnostics': 1,
                          'diagnostics_export': 1,
                          'desktop_heartbeat': 1,
                          'diagnostic_repairs': 1,
                          'diagnostic_history': 1,
                          'diagnostic_issue_template': 1,
                          'service_plan_preview': 1,
                          'service_plan_action': 1,
                          'whale_primary_task': 1,
                          'whale_attention_open_receipt': 1,
                          'whale_routine_control': 1,
                          'whale_service_inventory': 1,
                          'authorization_commit_revalidation': 1,
                          'routine_timeline': 1,
                          'routine_skip_pause': 1,
                          'routine_effectiveness': 1,
                          'routine_effect_suggestions': 1,
                          'routine_effect_undo': 1,
                          'research_cockpit': 1,
                          'research_priority_controls': 1,
                          'research_cockpit_context': 1,
                          'research_cockpit_nudge_receipts': 1,
                          'research_cockpit_continuity': 1,
                          'research_result_return': 1,
                          'whale_research_result_context': 1,
                          'whale_research_followup_watch': 1,
                           'research_memory': 1,
                           'research_memory_controls': 1,
                           'research_memory_context': 1,
                           'research_workflows': 1,
                           'research_workflow_preview': 1,
                           'research_workflow_permissions': 1,
                           'research_workflow_delete': 1,
                           'research_result_cards': 3,
                           'research_price_history': 1,
                           'research_template_parameters': 1,
                           'research_run_comparison': 1,
                           'research_workflow_lineage': 1,
                           'research_evidence_timeline': 1,
                           'research_inline_ai_answer': 1,
                           'research_technical_indicators': 1,
                            'research_watch': 1,
                                      'ai_research_duty': 1,
                                      'ai_research_job_receipts': 1,
                                      'ai_research_budget': 1,
                                      'ai_provider_trust_gate': 1,
                                      'ai_provider_synthetic_verification': 1,
                                      'ai_provider_secret_isolation': 1,
                                      'ai_provider_service_authorization': 1,
                                      'ai_draft_review_receipts': 1,
                                      'ai_service_management': 1,
                                      'ai_global_budget_gate': 1,
                                      'ai_onboarding_journey': 1,
                            'service_management_center': 1,
                            'proactive_target': 1,
                            'disposition_receipts': 1,
                            'observation_rules': 1,
                            'observation_rule_preview': 1,
                            'observation_rule_receipts': 1,
                            'research_suggestion_inbox': 1,
                           'research_suggestion_preview': 1,
                           'research_handoff': 1,
                           'research_search_handoff': 1,
                           'research_journey': 1,
                           'qmt_signal_bridge': 1,
                           'product_shell_v2': 1,
                           'whale_controller': 1,
                           'epaper_gateway': 1,
                           'epaper_research_workflow': 1,
                          'epaper_frame': '800x480-1bpp',
                      }}
            # 顶层字段兼容桌面宿主，data 字段供统一 Web API 客户端使用。
            self.send_json(dict({'ok': True, 'data': health}, **health))
        elif path == '/api/sources':
            self.send_json({'ok': True, 'data': source_catalog()})
        elif path == '/api/diagnostics':
            self.send_json({'ok': True, 'data': build_product_diagnostics()})
        elif path == '/api/diagnostics/export.zip':
            report = build_product_diagnostics()
            filename = 'DeepPulse-Diagnostics-%s.zip' % now_bj().strftime('%Y%m%d-%H%M%S')
            self.send_bytes(build_diagnostics_archive(report), 'application/zip', headers={
                'Content-Disposition': 'attachment; filename="%s"' % filename,
            })
        elif path == '/api/tdx/status':
            probe = qs.get('probe', '1') != '0'
            fresh = qs.get('fresh') == '1'
            self.send_json({'ok': True, 'data': tdx_status(probe=probe, fresh=fresh)})
        elif path == '/api/qmt-signal/status':
            self.send_json({'ok': True, 'data': (
                qmt_signal_api.environment_status() if qmt_signal_api else {
                    'status': 'unavailable', 'read_only': True,
                    'account_access': False, 'order_access': False,
                    'error': 'qmt signal adapter unavailable',
                })})
        elif path == '/api/akshare/status':
            self.send_json({'ok': True, 'data': akshare_status(probe=qs.get('probe', '1') != '0')})
        elif path == '/api/akshare/research-config':
            self.send_json({'ok': True, 'data': {
                'preferences': load_akshare_research_preferences(),
                'catalog': akshare_pack_catalog() if akshare_pack_catalog else [],
            }})
        elif path == '/api/akshare/research-snapshot':
            self.send_json({'ok': True, 'data': akshare_research_snapshot(
                refresh=qs.get('refresh', '0') == '1')})
        elif path == '/api/disclosures':
            code = normalize_code(qs.get('code', ''))
            if not code:
                self.send_json({'ok': False, 'error': 'code required'}, 400)
                return
            query_url = ('https://www.cninfo.com.cn/new/fulltextSearch?keyWord=' +
                         urllib.parse.quote(code))
            try:
                data = cached('disclosures_' + code, 300,
                              lambda: cninfo_disclosures(code, qs.get('n', 8)))
            except Exception as e:
                log('cninfo disclosures %s -> %s' % (code, e))
                data = {
                    'items': [], 'total': 0, 'query_url': query_url,
                    'fetched_at': now_bj().isoformat(timespec='seconds'),
                    'degraded': True,
                    'error': '巨潮资讯暂时不可用，请使用官方查验入口',
                    'source': {'id': 'cninfo', 'name': '巨潮资讯', 'tier': 'official'},
                }
            self.send_json({'ok': True, 'data': data})
        elif path == '/api/brain':
            cfg = load_config()
            key = (cfg.get('deepseek_api_key') or '').strip()
            chat_flag = cfg.get('deepseek_chat_enabled')
            chat_enabled = bool(key) if chat_flag is None else chat_flag is True
            self.send_json({'ok': True, 'data': {
                'mode': 'llm' if key and chat_enabled else 'local',
                'model': cfg.get('deepseek_model') or 'deepseek-chat',
                'provider': ai_provider_status()}})
        elif path == '/api/ai-provider':
            self.send_json({'ok': True, 'data': ai_provider_status()})
        elif path == '/api/profile':
            self.send_json({'ok': True, 'data': load_profile()})
        elif path == '/api/attention/learning':
            self.send_json({'ok': True, 'data': attention_learning_status()})
        elif path == '/api/attention/triage':
            self.send_json({'ok': True, 'data': attention_triage_status()})
        elif path == '/api/event-relevance':
            profile = load_profile()
            self.send_json({'ok': True, 'data': {
                'profileRevision': int(profile.get('revision') or 0),
                'controls': _event_relevance_controls(profile.get('data') or {}, include_inactive=True),
                'taxonomyFingerprint': TOPIC_TAXONOMY_FINGERPRINT,
                'policy': {'explicitConfirmation': True, 'directMentionsAlwaysVisible': True,
                           'originalEvidencePreserved': True, 'automaticTradingActions': False},
            }})
        elif path == '/api/delivery/status':
            self.send_json({'ok': True, 'data': attention_delivery_status()})
        elif path == '/api/monitor/status':
            self.send_json({'ok': True, 'data': background_monitor_status()})
        elif path == '/api/service-inventory':
            self.send_json({'ok': True, 'data': service_inventory_status()})
        elif path == '/api/whale/service-desk':
            self.send_json({'ok': True, 'data': whale_service_desk_status()})
        elif path == '/api/observation-rules':
            self.send_json({'ok': True, 'data': observation_rules_status()})
        elif path == '/api/routine/status':
            self.send_json({'ok': True, 'data': market_routine_status()})
        elif path == '/api/routine/effectiveness':
            self.send_json({'ok': True, 'data': routine_effectiveness_status()})
        elif path == '/api/event-impact':
            self.send_json({'ok': True, 'data': event_service_status(include_impact=True)})
        elif path == '/api/event-service/status':
            self.send_json({'ok': True, 'data': event_service_status(include_impact=False)})
        elif path == '/api/research-hypotheses':
            self.send_json({'ok': True, 'data': research_hypotheses_status()})
        elif path == '/api/research-cockpit':
            self.send_json({'ok': True, 'data': research_cockpit_status()})
        elif path == '/api/research-memory':
            self.send_json({'ok': True, 'data': research_memory_status()})
        elif path == '/api/research-workflows':
            self.send_json({'ok': True, 'data': research_workflows_status()})
        elif path == '/api/ai-duty/status':
            self.send_json({'ok': True, 'data': ai_service_management_status()})
        elif path == '/api/research-suggestions':
            self.send_json({'ok': True, 'data': research_suggestions_status()})
        elif path == '/api/device/config':
            cfg = load_device_config(persist=True)
            self.send_json({'ok': True, 'data': {
                'config': cfg,
                'gateway': device_gateway_status(cfg, include_token=True),
            }})
        elif path == '/api/device/state':
            demo = qs.get('demo', '')
            self.send_json({'ok': True, 'data': build_device_state(
                load_device_config(), demo if demo in DEVICE_MODES else '')})
        elif path == '/api/device/preview.bmp':
            demo = qs.get('demo', '')
            state, frame, digest = device_frame_payload(
                load_device_config(), demo if demo in DEVICE_MODES else '')
            self.send_bytes(epaper_frame_to_bmp(frame), 'image/bmp', headers={
                'X-DeepPulse-Frame-SHA256': digest,
                'X-DeepPulse-Content-SHA256': state['frame']['content_sha256'],
                'X-DeepPulse-Sequence': state.get('sequence'),
            })
        elif path == '/api/device/frame.bin':
            demo = qs.get('demo', '')
            state, frame, digest = device_frame_payload(
                load_device_config(), demo if demo in DEVICE_MODES else '')
            self.send_bytes(frame, 'application/vnd.deeppulse.epaper-1bpp', headers={
                'X-DeepPulse-Width': EPAPER_WIDTH,
                'X-DeepPulse-Height': EPAPER_HEIGHT,
                'X-DeepPulse-Bpp': '1',
                'X-DeepPulse-Frame-SHA256': digest,
                'X-DeepPulse-Content-SHA256': state['frame']['content_sha256'],
                'X-DeepPulse-Sequence': state.get('sequence'),
            })
        elif path == '/api/indices':
            self.send_json({'ok': True, 'data': cached('indices', 5, em_indices_any)})
        elif path == '/api/emotion':
            force = qs.get('record') == '1'
            self.send_json({'ok': True, 'data': assemble_emotion(force)})
        elif path == '/api/emotion/record':
            self.send_json({'ok': True, 'data': assemble_emotion(True)})
        elif path == '/api/ladder':
            kind = qs.get('type', 'ZT')
            if kind not in ('ZT', 'DT', 'ZB'):
                kind = 'ZT'
            self.send_json({'ok': True, 'data': cached('pool_' + kind, 45,
                                                       lambda k=kind: em_pool(k))})
        elif path == '/api/premium':
            self.send_json({'ok': True, 'data': cached('premium', 60, em_premium)})
        elif path == '/api/dragon':
            self.send_json({'ok': True, 'data': cached('dragon', 60, em_dragon)})
        elif path == '/api/dragon-seats':
            code = normalize_code(qs.get('code', ''))
            if not code:
                self.send_json({'ok': False, 'error': 'code required'}, 400)
                return
            date = qs.get('date', '')
            key = 'dragon_seats_%s_%s' % (code, date)
            self.send_json({'ok': True, 'data': cached(key, 3600,
                                                       lambda: em_dragon_seats(code, date or None))})
        elif path == '/api/sector-cycle':
            self.send_json({'ok': True, 'data': cached('sector_cycle', 300, em_sector_cycle)})
        elif path == '/api/weights':
            self.send_json({'ok': True, 'data': {
                'weights': load_weights(),
                'defaults': DEFAULT_WEIGHTS,
                'order': [t[0] for t in INDICATORS],
            }})
        elif path == '/api/quote':
            code = normalize_code(qs.get('code', ''))
            if not code:
                self.send_json({'ok': False, 'error': 'code required'}, 400)
                return
            self.send_json({'ok': True,
                            'data': cached('quote_' + code, 4,
                                           lambda: quote_with_fallback(code))})
        elif path == '/api/kline':
            raw_code = (qs.get('code') or '').strip()
            code = normalize_code(raw_code)
            if not code:
                self.send_json({'ok': False, 'error': 'code required'}, 400)
                return
            klt = qs.get('klt', '101')
            fqt = qs.get('fqt', '1')
            n = min(int(qs.get('n', '320')), 800)
            key = 'kline_%s_%s_%s_%d' % (code, klt, fqt, n)

            def loader():
                if raw_code.upper().startswith('BK'):
                    # 东财板块指数（如 BK0815 昨日涨停）
                    k = em_kline_any('90.' + code, int(klt), int(fqt), n)
                    k['source'] = 'em'
                    return k
                return kline_with_fallback(code, int(klt), int(fqt), n)
            self.send_json({'ok': True, 'data': cached(key, 60, loader)})
        elif path == '/api/rank':
            sort = qs.get('sort', 'up')
            self.send_json({'ok': True, 'data': cached('rank_' + sort, 15,
                                                       lambda: em_rank(sort))})
        elif path == '/api/sectors':
            self.send_json({'ok': True, 'data': cached('sectors', 25, em_sectors)})
        elif path == '/api/sectors-flow':
            self.send_json({'ok': True, 'data': cached('sectors_flow', 25, em_sectors_flow)})
        elif path == '/api/news':
            self.send_json({'ok': True, 'data': cached('news', 90, em_news)})
        elif path == '/api/search':
            q = (qs.get('q') or '').strip()
            if not q:
                self.send_json({'ok': True, 'data': []})
                return
            try:
                self.send_json({'ok': True, 'data': cached(
                    'stock_search_' + hashlib.sha256(q.encode('utf-8')).hexdigest(),
                    30, lambda: search_stocks(q))})
            except UpstreamError:
                self.send_json({'ok': False,
                                'error': '股票检索暂不可用，请稍后重试'}, 503)
        elif path.startswith('/api/'):
            self.send_json({'ok': False, 'error': 'unknown api'}, 404)
        else:
            p = path.lstrip('/') or 'index.html'
            self.send_static(p)

    def do_OPTIONS(self):
        self.send_response(204)
        self.add_cors_headers()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_POST(self):
        try:
            u = urllib.parse.urlparse(self.path)
            if u.path == '/api/chan/explain':
                self.send_json({'ok': False, 'error': '结构解释已迁移至 Harness，请刷新工作台；没有调用独立模型接口'}, 410)
            elif u.path in ('/api/chan/prepare', '/api/chan/complete'):
                if self.headers.get('Origin') and not self.allowed_origin():
                    self.send_json({'ok': False, 'error': '不允许从此来源调用结构解释'}, 403)
                    return
                if self.headers.get('Content-Type', '').split(';')[0].strip().lower() != 'application/json':
                    self.send_json({'ok': False, 'error': '仅接受 JSON 快照'}, 415)
                    return
                body = self.read_json_body(1024 * 1024)
                data = (chan_explanation.prepare_harness_explanation(body) if u.path.endswith('/prepare')
                        else chan_explanation.complete_harness_explanation(body))
                if u.path.endswith('/complete'):
                    data['generatedAt'] = now_bj().isoformat(timespec='seconds')
                self.send_json({'ok': True, 'data': data})
            elif u.path == '/api/chan/frame':
                if chan_engine_api is None:
                    self.send_json({'ok': False, 'error': '缠论引擎未安装，请同步更新数据服务'}, 503)
                else:
                    body = self.read_json_body(1024 * 1024)
                    try:
                        data = chan_engine_api.calculate_frame(body)
                        self.send_json({'ok': True, 'data': data})
                    except chan_engine_api.ChanEngineError as e:
                        self.send_json({'ok': False, 'error': str(e)}, 503)
            elif u.path == '/api/emotion/record':
                self.send_json({'ok': True, 'data': assemble_emotion(True)})
            elif u.path == '/api/chat':
                body = self.read_json_body()
                messages = body.get('messages') or []
                research_context = (_research_result_context(body.get('contextRef'))
                                    if body.get('contextRef') else None)
                try:
                    llm = chat_llm(messages, research_context)
                except Exception as e:
                    log('chat llm fail: %s' % e)
                    llm = {'mode': 'llm_error', 'reply': '', 'actions': []}
                if llm and llm.get('mode') == 'llm':
                    preview = preview_chat_actions(llm.get('actions') or [], 'cloud')
                    llm['actions'] = preview['safeActions']
                    llm['actionPlans'] = preview['actionPlans']
                    llm['rejectedActions'] = preview['rejectedActions']
                    if research_context:
                        llm['contextReceipt'] = {
                            key: research_context.get(key) for key in (
                                'taskKey', 'workflowId', 'runId', 'resultFingerprint', 'dataAsOf')
                        }
                    self.send_json({'ok': True, 'data': llm})
                else:
                    # 未配置云端大脑 → 客户端使用本地智脑（内置金融意图引擎）
                    self.send_json({'ok': True, 'data': {
                        'mode': 'local',
                        'contextReceipt': ({key: research_context.get(key) for key in (
                            'taskKey', 'workflowId', 'runId', 'resultFingerprint', 'dataAsOf')}
                                           if research_context else None),
                    }})
            elif u.path == '/api/chat/actions':
                body = self.read_json_body(32768)
                mutation = str(body.get('action') or 'preview').strip().lower()
                if mutation == 'preview':
                    result = preview_chat_actions(body.get('actions') or [],
                                                  body.get('source') or 'local')
                elif mutation == 'status':
                    result = chat_action_status(body.get('planIds') or [])
                else:
                    result = mutate_chat_action_plan(mutation, body.get('planId'))
                self.send_json({'ok': True, 'data': result})
            elif u.path == '/api/ai-provider/test':
                body = self.read_json_body(16384)
                self.send_json({'ok': True, 'data': test_ai_provider(body)})
            elif u.path == '/api/ai-provider/confirm':
                body = self.read_json_body(8192)
                self.send_json({'ok': True, 'data': confirm_ai_provider(
                    body.get('testId'), body.get('expectedRevision'),
                    body.get('confirmations') or [])})
            elif u.path == '/api/ai-provider/disconnect':
                body = self.read_json_body(4096)
                self.send_json({'ok': True, 'data': disconnect_ai_provider(
                    body.get('expectedRevision'), body.get('confirmed') is True)})
            elif u.path == '/api/ai-provider/chat-service':
                body = self.read_json_body(4096)
                self.send_json({'ok': True, 'data': set_ai_chat_service(
                    body.get('enabled') is True, body.get('expectedRevision'),
                    body.get('confirmed') is True)})
            elif u.path == '/api/ai-duty/settings/preview':
                body = self.read_json_body(4096)
                self.send_json({'ok': True, 'data': preview_ai_service_settings(body)})
            elif u.path == '/api/ai-duty/settings/confirm':
                body = self.read_json_body(8192)
                self.send_json({'ok': True, 'data': confirm_ai_service_settings(
                    body.get('planId'), body.get('expectedRevision'),
                    body.get('confirmations') or [])})
            elif u.path == '/api/weights':
                body = self.read_json_body()
                saved = save_weights(body.get('weights') or {}) if compute_emotion else {}
                self.send_json({'ok': True, 'data': {'weights': saved}})
            elif u.path == '/api/profile':
                body = self.read_json_body()
                patch = body.get('data') or {}
                saved = save_profile_from_client(patch)
                self.send_json({'ok': True, 'data': saved})
            elif u.path == '/api/price-alerts/migrate':
                body = self.read_json_body(512 * 1024)
                self.send_json({'ok': True, 'data': migrate_price_alerts(body.get('alerts') or [])})
            elif u.path == '/api/price-alerts/check':
                body = self.read_json_body(4096)
                self.send_json({'ok': True, 'data': check_price_alert(body.get('alertId'))})
            elif u.path == '/api/akshare/research-config':
                body = self.read_json_body(8192)
                self.send_json({'ok': True, 'data': save_akshare_research_preferences(
                    body.get('preferences') or {})})
            elif u.path == '/api/profile/brief-receipt':
                body = self.read_json_body()
                saved = update_brief_receipt(body.get('receipt') or {}, body.get('read') is not False)
                self.send_json({'ok': True, 'data': saved})
            elif u.path == '/api/profile/attention-item':
                body = self.read_json_body()
                saved = update_attention_item(body.get('item') or {}, body.get('remove') is True)
                self.send_json({'ok': True, 'data': saved})
            elif u.path == '/api/profile/attention-feedback':
                body = self.read_json_body()
                saved, learning = update_attention_feedback(
                    body.get('itemId'), body.get('signal'), body.get('surface') or 'web')
                self.send_json({'ok': True, 'data': {'profile': saved, 'learning': learning}})
            elif u.path == '/api/attention/learning/reset':
                body = self.read_json_body()
                saved, learning = reset_attention_learning(
                    body.get('kind'), body.get('clearHistory') is True)
                self.send_json({'ok': True, 'data': {'profile': saved, 'learning': learning}})
            elif u.path == '/api/attention/triage':
                body = self.read_json_body()
                self.send_json({'ok': True, 'data': update_attention_triage(
                    body.get('groupId'), body.get('action'), body.get('signal'),
                    body.get('surface') or 'web', body.get('targetFingerprint'))})
            elif u.path == '/api/event-relevance/preview':
                body = self.read_json_body(8192)
                self.send_json({'ok': True, 'data': preview_event_relevance(
                    body.get('groupId'), body.get('signal'), body.get('targetFingerprint'))})
            elif u.path == '/api/event-relevance/confirm':
                body = self.read_json_body(8192)
                self.send_json({'ok': True, 'data': confirm_event_relevance(
                    body.get('previewId'), body.get('expectedRevision'),
                    body.get('confirmed') is True, body.get('surface') or 'web')})
            elif u.path == '/api/event-relevance/action':
                body = self.read_json_body(8192)
                self.send_json({'ok': True, 'data': mutate_event_relevance_control(
                    body.get('controlId'), body.get('action'), body.get('expectedRevision'))})
            elif u.path == '/api/delivery/pull':
                body = self.read_json_body()
                self.send_json({'ok': True, 'data': claim_attention_delivery(
                    body.get('channel'), body.get('consumer') or 'local')})
            elif u.path == '/api/delivery/ack':
                body = self.read_json_body()
                self.send_json({'ok': True, 'data': acknowledge_attention_delivery(
                    body.get('channel'), body.get('itemId'), body.get('status') or 'delivered',
                    body.get('consumer') or 'local', body.get('error') or '')})
            elif u.path == '/api/delivery/retry':
                body = self.read_json_body()
                self.send_json({'ok': True, 'data': retry_attention_delivery(
                    body.get('channel'), body.get('itemId'))})
            elif u.path == '/api/diagnostics/desktop-heartbeat':
                self.send_json({'ok': True, 'data': update_desktop_heartbeat(self.read_json_body(4096))})
            elif u.path == '/api/diagnostics/repair':
                body = self.read_json_body(4096)
                self.send_json({'ok': True, 'data': repair_product_component(body.get('action'))})
            elif u.path == '/api/monitor/config':
                body = self.read_json_body()
                saved = save_monitor_config(body.get('config') or {})
                self.send_json({'ok': True, 'data': {
                    'profile': saved,
                    'monitor': background_monitor_status(),
                }})
            elif u.path == '/api/observation-rules/parse':
                body = self.read_json_body(8192)
                self.send_json({'ok': True, 'data': parse_observation_rule(body.get('text'))})
            elif u.path == '/api/observation-rules/preview':
                body = self.read_json_body(16384)
                self.send_json({'ok': True, 'data': preview_observation_rule(body.get('draft') or {})})
            elif u.path == '/api/observation-rules/confirm':
                body = self.read_json_body(16384)
                self.send_json({'ok': True, 'data': confirm_observation_rule(
                    body.get('previewId'), body.get('expectedRevision'),
                    confirmed=body.get('confirmed') is True)})
            elif u.path == '/api/observation-rules/action':
                body = self.read_json_body(8192)
                self.send_json({'ok': True, 'data': mutate_observation_rule(
                    body.get('ruleId'), body.get('action'), body.get('fingerprint') or '')})
            elif u.path == '/api/routine/config':
                body = self.read_json_body()
                saved = save_routine_config(body.get('config') or {}, allow_new_enable=False)
                self.send_json({'ok': True, 'data': {
                    'profile': saved,
                    'routine': market_routine_status(),
                }})
            elif u.path == '/api/routine/trial':
                body = self.read_json_body(4096)
                self.send_json({'ok': True, 'data': preview_routine_trial(body.get('kind'))})
            elif u.path == '/api/routine/trial/confirm':
                body = self.read_json_body(8192)
                self.send_json({'ok': True, 'data': confirm_routine_trial(
                    body.get('trialId'), body.get('expectedRevision'),
                    confirmed=body.get('confirmed') is True,
                    parent_plan_id=body.get('parentPlanId'),
                    client_request_id=body.get('clientRequestId'))})
            elif u.path == '/api/service-plan/preview':
                body = self.read_json_body(8192)
                self.send_json({'ok': True, 'data': parse_service_intent(body.get('text'))})
            elif u.path == '/api/service-plan/apply':
                body = self.read_json_body(16384)
                saved = apply_service_plan_draft(
                    body.get('draft'), confirmed=body.get('confirmed') is True)
                self.send_json({'ok': True, 'data': {
                    'profile': saved, 'routine': market_routine_status(),
                }})
            elif u.path == '/api/routine/action':
                body = self.read_json_body(4096)
                saved = mutate_routine_action(body.get('action'))
                self.send_json({'ok': True, 'data': {
                    'profile': saved, 'routine': market_routine_status(),
                }})
            elif u.path == '/api/routine/effectiveness':
                body = self.read_json_body(8192)
                saved, effectiveness = mutate_routine_effect(
                    body.get('action'), body.get('suggestionId'), body.get('actionId'),
                    confirmed=body.get('confirmed') is True)
                self.send_json({'ok': True, 'data': {
                    'profile': saved, 'routine': market_routine_status(),
                    'effectiveness': effectiveness,
                }})
            elif u.path == '/api/event-service/config':
                body = self.read_json_body()
                saved = save_event_service_config(body.get('config') or {})
                self.send_json({'ok': True, 'data': {
                    'profile': saved,
                    'eventService': event_service_status(include_impact=False),
                }})
            elif u.path == '/api/research-hypotheses':
                body = self.read_json_body()
                result = mutate_research_hypothesis(body.get('action'), body)
                self.send_json({'ok': True, 'data': result})
            elif u.path == '/api/research-cockpit':
                body = self.read_json_body(8192)
                action = body.get('action')
                result = (mutate_research_cockpit_nudge(action, body)
                          if action in {'open_nudge', 'acknowledge_nudge', 'snooze_nudge'}
                          else mutate_research_cockpit(action, body))
                self.send_json({'ok': True, 'data': result})
            elif u.path == '/api/research-memory':
                body = self.read_json_body(16384)
                self.send_json({'ok': True, 'data': mutate_research_memory(
                    body.get('action'), body)})
            elif u.path == '/api/research-workflows':
                body = self.read_json_body(32768)
                self.send_json({'ok': True, 'data': mutate_research_workflow(
                    body.get('action'), body)})
            elif u.path == '/api/research-intent/preview':
                body = self.read_json_body(4096)
                self.send_json({'ok': True, 'data': preview_research_request(
                    str(body.get('text') or ''))})
            elif u.path == '/api/research-suggestions':
                body = self.read_json_body(16384)
                self.send_json({'ok': True, 'data': mutate_research_suggestion(
                    body.get('action'), body)})
            elif u.path == '/api/device/config':
                body = self.read_json_body()
                saved = save_device_config(body.get('config') or {})
                self.send_json({'ok': True, 'data': {
                    'config': saved,
                    'gateway': device_gateway_status(saved, include_token=True),
                }})
            elif u.path == '/api/device/token/rotate':
                saved = save_device_config({}, rotate_token=True)
                self.send_json({'ok': True, 'data': {
                    'config': saved,
                    'gateway': device_gateway_status(saved, include_token=True),
                }})
            else:
                self.send_json({'ok': False, 'error': 'unknown api'}, 404)
        except ValueError as e:
            self.send_json({'ok': False, 'error': str(e)}, 409)
        except Exception as e:
            self.send_json({'ok': False, 'error': str(e)}, 502)


# ---------------------------------------------------------------- 独立局域网设备服务（不暴露主应用 API）

class DeviceHTTPServer(DeepPulseHTTPServer):
    daemon_threads = True


class DeviceHandler(BaseHTTPRequestHandler):
    server_version = 'DeepPulse-Device/1.0'
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        pass

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def _token(self):
        token = self.headers.get('X-DeepPulse-Device-Token', '')
        auth = self.headers.get('Authorization', '')
        if not token and auth.lower().startswith('bearer '):
            token = auth[7:].strip()
        return token

    def _record(self, sha256=None):
        with _device_gateway_lock:
            _device_runtime['last_seen'] = now_bj().isoformat(timespec='seconds')
            _device_runtime['last_ip'] = self.client_address[0] if self.client_address else None
            _device_runtime['last_user_agent'] = str(self.headers.get('User-Agent') or '')[:120]
            _device_runtime['requests'] = int(_device_runtime.get('requests') or 0) + 1
            _device_runtime['last_error'] = None
            if sha256:
                _device_runtime['last_frame_sha256'] = sha256

    def do_GET(self):
        cfg = load_device_config()
        if not cfg.get('enabled'):
            self.send_json({'ok': False, 'error': 'device gateway disabled'}, 503)
            return
        if not device_token_matches(self._token(), cfg):
            self.send_json({'ok': False, 'error': 'invalid device token'}, 401)
            return
        u = urllib.parse.urlparse(self.path)
        qs = dict(urllib.parse.parse_qsl(u.query))
        demo = 'alert' if qs.get('demo') == 'alert' else ''
        try:
            if u.path == '/device/v1/health':
                self._record()
                self.send_json({'ok': True, 'data': {
                    'service': 'DeepPulse E-Paper Gateway', 'version': VERSION,
                    'time': now_bj().isoformat(timespec='seconds'),
                    'model': cfg.get('model'), 'width': EPAPER_WIDTH,
                    'height': EPAPER_HEIGHT, 'bpp': 1,
                }})
            elif u.path == '/device/v1/state':
                state = build_device_state(cfg, demo)
                self._record()
                self.send_json({'ok': True, 'data': state})
            elif u.path == '/device/v1/frame.bin':
                delivery = claim_attention_delivery('epaper', 'waveshare-esp32') if not demo else {'item': None}
                delivery_item = delivery.get('item')
                state, frame, digest = device_frame_payload(cfg, demo, delivery_item)
                self._record(digest)
                self.send_response(200)
                self.send_header('Content-Type', 'application/vnd.deeppulse.epaper-1bpp')
                self.send_header('Content-Length', str(len(frame)))
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Connection', 'close')
                self.send_header('X-DeepPulse-Width', EPAPER_WIDTH)
                self.send_header('X-DeepPulse-Height', EPAPER_HEIGHT)
                self.send_header('X-DeepPulse-Bpp', '1')
                self.send_header('X-DeepPulse-Frame-SHA256', digest)
                self.send_header('X-DeepPulse-Content-SHA256',
                                 state['frame']['content_sha256'])
                self.send_header('X-DeepPulse-Sequence', state.get('sequence'))
                device = state.get('device') or {}
                self.send_header('X-DeepPulse-Mode', device.get('mode') or 'focus')
                self.send_header('X-DeepPulse-Poll-Seconds', device.get('poll_seconds') or 30)
                self.send_header('X-DeepPulse-Display-Seconds', device.get('display_seconds') or 180)
                self.send_header('X-DeepPulse-Partial-Before-Full',
                                 device.get('partial_before_full') or 6)
                self.send_header('X-DeepPulse-Refresh-Policy',
                                 device.get('refresh_policy') or 'smart')
                if delivery_item:
                    item_id = re.sub(r'[\r\n]', '', str(delivery_item.get('id') or ''))[:160]
                    self.send_header('X-DeepPulse-Delivery-Item', item_id)
                self.end_headers()
                self.wfile.write(frame)
            else:
                self.send_json({'ok': False, 'error': 'unknown device endpoint'}, 404)
        except Exception as exc:
            with _device_gateway_lock:
                _device_runtime['last_error'] = str(exc)[:200]
            self.send_json({'ok': False, 'error': str(exc)}, 502)

    def do_POST(self):
        cfg = load_device_config()
        if not cfg.get('enabled'):
            self.send_json({'ok': False, 'error': 'device gateway disabled'}, 503)
            return
        if not device_token_matches(self._token(), cfg):
            self.send_json({'ok': False, 'error': 'invalid device token'}, 401)
            return
        u = urllib.parse.urlparse(self.path)
        if u.path != '/device/v1/delivery/ack':
            self.send_json({'ok': False, 'error': 'unknown device endpoint'}, 404)
            return
        try:
            length = min(int(self.headers.get('Content-Length') or 0), 4096)
            body = json.loads(self.rfile.read(length).decode('utf-8')) if length else {}
            receipt = acknowledge_attention_delivery(
                'epaper', body.get('itemId'), body.get('status') or 'delivered',
                'waveshare-esp32', body.get('error') or '')
            self._record()
            self.send_json({'ok': True, 'data': receipt})
        except Exception as exc:
            self.send_json({'ok': False, 'error': str(exc)}, 400)


def stop_device_gateway():
    global _device_gateway_server, _device_gateway_thread
    with _device_gateway_lock:
        server = _device_gateway_server
        _device_gateway_server = None
        _device_gateway_thread = None
        _device_runtime['running'] = False
    if server:
        try:
            server.shutdown()
            server.server_close()
        except Exception:
            pass


def sync_device_gateway(config=None):
    """Start or stop the restricted LAN listener according to local configuration."""
    global _device_gateway_server, _device_gateway_thread
    cfg = dict(config or load_device_config())
    enabled = bool(cfg.get('enabled'))
    port = int(cfg.get('port') or DEVICE_DEFAULT_PORT)
    with _device_gateway_lock:
        current = _device_gateway_server
        current_port = current.server_address[1] if current else None
    if current and (not enabled or current_port != port):
        stop_device_gateway()
        current = None
    if not enabled or current:
        return device_gateway_status(cfg, include_token=False)
    try:
        server = DeviceHTTPServer(('0.0.0.0', port), DeviceHandler)
        thread = threading.Thread(target=server.serve_forever,
                                  name='deeppulse-epaper-gateway', daemon=True)
        with _device_gateway_lock:
            _device_gateway_server = server
            _device_gateway_thread = thread
            _device_runtime['running'] = True
            _device_runtime['started_at'] = now_bj().isoformat(timespec='seconds')
            _device_runtime['last_error'] = None
        thread.start()
        log('e-paper device gateway start on 0.0.0.0:%d' % port)
    except Exception as exc:
        with _device_gateway_lock:
            _device_runtime['running'] = False
            _device_runtime['last_error'] = str(exc)[:200]
        log('e-paper device gateway fail: %s' % exc)
    return device_gateway_status(cfg, include_token=False)


# ---------------------------------------------------------------- 入口

def main():
    os.makedirs(DATA, exist_ok=True)
    ensure_config()
    device_config = load_device_config(persist=True)
    port = 8971
    for p in range(8971, 8981):
        if port_is_listening('127.0.0.1', p):
            continue
        try:
            srv = DeepPulseHTTPServer(('127.0.0.1', p), Handler)
            port = p
            break
        except OSError:
            continue
    else:
        print('no port available')
        sys.exit(1)
    try:
        with open(PORT_FILE, 'w') as f:
            f.write(str(port))
        with open(os.path.join(DATA, 'server.pid'), 'w') as f:
            f.write(str(os.getpid()))
    except Exception:
        pass
    log('=== DeepPulse server start on 127.0.0.1:%d ===' % port)
    print('深脉 DeepPulse 已启动: http://127.0.0.1:%d  (Ctrl+C 退出)' % port)
    sync_device_gateway(device_config)
    start_background_monitor()
    start_market_routine()
    start_event_service()
    start_ai_research_worker()

    # 预热线程：启动 2s 后后台装配一次情绪全景，让首个页面请求命中热缓存
    def warmup():
        time.sleep(2)
        try:
            t0 = time.monotonic()
            assemble_emotion()
            log('warmup done in %.1fs' % (time.monotonic() - t0))
        except Exception as e:
            log('warmup fail: %s' % e)
    threading.Thread(target=warmup, daemon=True).start()

    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        log('server stopped')
        print('\n已退出。')
    finally:
        stop_ai_research_worker()
        stop_event_service()
        stop_market_routine()
        stop_background_monitor()
        stop_device_gateway()


if __name__ == '__main__':
    main()
