import importlib.util
import json
import os
from pathlib import Path
import select
import socket
import subprocess
import sys
import tempfile
import unittest

HELPER=Path(__file__).resolve().parents[1]/'helpers/tcp_remote.py'


def load_helper():
    spec=importlib.util.spec_from_file_location('tcp_remote_test',HELPER)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module


def proc_line(address,port):
    raw=socket.inet_pton(socket.AF_INET6 if ':' in address else socket.AF_INET,address)
    if sys.byteorder=='little':raw=b''.join(raw[i:i+4][::-1] for i in range(0,len(raw),4))
    return f'0: {raw.hex().upper()}:{port:04X} 00000000:0000 0A\n'


class ListenerTests(unittest.TestCase):
    def test_actual_listener_requires_requested_loopback_and_rejects_wildcard(self):
        module=load_helper()
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'tcp6').write_text('')
            (root/'tcp').write_text(proc_line('127.0.0.1',19080))
            self.assertEqual(module.check_listener_binding(19080,root),['127.0.0.1'])
            (root/'tcp6').write_text(proc_line('::1',19080))
            self.assertEqual(set(module.check_listener_binding(19080,root)),{'127.0.0.1','::1'})
            (root/'tcp').write_text(proc_line('0.0.0.0',19080))
            with self.assertRaisesRegex(ValueError,'回环|暴露'):module.check_listener_binding(19080,root)

    def test_missing_requested_listener_or_nonlinux_is_not_reported_ready(self):
        module=load_helper()
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError,'Linux|监听'):module.check_listener_binding(19080,Path(directory))
            (Path(directory)/'tcp').write_text(proc_line('127.0.0.1',19081))
            with self.assertRaisesRegex(ValueError,'监听'):module.check_listener_binding(19080,Path(directory))


class ProtocolTests(unittest.TestCase):
    def launch(self,lease='10'):
        wrapper="import importlib.util,sys;s=importlib.util.spec_from_file_location('fixture',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);m.check_listener_binding=lambda port:['127.0.0.1'];sys.argv=sys.argv[1:];raise SystemExit(m.main())"
        child=subprocess.Popen([sys.executable,'-u','-c',wrapper,str(HELPER),'--port','19080','--lease-seconds',lease],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        self.addCleanup(self.close_child,child)
        self.assertTrue(select.select([child.stdout],[],[],2)[0])
        self.assertEqual(json.loads(child.stdout.readline()),{'type':'ready','port':19080,'addresses':['127.0.0.1']})
        return child

    @staticmethod
    def close_child(child):
        if child.poll() is None:child.kill();child.wait(timeout=2)
        for stream in [child.stdin,child.stdout,child.stderr]:stream.close()

    def test_eof_and_stop_exit_without_requiring_a_network_target(self):
        for command in [None,b'{"type":"stop"}\n',b'{"type":"state","connected":false}\n']:
            child=self.launch()
            if command:child.stdin.write(command);child.stdin.flush()
            else:child.stdin.close()
            self.assertEqual(child.wait(timeout=2),0)

    def test_partial_control_frame_cannot_block_heartbeat_expiry(self):
        child=self.launch('.15');child.stdin.write(b'{"type":"heart');child.stdin.flush()
        self.assertEqual(child.wait(timeout=2),0)

    def test_malformed_and_oversized_frames_stop_the_helper(self):
        for frame in [b'[]\n',b'{"type":"unknown"}\n',b'not-json\n',b'x'*9000]:
            child=self.launch();child.stdin.write(frame);child.stdin.flush()
            self.assertNotEqual(child.wait(timeout=2),0)

    def test_heartbeat_refreshes_the_lease(self):
        import time
        child=self.launch('.2')
        for _ in range(3):
            time.sleep(.1);child.stdin.write(b'{"type":"heartbeat"}\n');child.stdin.flush();self.assertIsNone(child.poll())
        child.stdin.close();self.assertEqual(child.wait(timeout=2),0)


if __name__=='__main__':unittest.main()
