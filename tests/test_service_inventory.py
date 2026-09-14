import json
import os
import tempfile
import unittest
from copy import deepcopy
from datetime import datetime
from unittest.mock import patch

import server


NOW = datetime(2026, 8, 24, 14, 0, tzinfo=server.BJC)


class ServiceInventoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.profile = os.path.join(self.temp.name, 'profile.json')
        self.config = os.path.join(self.temp.name, 'config.json')
        self.profile_patch = patch.object(server, 'PROFILE_FILE', self.profile)
        self.config_patch = patch.object(server, 'CONFIG_FILE', self.config)
        self.profile_patch.start()
        self.config_patch.start()
        self.routine_runtime = deepcopy(server._routine_runtime)
        self.event_runtime = deepcopy(server._event_service_runtime)
        self.monitor_runtime = deepcopy(server._monitor_runtime)

    def tearDown(self):
        server._routine_runtime.clear()
        server._routine_runtime.update(self.routine_runtime)
        server._event_service_runtime.clear()
        server._event_service_runtime.update(self.event_runtime)
        server._monitor_runtime.clear()
        server._monitor_runtime.update(self.monitor_runtime)
        self.config_patch.stop()
        self.profile_patch.stop()
        self.temp.cleanup()

    def test_catalog_is_one_read_only_snapshot_and_covers_every_service_family(self):
        server.save_profile({
            'market_routine': {
                'tasks': {'pre_market': True, 'intraday': False, 'close_review': True},
                'delivery': 'center_only',
            },
            'event_service': {'enabled': False},
            'background_monitor': {'enabled': False},
            'alerts': [
                {'id': 'a1', 'code': '601138', 'name': '工业富联', 'dir': 'up',
                 'price': 70, 'triggered': False},
                {'id': 'a2', 'code': '601138', 'name': '工业富联', 'dir': 'down',
                 'price': 50, 'triggered': True},
            ],
            'observation_rules': [{
                'id': 'o1', 'status': 'active', 'title': '情绪温度观察',
                'expiresAt': '2026-08-30T15:00:00+08:00',
                'runtime': {'state': 'armed'},
            }],
            'research_workflows': [{
                'id': 'w1', 'status': 'active', 'title': '工业富联研究',
                'question': '是否出现新的官方披露？',
                'target': {'code': '601138', 'name': '工业富联'},
                'watch': {'status': 'active', 'delivery': 'center_only',
                          'nextCheckAt': '2026-08-24T15:30:00+08:00'},
            }],
            'attention_preferences': {'mode': 'balanced', 'desktopSystemEnabled': True},
            'attention_inbox': [{'id': 'n1', 'createdAt': int(NOW.timestamp() * 1000),
                                 'expiresAt': int(NOW.timestamp() * 1000) + 100000}],
        })
        server._event_service_runtime.update(state='error', last_error='旧错误不应污染未授权服务')
        server._monitor_runtime.update(state='disabled')
        with open(self.profile, 'rb') as handle:
            before = handle.read()
        with patch.object(server, 'research_watch_state', return_value='active'), \
                patch.object(server, 'market_calendar_info', side_effect=AssertionError('network probe')), \
                patch.object(server, 'collect_event_impact', side_effect=AssertionError('event read')):
            result = server.service_inventory_status(NOW)
        with open(self.profile, 'rb') as handle:
            self.assertEqual(before, handle.read())

        self.assertEqual([row['id'] for row in result['groups']],
                         ['routine', 'event', 'research_watch', 'conditions', 'ai_duty'])
        self.assertEqual(result['profileRevision'], server.load_profile()['revision'])
        self.assertTrue(result['contract']['readOnly'])
        self.assertFalse(result['contract']['networkProbe'])
        self.assertFalse(result['contract']['aiInvocation'])
        event = next(row for row in result['groups'] if row['id'] == 'event')
        self.assertEqual(event['status'], 'off')
        self.assertEqual(event['attentionCount'], 0)
        research = next(row for row in result['groups'] if row['id'] == 'research_watch')
        self.assertEqual(research['activeCount'], 1)
        conditions = next(row for row in result['groups'] if row['id'] == 'conditions')
        self.assertEqual(conditions['activeCount'], 1)
        self.assertEqual(conditions['configuredCount'], 2)
        self.assertEqual(conditions['statusLabel'], '需要处理')
        self.assertIn('已保存，但后台监控尚未开启', conditions['health']['reason'])
        price = next(row for row in conditions['items'] if row['objectRef'] == 'price_alert:a1')
        observation = next(row for row in conditions['items'] if row['objectRef'] == 'observation_rule:o1')
        self.assertEqual(price['health']['label'], '未监控')
        self.assertEqual(observation['health']['state'], 'ok')
        self.assertTrue(all(group['directMutationAllowed'] is False for group in result['groups']))
        self.assertTrue(research['items'][0]['directMutationAllowed'])
        self.assertEqual(result['delivery']['pendingAttention'], 1)
        refs = [item['objectRef'] for group in result['groups'] for item in group.get('items') or []]
        self.assertEqual(len(refs), len(set(refs)))
        self.assertTrue(all(item.get('stateFingerprint')
                            for group in result['groups'] for item in group.get('items') or []))

    def test_manual_service_links_survive_the_server_action_sanitizer(self):
        result = server.preview_chat_actions([
            {'type': 'open_view', 'view': 'services', 'manual': True},
            {'type': 'open_view', 'view': 'attention', 'manual': True,
             'label': '查看提醒（2）<script>'},
        ], 'local', NOW)
        self.assertEqual(result['safeActions'][0], {
            'type': 'open_view', 'view': 'services', 'manual': True,
        })
        self.assertEqual(result['safeActions'][1], {
            'type': 'open_view', 'view': 'attention', 'manual': True,
            'label': '查看提醒（2）script',
        })
        cloud = server.preview_chat_actions([{
            'type': 'open_view', 'view': 'services', 'manual': True, 'label': '看似无害',
        }], 'llm', NOW)
        self.assertEqual(cloud['safeActions'], [{'type': 'open_view', 'view': 'services'}])

    def test_identity_is_stable_while_state_fingerprint_changes(self):
        server.save_profile({'market_routine': {
            'tasks': {'pre_market': True, 'intraday': False, 'close_review': False},
        }})
        first = server.service_inventory_status(NOW)
        first_item = first['groups'][0]['items'][0]
        server.save_profile({'market_routine': {
            'tasks': {'pre_market': True, 'intraday': False, 'close_review': False},
            'paused_until': '2026-08-25T08:00:00+08:00',
        }})
        second = server.service_inventory_status(NOW)
        second_item = second['groups'][0]['items'][0]
        self.assertEqual(first_item['objectRef'], second_item['objectRef'])
        self.assertNotEqual(first_item['stateFingerprint'], second_item['stateFingerprint'])

    def test_duplicate_and_triggered_records_do_not_inflate_active_count(self):
        server.save_profile({
            'background_monitor': {'enabled': True},
            'alerts': [
                {'id': 'same', 'code': '601138', 'triggered': False},
                {'id': 'same', 'code': '601138', 'triggered': False},
                {'id': 'done', 'code': '600519', 'triggered': True},
                {'id': '', 'code': '000001', 'triggered': False},
            ],
        })
        result = server.service_inventory_status(NOW)
        conditions = next(row for row in result['groups'] if row['id'] == 'conditions')
        self.assertEqual(conditions['activeCount'], 1)
        self.assertEqual([row['objectRef'] for row in conditions['items']], ['price_alert:same'])

    def test_zero_source_failures_stay_healthy_and_paused_objects_remain_visible(self):
        profile = {'revision': 7, 'data': {
            'research_workflows': [{
                'id': 'watch-1', 'status': 'active', 'title': '研究值守',
                'watch': {'status': 'active', 'sourceFailures': {'official': 0}},
            }],
            'observation_rules': [{
                'id': 'paused-1', 'status': 'paused', 'title': '暂停的观察规则',
                'expiresAt': '2026-08-30T15:00:00+08:00',
                'runtime': {'state': 'paused'},
            }],
        }}
        with patch.object(server, 'research_watch_state', return_value='active'):
            result = server.service_inventory_status(NOW, profile)
        research = next(row for row in result['groups'] if row['id'] == 'research_watch')
        conditions = next(row for row in result['groups'] if row['id'] == 'conditions')
        self.assertEqual(research['status'], 'ok')
        self.assertIsNone(research['items'][0]['health']['reason'])
        self.assertEqual(conditions['status'], 'paused')
        self.assertEqual(conditions['items'][0]['authorization'], 'paused')

    def test_historical_source_errors_do_not_interrupt_inactive_watches(self):
        profile = {'revision': 17, 'data': {'research_workflows': [{
            'id': 'old-watch', 'status': 'active', 'title': '工业富联研究',
            'target': {'name': '工业富联'},
            'watch': {'status': 'active', 'sourceFailures': {'tdx_local': 3},
                      'pausedSources': ['akshare_macro']},
        }]}}
        before = deepcopy(profile)
        for state, expected, label in [
            ('expired', 'off', '已到期'), ('workflow_inactive', 'off', '已结束'),
            ('off', 'off', '未开启'), ('stopped', 'off', '已停止'),
            ('paused', 'paused', '已暂停'),
        ]:
            with self.subTest(state=state), patch.object(server, 'research_watch_state', return_value=state):
                result = server.service_inventory_status(NOW, profile)
            group = next(row for row in result['groups'] if row['id'] == 'research_watch')
            self.assertEqual(group['status'], expected)
            self.assertEqual(group['attentionCount'], 0)
            self.assertEqual(group['items'][0]['runtimeLabel'], label)
            self.assertIsNone(group['health']['reason'])
        self.assertEqual(profile, before)

    def test_current_watch_failure_explains_the_affected_research(self):
        profile = {'revision': 18, 'data': {'research_workflows': [{
            'id': 'current-watch', 'status': 'active', 'target': {'name': '工业富联'},
            'watch': {'status': 'active', 'sourceFailures': {'tdx_local': 2}},
        }]}}
        for state in ['active', 'source_paused', 'reauthorization_required']:
            with self.subTest(state=state), patch.object(server, 'research_watch_state', return_value=state):
                result = server.service_inventory_status(NOW, profile)
            group = next(row for row in result['groups'] if row['id'] == 'research_watch')
            self.assertEqual(group['attentionCount'], 1)
            self.assertIn('工业富联', group['health']['reason'])
            self.assertIn('重新确认' if state == 'reauthorization_required' else '通达信 TQ-Local',
                          group['health']['reason'])

    def test_suspended_ai_duty_and_unready_provider_are_not_reported_as_healthy(self):
        profile = {'revision': 8, 'data': {
            'research_workflows': [{'id': 'wf', 'status': 'active', 'title': '工业富联研究'}],
            'ai_research_delegations': [{'workflowId': 'wf', 'status': 'active'}],
        }}
        with patch.object(server, 'ai_research_provider_status', return_value={
                'ready': False, 'reason': '独立 AI 尚未验证'}), \
                patch.object(server, 'ai_research_delegation_state',
                             return_value='suspended_reconfirm'):
            suspended = server.service_inventory_status(NOW, profile)
        duty = next(row for row in suspended['groups'] if row['id'] == 'ai_duty')
        self.assertEqual(duty['status'], 'blocked')
        self.assertEqual(duty['items'][0]['authorization'], 'reauthorization_required')

        with patch.object(server, 'ai_research_provider_status', return_value={
                'ready': False, 'reason': '独立 AI 尚未验证'}), \
                patch.object(server, 'ai_research_delegation_state', return_value='active'):
            unready = server.service_inventory_status(NOW, profile)
        duty = next(row for row in unready['groups'] if row['id'] == 'ai_duty')
        self.assertEqual(duty['items'][0]['health']['label'], 'AI 不可用')
        self.assertEqual(duty['activeCount'], 0)

    def test_event_evidence_failure_is_degraded_without_blocking_the_main_radar(self):
        profile = {'revision': 9, 'data': {'event_service': {'enabled': True}}}
        server._event_service_runtime.update(
            state='no_new_items', last_error=None, last_evidence_error='假设证据补充失败')
        result = server.service_inventory_status(NOW, profile)
        event = next(row for row in result['groups'] if row['id'] == 'event')
        self.assertEqual(event['status'], 'degraded')
        self.assertEqual(event['health']['reason'], '假设证据补充失败')

    def test_blocked_services_remain_authorized_but_are_not_counted_as_running(self):
        profile = {'revision': 10, 'data': {
            'market_routine': {'tasks': {
                'pre_market': True, 'intraday': False, 'close_review': False,
            }},
            'event_service': {'enabled': True},
            'background_monitor': {'enabled': True},
            'alerts': [{'id': 'a', 'code': '601138', 'dir': 'up', 'price': 70}],
        }}
        server._routine_runtime.update(state='error', last_error='日程失败')
        server._event_service_runtime.update(state='error', last_error='事件失败')
        server._monitor_runtime.update(state='error', last_error='监控失败')
        result = server.service_inventory_status(NOW, profile)
        self.assertEqual(result['summary']['activeCount'], 0)
        self.assertEqual(result['summary']['authorizedCount'], 3)
        self.assertEqual(result['summary']['attentionCount'], 3)
        self.assertIn('0 项正在运行，3 项已授权，3 组需要处理', result['summary']['text'])


if __name__ == '__main__':
    unittest.main()
