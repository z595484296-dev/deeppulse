import copy
from contextlib import ExitStack
import json
import unittest
import threading
from http.client import HTTPConnection
from unittest.mock import Mock, patch

import server
import chan_explanation


def snapshot():
    return {'schemaVersion': 1, 'context': {
        'code': '601138', 'name': '工业富联', 'period': '日K', 'adjustment': '前复权',
        'firstDate': '2026-09-01', 'evaluatedDate': '2026-09-02', 'excludedLastDate': '2026-09-03',
        'replay': True, 'engine': 'upstream', 'profile': 'upstream-default', 'version': 'test-v1', 'mode': 'segments'},
        'bars': [{'date': f'2026-09-0{index}', 'open': 10, 'close': 11, 'low': 9, 'high': 12} for index in [1, 2]],
        'layers': {'fractals': [], 'strokes': [], 'segments': [], 'zones': []}}


class ChanExplainHttpTests(unittest.TestCase):
    def setUp(self):
        self.body = {'snapshot': snapshot(), 'question': '请解释空线段',
                     'confirmed': True, 'requestId': 'synthetic-request-0001'}
        self.output = {'summary': '这份样本未输出线段', 'observations': [],
                       'nextChecks': ['核对所选规则与样本'], 'limits': ['未经独立核验']}
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.forbidden = []
        for name in ('load_config', 'build_chat_context', 'chat_llm', 'ai_research_llm', 'load_profile'):
            self.forbidden.append(self.stack.enter_context(patch.object(
                server, name, side_effect=AssertionError(f'forbidden call: {name}'))))
        for name in ('urlopen', 'build_opener'):
            self.forbidden.append(self.stack.enter_context(patch.object(
                server.urllib.request, name, side_effect=AssertionError(f'forbidden network: {name}'))))

    def tearDown(self):
        # Even if production catches an AssertionError, a forbidden call fails the test.
        for mocked in self.forbidden:
            mocked.assert_not_called()

    def complete_body(self, prepared=None):
        if prepared is None:
            prepared = chan_explanation.prepare_harness_explanation(self.body)
        return {'snapshot': copy.deepcopy(self.body['snapshot']), 'question': self.body['question'],
                'requestId': self.body['requestId'], 'snapshotId': prepared['snapshotId'],
                'reply': json.dumps(self.output, ensure_ascii=False),
                'sessionId': 'synthetic-isolated-session-001', 'model': 'harness-model'}

    def start_loopback(self):
        # Own disposable listener only; no live App, account, provider or market access.
        httpd = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        worker = threading.Thread(target=httpd.serve_forever, daemon=True)
        worker.start()

        def cleanup():
            httpd.shutdown()
            httpd.server_close()
            worker.join(timeout=2)
        self.addCleanup(cleanup)
        return httpd.server_port

    def post(self, port, path, data=None, origin='http://127.0.0.1:3080',
             content_type='application/json', raw=None):
        connection = HTTPConnection('127.0.0.1', port, timeout=5)
        payload = raw if raw is not None else json.dumps(data, ensure_ascii=False).encode('utf-8')
        headers = {'Content-Type': content_type}
        if origin is not None:
            headers['Origin'] = origin
        try:
            connection.request('POST', path, body=payload, headers=headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read()), dict(response.getheaders())
        finally:
            connection.close()

    def test_early_rejections_close_connection_before_unread_body_can_poison_next_request(self):
        port = self.start_loopback()
        for path, origin, content_type, expected in (
            ('/api/chan/explain', 'http://127.0.0.1:3080', 'application/json', 410),
            ('/api/chan/prepare', 'https://foreign.test', 'application/json', 403),
            ('/api/chan/prepare', 'http://127.0.0.1:3080', 'text/plain', 415),
        ):
            with self.subTest(path=path, expected=expected):
                connection = HTTPConnection('127.0.0.1', port, timeout=5)
                self.addCleanup(connection.close)
                connection.request('POST', path, body=json.dumps(self.body).encode(),
                                   headers={'Origin': origin, 'Content-Type': content_type})
                rejected = connection.getresponse()
                self.assertEqual(rejected.status, expected)
                self.assertEqual(rejected.getheader('Connection'), 'close')
                self.assertFalse(json.loads(rejected.read())['ok'])
                # Reusing the logical client reconnects cleanly after rejection.
                connection.request('POST', '/api/chan/prepare', body=json.dumps(self.body).encode(),
                                   headers={'Origin': 'http://127.0.0.1:3080', 'Content-Type': 'application/json'})
                prepared = connection.getresponse()
                self.assertEqual(prepared.status, 200)
                self.assertTrue(json.loads(prepared.read())['ok'])

    def test_prepare_and_complete_are_pure_bounded_and_do_not_mutate_input(self):
        before = copy.deepcopy(self.body)
        prepared = chan_explanation.prepare_harness_explanation(self.body)
        self.assertEqual(set(prepared), {'requestId', 'snapshotId', 'context', 'prompt'})
        self.assertRegex(prepared['snapshotId'], r'^[0-9a-f]{64}$')
        self.assertEqual(prepared['context'], self.body['snapshot']['context'])
        self.assertIn('2026-09-02', prepared['prompt'])
        packet = json.loads(prepared['prompt'])
        self.assertEqual(packet['kind'], 'deeppulse-chan-packet')
        self.assertEqual(packet['skill'], chan_explanation.CHAN_SKILL)
        self.assertEqual(packet['evidence']['barColumns'], ['date', 'open', 'high', 'low', 'close'])
        self.assertEqual(packet['evidence']['bars'][0], ['2026-09-01', 10, 12, 9, 11])
        self.assertLessEqual(len(prepared['prompt'].encode('utf-8')), 64000)
        complete = self.complete_body(prepared)
        complete_before = copy.deepcopy(complete)
        result = chan_explanation.complete_harness_explanation(complete)
        self.assertEqual(result['answer'], self.output)
        self.assertEqual(result['snapshotId'], prepared['snapshotId'])
        self.assertEqual(result['requestId'], self.body['requestId'])
        self.assertEqual(result['context'], prepared['context'])
        self.assertEqual(result['transport'], 'harness')
        self.assertEqual(result['sessionId'], complete['sessionId'])
        self.assertTrue(result['unverified'])
        self.assertFalse(result['historyIncluded'])
        self.assertNotIn('actions', result)
        self.assertNotIn('generatedAt', result)
        self.assertEqual(self.body, before)
        self.assertEqual(complete, complete_before)
        self.assertFalse(hasattr(server, 'explain_chan_snapshot'))

    def test_snapshot_identity_is_deterministic_and_bound_to_question_and_snapshot(self):
        prepare = chan_explanation.prepare_harness_explanation
        first = prepare(self.body)
        self.assertEqual(prepare(self.body), first)
        reordered = copy.deepcopy(self.body)
        reordered['snapshot']['context'] = dict(reversed(list(reordered['snapshot']['context'].items())))
        self.assertEqual(prepare(reordered)['snapshotId'], first['snapshotId'])
        self.assertEqual(prepare({**self.body, 'question': '  请解释空线段  '})['snapshotId'], first['snapshotId'])
        self.assertEqual(prepare({**self.body, 'requestId': 'synthetic-request-0002'})['snapshotId'], first['snapshotId'])
        changed = copy.deepcopy(self.body['snapshot'])
        changed['bars'][0]['close'] = 10.5
        for change in [{'question': '解释所选样本'}, {'snapshot': changed}]:
            with self.subTest(change=change):
                self.assertNotEqual(prepare({**self.body, **change})['snapshotId'], first['snapshotId'])
                with self.assertRaises(ValueError):
                    chan_explanation.complete_harness_explanation({**self.complete_body(first), **change})
        with self.assertRaises(ValueError):
            chan_explanation.complete_harness_explanation({**self.complete_body(first), 'snapshotId': '0' * 64})

    def test_prepare_rejects_missing_confirmation_unknown_fields_and_invalid_identifiers(self):
        changes = [{'confirmed': value} for value in [False, 1, None]]
        changes += [{'actions': []}, {'expectedRevision': 'obsolete'}, {'question': 'x' * 501}]
        changes += [{'requestId': value} for value in ['../bad-request-id', 'short', True]]
        for change in changes:
            with self.subTest(change=change), self.assertRaises(ValueError):
                chan_explanation.prepare_harness_explanation({**self.body, **change})
        for field in ['confirmed', 'snapshot', 'question', 'requestId']:
            missing = {key: value for key, value in self.body.items() if key != field}
            with self.subTest(missing=field), self.assertRaises(ValueError):
                chan_explanation.prepare_harness_explanation(missing)

    def test_invalid_chronology_future_points_nonfinite_and_private_fields_are_rejected(self):
        cases = []
        broken = snapshot(); broken['context']['evaluatedDate'] = '2027-01-01'; cases.append(broken)
        broken = snapshot(); broken['bars'][1]['date'] = broken['bars'][0]['date']; cases.append(broken)
        broken = snapshot(); broken['context']['excludedLastDate'] = '2026-09-02'; cases.append(broken)
        broken = snapshot(); broken['bars'][0]['close'] = float('nan'); cases.append(broken)
        broken = snapshot(); broken['context']['account'] = 'not-authorized'; cases.append(broken)
        broken = snapshot()
        broken['layers']['segments'] = [{
            'from': {'index': 0, 'date': '2026-09-01', 'price': 9},
            'to': {'index': 2, 'date': '2026-09-03', 'price': 12},
            'direction': 'up', 'state': 'snapshot'}]
        cases.append(broken)
        for index, case in enumerate(cases):
            with self.subTest(case=index), self.assertRaises(ValueError):
                chan_explanation.prepare_harness_explanation({**self.body, 'snapshot': case})

    def test_complete_rejects_bad_session_unknown_fields_and_non_schema_answers(self):
        complete = self.complete_body()
        changes = [{'sessionId': value} for value in [
            '../another-session', 'https://example.test/session', '', 'x' * 161, []]]
        changes += [{'requestId': 'short'}, {'model': None}, {'model': 'x' * 161},
                    {'actions': []}, {'confirmed': True}]
        replies = [
            json.dumps({**self.output, 'actions': ['buy']}),
            chr(96) * 3 + 'json\n' + complete['reply'] + '\n' + chr(96) * 3,
            json.dumps({**self.output, 'summary': {'html': 'not text'}}),
            'x' * 12001, self.output]
        changes += [{'reply': value} for value in replies]
        for index, change in enumerate(changes):
            with self.subTest(case=index), self.assertRaises(ValueError):
                chan_explanation.complete_harness_explanation({**complete, **change})
        with self.assertRaises(ValueError):
            chan_explanation.complete_harness_explanation(
                {key: value for key, value in complete.items() if key != 'sessionId'})

    def test_route_rejects_foreign_origin_and_non_json_before_reading_body(self):
        for path in ['/api/chan/prepare', '/api/chan/complete']:
            with self.subTest(path=path):
                handler = Mock()
                handler.path = path
                handler.headers = {'Origin': 'https://foreign.test', 'Content-Type': 'application/json'}
                handler.allowed_origin.return_value = ''
                server.Handler.do_POST(handler)
                self.assertEqual(handler.send_json.call_args.args[1], 403)
                handler.headers = {'Content-Type': 'text/plain'}
                server.Handler.do_POST(handler)
                self.assertEqual(handler.send_json.call_args.args[1], 415)
                handler.read_json_body.assert_not_called()

    def test_real_loopback_prepare_complete_serialization_and_mismatch(self):
        port = self.start_loopback()
        status, payload, headers = self.post(port, '/api/chan/prepare', self.body)
        self.assertEqual(status, 200)
        self.assertTrue(payload['ok'])
        self.assertEqual(headers['Access-Control-Allow-Origin'], 'http://127.0.0.1:3080')
        self.assertEqual(payload['data'], chan_explanation.prepare_harness_explanation(self.body))
        self.assertEqual(payload['data']['context']['name'], '工业富联')
        complete = self.complete_body(payload['data'])
        status, payload, headers = self.post(port, '/api/chan/complete', complete)
        self.assertEqual(status, 200)
        self.assertTrue(payload['ok'])
        data = payload['data']
        self.assertIsInstance(data.pop('generatedAt'), str)
        self.assertEqual(data, chan_explanation.complete_harness_explanation(complete))
        self.assertEqual(headers['Cache-Control'], 'no-store')
        status, payload, _ = self.post(port, '/api/chan/complete', {**complete, 'question': '换了问题'})
        self.assertEqual(status, 409)
        self.assertFalse(payload['ok'])

    def test_real_loopback_security_rejections_and_missing_confirmation(self):
        port = self.start_loopback()
        for path, body in [('/api/chan/prepare', self.body), ('/api/chan/complete', self.complete_body())]:
            with self.subTest(path=path):
                status, payload, headers = self.post(port, path, body, origin='https://foreign.test')
                self.assertEqual(status, 403)
                self.assertFalse(payload['ok'])
                self.assertNotIn('Access-Control-Allow-Origin', headers)
                self.assertEqual(self.post(port, path, body, content_type='text/plain')[0], 415)
                self.assertEqual(self.post(port, path, raw=b'{"bad":')[0], 409)
        status, payload, _ = self.post(port, '/api/chan/prepare', {**self.body, 'confirmed': False})
        self.assertEqual(status, 409)
        self.assertFalse(payload['ok'])

    def test_retired_route_returns_410_without_reading_body_or_external_calls(self):
        handler = Mock()
        handler.path = '/api/chan/explain'
        handler.headers = {'Content-Type': 'text/plain'}
        server.Handler.do_POST(handler)
        self.assertEqual(handler.send_json.call_args.args[1], 410)
        handler.read_json_body.assert_not_called()
        port = self.start_loopback()
        status, payload, _ = self.post(port, '/api/chan/explain', raw=b'not-json',
                                       content_type='text/plain')
        self.assertEqual(status, 410)
        self.assertFalse(payload['ok'])
        self.assertIn('Harness', payload['error'])


if __name__ == '__main__':
    unittest.main()
