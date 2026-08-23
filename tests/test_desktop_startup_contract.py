from pathlib import Path
import unittest


class DesktopStartupContractTests(unittest.TestCase):
    def test_research_result_cards_accepts_newer_compatible_versions(self):
        program = (
            Path(__file__).resolve().parents[1] / 'desktop' / 'Program.cs'
        ).read_text(encoding='utf-8')

        self.assertIn('researchResultCardsVersion < 1', program)
        self.assertNotIn('researchResultCardsVersion != 1', program)

    def test_harness_probe_accepts_newer_result_card_versions(self):
        overlay = (
            Path(__file__).resolve().parents[1]
            / 'integrations' / 'deepseek-harness' / 'app' / 'DeepPulseOverlay.tsx'
        ).read_text(encoding='utf-8')

        self.assertIn("Number(capabilities['research_result_cards']) >= 1", overlay)
        self.assertNotIn("capabilities['research_result_cards'] === 1", overlay)

    def test_web_probe_accepts_newer_result_card_versions(self):
        api = (
            Path(__file__).resolve().parents[1] / 'web' / 'js' / 'api.js'
        ).read_text(encoding='utf-8')

        self.assertIn('Number(capabilities.research_result_cards) >= 1', api)
        self.assertNotIn('capabilities.research_result_cards === 1', api)


if __name__ == '__main__':
    unittest.main()
