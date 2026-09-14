"""Pure, bounded projection of the pinned author's optional marker rules.

These are revisable prefix snapshots, not orders or first-known-time records.
Validation checks evidence shape, not a second independent Chan calculation.
"""
import math

RULE = "upstream-markers-v1"
KINDS = {"second_buy": ("buy", "stroke_endpoint"),
         "second_sell": ("sell", "stroke_endpoint"),
         "third_buy": ("buy", "bar_low"), "third_sell": ("sell", "bar_high")}
CONSTRUCTIONS = {"single_reverse_segment", "reverse_pair_overlap", "non_overlap_fallback"}
RAW_FIELDS = {"kind", "side", "index", "price", "priceBasis", "parentCenterIndex", "parentSupIndex", "filterApplied"}
FIELDS = RAW_FIELDS | {"id", "date", "observedAt", "confirmationAt", "mayRevise", "center"}


def _index(value, size):
    if type(value) is not int or not 0 <= value < size:
        raise ValueError("author marker index outside prefix")
    return value


def _price(value):
    if type(value) not in (int, float):
        raise ValueError("invalid author marker price")
    try:
        valid = math.isfinite(value) and 0 < value <= 1e12
    except OverflowError:
        valid = False
    if not valid:
        raise ValueError("invalid author marker price")
    return value


def marker_id(kind, index, parent):
    return f"author-{kind}-{index}-{parent if parent is not None else 'none'}"


def validate_marker(value, bars, observed_at):
    if type(value) is not dict or set(value) != FIELDS:
        raise ValueError("author marker missing or unknown fields")
    kind = value["kind"]
    if type(kind) is not str or kind not in KINDS or (value["side"], value["priceBasis"]) != KINDS[kind]:
        raise ValueError("author marker kind/side/price basis mismatch")
    index = _index(value["index"], len(bars))
    price = _price(value["price"])
    bar = bars[index]
    if not bar["low"] <= price <= bar["high"] or value["date"] != bar["date"]:
        raise ValueError("author marker disagrees with source bar")
    if (value["observedAt"] != observed_at or value["confirmationAt"] is not None
            or value["mayRevise"] is not True or value["filterApplied"] is not False):
        raise ValueError("author marker fabricated confirmation/filter status")
    parent, sup, center = value["parentCenterIndex"], value["parentSupIndex"], value["center"]
    if kind.startswith("second_"):
        if parent is not None or sup is not None or center is not None:
            raise ValueError("second marker has no native parent provenance")
    else:
        _index(parent, 5000)
        _index(sup, 5000)
        if type(center) is not dict or set(center) != {"fromIndex", "toIndex", "low", "high", "construction"}:
            raise ValueError("third marker requires author region provenance")
        start, end = _index(center["fromIndex"], len(bars)), _index(center["toIndex"], len(bars))
        low, high = _price(center["low"]), _price(center["high"])
        if not start < end < index or low >= high or type(center["construction"]) is not str or center["construction"] not in CONSTRUCTIONS:
            raise ValueError("invalid author region bounds")
        source = bars[start:end + 1]
        if low < min(row["low"] for row in source) or high > max(row["high"] for row in source):
            raise ValueError("author region outside source envelope")
        if kind == "third_buy" and (price != bar["low"] or price <= high):
            raise ValueError("third buy endpoint must be strictly above author region")
        if kind == "third_sell" and (price != bar["high"] or price >= low):
            raise ValueError("third sell endpoint must be strictly below author region")
    if value["id"] != marker_id(kind, index, parent):
        raise ValueError("author marker identity mismatch")
    return {**value, "center": dict(center) if center is not None else None}


def normalize_engine_markers(data, rows, times):
    """Attach source dates and native region provenance, never infer parentage."""
    if type(data.get("markerSchemaVersion")) is not int or data["markerSchemaVersion"] != 1:
        raise ValueError("author marker adapter needs rebuilding")
    raw = data.get("authorMarkers")
    if type(raw) is not list or len(raw) > 20000:
        raise ValueError("invalid author marker collection")
    bars = [{"date": stamp, "low": row[2], "high": row[1]} for row, stamp in zip(rows, times)]
    output, seen = [], set()
    for item in raw:
        if type(item) is not dict or set(item) != RAW_FIELDS:
            raise ValueError("invalid native author marker fields")
        index = _index(item["index"], len(bars))
        parent, sup = item["parentCenterIndex"], item["parentSupIndex"]
        center = None
        if parent is not None:
            _index(parent, len(data["upstreamCenters"]))
            _index(sup, len(data["superiorSegments"]))
            native = data["upstreamCenters"][parent]
            if type(native["parentIndex"]) is not int or native["parentIndex"] != sup:
                raise ValueError("author marker region/parent mismatch")
            center = {"fromIndex": native["startIndex"], "toIndex": native["endIndex"],
                      "low": native["zd"], "high": native["zg"], "construction": native["construction"]}
        clean = validate_marker({**item, "id": marker_id(item["kind"], index, parent),
                                 "date": times[index], "observedAt": times[-1],
                                 "confirmationAt": None, "mayRevise": True, "center": center}, bars, times[-1])
        if clean["kind"].startswith("second_") and not any(
                edge["endIndex"] == index and edge["endPrice"] == clean["price"]
                and edge["isUp"] is (clean["side"] == "sell") for edge in data["strokes"]):
            raise ValueError("second marker does not match a native stroke endpoint")
        if clean["id"] in seen:
            raise ValueError("duplicate author marker identity")
        seen.add(clean["id"])
        output.append(clean)
    return sorted(output, key=lambda item: (item["index"], item["kind"], item["parentCenterIndex"] if item["parentCenterIndex"] is not None else -1))


def validate_study(value, bars, context):
    if type(value) is not dict or set(value) != {"schemaVersion", "ruleVersion", "selectedMarkerId", "markers"}:
        raise ValueError("invalid author marker study fields")
    if type(value["schemaVersion"]) is not int or value["schemaVersion"] != 1 or value["ruleVersion"] != RULE:
        raise ValueError("unsupported author marker study")
    selected = context["selectedMarkerId"]
    if value["selectedMarkerId"] != selected or type(value["markers"]) is not list or len(value["markers"]) != (0 if selected is None else 1):
        raise ValueError("expected exactly selected author marker or empty study")
    markers = [validate_marker(item, bars, context["evaluatedDate"]) for item in value["markers"]]
    if markers and markers[0]["id"] != selected:
        raise ValueError("author marker selection mismatch")
    return {**value, "markers": markers}
