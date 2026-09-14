//! Local calculation only. Protocol: profile line, then finite "high low" pairs.
//! Output is a current-prefix snapshot, NOT an endpoint-time confirmation record.
use chanlun_lean_lib::{
    detect_second_buy_markers, detect_second_sell_markers, ChanlunPipeline, Stroke, StrokeCases,
};
use chanlun_lean_lib::zhongshu::{
    detect_bigseg_third_marks, detect_bigseg_zhongshus, BigSegmentZhongShu,
};
use std::io::{self, Read};

const COMMIT: &str = "27cf32b17be5311f2d64787e6b7694aa8b1dac95";
const MAX_BYTES: u64 = 512_000;

#[derive(Clone, Debug)]
struct Edge {
    start: usize,
    end: usize,
    p0: f64,
    p1: f64,
    up: bool,
    child_start: usize,
    child_end: usize,
}
impl Edge {
    fn json(&self) -> String {
        format!(r#"{{"startIndex":{},"endIndex":{},"startPrice":{},"endPrice":{},"isUp":{},"childStart":{},"childEnd":{}}}"#,
            self.start, self.end, self.p0, self.p1, self.up, self.child_start, self.child_end)
    }
}
fn edges_json(edges: &[Edge]) -> String {
    format!("[{}]", edges.iter().map(Edge::json).collect::<Vec<_>>().join(","))
}
fn parents(tuples: &[(usize, usize, bool)], children: &[Edge]) -> Result<Vec<Edge>, &'static str> {
    tuples.iter().map(|&(a, b, up)| {
        if a > b || b >= children.len() { return Err("invalid upstream child range"); }
        let (first, last) = (&children[a], &children[b]);
        if first.start >= last.end { return Err("invalid upstream time range"); }
        Ok(Edge { start: first.start, end: last.end, p0: first.p0, p1: last.p1,
            up, child_start: a, child_end: b })
    }).collect()
}
fn center_kind(sup: (usize, usize, bool), bigs: &[Edge]) -> Result<&'static str, &'static str> {
    let (a, b, _) = sup;
    if a > b || b >= bigs.len() || b - a < 2 { return Err("invalid upstream center parent"); }
    if b - a == 2 { return Ok("single_reverse_segment"); }
    let (x, y) = (&bigs[a + 1], &bigs[a + 3]);
    let lower = x.p0.min(x.p1).max(y.p0.min(y.p1));
    let upper = x.p0.max(x.p1).min(y.p0.max(y.p1));
    Ok(if lower < upper { "reverse_pair_overlap" } else { "non_overlap_fallback" })
}

#[derive(Clone, Debug, PartialEq)]
struct AuthorMarker {
    kind: &'static str,
    side: &'static str,
    index: usize,
    price: f64,
    price_basis: &'static str,
    parent_center_index: Option<usize>,
    parent_sup_index: Option<usize>,
}
impl AuthorMarker {
    fn json(&self) -> String {
        let center = self.parent_center_index.map_or_else(|| "null".to_string(), |i| i.to_string());
        let sup = self.parent_sup_index.map_or_else(|| "null".to_string(), |i| i.to_string());
        format!(r#"{{"kind":"{}","side":"{}","index":{},"price":{},"priceBasis":"{}","parentCenterIndex":{},"parentSupIndex":{},"filterApplied":false}}"#,
            self.kind, self.side, self.index, self.price, self.price_basis, center, sup)
    }
}

