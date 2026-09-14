"""Bounded stock lookup: provider identity, fallback, and HTTP miss semantics."""

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server  # noqa: E402


class StockSearchTests(unittest.TestCase):
    def test_tdx_exact_name_and_code_without_directory_scan(self):
        response = {'value': [
            {'Code': '002848.SZ', 'Name': '高斯贝尔'},
            {'Code': '002848.SH', 'Name': '高斯贝尔'},
            {'Code': '601138.SH', 'Name': '工业富联'},
        ]}
        adapter = SimpleNamespace(rpc_call=lambda *args, **kwargs: response)
        with patch.object(server, 'tdx_local_api', adapter), \
                patch.object(server, 'em_all_stocks', side_effect=AssertionError('full scan')), \
                patch.object(server, 'fetch', side_effect=AssertionError('unneeded fallback')):
            for query in ('高斯贝尔', '002848'):
                self.assertEqual(server.search_stocks(query), [{
                    'code': '002848', 'market': 0, 'name': '高斯贝尔',
                    'industry': '',
                }])

    def test_fallback_requires_stock_type_code_exchange_and_name(self):
        payload = ('var suggestvalue="高斯贝尔,11,002848,sz002848,高斯贝尔;'
                   '假高斯贝尔,11,002848,sh002848,假高斯贝尔;'
                   '高斯贝尔,12,002848,sz002848,高斯贝尔;'
                   '工业富联,11,601138,sh601138,工业富联";').encode('gbk')
        with patch.object(server, '_tdx_search_stocks', side_effect=server.UpstreamError('offline')), \
                patch.object(server, 'fetch', return_value=payload) as fetch:
            self.assertEqual([r['code'] for r in server.search_stocks('高斯贝尔')],
                             ['002848'])
            url = fetch.call_args.args[0]
            self.assertIn('%E9%AB%98%E6%96%AF%E8%B4%9D%E5%B0%94', url)
            self.assertEqual(fetch.call_args.kwargs,
                             {'timeout': 5, 'raw': True, 'retry': 0})

    def test_empty_success_and_failed_sources_are_distinct(self):
        with patch.object(server, '_tdx_search_stocks', return_value=[]), \
                patch.object(server, '_sina_search_stocks', return_value=[]):
            self.assertEqual(server.search_stocks('无此股票'), [])
        with patch.object(server, '_tdx_search_stocks', side_effect=TimeoutError()), \
                patch.object(server, '_sina_search_stocks', side_effect=TimeoutError()):
            with self.assertRaisesRegex(server.UpstreamError, '暂不可用'):
                server.search_stocks('高斯贝尔')

    def test_tdx_none_is_empty_but_missing_value_is_failure(self):
        # TQ-Local reports no fuzzy matches as value=None; omission is malformed.
        with patch.object(server, 'tdx_local_api', SimpleNamespace(
                rpc_call=lambda *args, **kwargs: {'value': None})):
            self.assertEqual(server._tdx_search_stocks('无此股票'), [])
        with patch.object(server, 'tdx_local_api', SimpleNamespace(
                rpc_call=lambda *args, **kwargs: {})):
            with self.assertRaisesRegex(server.UpstreamError, '缺少 value'):
                server._tdx_search_stocks('高斯贝尔')

    def test_http_503_does_not_masquerade_as_empty_array(self):
        server.cache_drop('stock_search_')
        sent = []
        fake = SimpleNamespace(path='/api/search?q=002848',
                               send_json=lambda body, code=200: sent.append((code, body)))
        with patch.object(server, 'search_stocks', side_effect=server.UpstreamError('offline')):
            server.Handler.route_get(fake)
        self.assertEqual(sent, [(503, {'ok': False,
                                      'error': '股票检索暂不可用，请稍后重试'})])

    def test_sina_malformed_response_does_not_mean_no_match(self):
        with patch.object(server, 'fetch', return_value=b'var suggestvalue=N;'):
            with self.assertRaises(server.UpstreamError):
                server._sina_search_stocks('002848')


if __name__ == '__main__':
    unittest.main()
