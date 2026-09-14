"""Bounded local-chain DTO checks, not independent certification of the engine."""
import re


def chain_start(value, bars):
    if not isinstance(value, str) or not re.fullmatch(r"stroke-chain-(0|[1-9][0-9]{0,3})", value):
        raise ValueError("invalid local chain identifier")
    index = int(value[len("stroke-chain-"):])
    if index >= len(bars):
        raise ValueError("chain start outside computed prefix")
    return index


def validate_chain_evidence(snapshot, bars, context, normalize_edge):
    required = context["engine"] == "local" and context["version"] == "chan-experimental-v5"
    enabled = required or "chains" in snapshot or "gaps" in snapshot
    if not enabled:
        return {}
    if context["engine"] != "local" or "chains" not in snapshot or "gaps" not in snapshot:
        raise ValueError("local chain summaries and gaps are required together")
    chains, gaps = snapshot["chains"], snapshot["gaps"]
    if type(chains) is not list or len(chains) > 5000 or type(gaps) is not list or len(gaps) != max(0, len(chains) - 1):
        raise ValueError("invalid chain/gap collection bounds")
    normalized, previous_end = [], -1
    for raw in chains:
        if type(raw) is not dict or set(raw) != {"chainId", "strokeCount", "firstStroke", "lastStroke"}:
            raise ValueError("chain summary: missing or unknown fields")
        start = chain_start(raw["chainId"], bars)
        first, last = normalize_edge(raw["firstStroke"]), normalize_edge(raw["lastStroke"])
        if not first.get("confirmAt") or not last.get("confirmAt"):
            raise ValueError("local chain anchor confirmation evidence is required")
        end = last["to"]["index"]
        count = raw["strokeCount"]
        if first.get("chainId") != raw["chainId"] or last.get("chainId") != raw["chainId"] or first["from"]["index"] != start or start <= previous_end:
            raise ValueError("chain identity, first endpoint or ordering mismatch")
        if type(count) is not int or not 1 <= count <= end - start:
            raise ValueError("invalid chain stroke count")
        if count == 1:
            if first != last:
                raise ValueError("single-stroke chain endpoints disagree")
        elif first["to"]["index"] > last["from"]["index"] or first["to"]["index"] == last["to"]["index"]:
            raise ValueError("chain first/last stroke order is invalid")
        if count == 2 and (first["to"] != last["from"] or first["direction"] == last["direction"]):
            raise ValueError("two-stroke chain is not connected")
        if count > 2 and first["to"]["index"] >= last["from"]["index"]:
            raise ValueError("multi-stroke chain has no room for its omitted interior")
        if (first["direction"] == last["direction"]) != (count % 2 == 1):
            raise ValueError("chain endpoint directions contradict alternating stroke count")
        previous_end = end
        normalized.append({"chainId": raw["chainId"], "strokeCount": count, "firstStroke": first, "lastStroke": last})
    output, previous_evidence = [], -1
    fields = {"previousChainId", "nextChainId", "fromIndex", "toIndex", "evidenceIndex", "evidenceAt", "reason"}
    for index, raw in enumerate(gaps):
        if type(raw) is not dict or set(raw) != fields:
            raise ValueError("gap: missing or unknown fields")
        before, after = normalized[index], normalized[index + 1]
        start, end, evidence = (raw[key] for key in ("fromIndex", "toIndex", "evidenceIndex"))
        if any(type(value) is not int or not 0 <= value < len(bars) for value in (start, end, evidence)):
            raise ValueError("gap index outside computed prefix")
        if not start < end < evidence or evidence <= previous_evidence or raw["evidenceAt"] != bars[evidence]["date"]:
            raise ValueError("gap evidence date/index or ordering mismatch")
        if raw["reason"] != "terminal_anchor_breached_both_sides" or raw["previousChainId"] != before["chainId"] or raw["nextChainId"] != after["chainId"]:
            raise ValueError("gap reason or adjacent chain identity mismatch")
        anchor, recovered = before["lastStroke"], after["firstStroke"]
        # Recovery evidence precedes a later extension of the chain's first
        # stroke. Do not rewrite that clock using its final displayed endpoint.
        if start != anchor["to"]["index"] or end != recovered["from"]["index"]:
            raise ValueError("gap does not match complete chain boundaries")
        low, high = sorted((anchor["from"]["price"], anchor["to"]["price"]))
        window = bars[start + 1:evidence + 1]
        if not any(bar["low"] < low for bar in window) or not any(bar["high"] > high for bar in window):
            raise ValueError("gap lacks both-sided raw-price breach evidence")
        if not recovered.get("confirmAt") or recovered["confirmAt"] < raw["evidenceAt"]:
            raise ValueError("recovered chain confirmation predates gap evidence")
        previous_evidence = evidence
        output.append(dict(raw))
    return {"chains": normalized, "gaps": output}


