"""Fake SDK tests: never enumerate USB or open a physical debug probe."""
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import textwrap
import unittest

from test_probe_lock import HELPERS, ProbeLock


class ProbeServerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.fake = self.root / 'packages' / 'pyocd'
        self.fake.mkdir(parents=True)
        for folder in (self.fake, self.fake/'probe', self.fake/'core'):
            folder.mkdir(exist_ok=True)
            (folder/'__init__.py').write_text('')
        self.environment = {**os.environ, 'HOME':str(self.root), 'PYTHONPATH':str(self.fake.parent),
                            'SELECTED_UID':'DAP_001', 'TEST_RECORDS':str(self.root)}
        self.directory = self.root / '.local/share/serialbridge/probe-locks'
        # The previous CLI path deliberately imitates its partial-ID selection,
        # so the regression fails for accepting the wrong full physical ID.
        (self.fake/'__main__.py').write_text(textwrap.dedent('''
            import json,os,sys
            def main():
                print(json.dumps({'legacy':True,'argv':sys.argv}),flush=True)
                if os.getenv('FAIL_START'):raise RuntimeError('fixture startup failed')
                sys.stdin.read()
                return 0
        '''))
        (self.fake/'probe/aggregator.py').write_text(textwrap.dedent('''
            import os
            from pathlib import Path
            class Probe:
                def __init__(self,uid):self.unique_id=uid
                def open(self):
                    Path(os.environ['TEST_RECORDS'],'opened').touch()
                    raise AssertionError('wrapper must never open the probe')
            class DebugProbeAggregator:
                @staticmethod
                def get_probe_with_id(uid):
                    Path(os.environ['TEST_RECORDS'],'query').write_text(uid)
                    value=os.environ['SELECTED_UID']
                    return None if value=='MISSING' else Probe(value)
                @staticmethod
                def get_all_connected_probes(*args,**kwargs):
                    raise AssertionError('no partial-ID or enumeration fallback is allowed')
        '''))
        (self.fake/'core/session.py').write_text(textwrap.dedent('''
            class Session:
                def __init__(self,probe,auto_open=True,options=None,**kwargs):
                    if probe is not None:raise AssertionError('target session must not be created')
                    if auto_open:raise AssertionError('target must not be automatically opened')
                    self.options={**(options or {}),**kwargs}
        '''))
        (self.fake/'probe/tcp_probe_server.py').write_text(textwrap.dedent('''
            import json,os,sys
            from pathlib import Path
            class DebugProbeServer:
                def __init__(self,session,probe,port,serve_local_only):
                    self.record={'uid':probe.unique_id,'port':port,'serve_local_only':serve_local_only,'options':session.options}
                def start(self):
                    print(json.dumps(self.record),flush=True)
                    if os.getenv('FAIL_START'):raise RuntimeError('fixture startup failed')
                @property
                def is_running(self):
                    sys.stdin.read()
                    return False
                def stop(self):Path(os.environ['TEST_RECORDS'],'stopped').touch()
        '''))

    def command(self, uid='DAP_001', driver='cmsisdap'):
        return [sys.executable, str(HELPERS/'probe_server.py'), '--uid',uid,'--driver',driver,'--port','23456']

    def run_wrapper(self, uid='DAP_001', driver='cmsisdap', **environment):
        return subprocess.run(self.command(uid,driver),env={**self.environment,**environment},
                              input='',capture_output=True,text=True,timeout=3)

    def test_wrapper_holds_global_lock_and_serves_exact_probe_without_opening_target(self):
        child = subprocess.Popen(self.command(),env=self.environment,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            self.assertTrue(select.select([child.stdout], [], [], 3)[0])
            line=child.stdout.readline()
            self.assertTrue(line, child.stderr.read() if child.poll() is not None else 'no startup')
            record=json.loads(line)
            self.assertEqual(record, {'uid':'DAP_001','port':23456,'serve_local_only':True,
                                      'options':{'no_config':True,'serve_local_only':True}})
            with self.assertRaises(RuntimeError):
                ProbeLock('dap_001','cmsisdap',self.directory).acquire()
            child.stdin.close()
            self.assertEqual(child.wait(timeout=3),0)
            self.assertEqual((self.root/'query').read_text(),'cmsisdap:DAP_001')
            self.assertTrue((self.root/'stopped').exists())
            self.assertFalse((self.root/'opened').exists())
            with ProbeLock('DAP_001','cmsisdap',self.directory):pass
        finally:
            if child.poll() is None:
                child.kill();child.wait(timeout=3)
            for stream in (child.stdin,child.stdout,child.stderr):stream.close()

    def test_partial_or_mismatched_uid_is_rejected_before_server_or_probe_open(self):
        for requested,selected,driver in [('ABC','ABC123','cmsisdap'),('ABC123','XABC123','cmsisdap'),
                                          ('123','1234','jlink'),('ABC','OTHER','cmsisdap')]:
            with self.subTest(requested=requested,selected=selected):
                result=self.run_wrapper(requested,driver,SELECTED_UID=selected)
                self.assertNotEqual(result.returncode,0)
                self.assertEqual(result.stdout,'')
                self.assertRegex(result.stderr,'[Ii][Dd]|[Ii]dentity|UID')
                self.assertFalse((self.root/'opened').exists())
                with ProbeLock(requested,driver,self.directory):pass

    def test_complete_cmsis_uid_case_variant_is_allowed_but_missing_probe_has_no_fallback(self):
        result=self.run_wrapper('DAP_AbC',SELECTED_UID='dap_aBc')
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(json.loads(result.stdout)['uid'],'dap_aBc')
        self.assertEqual((self.root/'query').read_text(),'cmsisdap:DAP_AbC')
        result=self.run_wrapper('DAP_AbC',SELECTED_UID='MISSING')
        self.assertNotEqual(result.returncode,0)
        self.assertEqual(result.stdout,'')
        self.assertFalse((self.root/'opened').exists())

    def test_failed_start_releases_lock_and_jlink_disables_target_power(self):
        result=self.run_wrapper('123456789','jlink',SELECTED_UID='123456789',FAIL_START='1')
        self.assertNotEqual(result.returncode,0)
        self.assertEqual(json.loads(result.stdout)['options'],
                         {'no_config':True,'serve_local_only':True,'jlink.power':False})
        with ProbeLock('123456789','jlink',self.directory):pass

    def test_unsafe_uid_is_rejected_before_importing_pyocd(self):
        (self.fake/'__init__.py').write_text(f'from pathlib import Path\nPath({str(self.root / "imported")!r}).touch()\n')
        result=self.run_wrapper('UID; echo unsafe')
        self.assertNotEqual(result.returncode,0)
        self.assertFalse((self.root/'imported').exists())
