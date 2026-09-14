"""Author marker transport checks; no provider, account, model or trading I/O."""
import copy
from datetime import date, timedelta
import json
import math
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

import chan_engine as engine


KINDS = ("second_buy", "second_sell", "third_buy", "third_sell")


def sample(count=12, *, sell=False):
    bars = [{"time": (date(2026, 1, 1) + timedelta(days=i)).isoformat(),
             "open": 100, "close": 100, "low": 90, "high": 110, "closed": True}
            for i in range(count)]
    if count > 8:
        price = 80 if sell else 120
        bars[7].update(low=70, high=130)
        bars[8].update(open=price, close=price, low=price - 2, high=price + 2)
    return bars


def raw_snapshot(kind="second_buy", *, count=12, profile="upstream-default"):
    """Valid transport fixture, not a claim these hand-made tiers were inferred."""
    sell = kind.endswith("sell")
    price = 80 if sell else 120
    edge = {"startIndex": 0, "endIndex": 7, "startPrice": 102,
            "endPrice": 98, "isUp": False, "childStart": 0, "childEnd": 0}
    endpoint = {"startIndex": 7, "endIndex": 8, "startPrice": price - 5 if sell else price + 5,
                "endPrice": price, "isUp": sell, "childStart": 1, "childEnd": 1}
    third = kind.startswith("third")
    return {"schemaVersion": 1, "engine": engine.ENGINE, "commit": engine.COMMIT,
            "profile": profile, "barsUsed": count, "evaluatedIndex": count - 1,
            "confirmationTiming": "not_provided", "mayRevise": True,
            "mergedCount": count, "fractals": [], "strokes": [edge, endpoint],
            "segments": [copy.deepcopy(edge)], "bigSegments": [copy.deepcopy(edge)],
            "superiorSegments": [copy.deepcopy(edge)],
            "upstreamCenters": [{"parentIndex": 0, "startIndex": 1, "endIndex": 6,
                                 "zd": 95, "zg": 105, "dd": 90, "gg": 110,
                                 "construction": "reverse_pair_overlap"}],
            "tradeSignals": [], "markerSchemaVersion": 1,
            "authorMarkers": [{"kind": kind, "side": "sell" if sell else "buy",
                               "index": 8, "price": (price + 2 if sell else price - 2) if third else price,
                               "priceBasis": ("bar_high" if sell else "bar_low") if third else "stroke_endpoint",
                               "parentCenterIndex": 0 if third else None,
                               "parentSupIndex": 0 if third else None, "filterApplied": False}]}


