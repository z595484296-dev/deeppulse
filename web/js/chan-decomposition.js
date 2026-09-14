// Internal audit over normalized, eligible chains from chan-centers. This is
// NOT a completed-trend parser: overlapping evidence must not become ownership.
export const DECOMPOSITION_RULE = 'segment-decomposition-audit-v1';

export function buildSegmentDecomposition(chains, centers, rows, reason) {
  const result = { rule: DECOMPOSITION_RULE, scope: 'three-unit-geometric-seeds',
    strict: false, readyForRecursion: false, reason, candidates: [], units: [], conflicts: [], alternatives: [] };
  const displayed = new Set(centers.map(center => center.id));
  const usage = new Map();
  for (const [chainIndex, chain] of chains.entries()) {
    const chainId = `segment-chain-${chainIndex}-${chain[0].fromIndex}`;
    for (const unit of chain) {
      const entry = { id: unit.id, chainId, fromIndex: unit.fromIndex, toIndex: unit.toIndex,
        seedFor: [], evidenceFor: [], candidateFor: [], role: 'unassigned' };
      usage.set(unit.id, entry);
      result.units.push(entry);
    }
    // Inspect every adjacent window, including windows skipped by the drawing
    // lifecycle. These are alternatives to review, NOT additional rectangles.
    for (let start = 0; start + 2 < chain.length; start++) {
      const seed = chain.slice(start, start + 3);
      const low = Math.max(...seed.map(unit => unit.low));
      const high = Math.min(...seed.map(unit => unit.high));
      if (!(low < high)) continue;
      const fromIndex = seed[0].fromIndex, toIndex = seed[2].toIndex;
      const id = `segment-center-${fromIndex}-${toIndex}`;
      const evidenceIndex = seed.every(unit => unit.evidenceIndex != null)
        ? Math.max(...seed.map(unit => unit.evidenceIndex)) : null;
      const candidate = { id, chainId, unitIds: seed.map(unit => unit.id), fromIndex, toIndex, low, high,
        evidenceIndex, evidenceAt: evidenceIndex == null ? null : rows[evidenceIndex].date,
        observedIndex: rows.length - 1, observedAt: rows.at(-1).date, displayed: displayed.has(id) };
      result.candidates.push(candidate);
      for (const unit of seed) usage.get(unit.id).candidateFor.push(id);
      if (!candidate.displayed) result.alternatives.push(id);
    }
  }
  for (const center of centers) {
    for (const unit of center.seed) usage.get(unit.id).seedFor.push(center.id);
    for (const unit of center.members) usage.get(unit.id).evidenceFor.push(center.id);
  }
  for (const unit of result.units) {
    // "members" in the lifecycle is an observation history, not a disjoint
    // recursive partition. Do not silently choose first/last ownership here.
    if (unit.evidenceFor.length > 1) {
      unit.role = 'shared_evidence';
      result.conflicts.push({ unitId: unit.id, centerIds: [...unit.evidenceFor] });
    } else if (unit.seedFor.length) unit.role = 'center_seed';
    else if (unit.evidenceFor.length) unit.role = 'context_only';
  }
  return result;
}

// Bounded projection for the selected region's UI and frozen Harness snapshot.
// Counts of alternatives do not imply that those windows are valid trend types.
export function centerDecompositionSummary(result, selectedId) {
  const study = result.decomposition;
  if (!study || study.rule !== DECOMPOSITION_RULE || study.readyForRecursion !== false
    || study.strict !== false || !Array.isArray(study.candidates) || !Array.isArray(study.conflicts)
    || !Array.isArray(study.units) || !Array.isArray(study.alternatives)) return null;
  const center = result.centers?.find(item => item.id === selectedId);
  if (study.conflicts.some(item => !item || !Array.isArray(item.centerIds))
    || study.candidates.some(item => !item || !Array.isArray(item.unitIds))) return null;
  const memberIds = new Set((Array.isArray(center?.members) ? center.members : []).map(unit => unit?.id));
  return { rule: DECOMPOSITION_RULE, readyForRecursion: false,
    candidateCount: study.candidates.length, alternativeCount: study.alternatives.length,
    sharedEvidenceCount: study.conflicts.filter(conflict => conflict.centerIds.includes(selectedId)).length,
    relatedAlternativeCount: study.candidates.filter(candidate => !candidate.displayed
      && candidate.unitIds.some(id => memberIds.has(id))).length };
}
