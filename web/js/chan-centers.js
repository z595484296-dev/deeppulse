/* Fixed-core lifecycle on segment proxies; not recursively completed Chan types.
 * Pure calculation over explicitly closed rows. See docs/CHAN_CENTER_RULES.md.
 */
import { buildSegmentDecomposition } from './chan-decomposition.js?v=2.5.14';
export const CENTER_RULE = 'segment-overlap-lifecycle-v1';
const finite = value => typeof value === 'number' && Number.isFinite(value);
const LOCAL_STATES = new Set(['rule_met', 'forming', 'waiting_gap', 'waiting_stroke']);
const dateValid = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

function validRows(rows) {
  return Array.isArray(rows) && rows.length > 0 && rows.length <= 5000 && rows.every((row, index) => row
    && dateValid(row.date) && (!index || row.date > rows[index - 1].date)
    && [row.open, row.high, row.low, row.close].every(finite) && row.low > 0 && row.high >= row.low
    && row.open >= row.low && row.open <= row.high && row.close >= row.low && row.close <= row.high);
}

function normalizeSegment(segment, rows, engine) {
  if (!segment || !['up', 'down'].includes(segment.direction)) return null;
  if (segment.chainId != null && (engine !== 'local' || typeof segment.chainId !== 'string'
    || !/^stroke-chain-\d+$/.test(segment.chainId))) return null;
  const { fromIndex, toIndex, from, to, state } = segment;
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex) || fromIndex < 0 || toIndex <= fromIndex || toIndex >= rows.length
    || !from || !to || (from.index != null && from.index !== fromIndex) || (to.index != null && to.index !== toIndex)
    || from.date !== rows[fromIndex].date || to.date !== rows[toIndex].date
    || !finite(from.price) || !finite(to.price)
    || from.price < rows[fromIndex].low || from.price > rows[fromIndex].high
    || to.price < rows[toIndex].low || to.price > rows[toIndex].high
    || (segment.direction === 'up' ? to.price <= from.price : to.price >= from.price)) return null;
  if (engine === 'local' ? !LOCAL_STATES.has(state) : state !== 'snapshot') return null;
  // Even an unready local tail must not smuggle evidence from the future.
  let evidenceIndex = null, evidenceAt = null;
  if (engine === 'local' && (state === 'rule_met' || segment.confirmIndex != null || segment.confirmAt != null)) {
    if (!Number.isInteger(segment.confirmIndex) || segment.confirmIndex < toIndex || segment.confirmIndex >= rows.length
      || segment.confirmAt !== rows[segment.confirmIndex].date) return null;
    evidenceIndex = segment.confirmIndex;
    evidenceAt = segment.confirmAt;
  } else if (engine === 'upstream' && (segment.confirmIndex != null || segment.confirmAt != null)) {
    // There is no upstream confirmation clock to validate or propagate.
    return null;
  }
  let low = Infinity, high = -Infinity;
  for (let index = fromIndex; index <= toIndex; index++) {
    low = Math.min(low, rows[index].low);
    high = Math.max(high, rows[index].high);
  }
  return { id: `${engine}-segment-${fromIndex}-${toIndex}`, ...(segment.chainId != null ? { chainId: segment.chainId } : {}), fromIndex, toIndex,
    fromPrice: from.price, toPrice: to.price, direction: segment.direction, low, high, state, evidenceIndex, evidenceAt };
}

const connected = (previous, next) => previous.toIndex === next.fromIndex
  && previous.toPrice === next.fromPrice && previous.direction !== next.direction
  && (previous.chainId ?? null) === (next.chainId ?? null);
const overlaps = (unit, center) => unit.low <= center.high && unit.high >= center.low;
const touches = (unit, center) => overlaps(unit, center) && (unit.low === center.high || unit.high === center.low);
const sideOf = (unit, center) => unit.toPrice > center.high ? 'up' : unit.toPrice < center.low ? 'down' : null;
function addEvent(center, kind, unit, direction = null) {
  center.events.push({ kind, unitId: unit.id, atIndex: unit.toIndex,
    evidenceIndex: center.evidenceIndex, evidenceAt: center.evidenceAt, direction });
}
function include(center, unit, rows) {
  center.members.push({ ...unit });
  center.toIndex = unit.toIndex;
  center.outerLow = Math.min(center.outerLow, unit.low);
  center.outerHigh = Math.max(center.outerHigh, unit.high);
  if (unit.evidenceIndex != null) {
    center.evidenceIndex = Math.max(center.evidenceIndex ?? 0, unit.evidenceIndex);
    center.evidenceAt = rows[center.evidenceIndex].date;
  }
}

