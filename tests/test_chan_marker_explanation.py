"""Frozen author-point explanations: backend contract, not algorithm certification."""
import copy
from contextlib import ExitStack
from datetime import date, timedelta
import json
from pathlib import Path
import socket
import subprocess
import unittest
from unittest.mock import patch
import urllib.request

from chan_explanation import (build_explanation_messages, complete_harness_explanation,
                              prepare_harness_explanation, validate_snapshot)


def snapshot(kind="third_buy", *, empty=False, trade=False):
    bars = [{"date": (date(2026, 1, 1) + timedelta(days=i)).isoformat(),
             "open": 100, "close": 100, "low": 90, "high": 110} for i in range(12)]
    sell, third = kind.endswith("sell"), kind.startswith("third")
    price = 80 if sell else 120
    bars[8].update(open=price, close=price, low=price - 2, high=price + 2)
    parent = 0 if third else None
    identifier = f"author-{kind}-8-{parent if parent is not None else 'none'}"
    marker = {"id": identifier, "kind": kind, "side": "sell" if sell else "buy",
              "index": 8, "date": bars[8]["date"],
              "price": (price + 2 if sell else price - 2) if third else price,
              "priceBasis": ("bar_high" if sell else "bar_low") if third else "stroke_endpoint",
              "parentCenterIndex": parent, "parentSupIndex": parent,
              "filterApplied": False, "observedAt": bars[-1]["date"],
              "confirmationAt": None, "mayRevise": True,
              "center": {"fromIndex": 1, "toIndex": 6, "low": 95, "high": 105,
                         "construction": "reverse_pair_overlap"} if third else None}
    selected = None if empty else identifier
    context = {"code": "601138", "name": "工业富联", "period": "日K", "adjustment": "前复权",
               "firstDate": bars[0]["date"], "evaluatedDate": bars[-1]["date"],
               "excludedLastDate": "2026-01-13", "replay": True, "engine": "upstream",
               "profile": "upstream-default", "version": "27cf32b-marker-v1",
               "mode": "author-points", "selectedMarkerId": selected}
    if trade:
        context["intent"] = "trade_scenarios"
    return {"schemaVersion": 1, "context": context, "bars": bars,
            "layers": {key: [] for key in ("fractals", "strokes", "segments", "zones")},
            "markerStudy": {"schemaVersion": 1, "ruleVersion": "upstream-markers-v1",
                            "selectedMarkerId": selected, "markers": [] if empty else [marker]}}


def request(data=None):
    return {"snapshot": data if data is not None else snapshot(), "question": "解释所选作者候选点",
            "confirmed": True, "requestId": "marker-test-request-001"}


def answer(trade=False):
    result = {"summary": "所选点属于作者当前快照候选，未经独立核验。",
              "observations": ["标记位置不等于首次可确认时间。"],
              "nextChecks": ["下一前缀再检查是否修改或撤回。"], "limits": ["样本与规则范围有限。"]}
    if trade:
        result["scenarios"] = [{"side": "buy", "title": "条件推演示例", "priceZone": "待核验区域",
                                "trigger": "后续独立证据满足时再研究", "invalidation": "区域被重新进入",
                                "basis": "仅为模型推演，不是引擎认证", "confidence": "low"}]
    return result


def completion(body, prepared=None, reply=None):
    prepared = prepared or prepare_harness_explanation(body)
    return {"snapshot": copy.deepcopy(body["snapshot"]), "question": body["question"],
            "requestId": body["requestId"], "snapshotId": prepared["snapshotId"],
            "reply": json.dumps(reply or answer(body["snapshot"]["context"].get("intent") == "trade_scenarios"),
                                ensure_ascii=False),
            "sessionId": "marker-isolated-session-001", "model": "synthetic-harness-model"}


