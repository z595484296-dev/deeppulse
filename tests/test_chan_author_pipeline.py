"""Synthetic OHLC -> actual pinned Rust executable -> Python normalization.

No hand-built strokes/segments, mocked engine output, market fetches, AI or
trades. These fixtures test the author's implementation, not investment merit
or certification of a complete strict Chan system.
"""
import copy
from datetime import date, timedelta
import math
import unittest

import chan_engine as engine


def synthetic_bars(family, count=None):
    """Two bounded deterministic waves; every returned OHLC is explicitly closed."""
    if family not in ("second", "third"):
        raise ValueError("unknown synthetic fixture")
    count = count if count is not None else (2000 if family == "second" else 2105)
    result = []
    for index in range(count):
        center = 60 + 8 * math.sin(.11 * index) + 2 * math.sin(.8 * index)
        if family == "third":
            center += 140 + .03 * index + 8 * math.sin(.017 * index)
        result.append({"time": (date(2015, 1, 1) + timedelta(days=index)).isoformat(),
                       "open": center, "close": center, "low": center - 1,
                       "high": center + 1, "closed": True})
    return result


def reflect(bars, total):
    return [{**bar, "open": total - bar["open"], "close": total - bar["close"],
             "low": total - bar["high"], "high": total - bar["low"]} for bar in bars]


def markers_at(result, kind, index):
    return [marker for marker in result["authorMarkers"] if marker["kind"] == kind and marker["index"] == index]


