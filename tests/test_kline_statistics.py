"""Missing quote statistics must not fabricate a flat bar or zero turnover."""
import json
import unittest
from unittest.mock import patch

import server
import tdx_local


class KlineStatisticsTests(unittest.TestCase):
    def test_tencent_preserves_ohlcv_without_inventing_other_fields(self):
        for fqt, key in [(0, 'day'), (1, 'qfqday'), (2, 'hfqday')]:
            payload = {'data': {'sz002848': {key: [
                ['2026-09-11', '15', '15.24', '16', '14', '100'],
                ['2026-09-14', '15.39', '14.73', '16.76', '14.49', '504405']]}}}
            with self.subTest(fqt=fqt), patch.object(server, 'fetch', return_value=json.dumps(payload)):
                result = server.tq_kline('002848', 2, 101, fqt=fqt)
            self.assertEqual(result['code'], '002848')
            last = result['rows'][-1]
            self.assertEqual([last[k] for k in ('open', 'close', 'high', 'low', 'volume')],
                             [15.39, 14.73, 16.76, 14.49, 504405])
            for row in result['rows']:
                for field in ('pct', 'chg', 'amp', 'turn', 'amount'):
                    self.assertIsNone(row[field])
                self.assertEqual(row['pct_basis'], 'unavailable')
            self.assertNotIn('NaN', json.dumps(result, allow_nan=False))

    def test_provider_zero_percent_is_not_replaced_by_a_calculation(self):
        payload = {'data': {'code': '002848', 'name': '高斯贝尔', 'klines': [
            '2026-09-14,15,15,16,14,0,0,0,0,0,0']}}
        with patch.object(server, 'fetch', return_value=json.dumps(payload)):
            row = server.em_kline('0.002848', n=1)['rows'][0]
        self.assertEqual(row['pct'], 0)
        self.assertEqual(row['pct_basis'], 'provider')
        self.assertEqual(row['amount'], 0)

    def test_tdx_calculated_percent_carries_reference_date_not_provider_claim(self):
        values = [{'Date': day, 'Open': c, 'Close': c, 'High': c + 1, 'Low': c - 1,
                   'Volume': 0, 'Amount': 0} for day, c in [('20260910', 10), ('20260911', 11), ('20260914', 11)]]
        with patch.object(tdx_local, 'rpc_call', return_value={'value': values, 'latency_ms': 1}):
            rows = tdx_local.kline('002848', n=3)['rows']
        for field in ('pct', 'chg', 'amp', 'turn'):
            self.assertIsNone(rows[0][field])
        self.assertIsNone(rows[0]['pct_reference_date'])
        self.assertEqual(rows[1]['pct'], 10)
        self.assertEqual(rows[1]['pct_basis'], 'previous_adjusted_close')
        self.assertEqual(rows[1]['pct_reference_date'], '2026-09-10')
        self.assertEqual(rows[2]['pct'], 0)
        self.assertEqual(rows[2]['pct_reference_date'], '2026-09-11')
        self.assertEqual(rows[2]['volume'], 0)
        self.assertEqual(rows[2]['amount'], 0)
        self.assertIsNone(rows[2]['turn'])

    def test_tdx_absent_volume_and_amount_remain_missing(self):
        with patch.object(tdx_local, 'rpc_call', return_value={'value': [
                {'Date': '20260914', 'Open': 10, 'Close': 10, 'High': 11, 'Low': 9}], 'latency_ms': 1}):
            row = tdx_local.kline('002848', n=1)['rows'][0]
        self.assertIsNone(row['amount'])
        self.assertIsNone(row['volume'])

    def test_research_history_keeps_missing_amount_and_reports_coverage(self):
        raw = {'rows': [{'date': f'2026-09-{day:02}', 'open': 10, 'close': 10 + day / 100,
                         'high': 11, 'low': 9, 'volume': 100, 'amount': None} for day in range(1, 15)]}
        rows = server._workflow_history_rows(raw)
        self.assertTrue(all(row['amount'] is None for row in rows))
        stats = server._workflow_series_metrics(rows)
        self.assertEqual(stats['amountCoverage'], 0)
        self.assertEqual(stats['volumeCoverage'], 1)
        self.assertEqual(stats['technicalIndicators']['status'], 'ready')


if __name__ == '__main__':
    unittest.main()
