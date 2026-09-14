from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]
FIRMWARE = ROOT / "hardware" / "esp32" / "DeepPulse_EPaper" / "DeepPulse_EPaper.ino"


class EpaperFirmwareContractTests(unittest.TestCase):
    def test_unchanged_delivery_retries_ack_without_refreshing_display(self):
        source = FIRMWARE.read_text(encoding="utf-8")
        start = source.index('if (refreshPolicy != "stable" && !contentChanged')
        end = source.index("DeepPulseRefreshRequest request", start)
        unchanged_content_branch = source[start:end]

        self.assertIn("deliveryItem.length() > 0", unchanged_content_branch)
        self.assertIn(
            'return acknowledgeDelivery(deliveryItem, "delivered");',
            unchanged_content_branch,
        )
        self.assertNotIn("deepPulseEpdDisplay", unchanged_content_branch)


if __name__ == "__main__":
    unittest.main()