@unittest.skipUnless(engine.EXECUTABLE.is_file(), "build the pinned marker-capable Rust engine first")
class AuthorPipelineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bars, cls.results = {}, {}
        for family, total in (("second", 120), ("third", 600)):
            normal = synthetic_bars(family)
            for sell, bars in ((False, normal), (True, reflect(normal, total))):
                key = f"{family}_{'sell' if sell else 'buy'}"
                cls.bars[key] = bars
                cls.results[key] = engine.calculate(bars, profile="upstream-default")

    def test_all_four_types_are_nonempty_actual_ohlc_pipeline_results(self):
        for kind, result in self.results.items():
            with self.subTest(kind=kind):
                index = 1757 if kind.startswith("second") else 2103
                self.assertEqual(len(result["authorMarkers"]), 1)
                self.assertEqual(len(markers_at(result, kind, index)), 1)
                marker = result["authorMarkers"][0]
                bars = self.bars[kind]
                self.assertEqual(result["commit"], engine.COMMIT)
                self.assertEqual(result["markerSchemaVersion"], 1)
                self.assertEqual(marker["date"], bars[index]["time"])
                self.assertEqual(marker["observedAt"], bars[-1]["time"])
                self.assertNotEqual(marker["date"], marker["observedAt"])
                self.assertIsNone(marker["confirmationAt"])
                self.assertIs(marker["mayRevise"], True)
                self.assertIs(marker["filterApplied"], False)
                self.assertEqual(result["tradeSignals"], [])
                if kind.startswith("second"):
                    self.assertIsNone(marker["center"])
                    self.assertIsNone(marker["parentSupIndex"])
                    self.assertTrue(any(edge["endIndex"] == index and edge["endPrice"] == marker["price"]
                                        and edge["isUp"] is kind.endswith("sell") for edge in result["strokes"]))
                else:
                    self.assertEqual(marker["center"]["construction"], "reverse_pair_overlap")
                    self.assertEqual((marker["center"]["fromIndex"], marker["center"]["toIndex"]), (874, 1757))
                    basis = "high" if kind.endswith("sell") else "low"
                    self.assertEqual(marker["price"], bars[index][basis])
        self.assertAlmostEqual(self.results["second_buy"]["authorMarkers"][0]["price"], 49.084018569069634, places=10)
        self.assertAlmostEqual(self.results["third_buy"]["authorMarkers"][0]["price"], 245.36360099130874, places=10)

    def test_reflection_preserves_locations_and_swaps_sides_and_price_bounds(self):
        for family, total in (("second", 120), ("third", 600)):
            buy = self.results[f"{family}_buy"]["authorMarkers"][0]
            sell = self.results[f"{family}_sell"]["authorMarkers"][0]
            self.assertEqual(buy["index"], sell["index"])
            self.assertEqual(buy["date"], sell["date"])
            self.assertEqual(buy["observedAt"], sell["observedAt"])
            self.assertAlmostEqual(sell["price"], total - buy["price"], places=10)
            self.assertEqual((buy["side"], sell["side"]), ("buy", "sell"))
            if family == "third":
                self.assertAlmostEqual(sell["center"]["low"], total - buy["center"]["high"], places=10)
                self.assertAlmostEqual(sell["center"]["high"], total - buy["center"]["low"], places=10)
                self.assertEqual(buy["center"]["construction"], sell["center"]["construction"])

    def test_second_type_strict_equalities_on_real_ohlc_and_mirror(self):
        source = self.bars["second_buy"]
        # These are fixture landmarks read from the actual native hierarchy,
        # not fabricated marker parent metadata. The full hierarchy is rebuilt
        # after each OHLC edit and may itself change at the boundary.
        result = self.results["second_buy"]
        self.assertTrue(any(s["endIndex"] == 1129 and s["isUp"] is False for s in result["superiorSegments"]))
        self.assertTrue(any(s["endIndex"] == 756 and s["isUp"] is True for s in result["bigSegments"]))
        comparisons = ((1757, "low", source[1129]["low"]),   # D > B
                       (1557, "high", source[756]["high"]))  # C > A
        for location, field, boundary in comparisons:
            for distance in (.0001, 0, -.0001):
                edited = copy.deepcopy(source)
                edited[location][field] = boundary + distance
                for sell, bars in ((False, edited), (True, reflect(edited, 120))):
                    kind = "second_sell" if sell else "second_buy"
                    with self.subTest(field=field, distance=distance, kind=kind):
                        output = engine.calculate(bars)
                        self.assertEqual(bool(markers_at(output, kind, 1757)), distance > 0)
                        # Other new marks are allowed: a full rebuild can
                        # withdraw this point while creating a different one.

    def test_third_type_strict_equalities_recompute_real_regions_and_markers(self):
        for kind in ("third_buy", "third_sell"):
            original = self.results[kind]["authorMarkers"][0]
            buy = kind.endswith("buy")
            boundary = original["center"]["high" if buy else "low"]
            for distance in (.001, 0, -.001):
                bars = copy.deepcopy(self.bars[kind])
                bars[2103]["low" if buy else "high"] = boundary + distance if buy else boundary - distance
                with self.subTest(kind=kind, distance=distance):
                    result = engine.calculate(bars)
                    self.assertEqual(bool(markers_at(result, kind, 2103)), distance > 0)
                    native = result["upstreamCenters"][0]
                    self.assertAlmostEqual(native["zd"], original["center"]["low"], places=10)
                    self.assertAlmostEqual(native["zg"], original["center"]["high"], places=10)
                    # Native region end/outer range may extend at equality;
                    # do not retain a frozen region and pretend this is a full run.

    def test_third_type_actual_prefix_revises_2095_to_2103_and_backward_replay_restores_it(self):
        for kind in ("third_buy", "third_sell"):
            bars = self.bars[kind]
            before_input = copy.deepcopy(bars)
            previous = engine.calculate(bars[:2104])
            current = engine.calculate(bars)
            self.assertEqual([m["index"] for m in previous["authorMarkers"]], [2095])
            self.assertEqual([m["index"] for m in current["authorMarkers"]], [2103])
            self.assertEqual(previous["authorMarkers"][0]["kind"], kind)
            self.assertFalse(set(m["id"] for m in previous["authorMarkers"])
                             & set(m["id"] for m in current["authorMarkers"]))
            self.assertEqual(engine.calculate(bars[:2104]), previous)
            self.assertEqual(engine.calculate(bars), current)
            self.assertEqual(bars, before_input)

    def test_second_type_location_is_not_the_first_observed_prefix_time(self):
        for kind in ("second_buy", "second_sell"):
            bars = self.bars[kind]
            previous = engine.calculate(bars[:1758])
            current = engine.calculate(bars[:1759])
            self.assertFalse(markers_at(previous, kind, 1757))
            marker = markers_at(current, kind, 1757)[0]
            self.assertEqual(marker["date"], bars[1757]["time"])
            self.assertEqual(marker["observedAt"], bars[1758]["time"])
            self.assertIsNone(marker["confirmationAt"])
            # This synthetic scan proves these prefixes differ; it does not
            # manufacture an original author confirmationAt field.

    def test_all_four_types_ignore_poisoned_future_and_unclosed_tail(self):
        for kind, source in self.bars.items():
            for cutoff in (1200, len(source) - 2, len(source) - 1):
                with self.subTest(kind=kind, cutoff=cutoff):
                    expected = engine.calculate(source[:cutoff + 1])
                    poisoned = copy.deepcopy(source[:cutoff + 1]) + [{"invalid": "unread future"}, None]
                    self.assertEqual(engine.calculate(poisoned, cutoff=cutoff), expected)
                    for marker in expected["authorMarkers"]:
                        self.assertLessEqual(marker["index"], cutoff)
                        self.assertEqual(marker["observedAt"], source[cutoff]["time"])
            unclosed = copy.deepcopy(source)
            unclosed[-1]["closed"] = False
            self.assertEqual(engine.calculate(unclosed), engine.calculate(source[:-1]))


if __name__ == "__main__":
    unittest.main()
