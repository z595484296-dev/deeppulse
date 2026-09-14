import json
import unittest
from copy import deepcopy
from datetime import datetime
from unittest.mock import patch

import server


NOW = datetime(2026, 9, 5, 9, 30, tzinfo=server.BJC)


def task(key, title, result=False):
    row = {
        'id': key, 'itemId': key, 'taskKey': key,
        'sourceType': 'workflow', 'sourceId': key.split(':')[-1],
        'title': title, 'reason': '来自你的明确研究流程',
        'dataAsOf': '2026-09-05T09:20:00+08:00',
        'sourceLabel': '已确认研究来源',
        'stateFingerprint': 'state-' + key,
        'fingerprint': 'nudge-' + key,
        'evidence': {'available': 3, 'status': '来源读取完成', 'missing': []},
        'nextAction': {'type': 'view_result', 'label': '查看研究结果',
                       'page': 'strategy', 'workflowId': key.split(':')[-1]},
        'target': {'page': 'strategy', 'entityType': 'research_workflow',
                   'entityId': key.split(':')[-1]},
    }
    if result:
        row['taskResult'] = {'runId': 'run-1', 'summary': {'usableSources': 3}}
    return row


def inventory():
    return {
        'summary': {'activeCount': 2, 'configuredCount': 3, 'attentionCount': 1,
                    'text': '本机有 2 项正在运行，1 组需要处理'},
        'delivery': {'pendingAttention': 2, 'mode': 'balanced'},
        'groups': [{
            'id': 'research_watch', 'label': '研究值守', 'status': 'degraded',
            'statusLabel': '部分降级', 'activeCount': 1, 'attentionCount': 1,
            'configuredCount': 2, 'summary': '1 项正在值守',
            'nextAt': '2026-09-05T09:45:00+08:00',
            'lastCheckedAt': '2026-09-05T09:25:00+08:00',
            'health': {'state': 'degraded', 'label': '部分降级',
                       'reason': '通达信暂不可用，其余来源继续'},
            'stateFingerprint': 'service-state-1',
            'items': [{'apiKey': 'must-not-leak'}],
        }],
    }


class WhaleServiceDeskTests(unittest.TestCase):
    def call(self, cockpit):
        with patch.object(server, 'research_cockpit_status', return_value=deepcopy(cockpit)), \
                patch.object(server, 'service_inventory_status', return_value=inventory()):
            return server.whale_service_desk_status(
                {'schema': 1, 'revision': 7, 'data': {}}, NOW,
                {'overall': 'ok', 'components': []})

    def test_primary_order_matches_whale_result_then_continuity_then_nudge_then_quiet(self):
        focus = task('workflow:focus', '普通焦点')
        nudge = task('workflow:nudge', '新提醒')
        continuity = task('workflow:continue', '继续中的任务')
        result = task('workflow:result', '新研究结果', result=True)
        base = {
            'summary': {'total': 4}, 'focus': [focus], 'items': [focus],
            'nudge': result,
            'continuity': {'status': 'ready', 'resumeTask': continuity},
            'map': {}, 'preferences': {}, 'boundary': '只读',
        }
        self.assertEqual(self.call(base)['primaryTask']['taskKey'], 'workflow:result')
        base['nudge'] = nudge
        self.assertEqual(self.call(base)['primaryTask']['taskKey'], 'workflow:continue')
        base['continuity'] = {'status': 'none', 'resumeTask': None}
        self.assertEqual(self.call(base)['primaryTask']['taskKey'], 'workflow:nudge')
        base['nudge'] = None
        quiet = self.call(base)
        self.assertIsNone(quiet['primaryTask'])
        self.assertEqual(quiet['research']['focus'][0]['taskKey'], 'workflow:focus')

    def test_contract_is_bounded_read_only_and_does_not_leak_service_items(self):
        attention = task('attention:price-1', '工业富联价格条件达到')
        attention['sourceType'] = 'attention'
        cockpit = {
            'summary': {'total': 1}, 'focus': [attention], 'items': [attention, attention],
            'nudge': None, 'continuity': {'status': 'none'},
            'map': {}, 'preferences': {}, 'boundary': '只读',
        }
        value = self.call(cockpit)
        self.assertEqual(value['profileRevision'], 7)
        self.assertEqual(value['modelVersion'], 'whale-service-desk-v1')
        self.assertEqual(len(value['attention']['top']), 1)
        self.assertEqual(value['services']['issue']['id'], 'research_watch')
        self.assertNotIn('items', value['services']['groups'][0])
        self.assertNotIn('apiKey', json.dumps(value, ensure_ascii=False))
        self.assertTrue(value['contract']['readOnly'])
        self.assertFalse(value['contract']['networkProbe'])
        self.assertFalse(value['contract']['marketFetch'])
        self.assertFalse(value['contract']['aiInvocation'])
        self.assertFalse(value['contract']['automaticTrading'])

    def test_visible_content_fingerprint_is_stable_and_changes_with_task_state(self):
        first = task('workflow:one', '工业富联研究')
        cockpit = {
            'summary': {'total': 1}, 'focus': [first], 'items': [first],
            'nudge': None, 'continuity': {'status': 'none'},
            'map': {}, 'preferences': {}, 'boundary': '只读',
        }
        a = self.call(cockpit)
        b = self.call(cockpit)
        self.assertEqual(a['contentFingerprint'], b['contentFingerprint'])
        cockpit['nudge'] = first
        c = self.call(cockpit)
        self.assertNotEqual(a['contentFingerprint'], c['contentFingerprint'])
        cockpit['nudge']['stateFingerprint'] = 'changed-state'
        c = self.call(cockpit)
        self.assertNotEqual(a['contentFingerprint'], c['contentFingerprint'])


if __name__ == '__main__':
    unittest.main()