def validate_chain_shapes(evidence, layers, center_study=None):
    shapes = [shape for key in ("strokes", "segments", "zones") for shape in layers[key]]
    centers = (center_study or {}).get("centers", [])
    if "chains" not in evidence:
        if any("chainId" in shape for shape in shapes + centers) or any("chainId" in seed for center in centers for seed in center["seed"]):
            raise ValueError("chain-tagged geometry requires complete chain summaries")
        return
    chains = {chain["chainId"]: chain for chain in evidence["chains"]}
    incoming = {gap["nextChainId"]: gap for gap in evidence["gaps"]}

    def check(shape, start, end, stamp):
        chain = chains.get(shape.get("chainId"))
        if not chain or start < chain["firstStroke"]["from"]["index"] or end > chain["lastStroke"]["to"]["index"]:
            raise ValueError("selected shape crosses a gap or mismatches its chain")
        gap = incoming.get(shape["chainId"])
        if gap and stamp is not None and stamp < gap["evidenceAt"]:
            raise ValueError("shape evidence predates chain recovery")

    for key in ("strokes", "segments", "zones"):
        for shape in layers[key]:
            start = shape["fromIndex"] if key == "zones" else shape["from"]["index"]
            end = shape["toIndex"] if key == "zones" else shape["to"]["index"]
            check(shape, start, end, shape.get("confirmAt"))
            if key == "strokes":
                if not shape.get("confirmAt"):
                    raise ValueError("local chain stroke confirmation evidence is required")
                for anchor in (chains[shape["chainId"]]["firstStroke"], chains[shape["chainId"]]["lastStroke"]):
                    if start == anchor["from"]["index"] and end == anchor["to"]["index"] and shape != anchor:
                        raise ValueError("selected stroke contradicts the complete chain anchor")
    for center in centers:
        check(center, center["fromIndex"], center["toIndex"], center["confirmAt"])
        for seed in center["seed"]:
            if seed.get("chainId") != center.get("chainId"):
                raise ValueError("center seed cannot cross chains")
            check(seed, seed["fromIndex"], seed["toIndex"], seed["evidenceAt"])


def continuity_summary(data, projected_layers, layer_limit):
    """Server-owned qualification; callers cannot supply text or omit counts."""
    if "chains" not in data:
        return None
    chains, gaps, bars = data["chains"], data["gaps"], data["bars"]
    selected = {shape["chainId"] for values in projected_layers.values() for shape in values if "chainId" in shape}
    selected.update(center["chainId"] for center in data.get("centerStudy", {}).get("centers", []) if "chainId" in center)
    selected.update(chain["chainId"] for chain in chains[-layer_limit:])
    included_gaps = [gap for index, gap in enumerate(gaps) if index >= len(gaps) - layer_limit
                     or gap["previousChainId"] in selected or gap["nextChainId"] in selected]
    for gap in included_gaps:
        selected.update((gap["previousChainId"], gap["nextChainId"]))
    included_chains = [chain for chain in chains if chain["chainId"] in selected]
    return {"rule": "local-stroke-chains-v1", "scope": "within_same_chain_only",
            "status": "discontinuous" if gaps else "single_chain" if chains else "no_chain",
            "chainCount": len(chains), "gapCount": len(gaps),
            "omittedChainCount": len(chains) - len(included_chains), "omittedGapCount": len(gaps) - len(included_gaps),
            "latestChainId": chains[-1]["chainId"] if chains else None,
            "chains": [{"chainId": chain["chainId"], "strokeCount": chain["strokeCount"],
                        "from": dict(chain["firstStroke"]["from"]), "to": dict(chain["lastStroke"]["to"])} for chain in included_chains],
            "gaps": [{**gap, "fromDate": bars[gap["fromIndex"]]["date"], "toDate": bars[gap["toIndex"]]["date"]} for gap in included_gaps],
            "qualification": "仅核对本地实验结构约束与冻结K线证据，不是独立验证全体笔完整性。不同chainId不可跨链连接、拼接中枢或进行连续趋势与背驰比较；历史合法片段不等于当前连续链。断点是结构链恢复，不是已证实缺失交易日。摘要未发送完整笔路径，遗漏数量为0也不表示已发送全体笔。"}
