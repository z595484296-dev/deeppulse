import unittest
from datetime import datetime, timezone, timedelta
import os
import tempfile
from unittest.mock import patch

import server
from research_workflow import (attach_workflow_lineage, build_evidence_timeline,
                               build_result_card, build_template_spec, compare_runs,
                               create_workflow, mutate_workflow, preview_workflow,
                               record_run, workflow_snapshot)
from research_watch import (confirm_watch, is_due, material_change, preview_watch,
                            watch_state)


BJC = timezone(timedelta(hours=8))
NOW = datetime(2026, 8, 21, 10, 0, tzinfo=BJC)


def draft(**patch):
    value = {
        'kind': 'one_off',
        'title': '工业富联热点验证',
        'target': {'type': 'stock', 'code': '601138', 'name': '工业富联'},
        'question': '近期算力热点是否获得公告、行情与宏观背景共同支持？',
        'sources': ['official_disclosures', 'market_quote', 'akshare_macro'],
        'reviewDays': 5,
        'outputs': ['dashboard_card', 'deepseek_brief'],
        'reminderEnabled': True,
    }
    value.update(patch)
    return value


class ResearchWorkflowTests(unittest.TestCase):
    def test_watch_requires_separate_persistent_confirmation(self):
        workflow_preview = preview_workflow(draft(reminderEnabled=False), now=NOW)
        workflow = create_workflow(workflow_preview,
                                   [row['id'] for row in workflow_preview['permissions']] + ['confirm:create'], NOW)
        watch_preview = preview_watch(workflow, {
            'frequency': 'close', 'delivery': 'center_only',
            'expiresAt': '2026-08-28T15:30:00+08:00',
        }, NOW)
        self.assertTrue(watch_preview['ready'])
        self.assertTrue(watch_preview['contract']['perWorkflowOptIn'])
        self.assertFalse(watch_preview['contract']['automaticAI'])
        with self.assertRaisesRegex(ValueError, '仍需确认值守权限'):
            confirm_watch(workflow, watch_preview, ['confirm:watch'], NOW)
        confirmations = [row['id'] for row in watch_preview['permissions']] + ['confirm:watch']
        watched = confirm_watch(workflow, watch_preview, confirmations, NOW)
        self.assertEqual(watch_state(watched, NOW), 'active')
        self.assertEqual(watched['watch']['sources'], workflow['sources'])
        self.assertEqual(watched['watch']['delivery'], 'center_only')
        self.assertFalse(is_due(watched, NOW))

    def test_watch_material_change_ignores_ordinary_price_but_detects_new_disclosure(self):
        before = {'results': [
            {'sourceId': 'market_quote', 'status': 'ok', 'evidence': [{'price': 50}]},
            {'sourceId': 'official_disclosures', 'status': 'ok',
             'evidence': [{'id': 'a', 'title': '公告 A', 'date': '2026-08-20'}]},
        ]}
        price_only = {'results': [
            {'sourceId': 'market_quote', 'status': 'ok', 'evidence': [{'price': 52}]},
            {'sourceId': 'official_disclosures', 'status': 'ok',
             'evidence': [{'id': 'a', 'title': '公告 A', 'date': '2026-08-20'}]},
        ]}
        self.assertFalse(material_change(before, price_only)['changed'])
        added = {'results': price_only['results'][:-1] + [{
            'sourceId': 'official_disclosures', 'status': 'ok',
            'evidence': [
                {'id': 'b', 'title': '公告 B', 'date': '2026-08-21'},
                {'id': 'a', 'title': '公告 A', 'date': '2026-08-20'},
            ],
        }]}
        change = material_change(before, added)
        self.assertTrue(change['changed'])
        self.assertEqual(change['changes'][0]['kind'], 'evidence_set')
        self.assertFalse(change['automaticConclusion'])

    def test_preview_is_deterministic_and_non_mutating(self):
        source = draft()
        first = preview_workflow(source, now=NOW)
        second = preview_workflow(source, now=NOW)
        self.assertEqual(first['previewId'], second['previewId'])
        self.assertTrue(first['ready'])
        self.assertEqual(source['target']['code'], '601138')
        self.assertFalse(first['contract']['automaticExternalAuthorization'])
        self.assertEqual(len(first['permissions']), 4)

    def test_preview_rejects_incomplete_contract(self):
        result = preview_workflow(draft(target={'type': 'stock', 'code': '11'},
                                        question='', sources=[], outputs=[]), now=NOW)
        self.assertFalse(result['ready'])
        self.assertEqual({row['field'] for row in result['blockers']},
                         {'target.code', 'question', 'sources', 'outputs'})

    def test_creation_requires_every_permission_and_explicit_create(self):
        preview = preview_workflow(draft(), now=NOW)
        with self.assertRaisesRegex(ValueError, '仍需确认权限'):
            create_workflow(preview, ['confirm:create'], NOW)
        permissions = [row['id'] for row in preview['permissions']]
        with self.assertRaisesRegex(ValueError, '明确确认创建'):
            create_workflow(preview, permissions, NOW)
        item = create_workflow(preview, permissions + ['confirm:create'], NOW)
        self.assertEqual(item['status'], 'active')
        self.assertEqual(item['dueAt'], '2026-08-28T15:30:00+08:00')
        self.assertFalse(item['contract']['automaticTradingAction'])

    def test_template_has_no_due_date(self):
        preview = preview_workflow(draft(kind='template', reminderEnabled=False), now=NOW)
        confirmations = [row['id'] for row in preview['permissions']] + ['confirm:create']
        item = create_workflow(preview, confirmations, NOW)
        self.assertEqual(item['status'], 'template')
        self.assertIsNone(item['dueAt'])
        self.assertFalse(item['templateSpec']['inheritsConclusion'])
        self.assertFalse(item['templateSpec']['inheritsRuns'])
        self.assertIn('{{target.name}}', item['templateSpec']['titleTemplate'])

    def test_template_parameterizes_subject_without_copying_run_state(self):
        spec = build_template_spec(draft(
            kind='template', title='工业富联需求验证',
            question='工业富联 601138 的需求证据是否获得独立来源支持？'))
        self.assertEqual(spec['titleTemplate'], '{{target.name}}需求验证')
        self.assertIn('{{target.code}}', spec['questionTemplate'])
        self.assertFalse(spec['inheritsResultCard'])
        self.assertTrue(spec['requiresFreshPreview'])

    def test_pause_resume_complete_are_state_checked(self):
        preview = preview_workflow(draft(reminderEnabled=False), now=NOW)
        confirmations = [row['id'] for row in preview['permissions']] + ['confirm:create']
        item = create_workflow(preview, confirmations, NOW)
        paused = mutate_workflow(item, 'pause', NOW)
        self.assertEqual(paused['status'], 'paused')
        resumed = mutate_workflow(paused, 'resume', NOW)
        self.assertEqual(resumed['status'], 'active')
        completed = mutate_workflow(resumed, 'complete', NOW)
        self.assertEqual(completed['status'], 'completed')
        with self.assertRaises(ValueError):
            mutate_workflow(completed, 'resume', NOW)

    def test_run_is_bounded_and_does_not_invent_conclusion(self):
        preview = preview_workflow(draft(reminderEnabled=False), now=NOW)
        confirmations = [row['id'] for row in preview['permissions']] + ['confirm:create']
        item = create_workflow(preview, confirmations, NOW)
        updated, run = record_run(item, [
            {'sourceId': 'official_disclosures', 'status': 'ok', 'summary': '2 条公告',
             'upstream': '巨潮资讯', 'evidence': [{'title': '公告 A'}]},
            {'sourceId': 'not_selected', 'status': 'ok', 'summary': '不应进入'},
        ], NOW)
        self.assertEqual(len(run['results']), 1)
        self.assertFalse(run['automaticConclusion'])
        self.assertEqual(run['resultCard']['reviewState'], 'waiting_for_user')
        self.assertEqual(run['resultCard']['modelVersion'], 'research-result-card-v3')
        self.assertEqual(run['resultCard']['keyFacts'][0]['kind'], 'official')
        self.assertFalse(run['resultCard']['automaticConclusion'])
        self.assertEqual(updated['lastRunAt'], '2026-08-21T10:00:00+08:00')

    def test_result_card_exposes_gaps_staleness_and_same_upstream(self):
        item = {
            'id': 'workflow:test', 'title': '同源核验', 'question': '是否获得独立证据？',
            'target': {'type': 'stock', 'code': '601138', 'name': '工业富联'},
            'sources': ['market_quote', 'akshare_macro', 'official_disclosures'],
        }
        run = {
            'id': 'workflow-run:test', 'ranAt': NOW.isoformat(),
            'results': [
                {'sourceId': 'market_quote', 'status': 'ok', 'upstream': '东方财富',
                 'summary': '行情已读取', 'evidence': [{'price': 50}]},
                {'sourceId': 'akshare_macro', 'status': 'ok', 'upstream': 'AKShare',
                 'summary': '宏观已读取', 'evidence': [{
                     'metrics': [{'id': 'lpr', 'status': 'stale', 'asOf': '2026-07-20',
                                  'source': {'upstream': '东方财富',
                                             'independentGroup': 'eastmoney'}}],
                 }]},
                {'sourceId': 'official_disclosures', 'status': 'unavailable',
                 'error': 'official source offline', 'evidence': []},
            ],
        }
        card = build_result_card(item, run)
        self.assertEqual(card['summary']['evidenceItems'], 2)
        self.assertEqual(card['summary']['staleItems'], 1)
        self.assertEqual(card['summary']['sameUpstreamGroups'], 1)
        self.assertEqual(card['sameUpstream'][0]['group'], 'eastmoney')
        self.assertEqual(card['gaps'][0]['sourceId'], 'official_disclosures')
        self.assertEqual(card['readiness']['status'], 'needs_review')
        self.assertTrue(card['keyFacts'])
        self.assertIn('我的结论：待填写', card['reviewDraft'])
        self.assertFalse(card['automaticTradingAction'])

    def test_result_card_explains_when_timing_question_lacks_price_history(self):
        item = {
            'id': 'workflow:timing', 'title': '工业富联买卖点研究',
            'question': '工业富联买卖点研究',
            'target': {'type': 'stock', 'code': '601138', 'name': '工业富联'},
            'sources': ['official_disclosures', 'market_quote', 'tdx_local'],
        }
        run = {
            'id': 'workflow-run:timing', 'ranAt': NOW.isoformat(),
            'results': [
                {'sourceId': 'official_disclosures', 'status': 'ok', 'upstream': '巨潮资讯',
                 'evidence': [{'id': 'notice-1', 'title': '关于首次回购股份的公告',
                               'date': '2026-08-20', 'url': 'https://example.com/a.pdf'}]},
                {'sourceId': 'market_quote', 'status': 'ok', 'upstream': '公开行情',
                 'fetchedAt': NOW.isoformat(), 'evidence': [{
                     'name': '工业富联', 'price': 62.84, 'pct': 1.14,
                     'low': 61.38, 'high': 63.38,
                 }]},
                {'sourceId': 'tdx_local', 'status': 'unavailable',
                 'error': 'TQ-Local 连接失败', 'evidence': []},
            ],
        }
        card = build_result_card(item, run)
        self.assertEqual(card['readiness']['status'], 'insufficient')
        self.assertIn('不足以判断买卖点', card['readiness']['headline'])
        self.assertTrue(any('连续 K 线' in row for row in card['limitations']))
        self.assertTrue(any('60 个交易日' in row for row in card['nextChecks']))
        self.assertEqual(card['keyFacts'][0]['title'], '关于首次回购股份的公告')
        self.assertIn('62.84', card['keyFacts'][1]['detail'])
        self.assertIn('结论状态：本次证据不足以判断买卖点', card['reviewDraft'])

    def test_timing_workflow_collects_price_history_volume_and_relative_strength(self):
        dates = ['2026%04d' % index for index in range(1, 66)]
        stock_rows = [{
            'date': date, 'open': 99 + index, 'close': 100 + index,
            'high': 101 + index, 'low': 98 + index,
            'volume': 1000000 + index, 'amount': 50000000 + index,
        } for index, date in enumerate(dates)]
        index_rows = [{
            'date': date, 'open': 2999 + index / 2, 'close': 3000 + index / 2,
            'high': 3001 + index / 2, 'low': 2998 + index / 2,
            'volume': 2000000 + index, 'amount': 80000000 + index,
        } for index, date in enumerate(dates)]
        item = {
            'id': 'workflow:history', 'title': '工业富联买卖点研究',
            'question': '工业富联买卖点研究',
            'target': {'type': 'stock', 'code': '601138', 'name': '工业富联'},
            'sources': ['market_quote'], 'outputs': ['dashboard_card'],
            'status': 'active', 'dueAt': '2026-08-28T15:30:00+08:00',
        }
        quote = {'code': '601138', 'name': '工业富联', 'price': 164,
                 'prev_close': 163, 'pct': 0.61, 'high': 165, 'low': 160,
                 'amount': 5000000000, 'source': 'tdx_local',
                 'source_name': '通达信 TQ-Local'}
        with patch.object(server, 'quote_with_fallback', return_value=quote), \
                patch.object(server, 'kline_with_fallback', return_value={
                    'rows': stock_rows, 'source': 'tdx_local',
                    'source_name': '通达信 TQ-Local'}), \
                patch.object(server, 'sh_index_kline', return_value={
                    'rows': index_rows, 'source': 'em'}):
            results = server.collect_research_workflow_sources(item)

        evidence = results[0]['evidence'][0]
        self.assertEqual(results[0]['status'], 'ok')
        self.assertEqual(len(evidence['history']), 65)
        self.assertEqual(evidence['historyMetrics']['observations'], 65)
        self.assertEqual(evidence['historyMetrics']['volumeCoverage'], 1.0)
        self.assertIn('relativeStrength', evidence['historyMetrics'])
        self.assertEqual(len(evidence['historyMetrics']['relativeStrength']['series']), 65)
        technical = evidence['historyMetrics']['technicalIndicators']
        self.assertEqual(technical['modelVersion'], 'technical-indicators-v1')
        self.assertEqual(technical['status'], 'ready')
        self.assertEqual([row['period'] for row in technical['movingAverages']],
                         [5, 10, 20, 30, 60])
        self.assertEqual([row['window'] for row in technical['referenceLevels']],
                         [10, 20, 60])
        updated, run = record_run(item, results, NOW)
        card = run['resultCard']
        self.assertEqual(card['readiness']['status'], 'review_ready')
        self.assertEqual(card['technicalAnalysis']['status'], 'ready')
        self.assertEqual(card['technicalAnalysis']['sourceId'], 'market_quote')
        self.assertFalse(any('缺少连续 K 线' in row for row in card['limitations']))
        self.assertIn('连续日 K 65 条', card['keyFacts'][0]['detail'])
        self.assertIn('相对上证指数', card['keyFacts'][0]['detail'])
        self.assertEqual(updated['runs'][-1]['id'], run['id'])

    def test_timing_workflow_keeps_quote_but_marks_failed_history_as_degraded(self):
        item = {
            'id': 'workflow:history-failed', 'title': '工业富联趋势研究',
            'question': '工业富联趋势和支撑位',
            'target': {'type': 'stock', 'code': '601138', 'name': '工业富联'},
            'sources': ['market_quote'], 'outputs': ['dashboard_card'],
        }
        quote = {'code': '601138', 'name': '工业富联', 'price': 62,
                 'prev_close': 61, 'source': 'em'}
        with patch.object(server, 'quote_with_fallback', return_value=quote), \
                patch.object(server, 'kline_with_fallback', side_effect=RuntimeError('all down')):
            results = server.collect_research_workflow_sources(item)
        self.assertEqual(results[0]['status'], 'degraded')
        self.assertIn('连续 K 线读取失败', results[0]['error'])
        self.assertEqual(results[0]['evidence'][0]['price'], 62)

    def test_snapshot_upgrades_legacy_result_card_without_rewriting_history(self):
        preview = preview_workflow(draft(reminderEnabled=False), now=NOW)
        item = create_workflow(
            preview, [row['id'] for row in preview['permissions']] + ['confirm:create'], NOW)
        item['runs'] = [{
            'id': 'workflow-run:legacy', 'ranAt': NOW.isoformat(),
            'results': [{'sourceId': 'market_quote', 'status': 'ok',
                         'evidence': [{'name': '工业富联', 'price': 60.0, 'pct': 0.5}]}],
            'resultCard': {'modelVersion': 'research-result-card-v1'},
        }]
        snapshot = workflow_snapshot([item], now=NOW)
        self.assertEqual(snapshot['items'][0]['latestRun']['resultCard']['modelVersion'],
                         'research-result-card-v3')
        self.assertEqual(item['runs'][0]['resultCard']['modelVersion'],
                         'research-result-card-v1')

    def test_run_comparison_reports_collection_changes_without_direction(self):
        item = {
            'id': 'workflow:compare', 'title': '对比', 'question': '证据是否变化？',
            'target': {'type': 'stock', 'code': '601138', 'name': '工业富联'},
            'sources': ['market_quote'], 'outputs': ['dashboard_card'],
        }
        before = {
            'id': 'run:1', 'ranAt': '2026-08-20T15:00:00+08:00',
            'results': [{'sourceId': 'market_quote', 'status': 'ok', 'upstream': 'eastmoney',
                         'evidence': [{'status': 'current'}]}],
        }
        before['resultCard'] = build_result_card(item, before)
        after = {
            'id': 'run:2', 'ranAt': '2026-08-21T15:00:00+08:00',
            'results': [{'sourceId': 'market_quote', 'status': 'unavailable',
                         'error': 'timeout', 'evidence': []}],
        }
        after['resultCard'] = build_result_card(item, after)
        comparison = compare_runs(before, after)
        self.assertEqual(comparison['deltas']['usableSources'], -1)
        self.assertEqual(comparison['deltas']['gapCount'], 1)
        self.assertEqual(comparison['changedSourceCount'], 1)
        self.assertFalse(comparison['automaticConclusion'])
        self.assertNotIn('direction', comparison)

    def test_workflow_lineage_is_server_attached_and_keeps_history_immutable(self):
        root_preview = preview_workflow(draft(), now=NOW)
        root_confirmations = [row['id'] for row in root_preview['permissions']] + ['confirm:create']
        root = create_workflow(root_preview, root_confirmations, NOW)
        root = attach_workflow_lineage(root)
        child_preview = preview_workflow(draft(
            title='工业富联需求证据复核', sources=['official_disclosures', 'market_quote']), now=NOW)
        child_confirmations = [row['id'] for row in child_preview['permissions']] + ['confirm:create']
        child = create_workflow(child_preview, child_confirmations, NOW)
        child = attach_workflow_lineage(child, root, [root], 'copy')
        self.assertEqual(root['lineage']['methodVersion'], 1)
        self.assertEqual(child['lineage']['methodVersion'], 2)
        self.assertEqual(child['lineage']['originWorkflowId'], root['id'])
        self.assertIn('证据来源已变更', child['lineage']['changeSummary'])
        self.assertTrue(child['lineage']['historyImmutable'])
        self.assertFalse(child['lineage']['automaticConclusion'])

    def test_evidence_timeline_preserves_observation_and_data_times(self):
        item = {'id': 'workflow:timeline', 'runs': [
            {'id': 'run:1', 'ranAt': '2026-08-20T15:00:00+08:00', 'results': [{
                'sourceId': 'market_quote', 'status': 'ok', 'fetchedAt': '2026-08-20T15:00:01+08:00',
                'upstream': 'Eastmoney', 'evidence': [{'title': '收盘行情', 'asOf': '2026-08-20', 'status': 'current'}],
            }]},
            {'id': 'run:2', 'ranAt': '2026-08-21T15:00:00+08:00', 'results': [{
                'sourceId': 'market_quote', 'status': 'ok', 'fetchedAt': '2026-08-21T15:00:01+08:00',
                'upstream': 'Eastmoney', 'evidence': [{'title': '收盘行情', 'asOf': '2026-08-21', 'status': 'stale'}],
            }]},
        ]}
        timeline = build_evidence_timeline(item)
        self.assertEqual(timeline['summary']['runs'], 2)
        self.assertEqual(timeline['summary']['items'], 2)
        self.assertEqual(timeline['summary']['staleItems'], 1)
        self.assertEqual(timeline['items'][0]['dataAt'], '2026-08-21')
        self.assertEqual(timeline['items'][1]['observedAt'], '2026-08-20T15:00:00+08:00')
        self.assertTrue(timeline['historyImmutable'])
        self.assertFalse(timeline['automaticConclusion'])

    def test_snapshot_backfills_result_card_for_legacy_run_without_mutating_source(self):
        item = {
            'id': 'workflow:legacy', 'modelVersion': 'research-workflow-v1',
            'title': '旧流程', 'question': '旧问题', 'status': 'active',
            'target': {'type': 'stock', 'code': '601138', 'name': '工业富联'},
            'sources': ['market_quote'], 'outputs': ['dashboard_card'],
            'runs': [{'id': 'run:legacy', 'ranAt': NOW.isoformat(), 'results': [{
                'sourceId': 'market_quote', 'status': 'ok', 'upstream': '腾讯',
                'summary': '行情已读取', 'evidence': [{'price': 50}],
            }]}],
        }
        snapshot = workflow_snapshot([item], NOW)
        self.assertIn('resultCard', snapshot['items'][0]['latestRun'])
        self.assertNotIn('resultCard', item['runs'][0])

    def test_snapshot_derives_review_due_without_mutating_status(self):
        preview = preview_workflow(draft(reviewDays=1, reminderEnabled=False), now=NOW)
        confirmations = [row['id'] for row in preview['permissions']] + ['confirm:create']
        item = create_workflow(preview, confirmations, NOW)
        later = datetime(2026, 8, 24, 16, 0, tzinfo=BJC)
        snapshot = workflow_snapshot([item], later)
        self.assertEqual(snapshot['items'][0]['status'], 'active')
        self.assertEqual(snapshot['items'][0]['effectiveStatus'], 'review_due')


