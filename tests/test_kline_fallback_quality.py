import json
import unittest
from datetime import date, timedelta
from unittest.mock import patch

import server


def bars(dates):
    return [{'date': day, 'open': 10.0, 'high': 11.0, 'low': 9.0,
             'close': 10.5} for day in dates]


LOCAL_GAP = bars(['2026-08-20', '2026-08-21', '2026-09-14'])
PUBLIC_COMPLETE = bars(['2026-08-20', '2026-08-21', '2026-08-24',
                        '2026-09-01', '2026-09-08', '2026-09-11', '2026-09-14'])


def spring_and_late_august_series():
    current = date(2025, 7, 1)
    end = date(2026, 9, 14)
    public_dates = []
    while current <= end:
        spring = date(2026, 2, 14) <= current <= date(2026, 2, 23)
        if current.weekday() < 5 and not spring:
            public_dates.append(current.isoformat())
        current += timedelta(days=1)
    local_dates = [day for day in public_dates
                   if not ('2026-08-21' < day < '2026-09-14')]
    return bars(local_dates), bars(public_dates)


class KlineFallbackQualityTests(unittest.TestCase):
    def test_suspect_local_gap_replaced_by_whole_public_series(self):
        local = {'source': 'tdx_local', 'rows': LOCAL_GAP,
                 'history_quality': {'continuity': 'unverified'}}
        public = {'rows': PUBLIC_COMPLETE}
        with patch.object(server, 'tdx_read_kline', return_value=local), \
                patch.object(server, 'em_kline_any', return_value=public) as em, \
                patch.object(server, 'tq_kline') as tq:
            result = server.kline_with_fallback('601138', 101, 1, 90)
        self.assertIs(result['rows'], PUBLIC_COMPLETE)
        self.assertEqual(result['source'], 'em')
        self.assertEqual(result['history_quality']['selection_reason'],
                         'tdx_suspect_gap_public_replacement')
        self.assertEqual(result['history_quality']['local_calendar_gaps'][0]['calendar_days'], 24)
        self.assertEqual(result['history_quality']['continuity'], 'unverified')
        em.assert_called_once_with(server.secid_of('601138'), 101, 1, 90)
        tq.assert_not_called()

    def test_clean_local_keeps_existing_fast_path(self):
        local = {'source': 'tdx_local', 'rows': bars(['2026-09-11', '2026-09-14'])}
        with patch.object(server, 'tdx_read_kline', return_value=local), \
                patch.object(server, 'em_kline_any') as em, \
                patch.object(server, 'tq_kline') as tq:
            result = server.kline_with_fallback('601138', 101, 1, 90)
        self.assertIs(result, local)
        em.assert_not_called()
        tq.assert_not_called()

    def test_invalid_eastmoney_uses_tencent_same_adjustment(self):
        local = {'source': 'tdx_local', 'rows': LOCAL_GAP}
        reverse = {'rows': list(reversed(PUBLIC_COMPLETE))}
        tencent = {'rows': PUBLIC_COMPLETE}
        with patch.object(server, 'tdx_read_kline', return_value=local), \
                patch.object(server, 'em_kline_any', return_value=reverse), \
                patch.object(server, 'tq_kline', return_value=tencent) as tq:
            result = server.kline_with_fallback('601138', 101, 2, 90)
        self.assertEqual(result['source'], 'tq')
        self.assertIs(result['rows'], PUBLIC_COMPLETE)
        tq.assert_called_once_with('601138', 90, 101, fqt=2)

    def test_both_public_sources_bad_retains_labelled_local_history(self):
        local = {'source': 'tdx_local', 'rows': LOCAL_GAP,
                 'history_quality': {'continuity': 'unverified', 'note': 'old'}}
        bad_ohlc = {'rows': [dict(PUBLIC_COMPLETE[0], low=12)]}
        with patch.object(server, 'tdx_read_kline', return_value=local), \
                patch.object(server, 'em_kline_any', return_value=bad_ohlc), \
                patch.object(server, 'tq_kline', return_value={'rows': LOCAL_GAP}):
            result = server.kline_with_fallback('601138', 101, 1, 90)
        self.assertIs(result, local)
        self.assertEqual(result['source'], 'tdx_local')
        self.assertEqual(result['history_quality']['selection_reason'],
                         'tdx_suspect_gap_no_valid_replacement')
        self.assertTrue(result['history_quality']['public_fallback_attempted'])
        self.assertIn('不能视为连续样本', result['history_quality']['note'])

    def test_structurally_invalid_local_cannot_be_returned(self):
        invalid = {'source': 'tdx_local', 'rows': [dict(LOCAL_GAP[0], close=float('nan'))]}
        with patch.object(server, 'tdx_read_kline', return_value=invalid), \
                patch.object(server, 'em_kline_any', return_value={'rows': []}), \
                patch.object(server, 'tq_kline', return_value={'rows': []}):
            with self.assertRaises(server.UpstreamError):
                server.kline_with_fallback('601138', 101, 1, 90)

    def test_old_or_short_continuous_public_cannot_replace_local(self):
        local = {'source': 'tdx_local', 'rows': LOCAL_GAP}
        stale = {'code': '601138', 'rows': bars([
            '2026-08-18', '2026-08-19', '2026-08-20'])}
        short = {'code': '601138', 'rows': bars([
            '2026-09-11', '2026-09-14'])}
        with patch.object(server, 'tdx_read_kline', return_value=local), \
                patch.object(server, 'em_kline_any', return_value=stale), \
                patch.object(server, 'tq_kline', return_value=short):
            result = server.kline_with_fallback('601138', 101, 1, 90)
        self.assertIs(result, local)
        self.assertEqual(result['history_quality']['selection_reason'],
                         'tdx_suspect_gap_no_valid_replacement')

    def test_shared_spring_11_days_allowed_when_public_repairs_late_gap(self):
        local_rows, public_rows = spring_and_late_august_series()
        self.assertEqual([gap['calendar_days'] for gap in
                          server._kline_quality(local_rows, 101)], [11, 24])
        self.assertEqual([gap['calendar_days'] for gap in
                          server._kline_quality(public_rows, 101)], [11])
        local = {'code': '601138', 'source': 'tdx_local', 'rows': local_rows}
        public = {'code': '601138', 'rows': public_rows}
        with patch.object(server, 'tdx_read_kline', return_value=local), \
                patch.object(server, 'em_kline_any', return_value=public), \
                patch.object(server, 'tq_kline') as tq:
            result = server.kline_with_fallback('601138', 101, 1, 320)
        self.assertEqual(result['source'], 'em')
        self.assertIs(result['rows'], public_rows)
        self.assertEqual([gap['calendar_days'] for gap in
                          result['history_quality']['calendar_gaps']], [11])
        self.assertEqual([gap['calendar_days'] for gap in
                          result['history_quality']['local_calendar_gaps']], [11, 24])
        self.assertEqual(result['history_quality']['continuity'], 'unverified')
        tq.assert_not_called()

    def test_only_shared_gap_without_new_dates_is_not_improvement(self):
        local_rows, _ = spring_and_late_august_series()
        local = {'source': 'tdx_local', 'rows': local_rows}
        same = {'code': '601138', 'rows': local_rows}
        with patch.object(server, 'tdx_read_kline', return_value=local), \
                patch.object(server, 'em_kline_any', return_value=same), \
                patch.object(server, 'tq_kline', return_value=same):
            result = server.kline_with_fallback('601138', 101, 1, 320)
        self.assertIs(result, local)
        self.assertEqual(result['history_quality']['selection_reason'],
                         'tdx_suspect_gap_no_valid_replacement')

    def test_public_new_long_gap_is_rejected_even_if_local_gap_repaired(self):
        local_rows, public_rows = spring_and_late_august_series()
        new_gap_rows = [row for row in public_rows
                        if not ('2026-07-01' <= row['date'] <= '2026-07-15')]
        local = {'source': 'tdx_local', 'rows': local_rows}
        candidate = {'code': '601138', 'rows': new_gap_rows}
        with patch.object(server, 'tdx_read_kline', return_value=local), \
                patch.object(server, 'em_kline_any', return_value=candidate), \
                patch.object(server, 'tq_kline', return_value=candidate):
            result = server.kline_with_fallback('601138', 101, 1, 320)
        self.assertIs(result, local)

    def test_public_spring_gap_allowed_when_local_source_unavailable(self):
        _, public_rows = spring_and_late_august_series()
        public = {'code': '601138', 'rows': public_rows}
        with patch.object(server, 'tdx_read_kline', side_effect=RuntimeError('offline')), \
                patch.object(server, 'em_kline_any', return_value=public), \
                patch.object(server, 'tq_kline') as tq:
            result = server.kline_with_fallback('601138', 101, 1, 320)
        self.assertEqual(result['source'], 'em')
        self.assertEqual(result['history_quality']['calendar_gaps'][0]['calendar_days'], 11)
        tq.assert_not_called()

    def test_wrong_public_stock_code_cannot_replace_local(self):
        local = {'source': 'tdx_local', 'rows': LOCAL_GAP}
        wrong = {'code': '600519', 'rows': PUBLIC_COMPLETE}
        with patch.object(server, 'tdx_read_kline', return_value=local), \
                patch.object(server, 'em_kline_any', return_value=wrong), \
                patch.object(server, 'tq_kline', return_value=wrong):
            result = server.kline_with_fallback('601138', 101, 1, 90)
        self.assertIs(result, local)
        self.assertEqual(result['source'], 'tdx_local')

    def test_wrong_public_stock_code_is_rejected_without_local(self):
        wrong = {'code': '600519', 'rows': PUBLIC_COMPLETE}
        with patch.object(server, 'tdx_read_kline', side_effect=RuntimeError('offline')), \
                patch.object(server, 'em_kline_any', return_value=wrong), \
                patch.object(server, 'tq_kline', return_value=wrong):
            with self.assertRaises(server.UpstreamError):
                server.kline_with_fallback('601138', 101, 1, 90)

    def test_public_fallback_rejects_empty_and_bad_dates(self):
        with patch.object(server, 'tdx_read_kline', side_effect=RuntimeError('offline')), \
                patch.object(server, 'em_kline_any', return_value={'rows': []}), \
                patch.object(server, 'tq_kline', return_value={'rows': list(reversed(PUBLIC_COMPLETE))}):
            with self.assertRaises(server.UpstreamError):
                server.kline_with_fallback('601138', 101, 1, 90)

    def test_weekly_does_not_flag_normal_calendar_span(self):
        self.assertEqual(server._kline_quality(bars(['2026-08-07', '2026-08-21']), 102), [])
        self.assertEqual(server._kline_quality(LOCAL_GAP, 101)[0]['calendar_days'], 24)

    def test_tencent_uses_exact_requested_adjustment_and_never_downgrades(self):
        for fqt, suffix, key in [(0, '', 'day'), (1, 'qfq', 'qfqday'),
                                 (2, 'hfq', 'hfqday')]:
            with self.subTest(fqt=fqt):
                payload = {'data': {'sh601138': {key: [
                    ['2026-09-14', '10', '10.5', '11', '9', '100']]}}}
                with patch.object(server, 'fetch', return_value=json.dumps(payload)) as fetch:
                    result = server.tq_kline('601138', 1, 101, fqt=fqt)
                self.assertEqual(result['rows'][0]['date'], '2026-09-14')
                self.assertTrue(fetch.call_args.args[0].endswith(',1,' + suffix))
        payload = {'data': {'sh601138': {'day': [
            ['2026-09-14', '10', '10.5', '11', '9', '100']]}}}
        with patch.object(server, 'fetch', return_value=json.dumps(payload)):
            with self.assertRaisesRegex(server.UpstreamError, '前复权'):
                server.tq_kline('601138', 1, 101, fqt=1)

    def test_sh_index_tencent_fallback_requests_unadjusted_day(self):
        index = {'code': '000001', 'rows': bars(['2026-09-14'])}
        with patch.object(server, 'tdx_read_kline', side_effect=RuntimeError('offline')), \
                patch.object(server, 'em_kline_any', side_effect=RuntimeError('offline')), \
                patch.object(server, '_mark_host_down'), \
                patch.object(server, 'tq_kline', return_value=index) as tq:
            result = server.sh_index_kline(90)
        self.assertIs(result, index)
        self.assertEqual(result['source'], 'tq')
        tq.assert_called_once_with('000001', 90, 101, tcode='sh000001', fqt=0)


if __name__ == '__main__':
    unittest.main()
