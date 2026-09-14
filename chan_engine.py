"""Optional local Chan engine adapter. No fetching, persistence, AI or trading.

The caller owns source/adjustment/period selection. Only closed OHLC bars in the
requested prefix are calculated; results are snapshots and may be revised.
Not wired to the default chart until cross-engine product acceptance is done.
"""
from datetime import datetime
import hashlib
import json
import math
from pathlib import Path
import subprocess
import threading
from chan_author_markers import normalize_engine_markers

ENGINE = "chanlunym666/chanlun-engine"
COMMIT = "27cf32b17be5311f2d64787e6b7694aa8b1dac95"
PROFILES = ("upstream-default", "extensions-off")
EXECUTABLE = Path(__file__).resolve().parent / "bin" / "deeppulse-chan-engine.exe"
_FRAME_SLOTS = threading.BoundedSemaphore(2)


class ChanEngineError(RuntimeError):
    pass


def status():
    return {"available": EXECUTABLE.is_file(), "engine": ENGINE, "commit": COMMIT,
            "profiles": list(PROFILES), "defaultChart": False, "chartSelectable": True,
            "confirmationTiming": "not_provided"}


def calculate(bars, *, profile="upstream-default", cutoff=None):
    """bars: ascending {time: ISO date/datetime, open, high, low, close, closed?}.

    cutoff is an inclusive source index. A sole trailing closed=False bar is
    omitted. Missing closed means caller has already provided closed data.
    Nothing beyond cutoff is read, normalized, calculated or included in hash.
    """
    if profile not in PROFILES:
        raise ValueError("unsupported Chan profile")
    if not isinstance(bars, (list, tuple)) or not 3 <= len(bars) <= 5000:
        raise ValueError("expected 3..5000 bars")
    if cutoff is None:
        cutoff = len(bars) - 1
    if type(cutoff) is not int or not 2 <= cutoff < len(bars):
        raise ValueError("invalid inclusive cutoff")
    selected = bars[:cutoff + 1]
    if isinstance(selected[-1], dict) and selected[-1].get("closed") is False:
        selected = selected[:-1]
    if len(selected) < 3:
        raise ValueError("at least three closed bars required")
    times, rows, previous = [], [], None
    for bar in selected:
        if not isinstance(bar, dict) or bar.get("closed", True) is not True:
            raise ValueError("unclosed or invalid historical bar")
        raw_time = bar.get("time")
        if not isinstance(raw_time, str) or len(raw_time) > 40:
            raise ValueError("ISO timestamp required")
        try:
            stamp = datetime.fromisoformat(raw_time.replace("Z", "+00:00"))
            if previous is not None and stamp <= previous:
                raise ValueError("timestamps must increase strictly")
        except (ValueError, TypeError) as exc:
            raise ValueError("invalid, mixed-zone, duplicate or unordered timestamps") from exc
        values = []
        for key in ("open", "high", "low", "close"):
            value = bar.get(key)
            if type(value) not in (int, float) or not math.isfinite(value) or not 0 < value <= 1e12:
                raise ValueError("finite positive OHLC values required")
            values.append(float(value))
        o, h, l, c = values
        if l > min(o, c) or h < max(o, c) or l > h:
            raise ValueError("invalid OHLC envelope")
        previous = stamp
        times.append(raw_time)
        rows.append(values)
    if not EXECUTABLE.is_file():
        raise ChanEngineError("local Chan engine not built; run scripts/build-chan-engine.ps1")
    payload = profile + "\n" + "\n".join(f"{r[1]:.17g} {r[2]:.17g}" for r in rows) + "\n"
    try:
        result = subprocess.run(
            [str(EXECUTABLE)], input=payload, capture_output=True, text=True,
            encoding="utf-8", timeout=8, check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired as exc:
        raise ChanEngineError("local Chan calculation timed out") from exc
    except OSError as exc:
        raise ChanEngineError("local Chan executable could not start") from exc
    if result.returncode:
        raise ChanEngineError("local Chan calculation failed")
    try:
        data = json.loads(result.stdout)
        if (data.get("schemaVersion") != 1 or data.get("commit") != COMMIT
                or data.get("engine") != ENGINE or data.get("profile") != profile
                or data.get("barsUsed") != len(rows) or data.get("evaluatedIndex") != len(rows) - 1
                or data.get("confirmationTiming") != "not_provided"
                or data.get("mayRevise") is not True or data.get("tradeSignals") != []):
            raise ValueError("incompatible engine output")
        for key in ("strokes", "segments", "bigSegments", "superiorSegments", "upstreamCenters"):
            for item in data[key]:
                start, end = item["startIndex"], item["endIndex"]
                if type(start) is not int or type(end) is not int or not 0 <= start < end < len(times):
                    raise ValueError("engine index outside prefix")
                item["startTime"], item["endTime"] = times[start], times[end]
        for item in data["fractals"]:
            index = item["index"]
            if type(index) is not int or not 0 <= index < len(times):
                raise ValueError("fractal outside prefix")
            item["time"] = times[index]
        data["authorMarkers"] = normalize_engine_markers(data, rows, times)
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise ChanEngineError("invalid local Chan output") from exc
    data["evaluatedAt"] = times[-1]
    data["inputHash"] = hashlib.sha256(json.dumps(
        {"time": times, "ohlc": rows}, separators=(",", ":")).encode()).hexdigest()
    data["warnings"] = [
        "当前前缀结构快照；末端和历史结构均可能随新数据修正，不提供首次确认时间。",
        "extensions-off 仅关闭 Case3/Case4，不等于严格缠论。",
        "upstreamCenters 按作者规则每高级段仅取首个区域，单反向段和不重叠回退不应称作标准中枢。",
        "作者二/三买卖点为当前前缀的未联合过滤候选；三类只比较回试终点，不证明回试内部从未进入区域。",
        "候选点不是交易动作；未接入鲸小财自动动作、QMT 或墨水屏推送。",
    ]
    return data


def calculate_frame(body):
    """Read-only UI calculation of two adjacent CLOSED prefixes; bounded work."""
    if not isinstance(body, dict):
        raise ValueError("缠论请求必须是对象")
    if set(body) - {"bars", "profile"}:
        raise ValueError("缠论接口仅接收 K 线与规则配置")
    if not _FRAME_SLOTS.acquire(blocking=False):
        raise ChanEngineError("缠论计算繁忙，请稍后重试")
    try:
        bars = body.get("bars")
        profile = body.get("profile", "upstream-default")
        # This endpoint accepts explicitly closed bars only. The market UI
        # conservatively drops its last observation BEFORE sending the request.
        if not isinstance(bars, list) or any(
                not isinstance(bar, dict) or bar.get("closed") is not True for bar in bars):
            raise ValueError("请仅传入已闭合的 K 线")
        current = calculate(bars, profile=profile)
        previous = calculate(bars[:-1], profile=profile) if len(bars) > 3 else None
        return {"current": current, "previous": previous}
    finally:
        _FRAME_SLOTS.release()
