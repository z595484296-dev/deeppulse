// A pool membership is dated evidence, not proof that the current quote is sealed.
function dataDate(value) {
  const raw = String(value || '').trim();
  const day = /^\d{8}$/.test(raw)
    ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}` : raw;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const parsed = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : '';
}

function usableNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function agreesWithQuote(entry, quote) {
  const price = usableNumber(entry.price);
  const pct = usableNumber(entry.pct);
  return price !== null && price > 0 && pct !== null
    && Math.abs(price - quote.price) <= Math.max(0.015, price * 0.0001)
    && Math.abs(pct - quote.pct) <= 0.2;
}

export function currentPoolTags({ code, klineCode, klineDate, period, quote, emotion } = {}) {
  const day = dataDate(klineDate);
  if (period !== 101 || !day || !code || String(klineCode) !== String(code)
      || !quote || String(quote.code) !== String(code)
      || !Number.isFinite(quote.price) || quote.price <= 0
      || !Number.isFinite(quote.pct) || dataDate(emotion?.date) !== day) return [];

  const matches = {};
  const membership = {};
  for (const kind of ['ZT', 'DT', 'ZB']) {
    const pool = emotion?.pools?.[kind];
    if (!pool || pool.error || dataDate(pool.qdate) !== day || !Array.isArray(pool.pool)) continue;
    membership[kind] = pool.pool.find(row => String(row?.code) === String(code));
    if (membership[kind] && agreesWithQuote(membership[kind], quote)) matches[kind] = membership[kind];
  }
  // Contradictory classifications cannot be projected as an unqualified seal.
  if (Object.values(membership).filter(Boolean).length > 1
      || Object.values(matches).filter(Boolean).length !== 1) return [];
  if (matches.ZT && quote.pct > 0) {
    const boards = Number(matches.ZT.lbc);
    return [{ tone: 'red', text: `${day} 涨停${Number.isInteger(boards) && boards >= 2 ? ` · ${boards} 连板` : ''}` }];
  }
  if (matches.DT && quote.pct < 0) return [{ tone: 'green', text: `${day} 跌停` }];
  if (matches.ZB) return [{ tone: 'amber', text: `${day} 炸板记录` }];
  return [];
}
