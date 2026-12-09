import importlib.util,json,os,socket,sys,tempfile,threading,time,unittest
from pathlib import Path
SCRIPT=Path(__file__).resolve().parents[1]/'helpers/serialctl.py'
class SerialControlClientTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)
  self.path=self.root/'ttyTest.status.json';self.endpoint=self.root/'.ttyTest.control.sock';self.session='a'*32
  self.data={'connected':True,'updated_at_unix':time.time(),'baud':115200,'default_baud':460800,'allow_remote_baud':True,'control_session':self.session,'control_socket':str(self.endpoint)}
  self.save()
 def save(self):self.path.write_text(json.dumps(self.data));self.path.chmod(0o600)
 def client(self):
  self.assertTrue(SCRIPT.exists(),'Standalone serialctl CLI has not been implemented')
  spec=importlib.util.spec_from_file_location('serialctl_test',SCRIPT);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
 def server(self,result):
  s=socket.socket(socket.AF_UNIX);s.bind(str(self.endpoint));os.chmod(self.endpoint,0o600);s.listen(1);self.addCleanup(s.close);self.received=[]
  def serve():
   c,_=s.accept()
   with c:
    raw=b''
    while b'\n' not in raw:raw+=c.recv(4096)
    self.received.append(json.loads(raw));c.sendall(json.dumps(result).encode()+b'\n')
  t=threading.Thread(target=serve,daemon=True);t.start();return t
 def test_status_returns_default_and_actual_without_touching_endpoint(self):
  self.data['allow_remote_baud']=False;self.save();r=self.client().request(self.path,'status')
  self.assertEqual(r['baud'],115200);self.assertEqual(r['default_baud'],460800);self.assertFalse(self.endpoint.exists())
 def test_set_baud_sends_session_and_waits_for_ack(self):
  m=self.client();t=self.server({'ok':True,'session':self.session,'baud':921600,'default_baud':460800});r=m.request(self.path,'set_baud',921600);t.join(1)
  self.assertEqual(r['baud'],921600);self.assertEqual(self.received,[{'session':self.session,'op':'set_baud','baud':921600}])
 def test_restore_requires_confirmed_default_baud(self):
  m=self.client();t=self.server({'ok':True,'session':self.session,'baud':460800,'default_baud':460800});r=m.request(self.path,'restore');t.join(1)
  self.assertEqual(r['baud'],460800);self.assertEqual(self.received[0]['op'],'restore')
 def test_disabled_or_stale_channel_rejects_before_connection(self):
  m=self.client()
  for changes in [{'allow_remote_baud':False},{'connected':False},{'updated_at_unix':time.time()-30}]:
   with self.subTest(changes=changes):
    old=dict(self.data);self.data.update(changes);self.save()
    with self.assertRaises((ValueError,RuntimeError)):m.request(self.path,'set_baud',921600)
    self.data=old
 def test_unacknowledged_or_wrong_session_result_cannot_report_success(self):
  m=self.client();t=self.server({'ok':True,'session':'b'*32,'baud':921600,'default_baud':460800})
  with self.assertRaises((ValueError,RuntimeError)):m.request(self.path,'set_baud',921600)
  t.join(1)
 def test_invalid_rate_rejects_without_connection(self):
  m=self.client()
  for baud in [True,0,-1,4000001,'921600']:
   with self.assertRaises((ValueError,RuntimeError)):m.request(self.path,'set_baud',baud)
 def test_status_must_be_owned_private_regular_file(self):
  m=self.client();self.path.chmod(0o644)
  with self.assertRaises((ValueError,RuntimeError)):m.request(self.path,'status')