class MarkerExplanationContractTests(unittest.TestCase):
    def reject_snapshot(self, data):
        # Both the core validator and actual Harness preparation must reject;
        # no frontend, engine call or browser guard participates in this check.
        for entry in (validate_snapshot, lambda value: prepare_harness_explanation(request(value))):
            with self.assertRaises(ValueError):
                entry(data)

    def test_four_author_types_round_trip_under_both_explicit_intents(self):
        for kind in ("second_buy", "second_sell", "third_buy", "third_sell"):
            for trade in (False, True):
                with self.subTest(kind=kind, trade=trade):
                    body = request(snapshot(kind, trade=trade))
                    before = copy.deepcopy(body)
                    prepared = prepare_harness_explanation(body)
                    returned = complete_harness_explanation(completion(body, prepared))
                    self.assertEqual(returned["context"], body["snapshot"]["context"])
                    self.assertEqual(returned["snapshotId"], prepared["snapshotId"])
                    self.assertEqual(returned["answer"], answer(trade))
                    self.assertTrue(returned["unverified"])
                    self.assertFalse(returned["historyIncluded"])
                    self.assertEqual(returned["transport"], "harness")
                    self.assertNotIn("actions", returned)
                    self.assertEqual(body, before)

    def test_prepare_complete_are_pure_without_files_processes_network_or_accounts(self):
        body = request()
        with ExitStack() as stack:
            forbidden = [stack.enter_context(patch.object(owner, name, side_effect=AssertionError(name)))
                         for owner, name in ((subprocess, "run"), (urllib.request, "urlopen"),
                                             (socket, "create_connection"), (Path, "read_text"),
                                             (Path, "read_bytes"))]
            prepared = prepare_harness_explanation(body)
            complete_harness_explanation(completion(body, prepared))
            for guard in forbidden:
                guard.assert_not_called()

    def test_marker_study_fields_version_and_single_selection_are_strict(self):
        for key, value in (("schemaVersion", True), ("schemaVersion", 2),
                           ("ruleVersion", "strict-v1"), ("actions", []), ("markers", {})):
            data = snapshot()
            data["markerStudy"][key] = value
            self.reject_snapshot(data)
        for key in snapshot()["markerStudy"]:
            data = snapshot()
            del data["markerStudy"][key]
            self.reject_snapshot(data)
        data = snapshot()
        del data["markerStudy"]
        self.reject_snapshot(data)
        data = snapshot()
        data["markerStudy"]["markers"] *= 2
        self.reject_snapshot(data)

    def test_only_matching_selected_point_or_explicit_empty_is_accepted(self):
        data = snapshot(empty=True)
        self.assertEqual(validate_snapshot(data), data)
        for trade in (False, True):
            body = request(snapshot(empty=True, trade=trade))
            self.assertTrue(complete_harness_explanation(completion(body))["unverified"])
        mutations = (
            lambda d: d["context"].update(selectedMarkerId=None),
            lambda d: d["context"].pop("selectedMarkerId"),
            lambda d: d["context"].update(selectedMarkerId="author-third_buy-9-0"),
            lambda d: d["markerStudy"].update(selectedMarkerId=None),
            lambda d: d["markerStudy"].update(selectedMarkerId="author-third_sell-8-0"),
            lambda d: d["markerStudy"].update(markers=[]),
            lambda d: d["markerStudy"]["markers"][0].update(id="author-third_sell-8-0"),
        )
        for mutate in mutations:
            data = snapshot()
            mutate(data)
            self.reject_snapshot(data)
        data = snapshot(empty=True)
        data["markerStudy"]["markers"] = snapshot()["markerStudy"]["markers"]
        self.reject_snapshot(data)

    def test_local_wrong_mode_and_cross_layer_payloads_are_rejected(self):
        for mode in ("all", "recent", "segments", "centers", "off"):
            data = snapshot()
            data["context"]["mode"] = mode
            self.reject_snapshot(data)
        data = snapshot()
        data["context"].update(engine="local", profile="local")
        self.reject_snapshot(data)
        for key in data["layers"]:
            data = snapshot()
            data["layers"][key] = [{}]
            self.reject_snapshot(data)
        data = snapshot()
        data["centerStudy"] = {}
        self.reject_snapshot(data)

    def test_future_locations_fabricated_clocks_filters_and_extra_fields_are_rejected(self):
        for key, values in {
            "index": [-1, 12, True, "8"], "date": ["2026-01-08", "2026-01-13"],
            "observedAt": ["2026-01-09", "2026-01-13"],
            "confirmationAt": ["2026-01-09", "2026-01-13"],
            "mayRevise": [False, 1], "filterApplied": [True, 0], "actions": [[]],
        }.items():
            for value in values:
                data = snapshot()
                data["markerStudy"]["markers"][0][key] = value
                with self.subTest(key=key, value=value):
                    self.reject_snapshot(data)
        for key in snapshot()["markerStudy"]["markers"][0]:
            data = snapshot()
            del data["markerStudy"]["markers"][0][key]
            self.reject_snapshot(data)

    def test_parent_center_and_price_evidence_contract_is_validated_server_side(self):
        for key, values in {"parentCenterIndex": [-1, 5000, True, None],
                            "parentSupIndex": [-1, 5000, True, None],
                            "side": ["sell"], "priceBasis": ["bar_high", "close"],
                            "price": [float("nan"), True, 999, 119], "center": [None, {}]}.items():
            for value in values:
                data = snapshot()
                data["markerStudy"]["markers"][0][key] = value
                with self.subTest(key=key, value=value):
                    self.reject_snapshot(data)
        for key, value in (("fromIndex", -1), ("toIndex", 8), ("toIndex", 12),
                           ("low", 80), ("high", 120), ("low", 105),
                           ("construction", "strict"), ("confirmationAt", "2026-01-09")):
            data = snapshot()
            data["markerStudy"]["markers"][0]["center"][key] = value
            self.reject_snapshot(data)
        for key, value in (("parentCenterIndex", 0), ("parentSupIndex", 0), ("center", {}),
                           ("priceBasis", "bar_low"), ("side", "sell")):
            data = snapshot("second_buy")
            data["markerStudy"]["markers"][0][key] = value
            self.reject_snapshot(data)
        # Frozen snapshots deliberately cannot re-run or certify the source
        # engine's unprovided A/B/C chain or full second-marker stroke sequence.

    def test_snapshot_hash_changes_with_kind_profile_intent_and_selected_point(self):
        baseline = request(snapshot("second_buy"))
        prepared = prepare_harness_explanation(baseline)
        changed = []
        other_kind = copy.deepcopy(baseline)
        marker = other_kind["snapshot"]["markerStudy"]["markers"][0]
        marker.update(kind="second_sell", side="sell", id="author-second_sell-8-none")
        other_kind["snapshot"]["context"]["selectedMarkerId"] = marker["id"]
        other_kind["snapshot"]["markerStudy"]["selectedMarkerId"] = marker["id"]
        changed.append(other_kind)
        profile = copy.deepcopy(baseline)
        profile["snapshot"]["context"]["profile"] = "extensions-off"
        changed.append(profile)
        intent = copy.deepcopy(baseline)
        intent["snapshot"]["context"]["intent"] = "trade_scenarios"
        changed.append(intent)
        selection = copy.deepcopy(baseline)
        marker = selection["snapshot"]["markerStudy"]["markers"][0]
        marker.update(index=9, date="2026-01-10", price=100, id="author-second_buy-9-none")
        selection["snapshot"]["context"]["selectedMarkerId"] = marker["id"]
        selection["snapshot"]["markerStudy"]["selectedMarkerId"] = marker["id"]
        changed.append(selection)
        for body in changed:
            newer = prepare_harness_explanation(body)
            self.assertNotEqual(newer["snapshotId"], prepared["snapshotId"])
            with self.assertRaisesRegex(ValueError, "不匹配"):
                complete_harness_explanation(completion(body, prepared))
        self.assertEqual(prepare_harness_explanation(copy.deepcopy(baseline))["snapshotId"], prepared["snapshotId"])

    def test_two_answer_schemas_cannot_be_cross_filled_or_carry_actions(self):
        for trade in (False, True):
            body = request(snapshot(trade=trade))
            wrong_intent = answer(not trade)
            with self.assertRaises(ValueError):
                complete_harness_explanation(completion(body, reply=wrong_intent))
            active = answer(trade)
            active["actions"] = [{"type": "trade"}]
            with self.assertRaises(ValueError):
                complete_harness_explanation(completion(body, reply=active))

    def test_prompt_transports_only_selected_marker_and_never_denies_native_result(self):
        for trade in (False, True):
            data = snapshot(trade=trade)
            for index in range(len(data["bars"]), 120):
                data["bars"].append({"date": (date(2026, 1, 1) + timedelta(days=index)).isoformat(),
                                      "open": 100, "close": 100, "low": 90, "high": 110})
            data["context"]["evaluatedDate"] = data["bars"][-1]["date"]
            data["context"]["excludedLastDate"] = (date(2026, 1, 1) + timedelta(days=120)).isoformat()
            data["markerStudy"]["markers"][0]["observedAt"] = data["context"]["evaluatedDate"]
            messages = build_explanation_messages(data)
            system, payload = messages[0]["content"], json.loads(messages[1]["content"])
            self.assertEqual(len(payload["markerStudy"]["markers"]), 1)
            self.assertEqual(payload["markerStudy"]["selectedMarkerId"], data["context"]["selectedMarkerId"])
            self.assertEqual(len(payload["bars"]), 90 if trade else 8)
            self.assertTrue(payload["sample"]["truncated"])
            self.assertNotIn("2026-01-09", [bar["date"] for bar in payload["bars"]])
            self.assertEqual(payload["markerStudy"]["markers"][0]["date"], "2026-01-09")
            self.assertEqual(payload["markerStudy"]["markers"][0]["center"]["geometryDates"],
                             {"from": "2026-01-02", "to": "2026-01-07"})
            self.assertIn("未知首次可知时点", system)
            self.assertIn("不证明整个回试过程从未进入区域", system)
            self.assertIn("没有可靠的父级和 A/B/C 比较链", system)
            self.assertNotIn("没有背驰或买卖点计算。", system)
        empty_messages = build_explanation_messages(snapshot(empty=True))
        self.assertEqual(json.loads(empty_messages[1]["content"])["markerStudy"]["markers"], [])

    def test_ordinary_snapshot_old_contract_still_round_trips_without_marker_study(self):
        data = snapshot()
        del data["markerStudy"]
        del data["context"]["selectedMarkerId"]
        data["context"]["mode"] = "segments"
        self.assertEqual(validate_snapshot(data), data)
        body = request(data)
        returned = complete_harness_explanation(completion(body))
        self.assertEqual(returned["context"], data["context"])
        self.assertNotIn("markerStudy", json.loads(build_explanation_messages(data)[1]["content"]))


if __name__ == "__main__":
    unittest.main()
