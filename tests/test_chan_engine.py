import copy
from datetime import date, timedelta
import json
import math
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

import chan_engine as engine


def sample(count=240):
    bars = []
    for i in range(count):
        center = 60 + 8 * math.sin(i * .11) + 2 * math.sin(i * .8)
        bars.append({"time": (date(2024, 1, 1) + timedelta(days=i)).isoformat(),
                     "open": center, "high": center + 1, "low": center - 1, "close": center})
    return bars


class ChanInputTests(unittest.TestCase):
    def test_frame_rejects_extra_authority_unclosed_bars_and_busy(self):
        closed = [dict(bar, closed=True) for bar in sample(5)]
        for body in ([], {"bars":closed,"account":"not-allowed"}, {"bars":sample(5)}):
            with self.assertRaises(ValueError):
                engine.calculate_frame(body)
        with patch.object(engine._FRAME_SLOTS, "acquire", return_value=False):
            with self.assertRaises(engine.ChanEngineError):
                engine.calculate_frame({"bars":closed})

    def test_frame_calculates_adjacent_prefix_and_releases_slot_after_error(self):
        bars = [dict(bar, closed=True) for bar in sample(5)]
        with patch.object(engine, "calculate", side_effect=[{"n":5},{"n":4}]) as calculate:
            self.assertEqual(engine.calculate_frame({"bars":bars}), {"current":{"n":5},"previous":{"n":4}})
            self.assertEqual([len(call.args[0]) for call in calculate.call_args_list],[5,4])
        with patch.object(engine, "calculate", side_effect=ValueError("invalid")):
            with self.assertRaises(ValueError):
                engine.calculate_frame({"bars":bars})
        self.assertTrue(engine._FRAME_SLOTS.acquire(blocking=False))
        self.assertTrue(engine._FRAME_SLOTS.acquire(blocking=False))
        engine._FRAME_SLOTS.release()
        engine._FRAME_SLOTS.release()

    def test_invalid_data_never_starts_process(self):
        invalid = []
        for field, value in (("high", float("nan")), ("low", -1), ("open", True),
                             ("close", 100000), ("time", "bad"), ("closed", False)):
            bars = sample(5)
            bars[1][field] = value
            invalid.append(bars)
        for bars in (sample(2), sample(5001)):
            invalid.append(bars)
        bars = sample(5)
        bars[1]["time"] = bars[0]["time"]
        invalid.append(bars)
        with patch.object(engine.subprocess, "run") as run:
            for bars in invalid:
                with self.assertRaises(ValueError):
                    engine.calculate(bars)
            for kwargs in ({"profile": "strict"}, {"cutoff": True}, {"cutoff": 1}, {"cutoff": 9}):
                with self.assertRaises(ValueError):
                    engine.calculate(sample(5), **kwargs)
            run.assert_not_called()

    def test_missing_engine_is_explicit(self):
        with patch.object(engine, "EXECUTABLE", Path("does-not-exist.exe")):
            self.assertFalse(engine.status()["available"])
            with self.assertRaises(engine.ChanEngineError):
                engine.calculate(sample(5))

    def test_process_failure_timeout_and_bad_output_fail_closed(self):
        with patch.object(Path, "is_file", return_value=True):
            for output in ("not-json", "{}", "[]"):
                with patch.object(engine.subprocess, "run", return_value=subprocess.CompletedProcess(
                        [], 0, stdout=output, stderr="")):
                    with self.assertRaises(engine.ChanEngineError):
                        engine.calculate(sample(5))
            with patch.object(engine.subprocess, "run", side_effect=subprocess.TimeoutExpired("engine", 8)):
                with self.assertRaises(engine.ChanEngineError):
                    engine.calculate(sample(5))


@unittest.skipUnless(engine.EXECUTABLE.is_file(), "build local engine first")
class ChanBinaryTests(unittest.TestCase):
    def test_both_profiles_real_binary(self):
        for profile in engine.PROFILES:
            result = engine.calculate(sample(), profile=profile)
            self.assertEqual(result["commit"], engine.COMMIT)
            self.assertGreater(len(result["strokes"]), 0)
            self.assertGreater(len(result["segments"]), 0)
            self.assertEqual(result["tradeSignals"], [])
            self.assertEqual(result["confirmationTiming"], "not_provided")
            self.assertTrue(result["mayRevise"])

    def test_every_prefix_is_independent_of_future(self):
        bars = sample(120)
        nonempty = 0
        for cutoff in range(20, 120, 3):
            actual = engine.calculate(bars, cutoff=cutoff)
            expected = engine.calculate(bars[:cutoff + 1])
            self.assertEqual(actual, expected)
            changed_future = copy.deepcopy(bars)
            for i in range(cutoff + 1, len(bars)):
                changed_future[i] = {"not": "even a valid future bar"}
            self.assertEqual(actual, engine.calculate(changed_future, cutoff=cutoff))
            nonempty += bool(actual["strokes"])
        self.assertGreater(nonempty, 10)

    def test_unclosed_tail_excluded_before_computation(self):
        bars = sample()
        bars[-1]["closed"] = False
        self.assertEqual(engine.calculate(bars), engine.calculate(bars[:-1]))

    def test_nested_layers_resolve_to_child_coordinates(self):
        result = engine.calculate(sample(2000))
        for key, child_key in (("segments", "strokes"), ("bigSegments", "segments"),
                               ("superiorSegments", "bigSegments")):
            self.assertTrue(result[key], key)
            for edge in result[key]:
                first = result[child_key][edge["childStart"]]
                last = result[child_key][edge["childEnd"]]
                self.assertEqual(edge["startIndex"], first["startIndex"])
                self.assertEqual(edge["endIndex"], last["endIndex"])
                self.assertEqual(edge["startPrice"], first["startPrice"])
                self.assertEqual(edge["endPrice"], last["endPrice"])

    def test_invalid_index_and_commit_are_rejected(self):
        result = engine.calculate(sample())
        for corrupt in ("commit", "index"):
            broken = copy.deepcopy(result)
            if corrupt == "commit":
                broken["commit"] = "unknown"
            else:
                broken["strokes"][0]["endIndex"] = 999999
            with patch.object(engine.subprocess, "run", return_value=subprocess.CompletedProcess(
                    [], 0, stdout=json.dumps(broken), stderr="")):
                with self.assertRaises(engine.ChanEngineError):
                    engine.calculate(sample())


if __name__ == "__main__":
    unittest.main()
