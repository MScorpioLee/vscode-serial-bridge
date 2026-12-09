import importlib.util
import json
import os
from pathlib import Path
import select
import socket
import subprocess
import sys
import tempfile
import threading
import unittest

HELPER = Path(__file__).resolve().parents[1] / 'helpers/jlink_remote.py'


class JLinkRemoteTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.server = socket.socket()
        self.server.bind(('127.0.0.1', 0))
        self.server.listen()
        self.server.settimeout(0.5)
        self.port = self.server.getsockname()[1]
        self.requests = []
        self.child = None
        self.worker = None

    def tearDown(self):
        if self.child:
            if self.child.poll() is None:
                self.child.stdin.close()
                self.child.wait(timeout=3)
            for stream in [self.child.stdin, self.child.stdout, self.child.stderr]:
                stream.close()
        self.server.close()
        if self.worker:
            self.worker.join(timeout=1)
        self.directory.cleanup()

    def command(self, uid='601012352', lease=8, exposed=False):
        self.assertTrue(HELPER.exists(), 'J-Link remote helper is not implemented')
        binding = "(_ for _ in ()).throw(ValueError('listener is not loopback'))" if exposed else 'None'
        wrapper = "import importlib.util,sys; s=importlib.util.spec_from_file_location('jlink_remote_test',sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); m.check_listener_binding=lambda port: " + binding + "; sys.argv=sys.argv[1:]; raise SystemExit(m.main())"
        return [sys.executable, '-c', wrapper, str(HELPER), '--port', str(self.port), '--uid', uid, '--directory', self.directory.name, '--lease-seconds', str(lease)]

    def start(self, lease=8, exposed=False, uid='601012352', opened=False):
        def serve():
            try:
                connection, _ = self.server.accept()
                with connection, connection.makefile('rwb', buffering=0) as stream:
                    connection.settimeout(1)
                    for result in [None, uid, opened]:
                        line = stream.readline()
                        if not line:
                            return
                        request = json.loads(line)
                        self.requests.append(request)
                        response = {'id': request['id'], 'status': 0}
                        if result is not None:
                            response['result'] = result
                        stream.write(json.dumps(response).encode() + b'\n')
            except (OSError, TimeoutError):
                return
        self.worker = threading.Thread(target=serve, daemon=True)
        self.worker.start()
        self.child = subprocess.Popen(self.command(lease=lease, exposed=exposed), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def event(self):
        self.assertTrue(select.select([self.child.stdout], [], [], 4)[0])
        line = self.child.stdout.readline()
        if not line:
            self.fail(self.child.stderr.read().decode())
        return json.loads(line)

    def status(self):
        return json.loads((Path(self.directory.name) / f'jlink-{self.port}.status.json').read_text())

    def test_transport_verification_sends_only_identity_rpcs_and_publishes_explicit_boundary(self):
        self.start()
        event = self.event()
        self.assertEqual(event['type'], 'ready', event)
        self.assertEqual(event['uid'], '601012352')
        self.assertEqual(event['endpoint'], f'remote:127.0.0.1:{self.port}')
        self.worker.join(timeout=2)
        self.assertEqual(self.requests, [
            {'id': 1, 'request': 'hello', 'arguments': [1]},
            {'id': 2, 'request': 'readprop', 'arguments': ['unique_id']},
            {'id': 3, 'request': 'readprop', 'arguments': ['is_open']},
        ])
        state = self.status()
        self.assertEqual(state['kind'], 'jlink')
        self.assertEqual(state['probe_uid'], '601012352')
        self.assertTrue(state['connected'])
        self.assertTrue(state['transport_only'])
        self.assertFalse(state['target_verified'])
        self.assertEqual(os.stat(event['status']).st_mode & 0o777, 0o600)
        self.child.stdin.close()
        self.assertEqual(self.child.wait(timeout=3), 0)
        self.assertFalse(self.status()['connected'])

    def test_wrong_probe_identity_is_rejected(self):
        self.start(uid='9999')
        event = self.event()
        self.assertEqual(event['type'], 'error')
        self.assertIn('identity', event['message'].lower())
        self.assertNotEqual(self.child.wait(timeout=3), 0)
        self.assertFalse(self.status()['connected'])

    def test_already_open_probe_is_rejected(self):
        self.start(opened=True)
        event = self.event()
        self.assertEqual(event['type'], 'error')
        self.assertIn('already open', event['message'].lower())
        self.assertNotEqual(self.child.wait(timeout=3), 0)
        self.assertFalse(self.status()['connected'])

    def test_heartbeat_and_stop_mark_endpoint_offline(self):
        self.start(lease=0.5)
        self.assertEqual(self.event()['type'], 'ready')
        self.child.stdin.write(b'{"type":"heartbeat","id":"test-one"}\n{"type":"stop"}\n')
        self.child.stdin.flush()
        self.assertEqual(self.child.wait(timeout=3), 0)
        self.assertFalse(self.status()['connected'])
        self.assertEqual(self.status()['last_heartbeat_id'], 'test-one')

    def test_lease_expiry_marks_offline(self):
        self.start(lease=0.15)
        self.assertEqual(self.event()['type'], 'ready')
        error = self.event()
        self.assertEqual(error['type'], 'error')
        self.assertIn('heartbeat', error['message'])
        self.assertNotEqual(self.child.wait(timeout=3), 0)
        self.assertFalse(self.status()['connected'])

    def test_exposed_listener_fails_before_socket_probe(self):
        self.start(exposed=True)
        event = self.event()
        self.assertEqual(event['type'], 'error')
        self.assertIn('loopback', event['message'])
        self.assertNotEqual(self.child.wait(timeout=3), 0)
        self.worker.join(timeout=1)
        self.assertEqual(self.requests, [])
        self.assertFalse(self.status()['connected'])

    def test_target_commands_are_rejected(self):
        self.start()
        self.assertEqual(self.event()['type'], 'ready')
        self.child.stdin.write(b'{"type":"connect"}\n')
        self.child.stdin.flush()
        self.assertEqual(self.event()['type'], 'error')
        self.assertNotEqual(self.child.wait(timeout=3), 0)
        self.assertFalse(self.status()['connected'])
        self.worker.join(timeout=2)
        self.assertEqual(self.requests, [
            {'id': 1, 'request': 'hello', 'arguments': [1]},
            {'id': 2, 'request': 'readprop', 'arguments': ['unique_id']},
            {'id': 3, 'request': 'readprop', 'arguments': ['is_open']},
        ])

    def test_status_symlink_is_preserved_and_rejected(self):
        victim = Path(self.directory.name) / 'unrelated.json'
        victim.write_text('preserve')
        status = Path(self.directory.name) / f'jlink-{self.port}.status.json'
        status.symlink_to(victim)
        self.start()
        self.assertEqual(self.event()['type'], 'error')
        self.assertNotEqual(self.child.wait(timeout=3), 0)
        self.assertTrue(status.is_symlink())
        self.assertEqual(victim.read_text(), 'preserve')

    def test_second_controller_cannot_overwrite_first_controller_status(self):
        self.start()
        self.assertEqual(self.event()['type'], 'ready')
        original_pid = self.status()['pid']
        second = subprocess.run(self.command(), input=b'', capture_output=True, timeout=3)
        self.assertNotEqual(second.returncode, 0)
        self.assertEqual(json.loads(second.stdout)['type'], 'error')
        self.assertEqual(self.status()['pid'], original_pid)
        self.assertTrue(self.status()['connected'])

    def test_uid_must_be_a_canonical_positive_decimal_serial(self):
        for uid in ['0', '000601012352', '-1', '601012352\nopen', 'test-name', '1' * 40]:
            with self.subTest(uid=uid):
                result = subprocess.run(self.command(uid=uid), input=b'', capture_output=True, timeout=3)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(json.loads(result.stdout)['type'], 'error')

    def test_root_and_home_runtime_paths_are_rejected(self):
        self.assertTrue(HELPER.exists(), 'J-Link remote helper is not implemented')
        for directory in ['/', str(Path.home())]:
            result = subprocess.run([sys.executable, str(HELPER), '--directory', directory, '--port', '19020', '--uid', '601012352'], input=b'', capture_output=True, timeout=3)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('dedicated', result.stdout.decode())


class JLinkListenerTests(unittest.TestCase):
    def test_linux_listener_scan_rejects_wildcard_and_accepts_loopback(self):
        self.assertTrue(HELPER.exists(), 'J-Link remote helper is not implemented')
        spec = importlib.util.spec_from_file_location('jlink_listener_test', HELPER)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'tcp'
            path.write_text('sl local_address rem_address st\n0: 0100007F:4A4C 00000000:0000 0A\n')
            self.assertEqual(module.check_listener_binding(19020, directory), ['127.0.0.1'])
            path.write_text('sl local_address rem_address st\n0: 00000000:4A4C 00000000:0000 0A\n')
            with self.assertRaisesRegex(ValueError, 'loopback'):
                module.check_listener_binding(19020, directory)
            path.write_text('sl local_address rem_address st\n')
            with self.assertRaisesRegex(ValueError, 'loopback'):
                module.check_listener_binding(19020, directory)
