import unittest

from technical_indicators import calculate


class TechnicalIndicatorsTests(unittest.TestCase):
    def test_calculates_transparent_indicators_without_signals(self):
        rows = []
        for index in range(90):
            close = 50 + index * 0.2
            rows.append({
                'date': '2026%04d' % (index + 1),
                'open': close - 0.1, 'close': close,
                'high': close + 1, 'low': close - 1,
                'volume': 1_000_000 + index * 10_000,
                'amount': 50_000_000 + index * 100_000,
            })
        result = calculate(rows)
        self.assertEqual(result['status'], 'ready')
        self.assertEqual(result['observations'], 90)
        self.assertEqual(result['lastClose'], 67.8)
        self.assertEqual([row['period'] for row in result['movingAverages']],
                         [5, 10, 20, 30, 60])
        self.assertEqual(result['referenceLevels'][0]['low']['value'], 65.0)
        self.assertEqual(result['referenceLevels'][0]['high']['value'], 68.8)
        self.assertIsNotNone(result['rsi14'])
        self.assertIsNotNone(result['atr14'])
        self.assertIsNotNone(result['macd']['histogram'])
        self.assertIsNotNone(result['bollinger'])
        self.assertIn('仅为统计参考位', result['methods']['referenceLevels'])
        self.assertNotIn('signal', result)
        self.assertNotIn('action', result)

    def test_short_history_is_explicitly_insufficient(self):
        result = calculate([{'date': '20260821', 'close': 62.84}] * 5)
        self.assertEqual(result['status'], 'insufficient')
        self.assertEqual(result['observations'], 5)
        self.assertNotIn('movingAverages', result)


if __name__ == '__main__':
    unittest.main()
