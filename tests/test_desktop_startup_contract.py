from pathlib import Path
import unittest


class DesktopStartupContractTests(unittest.TestCase):
    def test_digest_delivery_trace_retries_the_batch_not_one_member(self):
        center = (Path(__file__).resolve().parents[1] / 'web' / 'js' /
                  'attention-center.js').read_text(encoding='utf-8')
        self.assertIn("String(itemId) === String(row?.itemId || row?.batchId || '')", center)
        self.assertIn('deliveryTrace(batch.id)', center)
        self.assertIn('data-delivery-item="${esc(row.itemId)}"', center)
        self.assertIn('retryButton.dataset.deliveryItem', center)
        self.assertNotIn("(row?.memberIds || []).some", center)
        self.assertNotIn('digestMessage(items)', center)

    def test_sync_contract_carries_the_technical_indicator_runtime_module(self):
        sync_script = (
            Path(__file__).resolve().parents[1] / 'scripts' / 'sync-all.ps1'
        ).read_text(encoding='utf-8')

        self.assertIn("'technical_indicators.py'", sync_script)

    def test_research_result_cards_accepts_newer_compatible_versions(self):
        program = (
            Path(__file__).resolve().parents[1] / 'desktop' / 'Program.cs'
        ).read_text(encoding='utf-8')

        self.assertIn('researchResultCardsVersion < 3', program)
        self.assertNotIn('researchResultCardsVersion != 1', program)
        self.assertIn('research_technical_indicators', program)
        self.assertIn('research_search_handoff', program)

    def test_desktop_and_harness_accept_v2_task_space_routes(self):
        root = Path(__file__).resolve().parents[1]
        program = (root / 'desktop' / 'Program.cs').read_text(encoding='utf-8')
        overlay = (
            root / 'integrations' / 'deepseek-harness' / 'app' / 'DeepPulseOverlay.tsx'
        ).read_text(encoding='utf-8')

        for route in ('today', 'market/emotion', 'market/structure', 'market/quote',
                      'focus', 'research', 'settings/data', 'settings/display', 'settings/about'):
            self.assertIn(route, program)
            self.assertIn(route, overlay)

    def test_harness_probe_accepts_newer_result_card_versions(self):
        overlay = (
            Path(__file__).resolve().parents[1]
            / 'integrations' / 'deepseek-harness' / 'app' / 'DeepPulseOverlay.tsx'
        ).read_text(encoding='utf-8')

        self.assertIn("Number(capabilities['research_result_cards']) >= 3", overlay)
        self.assertNotIn("capabilities['research_result_cards'] === 1", overlay)
        self.assertIn("capabilities['research_technical_indicators'] === 1", overlay)
        self.assertIn("capabilities['research_search_handoff'] === 1", overlay)
        self.assertIn("capabilities['qmt_signal_bridge'] === 1", overlay)
        self.assertIn("capabilities['delivery_digest_envelope'] === 1", overlay)
        self.assertIn("capabilities['chat_action_reconciliation'] === 1", overlay)
        self.assertIn("capabilities['attention_digest_navigation'] === 1", overlay)

    def test_web_probe_accepts_newer_result_card_versions(self):
        api = (
            Path(__file__).resolve().parents[1] / 'web' / 'js' / 'api.js'
        ).read_text(encoding='utf-8')

        self.assertIn('Number(capabilities.research_result_cards) >= 3', api)
        self.assertNotIn('capabilities.research_result_cards === 1', api)
        self.assertIn('capabilities.research_technical_indicators === 1', api)
        self.assertIn('capabilities.research_search_handoff === 1', api)
        self.assertIn('capabilities.qmt_signal_bridge === 1', api)
        self.assertIn('capabilities.delivery_digest_envelope === 1', api)
        self.assertIn('capabilities.chat_action_reconciliation === 1', api)
        self.assertIn('capabilities.attention_digest_navigation === 1', api)

    def test_desktop_requires_authoritative_chat_action_reconciliation(self):
        program = (
            Path(__file__).resolve().parents[1] / 'desktop' / 'Program.cs'
        ).read_text(encoding='utf-8')
        self.assertIn('chat_action_reconciliation', program)
        self.assertIn('attention_digest_navigation', program)


if __name__ == '__main__':
    unittest.main()
