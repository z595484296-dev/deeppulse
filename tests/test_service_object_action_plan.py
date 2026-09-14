import os
import tempfile
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

import server


NOW = datetime(2026, 8, 24, 14, 0, tzinfo=server.BJC)


def active_workflow(workflow_id='wf-1', label='工业富联'):
    workflow = {
        'id': workflow_id, 'kind': 'one_off', 'status': 'active',
        'title': label + '研究', 'question': '关键事实是否变化？',
        'target': {'code': '601138', 'name': label},
        'sources': ['official_disclosures', 'market_quote'],
    }
    workflow['watch'] = {
        'enabled': True, 'status': 'active', 'frequency': 'close',
        'delivery': 'center_only',
        'methodFingerprint': server.research_watch_method_fingerprint(workflow),
        'expiresAt': (NOW + timedelta(days=5)).isoformat(timespec='seconds'),
        'nextCheckAt': (NOW + timedelta(hours=1)).isoformat(timespec='seconds'),
    }
    return workflow


class ServiceObjectActionPlanTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.profile_patch = patch.object(
            server, 'PROFILE_FILE', os.path.join(self.temp.name, 'profile.json'))
        self.profile_patch.start()

    def tearDown(self):
        self.profile_patch.stop()
        self.temp.cleanup()

    def test_single_watch_pause_is_preview_confirm_idempotent_and_undoable(self):
        workflow = active_workflow()
        server.save_profile({'research_workflows': [workflow]})
        before = server.load_profile()['data']['research_workflows'][0]['watch']
        result = server.preview_chat_actions([{
            'type': 'service_object_control',
            'objectRef': 'research_watch:wf-1', 'operation': 'pause',
            'label': '客户端伪造名称', 'status': 'paused',
        }], 'local', NOW)
        self.assertEqual(result['rejectedActions'], [])
        plan = result['actionPlans'][0]
        self.assertEqual(plan['title'], '暂停研究值守：工业富联')
        self.assertEqual(plan['action']['label'], '工业富联')
        self.assertEqual(server.load_profile()['data']['research_workflows'][0]['watch'], before)

        first = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        second = server.mutate_chat_action_plan('confirm', plan['id'], NOW + timedelta(seconds=1))
        self.assertEqual(first['receipt']['id'], second['receipt']['id'])
        paused = server.load_profile()['data']['research_workflows'][0]['watch']
        self.assertEqual(paused['status'], 'paused')
        self.assertFalse(paused['enabled'])
        self.assertIsNone(paused['nextCheckAt'])
        undone = server.mutate_chat_action_plan('undo', plan['id'], NOW + timedelta(minutes=1))
        self.assertEqual(undone['plan']['status'], 'undone')
        restored = server.load_profile()['data']['research_workflows'][0]['watch']
        self.assertEqual(restored, before)

    def test_resume_recomputes_next_check_without_changing_other_workflows(self):
        first = active_workflow()
        first['watch'].update(enabled=False, status='paused', nextCheckAt=None)
        other = active_workflow('wf-2', '贵州茅台')
        server.save_profile({'research_workflows': [first, other]})
        other_before = server.load_profile()['data']['research_workflows'][1]
        plan = server.preview_chat_actions([{
            'type': 'service_object_control', 'objectRef': 'research_watch:wf-1',
            'operation': 'resume',
        }], 'local', NOW)['actionPlans'][0]
        result = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        self.assertEqual(result['receipt']['summary'], '已恢复研究值守：工业富联')
        rows = server.load_profile()['data']['research_workflows']
        self.assertEqual(rows[0]['watch']['status'], 'active')
        self.assertGreater(datetime.fromisoformat(rows[0]['watch']['nextCheckAt']), NOW)
        self.assertEqual(rows[1], other_before)

    def test_changed_watch_rejects_old_plan_and_non_manual_pause_cannot_resume(self):
        workflow = active_workflow()
        server.save_profile({'research_workflows': [workflow]})
        plan = server.preview_chat_actions([{
            'type': 'service_object_control', 'objectRef': 'research_watch:wf-1',
            'operation': 'pause',
        }], 'local', NOW)['actionPlans'][0]
        changed = server.load_profile()['data']['research_workflows'][0]
        changed['watch']['lastCheckedAt'] = NOW.isoformat(timespec='seconds')
        server.save_profile({'research_workflows': [changed]})
        with self.assertRaisesRegex(ValueError, '状态刚刚发生变化'):
            server.mutate_chat_action_plan('confirm', plan['id'], NOW)

        expired = active_workflow()
        expired['watch']['expiresAt'] = (NOW - timedelta(minutes=1)).isoformat(timespec='seconds')
        server.save_profile({'research_workflows': [expired]})
        rejected = server.preview_chat_actions([{
            'type': 'service_object_control', 'objectRef': 'research_watch:wf-1',
            'operation': 'resume',
        }], 'local', NOW)
        self.assertEqual(rejected['actionPlans'], [])
        self.assertIn('不能直接恢复', rejected['rejectedActions'][0]['reason'])

    def test_bulk_and_missing_objects_never_create_plans(self):
        server.save_profile({'research_workflows': [active_workflow()]})
        result = server.preview_chat_actions([
            {'type': 'service_object_control', 'objectRef': 'research_watch:all', 'operation': 'pause'},
            {'type': 'service_object_control', 'objectRef': 'research_watch:missing', 'operation': 'pause'},
            {'type': 'service_object_control', 'objectRef': 'event_service:main', 'operation': 'stop'},
        ], 'cloud', NOW)
        self.assertEqual(result['actionPlans'], [])
        self.assertEqual(len(result['rejectedActions']), 3)


if __name__ == '__main__':
    unittest.main()
