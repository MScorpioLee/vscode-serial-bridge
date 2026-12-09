import base64,importlib.util,json,os
from pathlib import Path
import select,socket,subprocess,sys,tempfile,threading,time,unittest
HELPERS=Path(__file__).resolve().parents[1]/'helpers';sys.path.insert(0,str(HELPERS))
from local_flash_server import FlashServer

class RemoteFlashPresenceTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
  self.server=FlashServer(('127.0.0.1',0),uid='REMOTE_TEST',driver='cmsisdap',job_root=self.root/'jobs')
  threading.Thread(target=self.server.serve_forever,daemon=True).start();self.addCleanup(self.server.server_close);self.addCleanup(self.server.shutdown)
  self.child=None;self.addCleanup(self.cleanup)
 def cleanup(self):
  if self.child:
   if self.child.poll() is None:self.child.stdin.close();self.child.wait(timeout=4)
   for f in [self.child.stdin,self.child.stdout,self.child.stderr]:f.close()
 def launch(self,token=None,lease=8):
  code="import importlib.util,sys; s=importlib.util.spec_from_file_location('endpoint',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);m.CLIENT_SOURCE_B64=sys.argv[2];m.check_listener_binding=lambda port: None;sys.argv=[sys.argv[1]]+sys.argv[3:];raise SystemExit(m.main())"
  client=base64.b64encode((HELPERS/'flash_client.py').read_bytes()).decode()
  runtime=self.root/'runtime';self.runtime=runtime
  self.child=subprocess.Popen([sys.executable,'-u','-c',code,str(HELPERS/'local_flash_remote.py'),client,'--directory',str(runtime),'--port',str(self.server.server_address[1]),'--uid','REMOTE_TEST','--driver','cmsisdap','--lease-seconds',str(lease)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
  self.child.stdin.write((json.dumps({'type':'setup','token':token or self.server.token})+'\n').encode());self.child.stdin.flush()
 def event(self):
  self.assertTrue(select.select([self.child.stdout],[],[],4)[0]);raw=self.child.stdout.readline()
  
  if not raw:self.fail(self.child.stderr.read().decode())
  return json.loads(raw)
 def status(self):return json.loads(next(self.runtime.glob('*.status.json')).read_text())
 def test_cli_and_private_status_install_without_opening_probe(self):
  self.launch();ready=self.event();self.assertEqual(ready['type'],'ready',ready)
  self.assertEqual(Path(ready['client']).read_bytes(),(HELPERS/'flash_client.py').read_bytes())
  self.assertEqual(os.stat(ready['status']).st_mode&0o777,0o600)
  self.assertEqual(self.status()['capability_token'],self.server.token)
  self.child.stdin.write(b'{"type":"heartbeat","id":"one"}\n{"type":"stop"}\n');self.child.stdin.flush()
  self.assertEqual(self.child.wait(timeout=3),0);self.assertFalse(self.status()['connected']);self.assertIsNone(self.status()['capability_token'])
  self.assertEqual(list((self.root/'jobs').iterdir()),[])
 def test_wrong_capability_refused_and_no_job_is_created(self):
  self.launch(token='0'*64);event=self.event();self.assertEqual(event['type'],'error');self.assertNotEqual(self.child.wait(timeout=3),0)
  self.assertFalse(self.status()['connected']);self.assertEqual(list((self.root/'jobs').iterdir()),[])
 def test_controller_lease_expires_without_silent_replay(self):
  self.launch(lease=.2);self.assertEqual(self.event()['type'],'ready');error=self.event();self.assertEqual(error['type'],'error')
  self.assertIn('heartbeat',error['message']);self.assertNotEqual(self.child.wait(timeout=3),0);self.assertFalse(self.status()['connected'])