class AuthorMarkerTransportTests(unittest.TestCase):
    def calculate_mock(self, data, bars=None, **kwargs):
        if bars is None:
            markers = data.get("authorMarkers")
            first = markers[0] if isinstance(markers, list) and markers and isinstance(markers[0], dict) else {}
            bars = sample(sell=first.get("kind", "").endswith("sell") if isinstance(first.get("kind"), str) else False)
        response = subprocess.CompletedProcess([], 0, stdout=json.dumps(data), stderr="")
        with patch.object(Path, "is_file", return_value=True), \
                patch.object(engine.subprocess, "run", return_value=response) as run:
            result = engine.calculate(bars, **kwargs)
            return result, run.call_args.kwargs["input"]

    def rejected(self, data, bars=None, **kwargs):
        with self.assertRaises(engine.ChanEngineError):
            self.calculate_mock(data, bars, **kwargs)

    def test_four_kinds_keep_location_separate_from_observation_and_unknown_confirmation(self):
        for kind in KINDS:
            with self.subTest(kind=kind):
                raw = raw_snapshot(kind)
                before = copy.deepcopy(raw)
                result, _ = self.calculate_mock(raw)
                marker = result["authorMarkers"][0]
                suffix = "0" if kind.startswith("third") else "none"
                self.assertEqual(marker["id"], f"author-{kind}-8-{suffix}")
                self.assertEqual(marker["date"], "2026-01-09")
                self.assertEqual(marker["observedAt"], "2026-01-12")
                self.assertIsNone(marker["confirmationAt"])
                self.assertIs(marker["mayRevise"], True)
                self.assertIs(marker["filterApplied"], False)
                self.assertEqual(result["tradeSignals"], [])
                if kind.startswith("third"):
                    self.assertEqual(marker["center"], {"fromIndex": 1, "toIndex": 6,
                                     "low": 95, "high": 105, "construction": "reverse_pair_overlap"})
                else:
                    self.assertIsNone(marker["center"])
                self.assertEqual(raw, before)

    def test_missing_or_wrong_marker_contract_fails_closed_even_when_list_empty(self):
        for key, values in {"markerSchemaVersion": [None, True, 0, 2, "1"],
                            "authorMarkers": [None, {}, "", True]}.items():
            for value in values:
                raw = raw_snapshot()
                raw[key] = value
                with self.subTest(key=key, value=value):
                    self.rejected(raw)
            raw = raw_snapshot()
            del raw[key]
            self.rejected(raw)

    def test_marker_indices_are_real_integers_inside_the_computed_prefix(self):
        for value in (-1, 12, 999, True, 8.0, "8", None):
            raw = raw_snapshot()
            raw["authorMarkers"][0]["index"] = value
            with self.subTest(index=value):
                self.rejected(raw)

    def test_marker_prices_are_finite_in_bar_and_match_declared_basis(self):
        for kind in KINDS:
            for value in (True, "120", None, float("nan"), float("inf"), -1, 500,
                          80.5 if kind.endswith("sell") else 120.5):
                raw = raw_snapshot(kind)
                raw["authorMarkers"][0]["price"] = value
                with self.subTest(kind=kind, price=value):
                    self.rejected(raw)

    def test_kind_side_basis_and_filter_are_a_fixed_contract(self):
        for kind in KINDS:
            raw = raw_snapshot(kind)
            marker = raw["authorMarkers"][0]
            invalid = {"kind": ["first_buy", "third_buy<script>", None],
                       "side": ["buy" if marker["side"] == "sell" else "sell", None],
                       "priceBasis": ["close", "bar_high" if marker["priceBasis"] != "bar_high" else "bar_low"],
                       "filterApplied": [True, 0, None]}
            for key, values in invalid.items():
                for value in values:
                    broken = copy.deepcopy(raw)
                    broken["authorMarkers"][0][key] = value
                    with self.subTest(kind=kind, key=key, value=value):
                        self.rejected(broken)

    def test_second_markers_require_a_matching_directional_stroke_endpoint(self):
        for kind in ("second_buy", "second_sell"):
            for mutation in ("missing", "direction", "location", "price"):
                raw = raw_snapshot(kind)
                if mutation == "missing":
                    raw["strokes"] = []
                elif mutation == "direction":
                    raw["strokes"][-1]["isUp"] = not raw["strokes"][-1]["isUp"]
                elif mutation == "location":
                    raw["strokes"][-1]["endIndex"] = 9
                else:
                    raw["strokes"][-1]["endPrice"] += .5
                with self.subTest(kind=kind, mutation=mutation):
                    self.rejected(raw)

    def test_wrong_parent_missing_parent_and_future_center_fail_closed(self):
        for kind in KINDS:
            values = (-1, 1, True, "0", None) if kind.startswith("third") else (-1, 0, 1, True, "0")
            for value in values:
                raw = raw_snapshot(kind)
                raw["authorMarkers"][0]["parentSupIndex"] = value
                with self.subTest(kind=kind, parent=value):
                    self.rejected(raw)
        for value in (-1, 1, True, "0", None):
            raw = raw_snapshot("third_buy")
            raw["authorMarkers"][0]["parentCenterIndex"] = value
            self.rejected(raw)
        raw = raw_snapshot("second_buy")
        raw["authorMarkers"][0]["parentCenterIndex"] = 0
        self.rejected(raw)
        raw = raw_snapshot("third_buy")
        raw["upstreamCenters"][0]["parentIndex"] = 1
        self.rejected(raw)
        raw = raw_snapshot("third_buy")
        raw["upstreamCenters"][0]["endIndex"] = 9
        self.rejected(raw)
        for key, value in (("zd", 80), ("zg", 120), ("zd", 105),
                           ("construction", "strict_center")):
            raw = raw_snapshot("third_buy")
            raw["upstreamCenters"][0][key] = value
            self.rejected(raw)

    def test_duplicates_and_untrusted_extra_fields_are_rejected(self):
        raw = raw_snapshot()
        raw["authorMarkers"].append(copy.deepcopy(raw["authorMarkers"][0]))
        self.rejected(raw)
        for key, value in (("actions", [{"type": "trade"}]), ("confirmationAt", "2026-01-09"),
                           ("id", "forged"), ("observedAt", "2026-01-09")):
            raw = raw_snapshot()
            raw["authorMarkers"][0][key] = value
            self.rejected(raw)
        for key in raw_snapshot()["authorMarkers"][0]:
            raw = raw_snapshot()
            del raw["authorMarkers"][0][key]
            self.rejected(raw)

    def test_prefix_does_not_read_future_and_observation_time_moves_not_location(self):
        raw = raw_snapshot(count=10)
        bars = sample()
        expected, payload = self.calculate_mock(raw, bars[:10])
        future = bars[:10] + [{"invalid": "future must remain unread"}, None]
        actual, future_payload = self.calculate_mock(raw, future, cutoff=9)
        self.assertEqual(actual, expected)
        self.assertEqual(payload, future_payload)
        self.assertEqual(actual["authorMarkers"][0]["observedAt"], "2026-01-10")
        later, _ = self.calculate_mock(raw_snapshot(), bars)
        self.assertEqual(later["authorMarkers"][0]["id"], actual["authorMarkers"][0]["id"])
        self.assertEqual(later["authorMarkers"][0]["date"], actual["authorMarkers"][0]["date"])
        self.assertEqual(later["authorMarkers"][0]["observedAt"], "2026-01-12")
        raw["authorMarkers"][0]["index"] = 10
        self.rejected(raw, future, cutoff=9)

    def test_empty_later_snapshot_withdraws_markers_without_retaining_cached_ids(self):
        first, _ = self.calculate_mock(raw_snapshot())
        empty = raw_snapshot()
        empty["authorMarkers"] = []
        second, _ = self.calculate_mock(empty, sample())
        self.assertEqual(len(first["authorMarkers"]), 1)
        self.assertEqual(second["authorMarkers"], [])


