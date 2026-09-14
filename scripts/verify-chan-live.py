"""Read-only live acceptance: loaded OHLC -> local Chan frame, no trade/AI APIs."""
import json
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8971"
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def call(path, payload=None):
    request = urllib.request.Request(BASE + path, headers={"Content-Type": "application/json"},
                                     data=None if payload is None else json.dumps(payload).encode())
    try:
        with opener.open(request, timeout=25) as response:
            body = json.load(response)
    except urllib.error.HTTPError as error:
        print(json.dumps({"path": path, "status": error.code,
                          "error": error.read(2000).decode("utf-8", "replace")}), flush=True)
        raise
    assert body.get("ok") is True, body.get("error")
    return body["data"]


def check_frame(frame, bars):
    current, previous = frame["current"], frame["previous"]
    assert current["barsUsed"] == len(bars)
    assert current["evaluatedAt"] == bars[-1]["time"]
    assert previous["barsUsed"] == len(bars) - 1
    assert previous["evaluatedAt"] == bars[-2]["time"]
    for result in (current, previous):
        assert result["tradeSignals"] == []
        assert result["confirmationTiming"] == "not_provided"
        assert result["mayRevise"] is True
        for key in ("strokes", "segments", "bigSegments", "superiorSegments", "upstreamCenters"):
            for edge in result[key]:
                assert 0 <= edge["startIndex"] < edge["endIndex"] < result["barsUsed"]


def main():
    health = call("/api/health")
    print(json.dumps({"health": True, "version": health.get("version")}), flush=True)
    for period, adjustment, n in ((101, 1, 320), (101, 0, 320), (102, 1, 200), (103, 1, 120)):
        started = time.monotonic()
        data = call(f"/api/kline?code=601138&klt={period}&fqt={adjustment}&n={n}")
        rows = data["rows"]
        assert len(rows) >= 5, "insufficient loaded sample"
        bars = [{"time": r["date"], "open": r["open"], "high": r["high"],
                 "low": r["low"], "close": r["close"], "closed": True} for r in rows[:-1]]
        for profile in ("upstream-default", "extensions-off"):
            frame = call("/api/chan/frame", {"bars": bars, "profile": profile})
            check_frame(frame, bars)
            cutoff = max(4, len(bars) // 2)
            historical = call("/api/chan/frame", {"bars": bars[:cutoff], "profile": profile})
            check_frame(historical, bars[:cutoff])
            repeated = call("/api/chan/frame", {"bars": bars[:cutoff], "profile": profile})
            assert historical == repeated, "prefix calculation not deterministic"
            current = frame["current"]
            print(json.dumps({"code": "601138", "period": period, "adjustment": adjustment,
                              "profile": profile, "loadedBars": len(rows),
                              "evaluatedAt": current["evaluatedAt"],
                              "strokes": len(current["strokes"]), "segments": len(current["segments"]),
                              "bigSegments": len(current["bigSegments"]),
                              "historicalBars": cutoff, "deterministic": True,
                              "elapsedSeconds": round(time.monotonic() - started, 2)}), flush=True)
    try:
        call("/api/chan/frame", {"bars": bars, "account": "forbidden"})
        raise AssertionError("unexpected extra-authority acceptance")
    except urllib.error.HTTPError as error:
        assert error.code == 409
    print("PASS: 8 live configurations, 24 frame requests, extra-authority rejection", flush=True)


if __name__ == "__main__":
    main()