function studyChain(units, rows, qualification) {
  const output = [];
  let start = 0;
  while (start + 2 < units.length) {
    const seed = units.slice(start, start + 3);
    const low = Math.max(...seed.map(unit => unit.low));
    const high = Math.min(...seed.map(unit => unit.high));
    if (!(low < high)) { start++; continue; }
    const formationIndex = seed[2].toIndex;
    const known = seed.map(unit => unit.evidenceIndex).filter(index => index != null);
    const confirmIndex = known.length ? Math.max(...known) : null;
    const observedIndex = rows.length - 1;
    const center = { id: `segment-center-${seed[0].fromIndex}-${formationIndex}`, rule: CENTER_RULE, qualification,
      ...(seed[0].chainId != null ? { chainId: seed[0].chainId } : {}),
      strict: false, mayRepaint: true, state: 'extending', fromIndex: seed[0].fromIndex, toIndex: formationIndex, low, high,
      outerLow: Math.min(...seed.map(unit => unit.low)), outerHigh: Math.max(...seed.map(unit => unit.high)),
      formationIndex, confirmIndex, confirmAt: confirmIndex == null ? null : rows[confirmIndex].date,
      evidenceIndex: confirmIndex, evidenceAt: confirmIndex == null ? null : rows[confirmIndex].date,
      observedIndex, observedAt: rows[observedIndex].date,
      seed: seed.map(unit => ({ ...unit })), members: seed.map(unit => ({ ...unit })), events: [] };
    addEvent(center, 'formed', seed[2]);
    // The seed's third member is not also counted as a post-formation departure.
    let departure = null, nextSeed = null;
    for (let index = start + 3; index < units.length; index++) {
      const unit = units[index];
      include(center, unit, rows);
      const side = sideOf(unit, center);
      if (departure) {
        if (overlaps(unit, center)) {
          addEvent(center, 'returned', unit, departure.side);
          if (touches(unit, center)) addEvent(center, 'boundary_touch', unit, departure.side);
          center.state = 'extending';
          departure = null;
          // A return can cross the whole core and become an opposite excursion.
          if (side && unit.direction === side) {
            departure = { index, unit, side, paired: true };
            center.state = 'awaiting_return';
            addEvent(center, 'departed', unit, side);
          }
        } else if (side === departure.side && unit.direction !== departure.side && departure.paired) {
          center.state = 'outside_return';
          addEvent(center, 'outside_return', unit, side);
          nextSeed = departure.index;
          break;
        } else if (side) {
          // A seed may end outside the core. An immediately following inward
          // unit outside it is not proof of a completed departure/return pair.
          departure = { index, unit, side, paired: unit.direction === side };
          center.state = 'awaiting_return';
          addEvent(center, 'departed', unit, side);
        }
      } else if (side && (unit.direction === side || !overlaps(unit, center))) {
        departure = { index, unit, side, paired: unit.direction === side };
        center.state = 'awaiting_return';
        addEvent(center, 'departed', unit, side);
      } else {
        addEvent(center, 'extended', unit);
        if (touches(unit, center)) addEvent(center, 'boundary_touch', unit);
      }
    }
    output.push(center);
    if (nextSeed == null) break;
    // Reuse the leaving/returning units as possible new seed members. Do not
    // slide overlapping triples repeatedly while an existing core is active.
    start = nextSeed;
  }
  return output;
}

/** Analyze segment proxies, preserving unknown timing and invalid chain gaps.
 * reason: observed | no_overlap | insufficient_segments | pending_segments |
 * partial_invalid_chain | invalid_rows | invalid_segments | invalid_engine.
 */
export function analyzeCenterStudy(segments, closedRows, { engine = 'local' } = {}) {
  const qualification = engine === 'upstream' ? 'snapshot_segments' : 'experimental_segments';
  const centerStudy = { rule: CENTER_RULE, qualification, strict: false,
    inputCount: Array.isArray(segments) ? segments.length : 0, eligibleCount: 0, reason: 'insufficient_segments' };
  const output = { centers: [], centerStudy };
  const chains = [];
  const finish = () => ({ ...output, decomposition: buildSegmentDecomposition(chains, output.centers, closedRows, centerStudy.reason) });
  if (!['local', 'upstream'].includes(engine)) { centerStudy.reason = 'invalid_engine'; return finish(); }
  if (!validRows(closedRows)) { centerStudy.reason = 'invalid_rows'; return finish(); }
  if (!Array.isArray(segments) || segments.length > 5000) { centerStudy.reason = 'invalid_segments'; return finish(); }
  let chain = [], previous = null, latestEnd = -1, invalid = false, pending = false;
  const flush = () => {
    if (chain.length) chains.push(chain);
    output.centers.push(...studyChain(chain, closedRows, qualification)); chain = [];
  };
  for (const segment of segments) {
    const unit = normalizeSegment(segment, closedRows, engine);
    if (!unit) { invalid = true; flush(); previous = null; continue; }
    if (unit.fromIndex < latestEnd) { invalid = true; flush(); previous = null; continue; }
    latestEnd = unit.toIndex;
    if (previous && !connected(previous, unit)) { invalid = true; flush(); }
    previous = unit;
    if (engine === 'local' && unit.state !== 'rule_met') { pending = true; flush(); continue; }
    centerStudy.eligibleCount++;
    chain.push(unit);
  }
  flush();
  centerStudy.reason = invalid ? 'partial_invalid_chain' : pending ? 'pending_segments'
    : output.centers.length ? 'observed' : centerStudy.eligibleCount < 3 ? 'insufficient_segments' : 'no_overlap';
  return finish();
}