fn author_markers(
    strokes: &[Stroke],
    segments: &[(usize, usize, bool)],
    bigs: &[(usize, usize, bool)],
    sups: &[(usize, usize, bool)],
    centers: &[BigSegmentZhongShu],
    highs: &[f64],
    lows: &[f64],
) -> Result<Vec<AuthorMarker>, &'static str> {
    if highs.len() != lows.len() { return Err("inconsistent bar count"); }
    let mut out = Vec::new();
    for m in detect_second_buy_markers(strokes, segments, bigs, sups) {
        out.push(AuthorMarker { kind: "second_buy", side: "buy", index: m.bar_index,
            price: m.price, price_basis: "stroke_endpoint", parent_center_index: None,
            parent_sup_index: None });
    }
    for m in detect_second_sell_markers(strokes, segments, bigs, sups) {
        out.push(AuthorMarker { kind: "second_sell", side: "sell", index: m.bar_index,
            price: m.price, price_basis: "stroke_endpoint", parent_center_index: None,
            parent_sup_index: None });
    }
    // The upstream third-marker routine does not return its parent. Running it against
    // one original center at a time preserves the upstream rule and center ordering.
    for (center_index, center) in centers.iter().enumerate() {
        if center.sup_idx >= sups.len() { return Err("invalid third-marker parent"); }
        for m in detect_bigseg_third_marks(sups, bigs, segments, strokes,
            std::slice::from_ref(center), highs, lows) {
            out.push(AuthorMarker { kind: if m.is_buy { "third_buy" } else { "third_sell" },
                side: if m.is_buy { "buy" } else { "sell" }, index: m.bar_index,
                price: m.price, price_basis: if m.is_buy { "bar_low" } else { "bar_high" },
                parent_center_index: Some(center_index), parent_sup_index: Some(center.sup_idx) });
        }
    }
    if out.iter().any(|m| m.index >= highs.len() || !m.price.is_finite() || m.price <= 0.0
        || m.price < lows[m.index] || m.price > highs[m.index]) {
        return Err("invalid upstream marker");
    }
    out.sort_by(|a, b| a.index.cmp(&b.index)
        .then(a.kind.cmp(b.kind))
        .then(a.price.total_cmp(&b.price))
        .then(a.parent_center_index.cmp(&b.parent_center_index))
        .then(a.parent_sup_index.cmp(&b.parent_sup_index)));
    out.dedup();
    Ok(out)
}
fn calculate(input: &str) -> Result<String, &'static str> {
    let mut lines = input.lines();
    let profile = lines.next().ok_or("missing profile")?;
    let cases = match profile {
        "upstream-default" => StrokeCases::default(),
        "extensions-off" => StrokeCases { case3: false, case4: false },
        _ => return Err("unsupported profile"),
    };
    let mut highs = Vec::new();
    let mut lows = Vec::new();
    for line in lines {
        let values = line.split_whitespace().map(str::parse::<f64>).collect::<Result<Vec<_>, _>>()
            .map_err(|_| "invalid price")?;
        if values.len() != 2 { return Err("expected high low"); }
        let (h, l) = (values[0], values[1]);
        if !h.is_finite() || !l.is_finite() || l <= 0.0 || h < l || h > 1e12 {
            return Err("price outside supported range");
        }
        highs.push(h);
        lows.push(l);
        if highs.len() > 5000 { return Err("too many bars"); }
    }
    if highs.len() < 3 { return Err("at least three closed bars required"); }
    let p = ChanlunPipeline::new_with_cases(highs, lows, cases, cases);
    let count = p.highs.len();
    let strokes: Vec<Edge> = p.strokes.iter().enumerate().map(|(i, s)| Edge {
        start: s.start_bar, end: s.end_bar, p0: s.start_price, p1: s.end_price,
        up: s.is_up, child_start: i, child_end: i,
    }).collect();
    if strokes.iter().any(|s| s.start >= s.end || s.end >= count) {
        return Err("invalid upstream stroke");
    }
    let segments = parents(&p.segments, &strokes)?;
    let bigs = parents(&p.big_segments, &segments)?;
    let sups = parents(&p.superior_segments, &bigs)?;
    let fractals = p.valid_fractals.iter().map(|f| format!(
        r#"{{"index":{},"price":{},"isTop":{},"mergedIndex":{}}}"#,
        f.bar_index, f.price, f.is_top, f.merged_index)).collect::<Vec<_>>().join(",");
    let center_records = detect_bigseg_zhongshus(
        &p.superior_segments, &p.big_segments, &p.segments, &p.strokes);
    let mut centers = Vec::new();
    for c in &center_records {
        let parent = *p.superior_segments.get(c.sup_idx).ok_or("invalid center parent")?;
        let kind = center_kind(parent, &bigs)?;
        centers.push(format!(r#"{{"parentIndex":{},"startIndex":{},"endIndex":{},"zg":{},"zd":{},"gg":{},"dd":{},"construction":"{}"}}"#,
            c.sup_idx, c.start_bar, c.end_bar, c.zg, c.zd, c.gg, c.dd, kind));
    }
    let markers = author_markers(&p.strokes, &p.segments, &p.big_segments,
        &p.superior_segments, &center_records, &p.highs, &p.lows)?;
    let markers_json = markers.iter().map(AuthorMarker::json).collect::<Vec<_>>().join(",");
    Ok(format!(r#"{{"schemaVersion":1,"markerSchemaVersion":1,"engine":"chanlunym666/chanlun-engine","commit":"{}","profile":"{}","barsUsed":{},"evaluatedIndex":{},"confirmationTiming":"not_provided","mayRevise":true,"mergedCount":{},"fractals":[{}],"strokes":{},"segments":{},"bigSegments":{},"superiorSegments":{},"upstreamCenters":[{}],"authorMarkers":[{}],"tradeSignals":[]}}"#,
        COMMIT, profile, count, count - 1, p.merged.len(), fractals,
        edges_json(&strokes), edges_json(&segments), edges_json(&bigs), edges_json(&sups),
        centers.join(","), markers_json))
}
fn main() {
    let mut input = String::new();
    let result = io::stdin().take(MAX_BYTES + 1).read_to_string(&mut input)
        .map_err(|_| "invalid UTF-8 input")
        .and_then(|_| if input.len() as u64 > MAX_BYTES { Err("input too large") } else { calculate(&input) });
    match result {
        Ok(output) => println!("{}", output),
        Err(reason) => { eprintln!("{}", reason); std::process::exit(2); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_bad_input() {
        for input in ["", "strict\n3 2\n4 3\n5 4", "upstream-default\nNaN 1\n3 2\n4 3",
            "extensions-off\n1 2\n3 2\n4 3", "extensions-off\n3 2",
            "extensions-off\n3 2 extra\n4 3\n5 4"] {
            assert!(calculate(input).is_err(), "{input}");
        }
    }
    #[test]
    fn both_profiles_calculate_without_confirmation_claims() {
        for profile in ["upstream-default", "extensions-off"] {
            let output = calculate(&format!("{profile}\n3 2\n5 4\n4 3\n6 5\n3 2")).unwrap();
            assert!(output.contains(r#""confirmationTiming":"not_provided""#));
            assert!(output.contains(r#""barsUsed":5"#));
        }
    }
    fn edge(a: f64, b: f64) -> Edge {
        Edge { start: 0, end: 2, p0: a, p1: b, up: a < b, child_start: 0, child_end: 0 }
    }
    #[test]
    fn center_fallback_is_not_reported_as_overlap() {
        let mut bigs = vec![edge(1., 2.), edge(2., 4.), edge(4., 5.), edge(5., 7.)];
        assert_eq!(center_kind((0, 2, true), &bigs).unwrap(), "single_reverse_segment");
        assert_eq!(center_kind((0, 3, true), &bigs).unwrap(), "non_overlap_fallback");
        bigs[3] = edge(4., 6.); // Touching is not positive-width overlap.
        assert_eq!(center_kind((0, 3, true), &bigs).unwrap(), "non_overlap_fallback");
        bigs[3] = edge(3., 6.);
        assert_eq!(center_kind((0, 3, true), &bigs).unwrap(), "reverse_pair_overlap");
    }
    #[test]
    fn nested_coordinates_use_child_endpoints() {
        let children = vec![edge(1., 3.), Edge { start: 2, end: 6, ..edge(3., 2.) }];
        let result = parents(&[(0, 1, true)], &children).unwrap();
        assert_eq!((result[0].start, result[0].end), (0, 6));
        assert_eq!((result[0].p0, result[0].p1), (1., 2.));
        assert!(parents(&[(1, 0, true)], &children).is_err());
        assert!(parents(&[(0, 2, true)], &children).is_err());
    }

    fn stroke(up: bool, p0: f64, p1: f64, a: usize, b: usize) -> Stroke {
        Stroke { start_price: p0, end_price: p1, start_bar: a, end_bar: b, is_up: up }
    }
    fn identity_ladder(strokes: &[Stroke]) -> Vec<(usize, usize, bool)> {
        strokes.iter().enumerate().map(|(i, s)| (i, i, s.is_up)).collect()
    }
    fn wide_bars(n: usize) -> (Vec<f64>, Vec<f64>) {
        (vec![1000.0; n], vec![1.0; n])
    }

    #[test]
    fn four_author_marker_kinds_preserve_basis_and_parent() {
        // Isolated layer constructions test the adapter contract, not the full OHLC pipeline.
        let buys = vec![
            stroke(true, 100., 110., 0, 2), stroke(false, 110., 100., 3, 5),
            stroke(true, 100., 110., 6, 8), stroke(false, 110., 100., 9, 11),
            stroke(true, 100., 112., 12, 14), stroke(false, 112., 104., 15, 17),
        ];
        let ladder = identity_ladder(&buys);
        let (highs, lows) = wide_bars(18);
        let marks = author_markers(&buys, &ladder, &ladder, &ladder, &[], &highs, &lows).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!((marks[0].kind, marks[0].side, marks[0].index, marks[0].price,
            marks[0].price_basis, marks[0].parent_center_index, marks[0].parent_sup_index),
            ("second_buy", "buy", 17, 104., "stroke_endpoint", None, None));

        let sells = vec![
            stroke(false, 110., 100., 0, 5), stroke(true, 100., 110., 6, 11),
            stroke(false, 110., 96., 12, 17), stroke(true, 96., 104., 18, 23),
            stroke(false, 104., 98., 24, 29), stroke(true, 98., 103., 30, 35),
        ];
        let ladder = identity_ladder(&sells);
        let (highs, lows) = wide_bars(36);
        let marks = author_markers(&sells, &ladder, &ladder, &ladder, &[], &highs, &lows).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!((marks[0].kind, marks[0].side, marks[0].index, marks[0].price,
            marks[0].price_basis, marks[0].parent_center_index, marks[0].parent_sup_index),
            ("second_sell", "sell", 23, 104., "stroke_endpoint", None, None));

        let third_buy = vec![
            stroke(false, 120., 100., 0, 10), stroke(true, 100., 115., 10, 20),
            stroke(false, 115., 105., 20, 30), stroke(true, 105., 118., 30, 40),
            stroke(false, 118., 116., 40, 50), stroke(true, 116., 130., 50, 60),
            stroke(false, 130., 120., 60, 70),
        ];
        let ladder = identity_ladder(&third_buy);
        let sups = vec![(0, 6, false)];
        let centers = detect_bigseg_zhongshus(&sups, &ladder, &ladder, &third_buy);
        assert_eq!(centers.len(), 1);
        let (highs, mut lows) = wide_bars(71);
        lows[70] = 120.;
        let marks = author_markers(&third_buy, &ladder, &ladder, &sups,
            &centers, &highs, &lows).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!((marks[0].kind, marks[0].side, marks[0].index, marks[0].price,
            marks[0].price_basis, marks[0].parent_center_index, marks[0].parent_sup_index),
            ("third_buy", "buy", 70, 120., "bar_low", Some(0), Some(0)));
        assert!(marks[0].json().contains(r#""filterApplied":false"#));

        let third_sell = vec![
            stroke(false, 120., 100., 0, 10), stroke(true, 100., 115., 10, 20),
            stroke(false, 115., 105., 20, 30), stroke(true, 105., 118., 30, 40),
            stroke(false, 118., 95., 40, 50), stroke(true, 95., 110., 50, 60),
            stroke(false, 110., 90., 60, 70), stroke(true, 90., 100., 70, 80),
        ];
        let ladder = identity_ladder(&third_sell);
        let sups = vec![(0, 7, false)];
        let centers = detect_bigseg_zhongshus(&sups, &ladder, &ladder, &third_sell);
        assert_eq!(centers.len(), 1);
        let (mut highs, lows) = wide_bars(81);
        highs[80] = 100.;
        let marks = author_markers(&third_sell, &ladder, &ladder, &sups,
            &centers, &highs, &lows).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!((marks[0].kind, marks[0].side, marks[0].index, marks[0].price,
            marks[0].price_basis, marks[0].parent_center_index, marks[0].parent_sup_index),
            ("third_sell", "sell", 80, 100., "bar_high", Some(0), Some(0)));
    }

    #[test]
    fn strict_boundary_and_internal_crossing_follow_upstream_endpoint_rule() {
        let strokes = vec![
            stroke(false, 120., 100., 0, 10), stroke(true, 100., 115., 10, 20),
            stroke(false, 115., 105., 20, 30), stroke(true, 105., 118., 30, 40),
            stroke(false, 118., 116., 40, 50), stroke(true, 116., 130., 50, 60),
            stroke(false, 130., 120., 60, 70),
        ];
        let ladder = identity_ladder(&strokes);
        let sups = vec![(0, 6, false)];
        let centers = detect_bigseg_zhongshus(&sups, &ladder, &ladder, &strokes);
        let (highs, mut lows) = wide_bars(71);
        lows[70] = centers[0].zg; // Equal to the center edge is not a third buy.
        assert!(author_markers(&strokes, &ladder, &ladder, &sups,
            &centers, &highs, &lows).unwrap().is_empty());
        lows[70] = 120.;
        lows[65] = centers[0].zg - 1.; // Interior crossing is not checked by the author routine.
        assert_eq!(author_markers(&strokes, &ladder, &ladder, &sups,
            &centers, &highs, &lows).unwrap()[0].kind, "third_buy");

        let mut equal_second = vec![
            stroke(true, 100., 110., 0, 2), stroke(false, 110., 100., 3, 5),
            stroke(true, 100., 110., 6, 8), stroke(false, 110., 100., 9, 11),
            stroke(true, 100., 112., 12, 14), stroke(false, 112., 100., 15, 17),
        ];
        let ladder = identity_ladder(&equal_second);
        let (highs, lows) = wide_bars(18);
        assert!(author_markers(&equal_second, &ladder, &ladder, &ladder,
            &[], &highs, &lows).unwrap().is_empty()); // D == B.
        equal_second[4].end_price = 110.;
        equal_second[5].start_price = 110.;
        equal_second[5].end_price = 104.;
        assert!(author_markers(&equal_second, &ladder, &ladder, &ladder,
            &[], &highs, &lows).unwrap().is_empty()); // C == A.

        let third_sell = vec![
            stroke(false, 120., 100., 0, 10), stroke(true, 100., 115., 10, 20),
            stroke(false, 115., 105., 20, 30), stroke(true, 105., 118., 30, 40),
            stroke(false, 118., 95., 40, 50), stroke(true, 95., 110., 50, 60),
            stroke(false, 110., 90., 60, 70), stroke(true, 90., 100., 70, 80),
        ];
        let ladder = identity_ladder(&third_sell);
        let sups = vec![(0, 7, false)];
        let centers = detect_bigseg_zhongshus(&sups, &ladder, &ladder, &third_sell);
        let (mut highs, lows) = wide_bars(81);
        highs[80] = centers[0].zd;
        assert!(author_markers(&third_sell, &ladder, &ladder, &sups,
            &centers, &highs, &lows).unwrap().is_empty()); // Equal to ZD is not third sell.
        highs[80] = centers[0].zd - 1.;
        assert_eq!(author_markers(&third_sell, &ladder, &ladder, &sups,
            &centers, &highs, &lows).unwrap()[0].kind, "third_sell");
    }

    #[test]
    fn real_ohlc_pipeline_emits_author_marker_without_confirmation_claim() {
        // Closed, valid OHLC input: unlike the isolated layer tests above, every
        // stroke, segment, big segment, superior segment and center is calculated.
        let mut highs = Vec::new();
        let mut lows = Vec::new();
        let mut input = String::from("upstream-default\n");
        for i in 0..2000 {
            let x = i as f64;
            let center = 60.0 + 8.0 * (x * 0.11).sin() + 2.0 * (x * 0.8).sin();
            highs.push(center + 1.0);
            lows.push(center - 1.0);
            input.push_str(&format!("{} {}\n", center + 1.0, center - 1.0));
        }
        let p = ChanlunPipeline::new_with_cases(highs, lows,
            StrokeCases::default(), StrokeCases::default());
        assert!(!p.big_segments.is_empty());
        assert!(!p.superior_segments.is_empty());
        let centers = detect_bigseg_zhongshus(&p.superior_segments, &p.big_segments,
            &p.segments, &p.strokes);
        assert!(!centers.is_empty());
        let marks = author_markers(&p.strokes, &p.segments, &p.big_segments,
            &p.superior_segments, &centers, &p.highs, &p.lows).unwrap();
        assert_eq!(marks.len(), 1, "{marks:?}");
        assert_eq!((marks[0].kind, marks[0].index), ("second_buy", 1757));
        assert_eq!(marks[0].price, p.strokes.iter().find(|s| s.end_bar == 1757).unwrap().end_price);
        let output = calculate(&input).unwrap();
        assert!(output.contains(r#""schemaVersion":1,"markerSchemaVersion":1"#));
        assert!(output.contains(r#""authorMarkers":[{"kind":"second_buy""#));
        assert!(output.contains(r#""tradeSignals":[]"#));
        assert!(output.contains(r#""confirmationTiming":"not_provided","mayRevise":true"#));
    }

    #[test]
    fn invalid_upstream_marker_is_rejected_before_serialization() {
        let strokes = vec![
            stroke(true, 100., 110., 0, 2), stroke(false, 110., 100., 3, 5),
            stroke(true, 100., 110., 6, 8), stroke(false, 110., 100., 9, 11),
            stroke(true, 100., 112., 12, 14), stroke(false, 112., 104., 15, 17),
        ];
        let ladder = identity_ladder(&strokes);
        let (mut highs, lows) = wide_bars(18);
        highs[17] = 103.; // Upstream second marker is 104, outside this bar.
        assert_eq!(author_markers(&strokes, &ladder, &ladder, &ladder,
            &[], &highs, &lows).unwrap_err(), "invalid upstream marker");
        let (highs, lows) = wide_bars(17); // Marker index 17 is out of range.
        assert_eq!(author_markers(&strokes, &ladder, &ladder, &ladder,
            &[], &highs, &lows).unwrap_err(), "invalid upstream marker");
    }
}
