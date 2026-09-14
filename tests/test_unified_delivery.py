import os
import tempfile
import time
import unittest
from unittest.mock import patch

import server


class UnifiedDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.profile = os.path.join(self.temp.name, 'profile.json')
        self.profile_patch = patch.object(server, 'PROFILE_FILE', self.profile)
        self.profile_patch.start()
        self.now = int(time.time() * 1000)

    def tearDown(self):
        self.profile_patch.stop()
        self.temp.cleanup()

    def seed(self, **preferences):
        item_delivery = preferences.pop('itemDelivery', 'immediate')
        prefs = {
            'mode': 'balanced', 'quietEnabled': False,
            'desktopSystemEnabled': False, 'epaperDeliveryEnabled': False,
            **preferences,
        }
        item = {
            'id': 'event:601138:earnings', 'kind': 'event', 'priority': 'high',
            'title': '工业富联重要事件', 'detail': '601138 出现新的官方披露',
            'reason': '关注标的发生重要变化', 'page': 'watch',
            'delivery': item_delivery, 'createdAt': self.now,
            'expiresAt': self.now + 3600_000,
        }
        server.save_profile({'attention_preferences': prefs, 'attention_inbox': [item]})
        return item

    def seed_digest_items(self, count=3, **preferences):
        prefs = {
            'mode': 'balanced', 'quietEnabled': False,
            'systemDigestMinutes': 15,
            'desktopSystemEnabled': True,
            'desktopSystemEnabledAt': self.now - 3600_000,
            'epaperDeliveryEnabled': True,
            'epaperDeliveryEnabledAt': self.now - 3600_000,
            **preferences,
        }
        items = []
        for index in range(count):
            items.append({
                'id': f'event:601138:digest-{index}', 'kind': 'event',
                'priority': 'medium', 'title': f'工业富联关注更新 {index + 1}',
                'detail': f'601138 出现待核对的公开信息 {index + 1}',
                'reason': '关注标的背景发生变化', 'page': 'watch',
                'delivery': 'digest', 'createdAt': self.now - (20 + index) * 60_000,
                'expiresAt': self.now + 3600_000,
            })
        server.save_profile({'attention_preferences': prefs, 'attention_inbox': items})
        return items

    def test_channels_are_safe_default_off(self):
        self.seed()
        desktop = server.claim_attention_delivery('desktop', 'test')
        epaper = server.claim_attention_delivery('epaper', 'test')
        self.assertFalse(desktop['enabled'])
        self.assertIsNone(desktop['item'])
        self.assertFalse(epaper['enabled'])
        self.assertIsNone(epaper['item'])

    def test_authorized_new_item_is_delivered_once_per_channel(self):
        self.seed(desktopSystemEnabled=True, desktopSystemEnabledAt=self.now - 1,
                  epaperDeliveryEnabled=True, epaperDeliveryEnabledAt=self.now - 1)
        desktop = server.claim_attention_delivery('desktop', 'windows-app')
        epaper = server.claim_attention_delivery('epaper', 'waveshare-esp32')
        self.assertEqual(desktop['item']['id'], 'event:601138:earnings')
        self.assertEqual(epaper['item']['id'], 'event:601138:earnings')
        self.assertEqual(desktop['receipt']['title'], '工业富联重要事件')
        self.assertEqual(desktop['receipt']['page'], 'watch')
        server.acknowledge_attention_delivery(
            'desktop', desktop['item']['id'], 'delivered', 'windows-app')
        server.acknowledge_attention_delivery(
            'epaper', epaper['item']['id'], 'delivered', 'waveshare-esp32')
        self.assertIsNone(server.claim_attention_delivery('desktop', 'windows-app')['item'])
        self.assertIsNone(server.claim_attention_delivery('epaper', 'waveshare-esp32')['item'])
        status = server.attention_delivery_status()['channels']
        self.assertEqual(status['desktop']['delivered'], 1)
        self.assertEqual(status['epaper']['delivered'], 1)

    def test_delivery_carries_server_generated_typed_target(self):
        self.seed(desktopSystemEnabled=True, desktopSystemEnabledAt=self.now - 1)
        claimed = server.claim_attention_delivery('desktop', 'windows-app')
        item = claimed['item']
        self.assertTrue(item['attentionGroupId'])
        self.assertEqual(item['target']['page'], 'watch')
        self.assertEqual(item['target']['entityType'], 'security')
        self.assertEqual(item['target']['entityId'], '601138')
        self.assertEqual(item['target']['view'], 'context')
        self.assertRegex(item['target']['fingerprint'], r'^[0-9a-f]{24}$')
        self.assertEqual(item['disposition']['status'], 'pending')

    def test_failed_delivery_can_be_explicitly_requeued(self):
        self.seed(desktopSystemEnabled=True, desktopSystemEnabledAt=self.now - 1)
        claimed = server.claim_attention_delivery('desktop', 'windows-app')
        server.acknowledge_attention_delivery(
            'desktop', claimed['item']['id'], 'failed', 'windows-app', 'toast unavailable')
        status = server.attention_delivery_status()
        failed = status['recent'][0]
        self.assertEqual(failed['status'], 'failed')
        self.assertEqual(failed['title'], '工业富联重要事件')
        self.assertEqual(failed['error'], 'toast unavailable')
        queued = server.retry_attention_delivery('desktop', claimed['item']['id'])
        self.assertEqual(queued['state'], 'queued')
        retried = server.claim_attention_delivery('desktop', 'windows-app')
        self.assertEqual(retried['item']['id'], claimed['item']['id'])
        self.assertEqual(retried['receipt']['attempts'], 2)

    def test_successful_delivery_cannot_be_requeued_as_failure(self):
        self.seed(desktopSystemEnabled=True, desktopSystemEnabledAt=self.now - 1)
        claimed = server.claim_attention_delivery('desktop', 'windows-app')
        server.acknowledge_attention_delivery(
            'desktop', claimed['item']['id'], 'delivered', 'windows-app')
        with self.assertRaisesRegex(ValueError, 'only failed deliveries'):
            server.retry_attention_delivery('desktop', claimed['item']['id'])

    def test_enabling_does_not_replay_older_items(self):
        self.seed(desktopSystemEnabled=True, desktopSystemEnabledAt=self.now + 1)
        result = server.claim_attention_delivery('desktop', 'windows-app')
        self.assertIsNone(result['item'])
        self.assertEqual(result['reasons'].get('before_authorization'), 1)

    def test_item_center_only_never_leaves_inbox_after_digest_wait(self):
        self.seed(itemDelivery='center_only', desktopSystemEnabled=True,
                  desktopSystemEnabledAt=self.now - 1,
                  epaperDeliveryEnabled=True, epaperDeliveryEnabledAt=self.now - 1)
        future = self.now + 59 * 60_000
        with patch.object(server.time, 'time', return_value=future / 1000):
            desktop = server.claim_attention_delivery('desktop', 'windows-app')
            epaper = server.claim_attention_delivery('epaper', 'waveshare-esp32')
            status = server.attention_delivery_status()
        self.assertIsNone(desktop['item'])
        self.assertIsNone(epaper['item'])
        self.assertEqual(desktop['reasons'].get('item_center_only'), 1)
        self.assertEqual(epaper['reasons'].get('item_center_only'), 1)
        self.assertEqual(status['heldInCenter'], 1)
        self.assertEqual(status['heldReasons'].get('item_center_only'), 1)
        self.assertIn('center-only-never-leaves-inbox', status['policy'])

    def test_attention_delivery_item_forces_hardware_alert_scene(self):
        config = server.normalize_device_config({'mode': 'focus', 'focus_code': '601138'})
        item = self.seed(epaperDeliveryEnabled=True, epaperDeliveryEnabledAt=self.now - 1)
        with patch.object(server, 'assemble_emotion', return_value={'engine': {}}), \
                patch.object(server, 'cached', side_effect=RuntimeError('offline')):
            state = server.build_device_state(config, delivery_item=item)
        self.assertEqual(state['device']['mode'], 'alert')
        self.assertTrue(state['alert']['attention'])
        self.assertEqual(state['alert']['code'], '601138')

    def test_digest_is_one_immutable_envelope_with_same_identity_per_channel(self):
        items = self.seed_digest_items(6)
        with patch.object(server.time, 'time', return_value=self.now / 1000):
            desktop = server.claim_attention_delivery('desktop', 'windows-app')
            epaper = server.claim_attention_delivery('epaper', 'waveshare-esp32')
        self.assertEqual(desktop['item']['kind'], 'digest')
        self.assertEqual(desktop['item']['memberCount'], 6)
        self.assertEqual(desktop['item']['id'], epaper['item']['id'])
        self.assertEqual(desktop['item']['memberIds'], epaper['item']['memberIds'])
        self.assertEqual(set(desktop['item']['memberIds']), {row['id'] for row in items})
        self.assertEqual(desktop['receipt']['schema'], 2)
        self.assertEqual(desktop['receipt']['batchId'], desktop['item']['id'])

    def test_digest_ack_is_per_channel_and_does_not_resolve_members(self):
        items = self.seed_digest_items(3)
        with patch.object(server.time, 'time', return_value=self.now / 1000):
            desktop = server.claim_attention_delivery('desktop', 'windows-app')
            server.acknowledge_attention_delivery(
                'desktop', desktop['item']['id'], 'delivered', 'windows-app')
            self.assertIsNone(server.claim_attention_delivery('desktop', 'windows-app')['item'])
            epaper = server.claim_attention_delivery('epaper', 'waveshare-esp32')
        self.assertEqual(epaper['item']['id'], desktop['item']['id'])
        stored = server.load_profile()['data']['attention_inbox']
        self.assertEqual([row.get('readAt') for row in stored], [None] * len(items))
        self.assertEqual([row.get('doneAt') for row in stored], [None] * len(items))

    def test_failed_digest_retry_reuses_frozen_snapshot(self):
        self.seed_digest_items(4)
        with patch.object(server.time, 'time', return_value=self.now / 1000):
            first = server.claim_attention_delivery('desktop', 'windows-app')
            server.acknowledge_attention_delivery(
                'desktop', first['item']['id'], 'failed', 'windows-app', 'toast unavailable')
            server.retry_attention_delivery('desktop', first['item']['id'])
            second = server.claim_attention_delivery('desktop', 'windows-app')
        self.assertEqual(second['item']['id'], first['item']['id'])
        self.assertEqual(second['item']['memberIds'], first['item']['memberIds'])
        self.assertEqual(second['receipt']['contentHash'], first['receipt']['contentHash'])
        self.assertEqual(second['receipt']['attempts'], 2)

    def test_material_change_can_enter_a_new_digest_after_delivery(self):
        items = self.seed_digest_items(1)
        with patch.object(server.time, 'time', return_value=self.now / 1000):
            first = server.claim_attention_delivery('desktop', 'windows-app')
            server.acknowledge_attention_delivery(
                'desktop', first['item']['id'], 'delivered', 'windows-app')
            self.assertIsNone(server.claim_attention_delivery('desktop', 'windows-app')['item'])
            changed = dict(items[0], title='工业富联关注更新（内容已变化）')
            profile = server.load_profile()['data']
            server.save_profile({'attention_preferences': profile['attention_preferences'],
                                 'attention_inbox': [changed]})
            second = server.claim_attention_delivery('desktop', 'windows-app')
        self.assertNotEqual(second['item']['id'], first['item']['id'])
        self.assertEqual(second['item']['memberIds'], [items[0]['id']])

    def test_user_price_alert_remains_immediate_and_outside_digest(self):
        items = self.seed_digest_items(2)
        price = {
            'id': 'price:601138:60', 'kind': 'price', 'priority': 'high',
            'title': '工业富联到达价格条件', 'detail': '601138 当前价格到达 60.00',
            'reason': '你创建的价格条件已触发', 'page': 'watch',
            'delivery': 'digest', 'createdAt': self.now - 30 * 60_000,
            'expiresAt': self.now + 3600_000,
        }
        profile = server.load_profile()['data']
        server.save_profile({'attention_preferences': profile['attention_preferences'],
                             'attention_inbox': items + [price]})
        with patch.object(server.time, 'time', return_value=self.now / 1000):
            immediate = server.claim_attention_delivery('desktop', 'windows-app')
            server.acknowledge_attention_delivery(
                'desktop', immediate['item']['id'], 'delivered', 'windows-app')
            digest = server.claim_attention_delivery('desktop', 'windows-app')
        self.assertEqual(immediate['item']['id'], price['id'])
        self.assertEqual(digest['item']['kind'], 'digest')
        self.assertNotIn(price['id'], digest['item']['memberIds'])

    def test_digest_excludes_center_only_unreadable_expired_and_preauth_items(self):
        items = self.seed_digest_items(1)
        valid = items[0]
        excluded = [
            dict(valid, id='center', delivery='center_only'),
            dict(valid, id='legacy', title='???? ?????'),
            dict(valid, id='expired', expiresAt=self.now - 1),
            dict(valid, id='preauth', createdAt=self.now - 2 * 3600_000),
        ]
        profile = server.load_profile()['data']
        prefs = dict(profile['attention_preferences'], desktopSystemEnabledAt=self.now - 3600_000)
        server.save_profile({'attention_preferences': prefs,
                             'attention_inbox': [valid] + excluded})
        with patch.object(server.time, 'time', return_value=self.now / 1000):
            result = server.claim_attention_delivery('desktop', 'windows-app')
        self.assertEqual(result['item']['memberIds'], [valid['id']])
        self.assertEqual(result['reasons']['item_center_only'], 1)
        self.assertEqual(result['reasons']['legacy_unreadable'], 1)
        self.assertEqual(result['reasons']['expired'], 1)
        self.assertEqual(result['reasons']['before_authorization'], 1)

    def test_quiet_hours_release_one_digest_after_quiet_ends(self):
        items = self.seed_digest_items(3, quietEnabled=True,
                                       quietStart='22:30', quietEnd='08:00')
        quiet = int(server.datetime(2026, 8, 26, 23, 0, tzinfo=server.BJC).timestamp() * 1000)
        morning = int(server.datetime(2026, 8, 27, 8, 1, tzinfo=server.BJC).timestamp() * 1000)
        for row in items:
            row['createdAt'] = quiet - 30 * 60_000
            row['expiresAt'] = morning + 3600_000
        profile = server.load_profile()['data']
        prefs = dict(profile['attention_preferences'], desktopSystemEnabledAt=quiet - 3600_000)
        server.save_profile({'attention_preferences': prefs, 'attention_inbox': items})
        with patch.object(server.time, 'time', return_value=quiet / 1000):
            held = server.claim_attention_delivery('desktop', 'windows-app')
        with patch.object(server.time, 'time', return_value=morning / 1000):
            released = server.claim_attention_delivery('desktop', 'windows-app')
        self.assertIsNone(held['item'])
        self.assertEqual(held['reasons']['quiet'], 3)
        self.assertEqual(released['item']['kind'], 'digest')
        self.assertEqual(released['item']['memberCount'], 3)

    def test_hardware_renders_digest_as_non_touch_summary(self):
        config = server.normalize_device_config({'mode': 'focus', 'focus_code': '601138'})
        self.seed_digest_items(2)
        with patch.object(server.time, 'time', return_value=self.now / 1000):
            digest = server.claim_attention_delivery('epaper', 'waveshare-esp32')['item']
        with patch.object(server, 'assemble_emotion', return_value={'engine': {}}), \
                patch.object(server, 'cached', side_effect=RuntimeError('offline')):
            state = server.build_device_state(config, delivery_item=digest)
        frame = server.render_epaper_frame(state)
        self.assertTrue(state['alert']['digest'])
        self.assertEqual(state['alert']['member_count'], 2)
        self.assertRegex(state['alert']['digest_code'], r'^DP-[0-9A-F]{4}$')
        self.assertEqual(len(frame), server.EPAPER_FRAME_BYTES)


if __name__ == '__main__':
    unittest.main()