class ResearchWorkflowServerTests(unittest.TestCase):
    def _watched_workflow(self):
        workflow_preview = preview_workflow(draft(
            sources=['official_disclosures'], outputs=['dashboard_card'], reminderEnabled=False), now=NOW)
        workflow = create_workflow(workflow_preview,
                                   [row['id'] for row in workflow_preview['permissions']] + ['confirm:create'], NOW)
        watch_preview = preview_watch(workflow, {
            'frequency': 'daily', 'delivery': 'center_only',
            'expiresAt': '2026-08-28T15:30:00+08:00',
        }, NOW)
        return confirm_watch(workflow, watch_preview,
                             [row['id'] for row in watch_preview['permissions']] + ['confirm:watch'], NOW)

    def test_unwatched_workflow_never_accesses_background_sources(self):
        workflow_preview = preview_workflow(draft(reminderEnabled=False), now=NOW)
        workflow = create_workflow(workflow_preview,
                                   [row['id'] for row in workflow_preview['permissions']] + ['confirm:create'], NOW)
        called = []
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(server, 'PROFILE_FILE', os.path.join(folder, 'profile.json')):
            server.save_profile({'research_workflows': [workflow]})
            result = server.process_research_watches_once(NOW, collector=lambda item: called.append(item))
        self.assertEqual(result['checked'], 0)
        self.assertEqual(called, [])

    def test_watch_preview_and_confirm_are_separate_server_actions(self):
        workflow_preview = preview_workflow(draft(reminderEnabled=False), now=NOW)
        workflow = create_workflow(workflow_preview,
                                   [row['id'] for row in workflow_preview['permissions']] + ['confirm:create'], NOW)
        options = {'frequency': 'close', 'delivery': 'center_only',
                   'expiresAt': '2026-08-28T23:59:00+08:00'}
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(server, 'PROFILE_FILE', os.path.join(folder, 'profile.json')), \
                patch.object(server, 'now_bj', return_value=NOW):
            server.save_profile({'research_workflows': [workflow]})
            preview = server.mutate_research_workflow('watch_preview', {
                'workflowId': workflow['id'], 'options': options,
            })['preview']
            with self.assertRaisesRegex(ValueError, '仍需确认值守权限'):
                server.mutate_research_workflow('watch_confirm', {
                    'workflowId': workflow['id'], 'options': options,
                    'previewId': preview['previewId'], 'confirmations': ['confirm:watch'],
                })
            result = server.mutate_research_workflow('watch_confirm', {
                'workflowId': workflow['id'], 'options': options,
                'previewId': preview['previewId'],
                'confirmations': [row['id'] for row in preview['permissions']] + ['confirm:watch'],
            })
        self.assertEqual(result['workflows']['watchSummary']['active'], 1)
        self.assertEqual(result['updated']['watch']['delivery'], 'center_only')

    def test_result_bound_watch_confirm_is_idempotent_and_revalidates_context(self):
        workflow_preview = preview_workflow(draft(reminderEnabled=False), now=NOW)
        workflow = create_workflow(workflow_preview,
                                   [row['id'] for row in workflow_preview['permissions']] + ['confirm:create'], NOW)
        workflow, run = record_run(workflow, [
            {'sourceId': 'official_disclosures', 'status': 'ok', 'evidence': []},
            {'sourceId': 'market_quote', 'status': 'ok', 'evidence': []},
            {'sourceId': 'akshare_macro', 'status': 'ok', 'evidence': []},
        ], NOW)
        options = {'frequency': 'close', 'delivery': 'center_only',
                   'expiresAt': '2026-08-28T23:59:00+08:00'}
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(server, 'PROFILE_FILE', os.path.join(folder, 'profile.json')), \
                patch.object(server, 'now_bj', return_value=NOW):
            server.save_profile({'research_workflows': [workflow]})
            context_ref = server._research_task_result(workflow, run)['contextRef']
            preview = server.mutate_research_workflow('watch_preview', {
                'workflowId': workflow['id'], 'options': options, 'contextRef': context_ref,
            })['preview']
            payload = {
                'workflowId': workflow['id'], 'options': options, 'contextRef': context_ref,
                'previewId': preview['previewId'],
                'watchStateFingerprint': preview['watchStateFingerprint'],
                'clientRequestId': 'watch-confirm-1',
                'confirmations': [row['id'] for row in preview['permissions']] + ['confirm:watch'],
            }
            first = server.mutate_research_workflow('watch_confirm', payload)
            second = server.mutate_research_workflow('watch_confirm', payload)
            saved = server.load_profile()['data']
        self.assertFalse(first['noChange'])
        self.assertTrue(second['noChange'])
        self.assertEqual(first['receipt']['id'], second['receipt']['id'])
        self.assertEqual(first['updated']['watch']['startedAt'], second['updated']['watch']['startedAt'])
        self.assertEqual(len([row for row in saved['research_workflow_receipts']
                              if row.get('kind') == 'watch_authorization']), 1)

    def test_watch_baseline_is_silent_and_new_evidence_is_deduplicated(self):
        watched = self._watched_workflow()
        run_time = datetime(2026, 8, 24, 10, 0, tzinfo=BJC)
        batches = [[{'id': 'a', 'title': '公告 A', 'date': '2026-08-21'}],
                   [{'id': 'b', 'title': '公告 B', 'date': '2026-08-24'},
                    {'id': 'a', 'title': '公告 A', 'date': '2026-08-21'}]]
        def collector(_item):
            evidence = batches.pop(0) if batches else [
                {'id': 'b', 'title': '公告 B', 'date': '2026-08-24'},
                {'id': 'a', 'title': '公告 A', 'date': '2026-08-21'}]
            return [{'sourceId': 'official_disclosures', 'status': 'ok',
                     'upstream': '巨潮资讯', 'summary': '公告', 'evidence': evidence}]
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(server, 'PROFILE_FILE', os.path.join(folder, 'profile.json')):
            server.save_profile({'research_workflows': [watched]})
            baseline = server.process_research_watches_once(run_time, collector=collector,
                                                             workflow_id=watched['id'], force=True)
            changed = server.process_research_watches_once(run_time + timedelta(minutes=1), collector=collector,
                                                            workflow_id=watched['id'], force=True)
            repeated = server.process_research_watches_once(run_time + timedelta(minutes=2), collector=collector,
                                                             workflow_id=watched['id'], force=True)
            data = server.load_profile()['data']
        self.assertEqual(baseline['published'], 0)
        self.assertEqual(changed['published'], 1)
        self.assertEqual(repeated['published'], 0)
        self.assertEqual(len(data['attention_inbox']), 1)
        self.assertEqual(data['attention_inbox'][0]['delivery'], 'center_only')
        self.assertEqual(len(data['research_workflows'][0]['runs']), 3)

    def test_restart_does_not_catch_up_a_long_missed_watch(self):
        watched = self._watched_workflow()
        watched['watch']['nextCheckAt'] = '2026-08-21T09:05:00+08:00'
        called = []
        current = datetime(2026, 8, 24, 10, 0, tzinfo=BJC)
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(server, 'PROFILE_FILE', os.path.join(folder, 'profile.json')):
            server.save_profile({'research_workflows': [watched]})
            result = server.process_research_watches_once(current,
                                                           collector=lambda item: called.append(item))
            stored = server.load_profile()['data']['research_workflows'][0]['watch']
        self.assertEqual(result['checked'], 0)
        self.assertEqual(called, [])
        self.assertEqual(stored['lastMissedAt'], '2026-08-21T09:05:00+08:00')
        self.assertGreater(stored['nextCheckAt'], current.isoformat())

    def test_preview_and_confirm_persist_one_workflow(self):
        environment = {
            source_id: {'status': 'available', 'available': True, 'detail': ''}
            for source_id in ('official_disclosures', 'market_quote', 'tdx_local',
                              'akshare_macro', 'event_news')
        }
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(server, 'PROFILE_FILE', os.path.join(folder, 'profile.json')), \
                patch.object(server, 'research_workflow_environment', return_value=environment), \
                patch.object(server, 'now_bj', return_value=NOW):
            preview = server.mutate_research_workflow('preview', {'draft': draft()})['preview']
            confirmations = [row['id'] for row in preview['permissions']] + ['confirm:create']
            result = server.mutate_research_workflow('confirm', {
                'draft': draft(), 'previewId': preview['previewId'],
                'confirmations': confirmations,
            })
            self.assertEqual(result['workflows']['summary']['total'], 1)
            self.assertEqual(server.load_profile()['data']['research_workflows'][0]['status'], 'active')

    def test_confirm_resolves_origin_from_profile_before_attaching_lineage(self):
        environment = {source_id: {'status': 'available', 'available': True, 'detail': ''}
                       for source_id in ('official_disclosures', 'market_quote', 'tdx_local',
                                         'akshare_macro', 'event_news')}
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(server, 'PROFILE_FILE', os.path.join(folder, 'profile.json')), \
                patch.object(server, 'research_workflow_environment', return_value=environment), \
                patch.object(server, 'now_bj', return_value=NOW):
            first_preview = server.mutate_research_workflow('preview', {'draft': draft()})['preview']
            first = server.mutate_research_workflow('confirm', {
                'draft': draft(), 'previewId': first_preview['previewId'],
                'confirmations': [row['id'] for row in first_preview['permissions']] + ['confirm:create'],
            })['created']
            changed = draft(title='工业富联二次核对', sources=['official_disclosures', 'market_quote'])
            second_preview = server.mutate_research_workflow('preview', {'draft': changed})['preview']
            second = server.mutate_research_workflow('confirm', {
                'draft': changed, 'previewId': second_preview['previewId'],
                'confirmations': [row['id'] for row in second_preview['permissions']] + ['confirm:create'],
                'originWorkflowId': first['id'], 'originKind': 'copy',
            })['created']
            self.assertEqual(second['lineage']['originWorkflowId'], first['id'])
            self.assertEqual(second['lineage']['methodVersion'], 2)
            self.assertEqual(second['lineage']['originKind'], 'copy')
            with self.assertRaisesRegex(ValueError, '来源研究流程'):
                server.mutate_research_workflow('confirm', {
                    'draft': changed, 'previewId': second_preview['previewId'],
                    'confirmations': [row['id'] for row in second_preview['permissions']] + ['confirm:create'],
                    'originWorkflowId': 'workflow:missing', 'originKind': 'copy',
                })

    def test_delete_requires_preview_and_cleans_only_linked_records(self):
        workflow_preview = preview_workflow(draft(reminderEnabled=False), now=NOW)
        workflow = create_workflow(
            workflow_preview,
            [row['id'] for row in workflow_preview['permissions']] + ['confirm:create'], NOW)
        workflow, _ = record_run(workflow, [{
            'sourceId': 'official_disclosures', 'status': 'ok', 'summary': '1 条公告',
            'upstream': '巨潮资讯', 'evidence': [{'id': 'notice-a', 'title': '公告 A'}],
        }], NOW)
        workflow_id = workflow['id']
        attention_id = 'workflow-due:' + workflow_id
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(server, 'PROFILE_FILE', os.path.join(folder, 'profile.json')), \
                patch.object(server, 'now_bj', return_value=NOW):
            with server._profile_lock:
                server._write_profile_unlocked({
                    'schema': 1, 'revision': 0, 'updated_at': None,
                    'data': {
                        'research_workflows': [workflow, {'id': 'workflow:keep', 'kind': 'template',
                                                        'title': '保留模板', 'status': 'active'}],
                        'ai_research_delegations': [
                            {'id': 'delegation:delete', 'workflowId': workflow_id, 'status': 'active'},
                            {'id': 'delegation:keep', 'workflowId': 'workflow:keep', 'status': 'active'},
                        ],
                        'ai_research_jobs': [
                            {'id': 'job:delete', 'workflowId': workflow_id, 'status': 'running'},
                            {'id': 'job:keep', 'workflowId': 'workflow:keep', 'status': 'completed_draft'},
                        ],
                        'attention_inbox': [
                            {'id': attention_id, 'workflowId': workflow_id, 'kind': 'research_workflow_review'},
                            {'id': 'attention:keep', 'workflowId': 'workflow:keep', 'kind': 'system'},
                        ],
                        'attention_feedback': [
                            {'itemId': attention_id, 'signal': 'done'},
                            {'itemId': 'attention:keep', 'signal': 'useful'},
                        ],
                        'attention_disposition_receipts': [
                            {'id': 'disposition:delete', 'memberIds': [attention_id],
                             'target': {'entityId': workflow_id}},
                            {'id': 'disposition:keep', 'memberIds': ['attention:keep'],
                             'target': {'entityId': 'workflow:keep'}},
                        ],
                        'research_workflow_receipts': [
                            {'id': 'receipt:delete', 'workflowId': workflow_id},
                            {'id': 'receipt:keep', 'workflowId': 'workflow:keep'},
                        ],
                        'research_suggestions': [{
                            'id': 'suggestion:delete', 'state': 'accepted',
                            'workflowId': workflow_id, 'title': '建议',
                        }],
                    },
                })
            preview = server.mutate_research_workflow('delete_preview', {
                'workflowId': workflow_id,
            })['preview']
            self.assertEqual(preview['runCount'], 1)
            self.assertEqual(preview['evidenceCount'], 1)
            self.assertEqual(preview['aiJobCount'], 1)
            self.assertEqual(preview['activeAiJobCount'], 1)
            self.assertTrue(preview['irreversible'])
            with self.assertRaisesRegex(ValueError, '确认永久删除'):
                server.mutate_research_workflow('delete_confirm', {
                    'workflowId': workflow_id, 'previewId': preview['previewId'],
                    'expectedRevision': preview['profileRevision'], 'confirmations': [],
                })
            result = server.mutate_research_workflow('delete_confirm', {
                'workflowId': workflow_id, 'previewId': preview['previewId'],
                'expectedRevision': preview['profileRevision'],
                'confirmations': [preview['confirmationId']],
            })
            data = server.load_profile()['data']
        self.assertEqual(result['deleted']['workflowId'], workflow_id)
        self.assertEqual([row['id'] for row in data['research_workflows']], ['workflow:keep'])
        for key in ('ai_research_delegations', 'ai_research_jobs',
                    'attention_inbox', 'research_workflow_receipts'):
            self.assertEqual(len(data[key]), 1, key)
            self.assertNotEqual(str(data[key][0].get('workflowId') or ''), workflow_id)
        self.assertEqual([row['itemId'] for row in data['attention_feedback']], ['attention:keep'])
        self.assertEqual([row['id'] for row in data['attention_disposition_receipts']],
                         ['disposition:keep'])
        self.assertEqual(data['research_suggestions'][0]['state'], 'dismissed')
        self.assertIsNone(data['research_suggestions'][0]['workflowId'])

    def test_delete_rejects_stale_profile_revision(self):
        workflow_preview = preview_workflow(draft(reminderEnabled=False), now=NOW)
        workflow = create_workflow(
            workflow_preview,
            [row['id'] for row in workflow_preview['permissions']] + ['confirm:create'], NOW)
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(server, 'PROFILE_FILE', os.path.join(folder, 'profile.json')), \
                patch.object(server, 'now_bj', return_value=NOW):
            server.save_profile({'research_workflows': [workflow]})
            preview = server.mutate_research_workflow('delete_preview', {
                'workflowId': workflow['id'],
            })['preview']
            server.save_profile({'journal': [{'date': '2026-08-21', 'text': '档案发生变化'}]})
            with self.assertRaisesRegex(ValueError, '用户档案已经变化'):
                server.mutate_research_workflow('delete_confirm', {
                    'workflowId': workflow['id'], 'previewId': preview['previewId'],
                    'expectedRevision': preview['profileRevision'],
                    'confirmations': [preview['confirmationId']],
                })
            self.assertEqual(len(server.load_profile()['data']['research_workflows']), 1)

    def test_stale_preview_cannot_be_confirmed(self):
        with patch.object(server, 'research_workflow_environment', return_value={}):
            with self.assertRaisesRegex(ValueError, '重新预览'):
                server.mutate_research_workflow('confirm', {
                    'draft': draft(), 'previewId': 'workflow-preview:stale',
                    'confirmations': ['confirm:create'],
                })

    def test_source_failures_are_isolated(self):
        item = {'target': {'code': '601138'},
                'sources': ['official_disclosures', 'market_quote']}
        with patch.object(server, 'cninfo_disclosures', side_effect=RuntimeError('offline')), \
                patch.object(server, 'quote_with_fallback', return_value={
                    'code': '601138', 'name': '工业富联', 'price': 50,
                    'prev_close': 49, 'source': 'tq'}):
            rows = server.collect_research_workflow_sources(item)
        self.assertEqual([row['status'] for row in rows], ['unavailable', 'ok'])
        self.assertIn('offline', rows[0]['error'])

    def test_due_reminder_requires_explicit_reminder_flag_and_deduplicates(self):
        preview = preview_workflow(draft(reviewDays=1), now=NOW)
        confirmations = [row['id'] for row in preview['permissions']] + ['confirm:create']
        item = create_workflow(preview, confirmations, NOW)
        later = datetime(2026, 8, 24, 16, 0, tzinfo=BJC)
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(server, 'PROFILE_FILE', os.path.join(folder, 'profile.json')):
            with server._profile_lock:
                server._write_profile_unlocked({
                    'schema': 1, 'revision': 0, 'updated_at': None,
                    'data': {'research_workflows': [item]},
                })
            self.assertEqual(server.publish_due_research_workflow_reminders(later), 1)
            self.assertEqual(server.publish_due_research_workflow_reminders(later), 0)
            profile = server.load_profile()['data']
            self.assertEqual(len(profile['attention_inbox']), 1)
            self.assertEqual(profile['attention_inbox'][0]['workflowId'], item['id'])


if __name__ == '__main__':
    unittest.main()
