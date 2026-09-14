import json
import os
import tempfile
import unittest
from datetime import datetime

import qmt_signal


class QmtSignalTests(unittest.TestCase):
    def payload(self):
        return {
            'schema': 1, 'source': 'qmt_signal_only', 'code': '601138',
            'market': 'SH', 'asOf': '2026-08-25',
            'generatedAt': '2026-08-25T15:01:00+08:00',
            'close': 60.15, 'ma5': 61.47, 'ma20': 63.022,
            'signal': 'NO_CROSS', 'regime': 'MA5_BELOW_MA20',
            'ordersEnabled': False,
        }

    def test_valid_file_is_normalized_as_read_only(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'signal.json')
            with open(path, 'w', encoding='utf-8') as handle:
                json.dump(self.payload(), handle)
            result = qmt_signal.read(path, datetime.fromisoformat('2026-08-25T16:00:00+08:00'))
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['code'], '601138')
        self.assertFalse(result['ordersEnabled'])
        self.assertTrue(result['readOnly'])

    def test_order_capability_is_rejected(self):
        payload = self.payload()
        payload['ordersEnabled'] = True
        with self.assertRaises(qmt_signal.QmtSignalError):
            qmt_signal.normalize(payload)

    def test_missing_file_waits_without_claiming_connection(self):
        result = qmt_signal.read(os.path.join(tempfile.gettempdir(), 'missing-qmt-signal.json'))
        self.assertEqual(result['status'], 'waiting')
        self.assertFalse(result['ordersEnabled'])


if __name__ == '__main__':
    unittest.main()
