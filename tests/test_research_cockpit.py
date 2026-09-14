import json
import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import research_hypothesis
import server
from research_workflow import record_run


BJC = timezone(timedelta(hours=8))
NOW = datetime(2026, 8, 24, 16, 0, tzinfo=BJC)


def saved_hypothesis():
    event = {
        'event': {
            'id': 'event-ai-1', 'type': 'headline', 'title': '算力基础设施大会召开',
            'observedAt': '2026-08-21T10:00:00+08:00',
            'sources': [{'id': 'source-1', 'name': '公开来源', 'tier': 'market'}],
        },
        'sectors': ['通信设备'],
        'watchlist': [{'code': '601138', 'name': '工业富联', 'basis': '行业重合'}],
        'quality': {'score': 75, 'corroborated': False},
    }
    return research_hypothesis.create_hypothesis(
        event, 1, '只观察，不追涨', datetime(2026, 8, 21, 10, tzinfo=BJC))


def saved_workflow_with_run(current=NOW, trigger='manual', degraded=False):
    item = {
        'id': 'workflow-result-test', 'kind': 'one_off', 'status': 'active',
        'title': '工业富联基本面与量价研究',
        'question': '工业富联的回购、财报与量价事实出现了什么变化？',
        'target': {'type': 'stock', 'code': '601138', 'name': '工业富联'},
        'sources': ['official_disclosures', 'market_quote'],
        'outputs': ['dashboard_card'], 'reviewDays': 5, 'reminderEnabled': False,
        'createdAt': '2026-08-23T10:00:00+08:00',
        'updatedAt': '2026-08-23T10:00:00+08:00',
        'dueAt': '2026-09-30T15:30:00+08:00', 'runs': [],
    }
    results = [
        {'sourceId': 'official_disclosures', 'status': 'ok', 'summary': '公告已读取',
         'upstream': '上交所', 'evidence': [{'id': 'notice-1', 'title': '回购进展公告',
                                           'detail': '累计回购金额已披露', 'date': '2026-08-24'}]},
        {'sourceId': 'market_quote', 'status': 'unavailable' if degraded else 'ok',
         'summary': '' if degraded else '行情已读取', 'upstream': '公开行情',
         'error': '行情暂不可用' if degraded else '',
         'evidence': [] if degraded else [{'id': 'quote-1', 'title': '收盘行情'}]},
    ]
    updated, run = record_run(item, results, current)
    run['trigger'] = trigger
    return updated, run


class ResearchCockpitTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.profile_file = os.path.join(self.temp.name, 'profile.json')
        with open(self.profile_file, 'w', encoding='utf-8') as handle:
            json.dump({'schema': 1, 'revision': 0, 'data': {}}, handle)
        self.profile_patch = patch.object(server, 'PROFILE_FILE', self.profile_file)
        self.now_patch = patch.object(server, 'now_bj', return_value=NOW)
        self.diagnostics_patch = patch.object(server, 'build_product_diagnostics', return_value={
            'components': [], 'overall': 'ok',
        })
        self.profile_patch.start()
        self.now_patch.start()
        self.diagnostics_patch.start()

    def tearDown(self):
        self.diagnostics_patch.stop()
        self.now_patch.stop()
        self.profile_patch.stop()
        self.temp.cleanup()

    def test_due_hypothesis_becomes_explainable_focus_without_automatic_action(self):
        item = saved_hypothesis()
        server.save_profile({'research_hypotheses': [item]})
        cockpit = server.research_cockpit_status()
        focus = cockpit['focus'][0]
        self.assertEqual(focus['sourceType'], 'hypothesis')
        self.assertEqual(focus['level'], 'now')
        self.assertEqual(focus['nextAction']['type'], 'review')
        self.assertTrue(any(row['basis'] == 'registered-review-window'
                            for row in focus['reasons']))
        self.assertEqual(cockpit['method'], 'transparent-rules-plus-explicit-user-adjustment')
        self.assertFalse(cockpit['automaticGoalInference'])
        self.assertFalse(cockpit['automaticTradingActions'])

    def test_due_hypothesis_creates_one_material_nudge_without_ai_or_trading(self):
        server.save_profile({'research_hypotheses': [saved_hypothesis()]})
        cockpit = server.research_cockpit_status()
        nudge = cockpit['nudge']
        self.assertEqual(nudge['kind'], 'hypothesis')
        self.assertEqual(nudge['state'], 'new')
        self.assertEqual(nudge['nextAction']['type'], 'review')
        self.assertFalse(nudge['automaticAiCall'])
        self.assertFalse(nudge['contract']['acknowledgeCompletesTask'])
        self.assertFalse(nudge['contract']['tradingAllowed'])

    def test_unreadable_due_hypothesis_stays_visible_but_never_becomes_a_nudge(self):
        item = saved_hypothesis()
        item['statement'] = '????????????'
        item['baseline']['title'] = '????????'
        server.save_profile({'research_hypotheses': [item]})
        cockpit = server.research_cockpit_status()
        row = next(value for value in cockpit['items'] if value['sourceType'] == 'hypothesis')
        self.assertEqual(row['displayQuality']['state'], 'legacy_unreadable')
        self.assertEqual(row['nextAction']['type'], 'inspect_history')
        self.assertEqual(row['level'], 'later')
        self.assertNotIn('???', row['title'] + row['subtitle'])
        self.assertIsNone(cockpit['nudge'])

    def test_manual_workflow_result_returns_to_whale_and_seen_state_survives_reload(self):
        workflow, run = saved_workflow_with_run()
        server.save_profile({'research_workflows': [workflow]})
        cockpit = server.research_cockpit_status()
        nudge = cockpit['nudge']
        self.assertEqual(nudge['kind'], 'workflow')
        self.assertEqual(nudge['nextAction']['type'], 'view_result')
        self.assertEqual(nudge['target']['runId'], run['id'])
        self.assertEqual(nudge['taskResult']['runId'], run['id'])
        self.assertFalse(nudge['taskResult']['automaticConclusion'])
        self.assertFalse(nudge['taskResult']['automaticTradingAction'])
        opened = server.mutate_research_cockpit_nudge('open_nudge', {
            'fingerprint': nudge['fingerprint'], 'clientRequestId': 'open-result-1',
        })
        self.assertIsNone(opened['cockpit']['nudge'])
        self.assertEqual(server.research_cockpit_status()['lastNudgeDisposition']['state'], 'seen')

    def test_watch_run_stays_quiet_and_new_manual_run_gets_new_result_fingerprint(self):
        workflow, _ = saved_workflow_with_run(trigger='watch')
        server.save_profile({'research_workflows': [workflow]})
        self.assertIsNone(server.research_cockpit_status()['nudge'])
        next_workflow, next_run = record_run(workflow, [
            {'sourceId': 'official_disclosures', 'status': 'ok', 'summary': '新增公告',
             'upstream': '上交所', 'evidence': [{'id': 'notice-2', 'title': '新公告'}]},
            {'sourceId': 'market_quote', 'status': 'ok', 'summary': '行情已读取',
             'upstream': '公开行情', 'evidence': [{'id': 'quote-2', 'title': '收盘行情'}]},
        ], NOW + timedelta(minutes=1))
        next_run['trigger'] = 'manual'
        server.save_profile({'research_workflows': [next_workflow]})
        nudge = server.research_cockpit_status()['nudge']
        self.assertEqual(nudge['taskResult']['runId'], next_run['id'])
        self.assertEqual(nudge['state'], 'new')

    def test_research_chat_context_is_resolved_from_profile_and_rejects_tampering(self):
        workflow, run = saved_workflow_with_run(degraded=True)
        run['resultCard']['technicalAnalysis'] = {
            'modelVersion': 'technical-indicators-v1', 'status': 'ready',
            'sourceId': 'market_quote', 'observations': 90, 'asOf': '2026-08-24',
            'lastClose': 62.13,
            'movingAverages': [{'period': 20, 'value': 63.2, 'distancePct': -1.69}],
            'volume': {'latest': 100, 'average20': 80, 'ratioToAverage20': 1.25},
            'rsi14': 48.2, 'atr14': 2.1, 'atrPct': 3.38,
            'macd': {'dif': -0.2, 'dea': -0.1, 'histogram': -0.2},
            'bollinger': {'period': 20, 'middle': 63.2, 'upper': 70, 'lower': 56.4},
            'referenceLevels': [{'window': 20,
                                 'low': {'value': 58, 'date': '2026-08-02'},
                                 'high': {'value': 70, 'date': '2026-08-12'}}],
            'boundary': '滚动高低点不是买卖信号。',
        }
        server.save_profile({'research_workflows': [workflow]})
        task_result = server.research_cockpit_status()['nudge']['taskResult']
        resolved = server._research_result_context(task_result['contextRef'])
        self.assertEqual(resolved['runId'], run['id'])
        self.assertEqual(resolved['summary']['usableSources'], 1)
        self.assertNotIn('results', resolved)
        self.assertNotIn('evidence', resolved)
        self.assertEqual(resolved['technicalAnalysis']['observations'], 90)
        self.assertEqual(resolved['technicalAnalysis']['movingAverages'][0]['period'], 20)
        self.assertEqual(resolved['technicalAnalysis']['referenceLevels'][0]['window'], 20)
        with self.assertRaisesRegex(ValueError, '已经变化'):
            server._research_result_context({
                **task_result['contextRef'], 'resultFingerprint': 'tampered',
            })

    def test_nudge_acknowledgement_is_atomic_idempotent_and_does_not_complete_task(self):
        hypothesis = saved_hypothesis()
        server.save_profile({'research_hypotheses': [hypothesis]})
        nudge = server.research_cockpit_status()['nudge']
        payload = {'fingerprint': nudge['fingerprint'], 'clientRequestId': 'req-open-1'}
        first = server.mutate_research_cockpit_nudge('acknowledge_nudge', payload)
        revision = first['profileRevision']
        self.assertEqual(first['receipt']['action'], 'acknowledge')
        self.assertFalse(first['receipt']['contract']['taskCompleted'])
        self.assertIsNone(first['cockpit']['nudge'])
        self.assertEqual(first['cockpit']['lastNudgeDisposition']['state'], 'acknowledged')
        replay = server.mutate_research_cockpit_nudge('acknowledge_nudge', payload)
        self.assertEqual(replay['profileRevision'], revision)
        self.assertEqual(replay['receipt']['id'], first['receipt']['id'])
        stored = server.load_profile()['data']
        self.assertEqual(len(stored['research_cockpit_nudge_receipts']), 1)
        self.assertEqual(stored['research_hypotheses'][0]['status'], hypothesis['status'])

    def test_opening_nudge_marks_seen_but_snooze_can_still_follow(self):
        server.save_profile({'research_hypotheses': [saved_hypothesis()]})
        nudge = server.research_cockpit_status()['nudge']
        opened = server.mutate_research_cockpit_nudge('open_nudge', {
            'fingerprint': nudge['fingerprint'], 'clientRequestId': 'req-view-1',
        })
        self.assertEqual(opened['receipt']['action'], 'open')
        self.assertIsNone(opened['cockpit']['nudge'])
        self.assertEqual(opened['cockpit']['lastNudgeDisposition']['state'], 'seen')
        self.assertFalse(opened['receipt']['contract']['taskCompleted'])
        snoozed = server.mutate_research_cockpit_nudge('snooze_nudge', {
            'fingerprint': nudge['fingerprint'], 'clientRequestId': 'req-view-snooze-1',
        })
        self.assertIsNone(snoozed['cockpit']['nudge'])
        self.assertEqual(snoozed['cockpit']['lastNudgeDisposition']['state'], 'snoozed')

    def test_nudge_snooze_is_server_timed_and_acknowledge_has_final_priority(self):
        server.save_profile({'research_hypotheses': [saved_hypothesis()]})
        nudge = server.research_cockpit_status()['nudge']
        snoozed = server.mutate_research_cockpit_nudge('snooze_nudge', {
            'fingerprint': nudge['fingerprint'], 'clientRequestId': 'req-snooze-1',
        })
        self.assertIsNone(snoozed['cockpit']['nudge'])
        self.assertTrue(snoozed['receipt']['snoozedUntil'].endswith('09:00:00+08:00'))
        acknowledged = server.mutate_research_cockpit_nudge('acknowledge_nudge', {
            'fingerprint': nudge['fingerprint'], 'clientRequestId': 'req-open-2',
        })
        self.assertIsNone(acknowledged['cockpit']['nudge'])
        self.assertEqual(acknowledged['cockpit']['lastNudgeDisposition']['state'], 'acknowledged')

    def test_seen_nudge_does_not_block_the_next_new_material_task(self):
        first = saved_hypothesis()
        second = json.loads(json.dumps(first, ensure_ascii=False))
        second['id'] = 'hypothesis-second'
        second['statement'] = '复盘第二项明确研究假设'
        server.save_profile({'research_hypotheses': [first, second]})
        initial = server.research_cockpit_status()['nudge']
        server.mutate_research_cockpit_nudge('open_nudge', {
            'fingerprint': initial['fingerprint'], 'clientRequestId': 'req-first-seen',
        })
        following = server.research_cockpit_status()['nudge']
        self.assertIsNotNone(following)
        self.assertNotEqual(following['fingerprint'], initial['fingerprint'])

    def test_nudge_request_id_cannot_be_reused_for_another_action(self):
        server.save_profile({'research_hypotheses': [saved_hypothesis()]})
        nudge = server.research_cockpit_status()['nudge']
        server.mutate_research_cockpit_nudge('open_nudge', {
            'fingerprint': nudge['fingerprint'], 'clientRequestId': 'req-conflict',
        })
        with self.assertRaisesRegex(ValueError, '请求标识'):
            server.mutate_research_cockpit_nudge('snooze_nudge', {
                'fingerprint': nudge['fingerprint'], 'clientRequestId': 'req-conflict',
            })

    def test_live_acknowledgement_survives_receipt_compaction(self):
        rows = [{'id': 'keep', 'fingerprint': 'live', 'action': 'acknowledge'}]
        rows.extend({'id': 'noise-%d' % index, 'fingerprint': 'old-%d' % index,
                     'action': 'open'} for index in range(260))
        compacted = server._compact_nudge_receipts(rows, {'live'}, 200)
        self.assertEqual(len(compacted), 200)
        self.assertTrue(any(row['id'] == 'keep' for row in compacted))

    def test_live_snooze_survives_receipt_compaction(self):
        rows = [{'id': 'keep-snooze', 'fingerprint': 'live', 'action': 'snooze',
                 'snoozedUntil': (NOW + timedelta(hours=2)).isoformat()}]
        rows.extend({'id': 'noise-%d' % index, 'fingerprint': 'old-%d' % index,
                     'action': 'open'} for index in range(260))
        compacted = server._compact_nudge_receipts(rows, {'live'}, 200, current=NOW)
        self.assertEqual(len(compacted), 200)
        self.assertTrue(any(row['id'] == 'keep-snooze' for row in compacted))

    def test_terminal_nudge_does_not_return_another_requests_receipt(self):
        server.save_profile({'research_hypotheses': [saved_hypothesis()]})
        nudge = server.research_cockpit_status()['nudge']
        server.mutate_research_cockpit_nudge('acknowledge_nudge', {
            'fingerprint': nudge['fingerprint'], 'clientRequestId': 'ack-terminal',
        })
        with self.assertRaisesRegex(ValueError, '已确认'):
            server.mutate_research_cockpit_nudge('open_nudge', {
                'fingerprint': nudge['fingerprint'], 'clientRequestId': 'open-after-ack',
            })

    def test_explicit_task_continuity_survives_reload_and_detects_change(self):
        hypothesis = saved_hypothesis()
        server.save_profile({'research_hypotheses': [hypothesis]})
        item = server.research_cockpit_status()['items'][0]
        activated = server.mutate_research_cockpit('activate_task', {
            'taskKey': item['taskKey'], 'stateFingerprint': item['stateFingerprint'],
            'clientRequestId': 'activate-1', 'surface': 'standalone',
        })
        self.assertEqual(activated['cockpit']['continuity']['status'], 'ready')
        self.assertFalse(activated['receipt']['contract']['sourceTaskChanged'])
        reloaded = server.research_cockpit_status(server.load_profile())
        self.assertEqual(reloaded['continuity']['resumeTask']['taskKey'], item['taskKey'])
        changed = json.loads(json.dumps(hypothesis, ensure_ascii=False))
        changed['evidenceCandidates'] = [{'id': 'new-evidence'}]
        server.save_profile({'research_hypotheses': [changed]})
        self.assertEqual(server.research_cockpit_status()['continuity']['status'], 'changed')

    def test_opening_details_does_not_activate_continuity_and_clear_keeps_source(self):
        hypothesis = saved_hypothesis()
        server.save_profile({'research_hypotheses': [hypothesis]})
        cockpit = server.research_cockpit_status()
        item = cockpit['items'][0]
        nudge = cockpit['nudge']
        opened = server.mutate_research_cockpit_nudge('open_nudge', {
            'fingerprint': nudge['fingerprint'], 'clientRequestId': 'view-only',
        })
        self.assertEqual(opened['cockpit']['continuity']['status'], 'none')
        activated = server.mutate_research_cockpit('activate_task', {
            'taskKey': item['taskKey'], 'stateFingerprint': item['stateFingerprint'],
            'clientRequestId': 'continue-explicitly',
        })
        self.assertEqual(activated['cockpit']['continuity']['status'], 'ready')
        cleared = server.mutate_research_cockpit('clear_active_task', {
            'taskKey': item['taskKey'], 'clientRequestId': 'stop-continuity',
        })
        self.assertEqual(cleared['cockpit']['continuity']['status'], 'none')
        self.assertEqual(len(server.load_profile()['data']['research_hypotheses']), 1)

    def test_no_change_receipt_is_durable_and_cannot_reapply_after_later_change(self):
        server.save_profile({'research_hypotheses': [saved_hypothesis()]})
        item = server.research_cockpit_status()['items'][0]
        base = {'taskKey': item['taskKey'], 'stateFingerprint': item['stateFingerprint']}
        server.mutate_research_cockpit('set_task_preference', {
            **base, 'clientRequestId': 'pin-first', 'patch': {'pinned': True},
        })
        no_change = server.mutate_research_cockpit('set_task_preference', {
            **base, 'clientRequestId': 'pin-no-change', 'patch': {'pinned': True},
        })
        self.assertTrue(no_change['receipt']['noChange'])
        server.mutate_research_cockpit('set_task_preference', {
            **base, 'clientRequestId': 'unpin-later', 'patch': {'pinned': False},
        })
        replay = server.mutate_research_cockpit('set_task_preference', {
            **base, 'clientRequestId': 'pin-no-change', 'patch': {'pinned': True},
        })
        self.assertEqual(replay['receipt']['id'], no_change['receipt']['id'])
        current_item = next(row for row in replay['cockpit']['items']
                            if row['taskKey'] == item['taskKey'])
        self.assertFalse(current_item['pinned'])

    def test_successful_request_replays_after_source_closes_and_payload_is_bound(self):
        server.save_profile({'research_hypotheses': [saved_hypothesis()]})
        item = server.research_cockpit_status()['items'][0]
        payload = {'taskKey': item['taskKey'], 'stateFingerprint': item['stateFingerprint'],
                   'clientRequestId': 'durable-replay', 'patch': {'pinned': True}}
        first = server.mutate_research_cockpit('set_task_preference', payload)
        server.save_profile({'research_hypotheses': []})
        replay = server.mutate_research_cockpit('set_task_preference', payload)
        self.assertEqual(replay['receipt']['id'], first['receipt']['id'])
        with self.assertRaisesRegex(ValueError, '请求标识'):
            server.mutate_research_cockpit('set_task_preference', {
                **payload, 'patch': {'pinned': False},
            })

    def test_plain_watchlist_research_gap_never_becomes_a_nudge(self):
        server.save_profile({'watchlist': [
            {'code': '601138', 'name': '工业富联', 'note': '跟踪订单兑现', 'added': 1},
        ]})
        self.assertIsNone(server.research_cockpit_status()['nudge'])

    def test_priority_control_is_explicit_reversible_and_does_not_edit_hypothesis(self):
        hypothesis = saved_hypothesis()
        server.save_profile({'research_hypotheses': [hypothesis]})
        item_id = server.research_cockpit_status()['focus'][0]['id']
        raised = server.mutate_research_cockpit('raise_priority', {'itemId': item_id})['cockpit']
        adjusted = next(row for row in raised['items'] if row['id'] == item_id)
        self.assertEqual(adjusted['adjustment'], 10)
        self.assertTrue(adjusted['userAdjusted'])
        stored = server.load_profile()['data']['research_hypotheses'][0]
        self.assertEqual(stored['statement'], hypothesis['statement'])
        reset = server.mutate_research_cockpit('reset', {'itemId': item_id})['cockpit']
        restored = next(row for row in reset['items'] if row['id'] == item_id)
        self.assertEqual(restored['adjustment'], 0)
        self.assertFalse(restored['userAdjusted'])

    def test_snooze_hides_focus_but_preserves_source_item(self):
        hypothesis = saved_hypothesis()
        server.save_profile({'research_hypotheses': [hypothesis]})
        item_id = server.research_cockpit_status()['focus'][0]['id']
        cockpit = server.mutate_research_cockpit('snooze', {'itemId': item_id})['cockpit']
        self.assertFalse(any(row['id'] == item_id for row in cockpit['focus']))
        self.assertTrue(next(row for row in cockpit['items'] if row['id'] == item_id)['snoozed'])
        self.assertEqual(cockpit['summary']['snoozed'], 1)
        self.assertEqual(len(server.load_profile()['data']['research_hypotheses']), 1)

    def test_watchlist_without_hypothesis_is_labeled_as_unmapped_not_predicted(self):
        server.save_profile({'watchlist': [
            {'code': '601138', 'name': '工业富联', 'note': '跟踪订单兑现', 'added': 1},
        ]})
        cockpit = server.research_cockpit_status()
        item = next(row for row in cockpit['items'] if row['sourceType'] == 'research_suggestion')
        self.assertIn('基础研究', item['title'])
        self.assertEqual(item['origin'], '你的自选与主动研究建议')
        self.assertEqual(item['nextAction']['type'], 'load_suggestion')
        self.assertTrue(item['nextAction']['suggestionId'])
        self.assertEqual(len([row for row in cockpit['items']
                              if row['id'] == 'watch:601138']), 1)
        self.assertIn('不会推断未记录目标', cockpit['boundary'])

    def test_dismissed_suggestion_does_not_reappear_as_duplicate_watch_task(self):
        server.save_profile({'watchlist': [
            {'code': '601138', 'name': '工业富联', 'note': '', 'added': 1},
        ]})
        suggestion = server.research_suggestions_status()['visible'][0]
        server.mutate_research_suggestion('dismiss', {'suggestionId': suggestion['id']})
        cockpit = server.research_cockpit_status()
        self.assertFalse(any(row['id'] == 'watch:601138' for row in cockpit['items']))

    def test_created_workflow_continues_as_next_research_handoff_stage(self):
        server.save_profile({'watchlist': [
            {'code': '601138', 'name': '工业富联', 'note': '', 'added': 1},
        ]})
        suggestion = server.research_suggestions_status()['visible'][0]
        prepared = server.mutate_research_suggestion('prepare', {'suggestionId': suggestion['id']})
        preview = server.preview_research_workflow(prepared['draft'])
        confirmations = [row['id'] for row in preview['permissions']] + ['confirm:create']
        created = server.mutate_research_workflow('confirm', {
            'draft': prepared['draft'], 'previewId': preview['previewId'],
            'confirmations': confirmations, 'suggestionId': suggestion['id'],
        })['created']
        cockpit = server.research_cockpit_status()
        item = next(row for row in cockpit['items'] if row['sourceType'] == 'workflow')
        self.assertEqual(item['sourceId'], created['id'])
        self.assertEqual(item['handoff']['stage'], 'created')
        self.assertEqual(item['nextAction']['label'], '检查后手动运行')
        self.assertFalse(any(row['id'] == 'watch:601138' for row in cockpit['items']))

    def test_damaged_legacy_hypothesis_text_gets_a_readable_fallback(self):
        item = saved_hypothesis()
        item['statement'] = '观察????????????????????????'
        item['baseline']['title'] = '????????????'
        server.save_profile({'research_hypotheses': [item]})
        focus = server.research_cockpit_status()['focus'][0]
        self.assertEqual(focus['title'], '一条历史研究假设文字不可读')
        self.assertIn('601138', focus['subtitle'])
        self.assertEqual(focus['nextAction']['type'], 'inspect_history')
        self.assertEqual(focus['displayQuality']['state'], 'legacy_unreadable')
        self.assertNotIn('???', focus['title'] + focus['subtitle'])

    def test_event_noise_uses_same_grouped_attention_unit_as_center(self):
        created = int(NOW.timestamp() * 1000) - 1000
        base = {
            'kind': 'event', 'priority': 'medium', 'page': 'overview',
            'detail': '命中自选：工业富联；质量分 75。', 'reason': '来源 公开快讯',
            'createdAt': created, 'expiresAt': created + 8 * 3600 * 1000,
            'eventImpact': {'watchlist': ['601138'], 'sectors': ['消费电子'], 'causal': False},
        }
        server.save_profile({'attention_inbox': [
            dict(base, id='event:1', title='AI算力服务器需求更新'),
            dict(base, id='event:2', title='数据中心服务器订单更新', createdAt=created - 500),
        ]})
        cockpit = server.research_cockpit_status()
        reminders = [row for row in cockpit['items'] if row['sourceType'] == 'attention']
        self.assertEqual(len(reminders), 1)
        self.assertEqual(cockpit['map']['pendingReminders'], 1)
        self.assertEqual(reminders[0]['evidence']['available'], 2)
        self.assertEqual(set(reminders[0]['attentionMembers']), {'event:1', 'event:2'})

    def test_whale_attention_open_marks_seen_without_completing_source(self):
        created = int(NOW.timestamp() * 1000) - 1000
        server.save_profile({'attention_inbox': [{
            'id': 'price:601138:upper', 'kind': 'price', 'priority': 'high',
            'code': '601138', 'page': 'watch', 'title': '工业富联价格条件达到',
            'detail': '价格进入你预先设置的观察区间。', 'reason': '来自你的价格提醒',
            'createdAt': created, 'expiresAt': created + 8 * 3600 * 1000,
        }]})
        with patch.object(server.time, 'time', return_value=NOW.timestamp()):
            before = server.attention_triage_status()
            cockpit = server.research_cockpit_status()
            nudge = cockpit['nudge']
            self.assertEqual(nudge['sourceType'], 'attention')
            self.assertTrue(nudge['sourceId'])
            self.assertEqual(nudge['target']['entityType'], 'security')
            server.mutate_research_cockpit_nudge('open_nudge', {
                'fingerprint': nudge['fingerprint'], 'clientRequestId': 'whale-open-nudge',
            })
            result = server.update_attention_triage(
                nudge['sourceId'], 'open', surface='standalone-whale',
                target_fingerprint=nudge['target']['fingerprint'])
        self.assertEqual(result['triage']['unreadGroupCount'], before['unreadGroupCount'] - 1)
        self.assertEqual(result['triage']['groups'][0]['disposition']['status'], 'opened')
        self.assertFalse(server.load_profile()['data']['attention_inbox'][0].get('doneAt'))
        self.assertIsNone(server.research_cockpit_status()['nudge'])


if __name__ == '__main__':
    unittest.main()
