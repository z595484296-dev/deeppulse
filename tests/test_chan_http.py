import unittest
from unittest.mock import Mock, patch
import server
import chan_engine


class ChanHttpTests(unittest.TestCase):
    def handler(self, body):
        handler = Mock()
        handler.path = "/api/chan/frame"
        handler.read_json_body.return_value = body
        return handler

    def test_readonly_calculation_route(self):
        handler = self.handler({"bars":[], "profile":"upstream-default"})
        with patch.object(chan_engine, "calculate_frame", return_value={"current":{}, "previous":None}) as calc:
            server.Handler.do_POST(handler)
            calc.assert_called_once_with(handler.read_json_body.return_value)
            handler.read_json_body.assert_called_once_with(1024 * 1024)
            self.assertTrue(handler.send_json.call_args.args[0]["ok"])

    def test_missing_busy_invalid_are_explicit_not_success(self):
        handler = self.handler({})
        with patch.object(server, "chan_engine_api", None):
            server.Handler.do_POST(handler)
            self.assertEqual(handler.send_json.call_args.args[1],503)
        for error, code in [(chan_engine.ChanEngineError("busy"),503),(ValueError("bad"),409)]:
            handler = self.handler({})
            with patch.object(chan_engine, "calculate_frame", side_effect=error):
                server.Handler.do_POST(handler)
                self.assertFalse(handler.send_json.call_args.args[0]["ok"])
                self.assertEqual(handler.send_json.call_args.args[1],code)
