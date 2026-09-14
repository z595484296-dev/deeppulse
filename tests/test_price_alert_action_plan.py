import os
import tempfile
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

import server


NOW = datetime(2026, 8, 24, 10, 0, tzinfo=server.BJC)


class PriceAlertActionPlanTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.profile = os.path.join(self.temp.name, 'profile.json')
        self.profile_patch = patch.object(server, 'PROFILE_FILE', self.profile)
        self.profile_patch.start()
        self.resolver_patch = patch.object(
            server, '_resolve_chat_security',
            side_effect=lambda code, fallback='': {
                '601138': {'code': '601138', 'name': '工业富联'},
                '600519': {'code': '600519', 'name': '贵州茅台'},
            }.get(str(code)),
        )
        self.resolver_patch.start()

    def tearDown(self):
        self.resolver_patch.stop()
        self.profile_patch.stop()
        self.temp.cleanup()

    def preview(self, **overrides):
        action = {'type': 'price_alert_create', 'code': '601138',
                  'dir': 'up', 'price': 68.5}
        action.update(overrides)
        return server.preview_chat_actions([action], 'test', NOW)

    def test_preview_is_zero_business_write_and_ignores_forged_fields(self):
        before = server.load_profile()
        result = self.preview(name='伪造名称', id='client-id', triggered=True, confirmed=True)
        plan = result['actionPlans'][0]
        after = server.load_profile()
        self.assertNotIn('alerts', before['data'])
        self.assertNotIn('alerts', after['data'])
        self.assertEqual(plan['status'], 'pending')
        self.assertEqual(plan['action']['name'], '工业富联')
        self.assertTrue(plan['action']['alertId'].startswith('alert_'))
        self.assertNotIn('triggered', plan['action'])
        self.assertIn('后台监控未开启', plan['detail'])
        self.assertFalse(server.load_monitor_config()['enabled'])

    def test_confirm_is_atomic_idempotent_and_precisely_reversible(self):
        plan = self.preview()['actionPlans'][0]
        first = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        replay = server.mutate_chat_action_plan('confirm', plan['id'], NOW + timedelta(seconds=1))
        self.assertEqual(first['receipt']['id'], replay['receipt']['id'])
        self.assertEqual(len(replay['alerts']), 1)
        self.assertIn('后台监控尚未开启', replay['receipt']['summary'])
        self.assertFalse(server.load_monitor_config()['enabled'])
        undone = server.mutate_chat_action_plan('undo', plan['id'], NOW + timedelta(minutes=1))
        self.assertEqual(undone['alerts'], [])
        again = server.mutate_chat_action_plan('undo', plan['id'], NOW + timedelta(minutes=2))
        self.assertEqual(undone['receipt']['id'], again['receipt']['id'])

    def test_unrelated_alert_is_preserved_and_semantic_duplicate_is_not_recreated(self):
        first_plan = self.preview()['actionPlans'][0]
        server.save_profile({'alerts': [{
            'id': 'other', 'code': '600519', 'name': '贵州茅台',
            'dir': 'down', 'price': 1400, 'triggered': False,
        }]})
        result = server.mutate_chat_action_plan('confirm', first_plan['id'], NOW)
        self.assertEqual({row['id'] for row in result['alerts']}, {'other', first_plan['action']['alertId']})

        duplicate_plan = self.preview()['actionPlans'][0]
        self.assertEqual(duplicate_plan['status'], 'no_change')
        self.assertEqual(len(server.load_profile()['data']['alerts']), 2)

    def test_triggered_or_changed_alert_cannot_be_removed_by_undo(self):
        plan = self.preview()['actionPlans'][0]
        result = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        alert = result['alerts'][0]
        server.save_profile({'alerts': [{**alert, 'triggered': True, 'triggered_price': 69}]})
        with self.assertRaisesRegex(ValueError, '变化'):
            server.mutate_chat_action_plan('undo', plan['id'], NOW + timedelta(minutes=1))
        self.assertTrue(server.load_profile()['data']['alerts'][0]['triggered'])

    def test_remove_uses_target_fingerprint_and_undo_restores_only_that_item(self):
        original = [
            {'id': 'a1', 'code': '601138', 'name': '工业富联',
             'dir': 'up', 'price': 68.5, 'triggered': False},
            {'id': 'a2', 'code': '600519', 'name': '贵州茅台',
             'dir': 'down', 'price': 1400, 'triggered': False},
        ]
        server.save_profile({'alerts': original})
        plan = server.preview_chat_actions([{
            'type': 'price_alert_remove', 'alertId': 'a1', 'name': '伪造',
        }], 'test', NOW)['actionPlans'][0]
        removed = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        self.assertEqual([row['id'] for row in removed['alerts']], ['a2'])
        restored = server.mutate_chat_action_plan('undo', plan['id'], NOW + timedelta(minutes=1))
        self.assertEqual([row['id'] for row in restored['alerts']], ['a1', 'a2'])

    def test_invalid_direction_and_price_are_rejected(self):
        for overrides in ({'dir': ''}, {'dir': 'buy'}, {'price': 0},
                          {'price': float('nan')}, {'price': float('inf')},
                          {'price': 1_000_000_001}):
            result = self.preview(**overrides)
            self.assertEqual(result['actionPlans'], [])
            self.assertTrue(result['rejectedActions'])

    def test_old_quote_cannot_trigger_replaced_alert(self):
        original = {'id': 'same-id', 'code': '601138', 'name': '工业富联',
                    'dir': 'up', 'price': 68.5, 'triggered': False}
        server.save_profile({'alerts': [original]})
        fingerprint = server._chat_hash(server._price_alerts([original])[0])
        server.save_profile({'alerts': [{**original, 'code': '600519', 'name': '贵州茅台'}]})
        saved = server.commit_background_alert(
            'same-id', {'price': 70}, expected_fingerprint=fingerprint,
            expected_code='601138')
        self.assertIsNone(saved)
        self.assertFalse(server.load_profile()['data']['alerts'][0]['triggered'])

    def test_invalid_market_prices_never_trigger_or_publish_attention(self):
        for index, invalid in enumerate((0, -1, float('nan'), float('inf'), 1_000_000_001)):
            alert_id = 'invalid-%d' % index
            server.save_profile({'alerts': [{
                'id': alert_id, 'code': '601138', 'name': '工业富联',
                'dir': 'down' if index < 2 else 'up', 'price': 68.5, 'triggered': False,
            }]})
            saved = server.commit_background_alert(alert_id, {'price': invalid})
            self.assertIsNone(saved)
            profile = server.load_profile()['data']
            self.assertFalse(profile['alerts'][0]['triggered'])
            self.assertEqual(profile.get('attention_inbox') or [], [])

    def test_server_check_owns_quote_truth_and_attention_commit(self):
        server.save_profile({'alerts': [{
            'id': 'server-check', 'code': '601138', 'name': '工业富联',
            'dir': 'up', 'price': 68.5, 'triggered': False,
        }]})
        with patch.object(server, '_market_session_label', return_value='OPEN'), \
                patch.object(server, 'cached', side_effect=lambda _key, _ttl, fn: fn()):
            result = server.check_price_alert(
                'server-check', NOW, quote_loader=lambda _code: {'price': 69})
        self.assertTrue(result['triggered'])
        self.assertTrue(result['alerts'][0]['triggered'])
        self.assertEqual(result['alerts'][0]['triggered_by'], 'page-server-check')
        inbox = server.load_profile()['data']['attention_inbox']
        self.assertEqual(inbox[0]['id'], 'price:server-check')
        self.assertIn('打开工作台时', inbox[0]['detail'])

    def test_full_alert_store_rejects_new_plan_without_dropping_old_items(self):
        rows = [{
            'id': 'full-%03d' % index, 'code': '600519', 'name': '贵州茅台',
            'dir': 'up', 'price': 1000 + index, 'triggered': False,
        } for index in range(server.PROFILE_LIST_LIMITS['alerts'])]
        server.save_profile({'alerts': rows})
        result = self.preview()
        self.assertEqual(result['actionPlans'], [])
        self.assertIn('500 条上限', result['rejectedActions'][0]['reason'])
        self.assertEqual(len(server.load_profile()['data']['alerts']), 500)

    def test_confirm_rechecks_capacity_after_preview(self):
        plan = self.preview()['actionPlans'][0]
        rows = [{
            'id': 'race-%03d' % index, 'code': '600519', 'name': '贵州茅台',
            'dir': 'up', 'price': 1000 + index, 'triggered': False,
        } for index in range(server.PROFILE_LIST_LIMITS['alerts'])]
        server.save_profile({'alerts': rows})
        with self.assertRaisesRegex(ValueError, '达到上限'):
            server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        self.assertEqual(len(server.load_profile()['data']['alerts']), 500)
        status = server.chat_action_status([plan['id']], NOW)['plans'][0]
        self.assertEqual(status['status'], 'stale')

    def test_create_rejects_a_colliding_server_alert_id(self):
        plan = self.preview()['actionPlans'][0]
        alert_id = plan['action']['alertId']
        server.save_profile({'alerts': [{
            'id': alert_id, 'code': '600519', 'name': '贵州茅台',
            'dir': 'down', 'price': 1200, 'triggered': False,
        }]})
        status = server.chat_action_status([plan['id']], NOW)['plans'][0]
        self.assertEqual(status['status'], 'stale')
        with self.assertRaisesRegex(ValueError, '位置已经变化'):
            server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        alerts = server.load_profile()['data']['alerts']
        self.assertEqual(len(alerts), 1)
        self.assertEqual(alerts[0]['code'], '600519')

    def test_client_profile_write_cannot_replace_server_alerts(self):
        with self.assertRaisesRegex(ValueError, '服务端单条管理'):
            server.save_profile_from_client({'alerts': []})

    def test_one_time_migration_never_overwrites_server_alerts(self):
        first = server.migrate_price_alerts([{
            'id': 'legacy', 'code': '601138', 'name': '工业富联',
            'dir': 'up', 'price': 68.5, 'triggered': False,
        }])
        second = server.migrate_price_alerts([{
            'id': 'stale', 'code': '600519', 'name': '贵州茅台',
            'dir': 'down', 'price': 1000, 'triggered': False,
        }])
        self.assertFalse(first['noChange'])
        self.assertTrue(second['noChange'])
        self.assertEqual([row['id'] for row in second['alerts']], ['legacy'])

    def test_empty_migration_does_not_claim_the_one_time_import(self):
        empty = server.migrate_price_alerts([])
        self.assertTrue(empty['noChange'])
        self.assertNotIn('alerts', server.load_profile()['data'])
        real = server.migrate_price_alerts([{
            'id': 'later-real', 'code': '601138', 'name': '工业富联',
            'dir': 'up', 'price': 68.5, 'triggered': False,
        }])
        self.assertFalse(real['noChange'])
        self.assertEqual([row['id'] for row in real['alerts']], ['later-real'])


if __name__ == '__main__':
    unittest.main()
