import json
import os
import tempfile
import unittest
from datetime import datetime
from unittest.mock import patch

import server
from research_workflow import preview_research_intent


NOW = datetime(2026, 9, 5, 9, 0, tzinfo=server.BJC)
REQUEST = '未来5个交易日帮我跟踪工业富联的回购、半年报和量价变化，有实质变化再提醒我。'


class ResearchIntentPreviewTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.profile = os.path.join(self.temp.name, 'profile.json')
        self.profile_patch = patch.object(server, 'PROFILE_FILE', self.profile)
        self.profile_patch.start()

    def tearDown(self):
        self.profile_patch.stop()
        self.temp.cleanup()

    def test_plain_language_preview_is_editable_but_does_not_authorize_followups(self):
        result = preview_research_intent(
            REQUEST, [{'code': '601138', 'name': '工业富联'}], now=NOW)
        self.assertTrue(result['ready'])
        self.assertEqual(result['draft']['target']['code'], '601138')
        self.assertEqual(result['draft']['sources'], ['official_disclosures', 'market_quote'])
        self.assertFalse(result['draft']['reminderEnabled'])
        self.assertTrue(result['continuousRequested'])
        self.assertFalse(result['continuousWatchEnabled'])
        self.assertTrue(result['contract']['zeroWrite'])
        for key in ('workflowCreated', 'workflowRun', 'aiDutyEnabled',
                    'watchlistChanged', 'tradingAllowed'):
            self.assertFalse(result['contract'][key])

    def test_server_preview_does_not_write_profile_or_touch_external_sources(self):
        with open(self.profile, 'w', encoding='utf-8') as handle:
            json.dump({'schema': 1, 'revision': 3, 'updated_at': None, 'data': {}}, handle)
        with open(self.profile, 'rb') as handle:
            before = handle.read()
        before_stat = os.stat(self.profile)
        with patch.object(server, 'fetch', side_effect=AssertionError('external read')):
            result = server.preview_research_request(REQUEST)
        after_stat = os.stat(self.profile)
        self.assertTrue(result['ready'])
        with open(self.profile, 'rb') as handle:
            self.assertEqual(handle.read(), before)
        self.assertEqual(after_stat.st_mtime_ns, before_stat.st_mtime_ns)
        self.assertEqual(server.load_profile()['revision'], 3)

    def test_ambiguous_name_and_unsupported_window_ask_one_question(self):
        missing = preview_research_intent('未来5个交易日帮我跟踪一家公司的公告', [], now=NOW)
        self.assertFalse(missing['ready'])
        self.assertIn('6 位代码', missing['clarification'])
        unsupported = preview_research_intent(
            '未来7个交易日跟踪工业富联量价', [{'code': '601138', 'name': '工业富联'}], now=NOW)
        self.assertFalse(unsupported['ready'])
        self.assertIn('1、3、5、10 或 20', unsupported['clarification'])

    def test_chat_safe_action_recomputes_preview_and_still_does_not_write(self):
        result = server.preview_research_request(REQUEST)
        before = server.load_profile()['revision']
        actions = server.preview_chat_actions([{
            'type': 'research_draft_preview',
            'draft': result['draft'],
            'previewId': result['preview']['previewId'],
            'continuousRequested': True,
        }], 'local', NOW)
        self.assertEqual(len(actions['safeActions']), 1)
        self.assertEqual(actions['safeActions'][0]['type'], 'research_draft_preview')
        self.assertTrue(actions['safeActions'][0]['continuousRequested'])
        self.assertEqual(server.load_profile()['revision'], before)


if __name__ == '__main__':
    unittest.main()
