import os
import tempfile
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

import server
from research_workflow import create_workflow, preview_workflow, record_run


NOW = datetime(2026, 8, 24, 10, 0, tzinfo=server.BJC)


class ChatActionPlanTests(unittest.TestCase):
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

    def preview(self, action):
        return server.preview_chat_actions([action], 'test', NOW)

    def test_untrusted_actions_are_split_into_safe_actions_plans_and_rejections(self):
        result = server.preview_chat_actions([
            {'type': 'nav', 'page': 'strategy', 'confirmed': True},
            {'type': 'watch_add', 'code': '601138', 'name': '伪造名称', 'confirmed': True},
            {'type': 'shell', 'command': 'whoami'},
            {'type': 'nav', 'page': 'https://evil.test'},
        ], 'cloud', NOW)
        self.assertEqual(result['safeActions'], [{'type': 'nav', 'page': 'strategy'}])
        self.assertEqual(len(result['actionPlans']), 1)
        plan = result['actionPlans'][0]
        self.assertEqual(plan['action']['name'], '工业富联')
        self.assertEqual(plan['status'], 'pending')
        self.assertTrue(plan['requiresConfirmation'])
        self.assertFalse(plan['contract']['automaticExecution'])
        self.assertEqual({row['reason'] for row in result['rejectedActions']},
                         {'action_not_allowed', 'page_not_allowed'})
        self.assertEqual(server.load_profile()['data'].get('watchlist'), None)

    def test_typed_workspace_views_are_safe_but_strictly_allowlisted(self):
        result = server.preview_chat_actions([
            {'type': 'open_view', 'view': 'research_new', 'confirmed': True},
            {'type': 'open_view', 'view': 'services'},
            {'type': 'open_view', 'view': 'account_orders'},
        ], 'cloud', NOW)
        self.assertEqual(result['safeActions'], [
            {'type': 'open_view', 'view': 'research_new'},
            {'type': 'open_view', 'view': 'services'},
        ])
        self.assertEqual(result['rejectedActions'], [
            {'type': 'open_view', 'reason': 'view_not_allowed'},
        ])

    def test_result_followup_watch_preview_binds_existing_workflow_without_writes(self):
        draft = {
            'kind': 'one_off', 'title': '工业富联实卖点研究',
            'target': {'type': 'stock', 'code': '601138', 'name': '工业富联'},
            'question': '关键事实是否变化？',
            'sources': ['official_disclosures', 'market_quote'],
            'reviewDays': 5, 'outputs': ['dashboard_card'], 'reminderEnabled': False,
        }
        workflow_preview = preview_workflow(draft, now=NOW)
        workflow = create_workflow(
            workflow_preview,
            [row['id'] for row in workflow_preview['permissions']] + ['confirm:create'], NOW)
        workflow, run = record_run(workflow, [
            {'sourceId': 'official_disclosures', 'status': 'ok', 'evidence': []},
            {'sourceId': 'market_quote', 'status': 'ok', 'evidence': []},
        ], NOW)
        server.save_profile({'research_workflows': [workflow]})
        task = server._research_task_result(workflow, run)
        before = server.load_profile()
        result = server.preview_chat_actions([{
            'type': 'research_watch_preview', 'contextRef': task['contextRef'],
            'options': {'frequency': 'close', 'delivery': 'center_only',
                        'expiresAt': '2026-08-29T23:59:00+08:00'},
        }], 'local', NOW)
        after = server.load_profile()
        self.assertEqual(before['revision'], after['revision'])
        self.assertEqual(len(result['safeActions']), 1)
        action = result['safeActions'][0]
        self.assertEqual(action['workflowId'], workflow['id'])
        self.assertTrue(action['preview']['ready'])
        self.assertNotIn('watch', after['data']['research_workflows'][0])

    def test_result_followup_watch_rejects_changed_result_context(self):
        result = server.preview_chat_actions([{
            'type': 'research_watch_preview',
            'contextRef': {'type': 'research_workflow_result', 'workflowId': 'gone',
                           'runId': 'gone', 'resultFingerprint': 'tampered'},
        }], 'local', NOW)
        self.assertEqual(result['safeActions'], [])
        self.assertEqual(result['rejectedActions'][0]['reason'], 'research_context_changed')

    def test_add_requires_confirmation_is_idempotent_and_can_be_undone(self):
        plan = self.preview({'type': 'watch_add', 'code': '601138'})['actionPlans'][0]
        self.assertEqual(server.load_profile()['data'].get('watchlist'), None)
        first = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        second = server.mutate_chat_action_plan('confirm', plan['id'], NOW + timedelta(seconds=1))
        self.assertEqual(first['receipt']['id'], second['receipt']['id'])
        self.assertEqual([row['code'] for row in second['watchlist']], ['601138'])
        self.assertEqual(len(server.load_profile()['data']['chat_action_receipts']), 1)
        undone = server.mutate_chat_action_plan('undo', plan['id'], NOW + timedelta(minutes=1))
        self.assertEqual(undone['plan']['status'], 'undone')
        self.assertEqual(undone['watchlist'], [])

    def test_remove_undo_restores_group_note_and_order(self):
        original = [
            {'code': '600519', 'name': '贵州茅台', 'group': '长期', 'note': '渠道跟踪', 'added': 1},
            {'code': '601138', 'name': '工业富联', 'group': 'AI', 'note': '订单', 'added': 2},
        ]
        server.save_profile({'watchlist': original})
        plan = self.preview({'type': 'watch_remove', 'code': '600519'})['actionPlans'][0]
        executed = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        self.assertEqual([row['code'] for row in executed['watchlist']], ['601138'])
        undone = server.mutate_chat_action_plan('undo', plan['id'], NOW + timedelta(minutes=2))
        self.assertEqual(undone['watchlist'], original)

    def test_relevant_state_change_makes_old_plan_stale(self):
        plan = self.preview({'type': 'watch_add', 'code': '601138'})['actionPlans'][0]
        server.save_profile({'watchlist': [{'code': '600519', 'name': '贵州茅台'}]})
        with self.assertRaisesRegex(ValueError, '已变化'):
            server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        stored = server.load_profile()['data']['chat_action_plans'][0]
        self.assertEqual(stored['status'], 'stale')

    def test_unrelated_profile_revision_drift_does_not_invalidate_target_scope(self):
        plan = self.preview({'type': 'watch_add', 'code': '601138'})['actionPlans'][0]
        server.save_profile({'chat_history': [{'role': 'user', 'html': '仅更新对话'}]})
        result = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        self.assertEqual(result['plan']['status'], 'executed')
        self.assertEqual(result['watchlist'][0]['code'], '601138')

    def test_expired_plan_is_rejected(self):
        plan = self.preview({'type': 'watch_add', 'code': '601138'})['actionPlans'][0]
        with self.assertRaisesRegex(ValueError, 'expired'):
            server.mutate_chat_action_plan(
                'confirm', plan['id'], NOW + timedelta(seconds=server.CHAT_ACTION_PLAN_TTL_SECONDS + 1))
        self.assertEqual(server.load_profile()['data']['chat_action_plans'][0]['status'], 'expired')

    def test_service_plan_is_server_owned_idempotent_and_reversible(self):
        server.save_profile({'attention_preferences': {
            'desktopSystemEnabled': True,
            'kindControls': {'news': {'delivery': 'digest'}},
        }, 'market_routine': {
            'tasks': {'pre_market': True, 'intraday': True, 'close_review': True},
        }})
        before = server.load_profile()
        plan = self.preview({
            'type': 'service_configure',
            'text': '关闭盘前，盘中只报重要变化，晚上 22:30 到 8:00 别打扰',
            'draft': {'marketRoutine': {'tasks': {'close_review': True}}},
            'confirmed': True,
        })['actionPlans'][0]
        previewed = server.load_profile()
        self.assertEqual(before['data'].get('market_routine'), previewed['data'].get('market_routine'))
        self.assertEqual(plan['action']['type'], 'service_configure')
        self.assertNotIn('draft', plan['action'])
        first = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        second = server.mutate_chat_action_plan('confirm', plan['id'], NOW + timedelta(seconds=1))
        self.assertEqual(first['receipt']['id'], second['receipt']['id'])
        data = server.load_profile()['data']
        self.assertFalse(data['market_routine']['tasks']['pre_market'])
        self.assertTrue(data['market_routine']['tasks']['intraday'])
        self.assertTrue(data['market_routine']['tasks']['close_review'])
        self.assertEqual(data['attention_preferences']['mode'], 'high_only')
        self.assertTrue(data['attention_preferences']['desktopSystemEnabled'])
        self.assertIn('news', data['attention_preferences']['kindControls'])
        undone = server.mutate_chat_action_plan('undo', plan['id'], NOW + timedelta(minutes=1))
        self.assertEqual(undone['plan']['status'], 'undone')
        restored = server.load_profile()['data']
        self.assertTrue(all(restored['market_routine']['tasks'].values()))
        self.assertEqual(restored['attention_preferences']['mode'], 'balanced')
        self.assertTrue(restored['attention_preferences']['desktopSystemEnabled'])

    def test_whale_skips_the_named_next_review_with_idempotent_receipt_and_precise_undo(self):
        server.save_profile({'market_routine': {
            'tasks': {'pre_market': True, 'intraday': True, 'close_review': True},
            'delivery': 'digest',
        }})
        with patch.object(server, 'market_calendar_info', return_value={
                'is_trade_date': True, 'basis': 'test-calendar'}):
            before = server.load_profile()
            plan = self.preview({
                'type': 'routine_control', 'text': '跳过下一次复盘',
            })['actionPlans'][0]
            self.assertEqual(before['data'].get('routine_skips'), None)
            self.assertEqual(plan['action']['operation'], 'skip_next')
            self.assertEqual(plan['action']['target']['kind'], 'close_review')
            self.assertEqual(plan['action']['target']['occurrenceId'],
                             'routine:close_review:2026-08-24')
            first = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
            replay = server.mutate_chat_action_plan(
                'confirm', plan['id'], NOW + timedelta(seconds=1))
            self.assertEqual(first['receipt']['id'], replay['receipt']['id'])
            skips = server.load_profile()['data']['routine_skips']
            self.assertEqual([row['id'] for row in skips], ['routine:close_review:2026-08-24'])
            server.save_profile({'routine_skips': skips + [{
                'id': 'routine:intraday:2026-08-25', 'kind': 'intraday',
                'serviceDate': '2026-08-25', 'skippedAt': NOW.isoformat(),
            }]})
            undone = server.mutate_chat_action_plan(
                'undo', plan['id'], NOW + timedelta(minutes=1))
            self.assertEqual(undone['plan']['status'], 'undone')
            self.assertEqual([row['id'] for row in server.load_profile()['data']['routine_skips']],
                             ['routine:intraday:2026-08-25'])

    def test_whale_pause_and_resume_are_scoped_confirmed_and_reversible(self):
        original_event = {'enabled': True, 'delivery': 'desktop'}
        server.save_profile({
            'market_routine': {
                'tasks': {'pre_market': True, 'intraday': True, 'close_review': True},
                'delivery': 'center_only',
            },
            'event_service': original_event,
            'research_workflows': [{'id': 'rw_keep', 'watch': {'status': 'active'}}],
        })
        with patch.object(server, 'market_calendar_info', return_value={
                'is_trade_date': True, 'basis': 'test-calendar'}):
            plan = self.preview({
                'type': 'routine_control', 'text': '暂停主动日程到明早',
            })['actionPlans'][0]
            self.assertEqual(plan['status'], 'pending')
            self.assertIn('不影响价格条件、研究值守、事件雷达', plan['detail'])
            self.assertIsNone(server.load_profile()['data']['market_routine'].get('paused_until'))
            executed = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
            data = server.load_profile()['data']
            self.assertEqual(data['market_routine']['paused_until'], '2026-08-25T08:00+08:00')
            self.assertEqual(data['market_routine']['delivery'], 'center_only')
            self.assertEqual(data['event_service'], original_event)
            self.assertEqual(data['research_workflows'][0]['id'], 'rw_keep')
            self.assertIn('08/25 08:00', executed['receipt']['summary'])
            server.mutate_chat_action_plan('undo', plan['id'], NOW + timedelta(minutes=1))
            self.assertIsNone(server.load_profile()['data']['market_routine']['paused_until'])

            server.save_profile({'market_routine': {
                **server.load_profile()['data']['market_routine'],
                'paused_until': '2026-08-25T08:00+08:00',
            }})
            resume = self.preview({
                'type': 'routine_control', 'text': '立即恢复主动日程',
            })['actionPlans'][0]
            result = server.mutate_chat_action_plan('confirm', resume['id'], NOW)
            self.assertIsNone(server.load_profile()['data']['market_routine']['paused_until'])
            self.assertIn('不补跑已错过时段', result['receipt']['summary'])

    def test_ambiguous_silence_and_temporary_long_term_misclassification_are_rejected(self):
        ambiguous = self.preview({
            'type': 'routine_control', 'text': '今天别提醒我',
        })
        self.assertEqual(ambiguous['actionPlans'], [])
        self.assertIn('可能指主动日程或全部提醒', ambiguous['rejectedActions'][0]['reason'])
        wrong_type = self.preview({
            'type': 'service_configure', 'text': '今天盘中先别提醒',
        })
        self.assertEqual(wrong_type['actionPlans'], [])
        self.assertIn('临时日程控制', wrong_type['rejectedActions'][0]['reason'])

    def test_scoped_pause_skips_only_the_named_occurrence(self):
        server.save_profile({'market_routine': {
            'tasks': {'pre_market': True, 'intraday': True, 'close_review': True},
        }})
        with patch.object(server, 'market_calendar_info', return_value={
                'is_trade_date': True, 'basis': 'test-calendar'}):
            plan = self.preview({
                'type': 'routine_control', 'text': '今天盘中先别提醒',
            })['actionPlans'][0]
            self.assertEqual(plan['action']['operation'], 'skip_next')
            self.assertEqual(plan['action']['target']['kind'], 'intraday')
            self.assertIn('只跳过', plan['detail'])
            self.assertNotIn('盘前、盘中和收盘日程暂停', plan['detail'])

    def test_today_scoped_pause_never_rolls_into_tomorrow(self):
        late = datetime(2026, 8, 24, 16, 30, tzinfo=server.BJC)
        server.save_profile({'market_routine': {
            'tasks': {'pre_market': True, 'intraday': True, 'close_review': True},
        }})
        with patch.object(server, 'market_calendar_info', return_value={
                'is_trade_date': True, 'basis': 'test-calendar'}):
            result = server.preview_chat_actions([
                {'type': 'routine_control', 'text': '今天盘中先别提醒'},
            ], current_time=late)
            self.assertEqual(result['actionPlans'], [])
            self.assertIn('今天的盘中检查已经结束', result['rejectedActions'][0]['reason'])

            next_plan = server.preview_chat_actions([
                {'type': 'routine_control', 'text': '跳过下一次盘中检查'},
            ], current_time=late)['actionPlans'][0]
            self.assertEqual(next_plan['action']['target']['occurrenceId'],
                             'routine:intraday:2026-08-25')

    def test_calendar_reads_happen_outside_profile_mutation_lock(self):
        server.save_profile({'market_routine': {
            'tasks': {'pre_market': True, 'intraday': True, 'close_review': True},
        }})
        calls = []

        def calendar(_current=None):
            calls.append(True)
            acquired = server._profile_lock.acquire(blocking=False)
            self.assertTrue(acquired)
            if acquired:
                server._profile_lock.release()
            return {'is_trade_date': True, 'basis': 'test-calendar'}

        with patch.object(server, 'market_calendar_info', side_effect=calendar):
            plan = self.preview({
                'type': 'routine_control', 'text': '跳过下一次复盘',
            })['actionPlans'][0]
            server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        self.assertTrue(calls)

    def test_resume_other_reminders_never_expands_to_all_routines(self):
        server.save_profile({'market_routine': {
            'tasks': {'pre_market': True, 'intraday': True, 'close_review': True},
            'paused_until': '2026-08-25T08:00+08:00',
        }})
        for text in ('恢复价格提醒', '恢复研究提醒'):
            result = self.preview({'type': 'routine_control', 'text': text})
            self.assertEqual(result['actionPlans'], [])
            self.assertIn('请说明要恢复哪项服务', result['rejectedActions'][0]['reason'])

    def test_routine_control_rejects_state_drift_before_confirm(self):
        server.save_profile({'market_routine': {
            'tasks': {'pre_market': False, 'intraday': True, 'close_review': True},
        }})
        with patch.object(server, 'market_calendar_info', return_value={
                'is_trade_date': True, 'basis': 'test-calendar'}):
            plan = self.preview({
                'type': 'routine_control', 'text': '跳过下一次盘中检查',
            })['actionPlans'][0]
            server.mutate_routine_action('skip_next', NOW)
            projected = server.chat_action_status([plan['id']], NOW)['plans'][0]
            self.assertEqual(projected['status'], 'stale')
            with self.assertRaisesRegex(ValueError, '已经变化'):
                server.mutate_chat_action_plan('confirm', plan['id'], NOW)

    def test_service_plan_rejects_relevant_drift_but_preserves_unrelated_drift(self):
        server.save_profile({'market_routine': {
            'tasks': {'pre_market': True, 'intraday': True, 'close_review': False},
        }})
        plan = self.preview({'type': 'service_configure', 'text': '关闭盘前'})['actionPlans'][0]
        server.save_profile({'chat_history': [{'role': 'user', 'html': '无关变化'}]})
        result = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        self.assertEqual(result['plan']['status'], 'executed')

        stale = self.preview({'type': 'service_configure', 'text': '关闭盘中'})['actionPlans'][0]
        server.save_profile({'market_routine': {
            **server.load_profile()['data']['market_routine'],
            'tasks': {'pre_market': True, 'intraday': True, 'close_review': False},
        }})
        with self.assertRaisesRegex(ValueError, '已变化'):
            server.mutate_chat_action_plan('confirm', stale['id'], NOW)
        stored = next(row for row in server.load_profile()['data']['chat_action_plans']
                      if row['id'] == stale['id'])
        self.assertEqual(stored['status'], 'stale')

    def test_service_plan_requires_existing_trial_flow_before_new_persistent_task(self):
        before = server.load_profile()
        plan = self.preview({'type': 'service_configure', 'text': '盘前提醒我准备'})['actionPlans'][0]
        self.assertEqual(plan['status'], 'trial_required')
        self.assertFalse(plan['requiresConfirmation'])
        self.assertTrue(plan['contract']['trialRequired'])
        self.assertEqual(plan['action']['trialKind'], 'pre_market')
        with self.assertRaisesRegex(ValueError, 'not pending'):
            server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        after = server.load_profile()
        self.assertEqual(before['data'].get('market_routine'), after['data'].get('market_routine'))

    def test_trial_plan_projects_stale_after_authorized_setting_changes(self):
        plan = self.preview({'type': 'service_configure', 'text': '盘前提醒我准备'})['actionPlans'][0]
        server.save_profile({'market_routine': {
            'enabled': True, 'delivery': 'center_only',
            'tasks': {'pre_market': True, 'intraday': False, 'close_review': False},
        }})
        projected = server.chat_action_status([plan['id']], NOW)['plans'][0]
        self.assertEqual(projected['status'], 'stale')
        self.assertFalse(projected['requiresConfirmation'])

    def test_compound_service_intent_is_replanned_until_all_settings_are_preserved(self):
        text = '盘前提醒我准备，盘中只报重要变化，晚上 22:30 到 8:00 别打扰'
        first = self.preview({'type': 'service_configure', 'text': text})['actionPlans'][0]
        self.assertEqual(first['action']['trialKind'], 'pre_market')
        server.save_profile({'market_routine': {
            'enabled': True, 'delivery': 'center_only',
            'tasks': {'pre_market': True, 'intraday': False, 'close_review': False},
        }})
        second = self.preview({'type': 'service_configure', 'text': text})['actionPlans'][0]
        self.assertEqual(second['status'], 'trial_required')
        self.assertEqual(second['action']['trialKind'], 'intraday')
        server.save_profile({'market_routine': {
            'enabled': True, 'delivery': 'center_only',
            'tasks': {'pre_market': True, 'intraday': True, 'close_review': False},
        }})
        final = self.preview({'type': 'service_configure', 'text': text})['actionPlans'][0]
        self.assertEqual(final['status'], 'pending')
        server.mutate_chat_action_plan('confirm', final['id'], NOW)
        saved = server.load_profile()['data']
        self.assertTrue(saved['market_routine']['tasks']['pre_market'])
        self.assertTrue(saved['market_routine']['tasks']['intraday'])
        self.assertEqual(saved['attention_preferences']['mode'], 'high_only')
        self.assertEqual(saved['attention_preferences']['quietStart'], '22:30')
        self.assertEqual(saved['attention_preferences']['quietEnd'], '08:00')

    def test_compound_service_intent_keeps_one_parent_plan_and_undoes_the_whole_sentence(self):
        text = '盘前提醒我准备，盘中只报重要变化，晚上 22:30 到 8:00 别打扰'
        emotion = {
            'date': '2026-08-24', 'breadth': {'up': 3000, 'down': 1800},
            'engine': {'date': '2026-08-24', 'temp': 56, 'phase': '发酵期',
                       'degraded': False, 'raw': {'zt': 42, 'dt': 5, 'zb': 12}},
        }
        initial_scope = server._service_plan_scope(server.load_profile()['data'])
        with patch.object(server, 'now_bj', return_value=NOW), \
                patch.object(server, 'market_calendar_info', return_value={
                    'is_trade_date': True, 'basis': 'test-calendar'}):
            parent = self.preview({'type': 'service_configure', 'text': text})['actionPlans'][0]
            trial_one = server.preview_routine_trial(
                'pre_market', NOW, emotion_loader=lambda force: emotion)
            step_one = server.confirm_routine_trial(
                trial_one['trialId'], trial_one['profileRevision'], confirmed=True,
                parent_plan_id=parent['id'], client_request_id='compound-step-one')
            replay = server.confirm_routine_trial(
                trial_one['trialId'], trial_one['profileRevision'], confirmed=True,
                parent_plan_id=parent['id'], client_request_id='compound-step-one')
            self.assertEqual(step_one['plan']['id'], parent['id'])
            self.assertEqual(step_one['plan']['status'], 'trial_required')
            self.assertEqual(step_one['plan']['action']['trialKind'], 'intraday')
            self.assertEqual(step_one['authorizationReceipt']['id'], replay['authorizationReceipt']['id'])

            trial_two = server.preview_routine_trial(
                'intraday', NOW, emotion_loader=lambda force: emotion)
            step_two = server.confirm_routine_trial(
                trial_two['trialId'], trial_two['profileRevision'], confirmed=True,
                parent_plan_id=parent['id'], client_request_id='compound-step-two')
            self.assertEqual(step_two['plan']['id'], parent['id'])
            self.assertEqual(step_two['plan']['status'], 'pending')
            final = server.mutate_chat_action_plan('confirm', parent['id'], NOW)
            self.assertEqual(final['plan']['status'], 'executed')
            projected = server.chat_action_status([parent['id']], NOW)['plans'][0]
            self.assertEqual(projected['status'], 'executed')
            recovered = server.market_routine_status(NOW)['latestServiceAction']
            self.assertEqual(recovered['id'], parent['id'])
            self.assertEqual(recovered['status'], 'executed')
            self.assertEqual(recovered['receipt']['id'], final['receipt']['id'])

            restored = server.mutate_chat_action_plan('undo', parent['id'], NOW + timedelta(minutes=1))
            self.assertEqual(restored['plan']['status'], 'undone')
            self.assertIsNone(server.market_routine_status(NOW)['latestServiceAction'])
            data = server.load_profile()['data']
            self.assertFalse(any(data['market_routine']['tasks'].values()))
            self.assertEqual(data['market_routine']['delivery'], 'digest')
            revocation = data['routine_authorization_receipts'][-1]
            self.assertEqual(revocation['status'], 'revoked')
            self.assertEqual(revocation['action'], 'revoked_with_parent_plan')
            self.assertEqual(revocation['parentPlanId'], parent['id'])
            self.assertEqual(len(revocation['reversedReceiptIds']), 2)
            self.assertEqual(server.market_routine_status(NOW)['authorization']['latestReceipt']['status'],
                             'revoked')
            restored_scope = server._service_plan_scope(data)
            self.assertEqual(restored_scope, initial_scope)

    def test_trial_required_plan_expires_and_can_be_cancelled_with_full_restore(self):
        text = '盘前提醒我准备，盘中也检查'
        emotion = {
            'date': '2026-08-24', 'breadth': {'up': 3000, 'down': 1800},
            'engine': {'date': '2026-08-24', 'temp': 56, 'phase': '发酵期',
                       'degraded': False, 'raw': {'zt': 42, 'dt': 5, 'zb': 12}},
        }
        with patch.object(server, 'now_bj', return_value=NOW), \
                patch.object(server, 'market_calendar_info', return_value={
                    'is_trade_date': True, 'basis': 'test-calendar'}):
            parent = self.preview({'type': 'service_configure', 'text': text})['actionPlans'][0]
            expired = server.chat_action_status(
                [parent['id']], NOW + timedelta(seconds=server.CHAT_ACTION_PLAN_TTL_SECONDS + 1))['plans'][0]
            self.assertEqual(expired['status'], 'expired')

            trial = server.preview_routine_trial(
                'pre_market', NOW, emotion_loader=lambda force: emotion)
            step = server.confirm_routine_trial(
                trial['trialId'], trial['profileRevision'], confirmed=True,
                parent_plan_id=parent['id'], client_request_id='cancel-after-trial')
            self.assertEqual(step['plan']['status'], 'trial_required')
            self.assertEqual(server.load_profile()['data']['market_routine']['delivery'], 'center_only')
            dismissed = server.mutate_chat_action_plan('dismiss', parent['id'], NOW)
            self.assertEqual(dismissed['plan']['status'], 'dismissed')
            restored = server.load_profile()['data']
            self.assertFalse(any(restored['market_routine']['tasks'].values()))
            self.assertEqual(restored['market_routine']['delivery'], 'digest')
            self.assertEqual(restored['routine_authorization_receipts'][-1]['status'], 'revoked')
            self.assertEqual(len(restored['routine_authorization_receipts'][-1]['reversedReceiptIds']), 1)
            self.assertIsNone(server.market_routine_status(NOW)['latestServiceAction'])

    def test_latest_service_action_skips_terminal_plan_hiding_reversible_one(self):
        server.save_profile({'market_routine': {
            'enabled': True, 'delivery': 'digest',
            'tasks': {'pre_market': True, 'intraday': False, 'close_review': False},
        }})
        active = self.preview({'type': 'service_configure', 'text': '关闭盘前'})['actionPlans'][0]
        executed = server.mutate_chat_action_plan('confirm', active['id'], NOW)
        self.assertEqual(executed['plan']['status'], 'executed')
        no_change = self.preview({'type': 'service_configure', 'text': '关闭盘前'})['actionPlans'][0]
        self.assertEqual(no_change['status'], 'no_change')
        recovered = server.market_routine_status(NOW)['latestServiceAction']
        self.assertEqual(recovered['id'], active['id'])
        self.assertEqual(recovered['status'], 'executed')

    def test_cancel_after_trial_refuses_to_overwrite_new_delivery_choice(self):
        emotion = {
            'date': '2026-08-24', 'breadth': {'up': 3000, 'down': 1800},
            'engine': {'date': '2026-08-24', 'temp': 56, 'phase': '发酵期',
                       'degraded': False, 'raw': {'zt': 42, 'dt': 5, 'zb': 12}},
        }
        with patch.object(server, 'now_bj', return_value=NOW), \
                patch.object(server, 'market_calendar_info', return_value={
                    'is_trade_date': True, 'basis': 'test-calendar'}):
            parent = self.preview({
                'type': 'service_configure', 'text': '盘前提醒我准备，盘中也检查'})['actionPlans'][0]
            trial = server.preview_routine_trial(
                'pre_market', NOW, emotion_loader=lambda force: emotion)
            server.confirm_routine_trial(
                trial['trialId'], trial['profileRevision'], confirmed=True,
                parent_plan_id=parent['id'], client_request_id='delivery-drift')
            current = server.load_profile()['data']['market_routine']
            server.save_profile({'market_routine': {**current, 'delivery': 'digest'}})
            with self.assertRaisesRegex(ValueError, '已发生新变化'):
                server.mutate_chat_action_plan('dismiss', parent['id'], NOW)
            self.assertEqual(server.load_profile()['data']['market_routine']['delivery'], 'digest')

    def test_snapshot_is_non_reversible_and_idempotent_by_data_date(self):
        history = []

        def assemble(force=False):
            if not any(row.get('date') == '2026-08-22' for row in history):
                history.append({'date': '2026-08-22', 'temp': 55})
            return {'date': '2026-08-22'}

        with patch.object(server, 'load_history', side_effect=lambda: list(history)), \
                patch.object(server, 'assemble_emotion', side_effect=assemble):
            plan = self.preview({'type': 'record'})['actionPlans'][0]
            result = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
            repeated = server.mutate_chat_action_plan('confirm', plan['id'], NOW + timedelta(seconds=1))
        self.assertFalse(result['plan']['reversible'])
        self.assertTrue(result['receipt']['created'])
        self.assertEqual(result['receipt']['id'], repeated['receipt']['id'])
        self.assertEqual(len(history), 1)
        with self.assertRaisesRegex(ValueError, 'not reversible'):
            server.mutate_chat_action_plan('undo', plan['id'], NOW + timedelta(minutes=1))

    def test_status_reconciles_cross_surface_receipt_without_writes(self):
        plan = self.preview({'type': 'watch_add', 'code': '601138'})['actionPlans'][0]
        executed = server.mutate_chat_action_plan('confirm', plan['id'], NOW)
        before = server.load_profile()
        status = server.chat_action_status([plan['id'], 'cap_missing'], NOW + timedelta(seconds=2))
        after = server.load_profile()
        self.assertEqual(before, after)
        self.assertEqual(status['plans'][0]['status'], 'executed')
        self.assertEqual(status['plans'][0]['receipt']['id'], executed['receipt']['id'])
        self.assertEqual(status['unavailableIds'], ['cap_missing'])

    def test_status_projects_expiry_and_abandoned_execution_without_mutation(self):
        plan = self.preview({'type': 'watch_add', 'code': '601138'})['actionPlans'][0]
        expired = server.chat_action_status(
            [plan['id']], NOW + timedelta(seconds=server.CHAT_ACTION_PLAN_TTL_SECONDS + 1))
        self.assertEqual(expired['plans'][0]['status'], 'expired')
        self.assertFalse(expired['plans'][0]['requiresConfirmation'])

        profile = server.load_profile()
        stored = profile['data']['chat_action_plans'][0]
        stored['status'] = 'executing'
        stored['executedAt'] = NOW.isoformat(timespec='seconds')
        server.save_profile({'chat_action_plans': [stored]})
        before = server.load_profile()
        unknown = server.chat_action_status([plan['id']], NOW + timedelta(minutes=3))
        self.assertEqual(unknown['plans'][0]['status'], 'unknown')
        self.assertIn('没有自动重试', unknown['plans'][0]['failure'])
        self.assertEqual(before, server.load_profile())

    def test_status_limits_ids_and_does_not_expose_other_plans(self):
        first = self.preview({'type': 'watch_add', 'code': '601138'})['actionPlans'][0]
        second = self.preview({'type': 'watch_add', 'code': '600519'})['actionPlans'][0]
        ids = [first['id']] + ['missing-%s' % index for index in range(60)]
        status = server.chat_action_status(ids, NOW)
        self.assertEqual([row['id'] for row in status['plans']], [first['id']])
        self.assertNotIn(second['id'], [row['id'] for row in status['plans']])
        self.assertEqual(len(status['unavailableIds']), 49)

    def test_frontend_has_no_reply_phase_profile_writes(self):
        path = os.path.join(os.path.dirname(__file__), '..', 'web', 'js', 'chat.js')
        with open(path, 'r', encoding='utf-8') as handle:
            source = handle.read()
        self.assertNotIn('addWatch(', source)
        self.assertNotIn('removeWatch(', source)
        self.assertNotIn('api.recordSnapshot()', source)
        self.assertIn('previewChatActions', source)
        self.assertIn('reconcileChatActions', source)
        self.assertIn('chatActionStatus', source)
        self.assertIn('data-plan-action="confirm"', source)


if __name__ == '__main__':
    unittest.main()
