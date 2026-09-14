"""Keep the keyless built-Harness recording on the current prepare/complete contract."""
import json
from pathlib import Path
import unittest

from chan_explanation import prepare_harness_explanation, complete_harness_explanation, validate_explanation


class HarnessSnapshotFixtureTests(unittest.TestCase):
    def test_recorded_fixture_matches_current_pure_prepare_complete_contract(self):
        root = Path(__file__).resolve().parents[1]
        fixture = root / 'integrations/deepseek-harness/snapshot/examples/headless-agent/tests/deeppulse-chan-snapshots'
        snapshot = json.loads((fixture / 'snapshot.json').read_text(encoding='utf-8'))
        self.assertEqual(snapshot['context']['code'], 'DEMO001')
        self.assertIn('非真实证券', snapshot['context']['name'])
        body = {'snapshot': snapshot, 'question': '当前选中的线段有什么含义？',
                'requestId': 'snapshot_keyless_001', 'confirmed': True}
        prepared = prepare_harness_explanation(body)
        self.assertEqual((fixture / 'input.txt').read_text(encoding='utf-8').strip(), prepared['prompt'])
        replay = json.loads((fixture / 'replay.override.json').read_text(encoding='utf-8'))
        reply = ''.join(chunk['text'] for chunk in replay[0]['chunks'] if chunk['type'] == 'text-delta')
        answer = json.loads((fixture / 'answer.json').read_text(encoding='utf-8'))
        self.assertEqual(validate_explanation(reply), answer)
        result = complete_harness_explanation({
            'snapshot': snapshot, 'question': body['question'], 'requestId': body['requestId'],
            'snapshotId': prepared['snapshotId'], 'reply': reply,
            'sessionId': 'deeppulse-frozen-chart', 'model': 'deeppulse-snapshot/frozen',
        })
        self.assertEqual(result['answer'], answer)
        self.assertEqual(result['transport'], 'harness')
        self.assertFalse(result['historyIncluded'])
        self.assertTrue(result['unverified'])


if __name__ == '__main__':
    unittest.main()
