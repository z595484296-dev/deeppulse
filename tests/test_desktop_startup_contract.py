from pathlib import Path
import unittest


class DesktopStartupContractTests(unittest.TestCase):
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

    def test_harness_probe_accepts_newer_result_card_versions(self):
        overlay = (
            Path(__file__).resolve().parents[1]
            / 'integrations' / 'deepseek-harness' / 'app' / 'DeepPulseOverlay.tsx'
        ).read_text(encoding='utf-8')

        self.assertIn("Number(capabilities['research_result_cards']) >= 3", overlay)
        self.assertNotIn("capabilities['research_result_cards'] === 1", overlay)
        self.assertIn("capabilities['research_technical_indicators'] === 1", overlay)
        self.assertIn("capabilities['research_search_handoff'] === 1", overlay)

    def test_web_probe_accepts_newer_result_card_versions(self):
        api = (
            Path(__file__).resolve().parents[1] / 'web' / 'js' / 'api.js'
        ).read_text(encoding='utf-8')

        self.assertIn('Number(capabilities.research_result_cards) >= 3', api)
        self.assertNotIn('capabilities.research_result_cards === 1', api)
        self.assertIn('capabilities.research_technical_indicators === 1', api)
        self.assertIn('capabilities.research_search_handoff === 1', api)


if __name__ == '__main__':
    unittest.main()