def pipeline_bars(count=2000):
    """Real full-pipeline fixture, independently provided by engine integration."""
    result = []
    for index in range(count):
        price = 60 + 8 * math.sin(index * .11) + 2 * math.sin(index * .8)
        result.append({"time": (date(2020, 1, 1) + timedelta(days=index)).isoformat(),
                       "open": price, "close": price, "high": price + 1,
                       "low": price - 1, "closed": True})
    return result


@unittest.skipUnless(engine.EXECUTABLE.is_file(), "build local marker-capable engine first")
class AuthorMarkerRealPipelineTests(unittest.TestCase):
    def test_real_ohlc_generates_nonempty_author_marker_with_native_endpoint_evidence(self):
        bars = pipeline_bars()
        result = engine.calculate(bars)
        self.assertEqual(result["markerSchemaVersion"], 1)
        self.assertEqual(len(result["authorMarkers"]), 1)
        marker = result["authorMarkers"][0]
        self.assertEqual((marker["kind"], marker["index"]), ("second_buy", 1757))
        self.assertAlmostEqual(marker["price"], 49.084018569069634, places=10)
        self.assertTrue(any(edge["endIndex"] == marker["index"]
                            and edge["endPrice"] == marker["price"] and edge["isUp"] is False
                            for edge in result["strokes"]))
        self.assertEqual(marker["date"], bars[1757]["time"])
        self.assertEqual(marker["observedAt"], bars[-1]["time"])
        self.assertIsNone(marker["confirmationAt"])
        self.assertIsNone(marker["parentSupIndex"])
        self.assertIsNone(marker["center"])
        self.assertEqual(result["tradeSignals"], [])

    def test_real_prefix_is_recomputed_and_unread_future_cannot_change_markers(self):
        bars = pipeline_bars()
        for cutoff in (1200, 1999):
            expected = engine.calculate(bars[:cutoff + 1])
            poisoned_future = copy.deepcopy(bars)
            poisoned_future[cutoff + 1:] = [{"not": "a bar"}, None]
            actual = engine.calculate(poisoned_future, cutoff=cutoff)
            self.assertEqual(actual, expected)
            for marker in actual["authorMarkers"]:
                self.assertLessEqual(marker["index"], cutoff)
                self.assertEqual(marker["observedAt"], bars[cutoff]["time"])
                self.assertIsNone(marker["confirmationAt"])


if __name__ == "__main__":
    unittest.main()
