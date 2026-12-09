import json,os,select,socket,stat,tempfile,time,unittest
from pathlib import Path
from test_remote_bridge import RemoteProcess
class RemoteBaudTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)/'runtime';self.clients=[];self.sockets=[]
  self.addCleanup(self.cleanup)
 def cleanup(self):
  for s in self.sockets:s.close()
  for c in reversed(self.clients):c.close()
 def start(self,enabled=True):
  try:c=RemoteProcess(self.root,*(['--allow-remote-baud'] if enabled else []))
  except AssertionError as e:self.fail('Remote control endpoint is unavailable: '+str(e))
  self.clients.append(c);return c
 def control(self,c,op='set_baud',baud=921600,session=None):
  d=json.loads(Path(c.ready['status']).read_text());s=socket.socket(socket.AF_UNIX);s.settimeout(2);s.connect(d['control_socket']);self.sockets.append(s)
  body={'session':session or d['control_session'],'op':op}
  if op=='set_baud':body['baud']=baud
  s.sendall(json.dumps(body).encode()+b'\n');return s
 def response(self,s):
  data=b''
  while b'\n' not in data:
   b=s.recv(8192)
   if not b:raise AssertionError('Control ended without response')
   data+=b
  return json.loads(data.split(b'\n')[0])
 def test_disabled_control_has_no_socket_and_keeps_default(self):
  c=self.start(False);d=c.state();self.assertFalse(d.get('allow_remote_baud',True));self.assertEqual(d['default_baud'],460800);self.assertFalse((self.root/'.ttyT3.control.sock').exists())
 def test_enabled_installs_private_cli_and_endpoint(self):
  c=self.start();d=c.state();self.assertTrue(d['allow_remote_baud']);self.assertEqual(d['default_baud'],460800)
  self.assertEqual(Path(c.ready['client']).stat().st_mode&0o777,0o600);self.assertEqual(Path(c.ready['control']).stat().st_mode&0o777,0o600)
  self.assertEqual(d['control_session'],c.ready['control_session'])
 def test_switch_changes_status_only_after_matching_mac_ack(self):
  c=self.start();c.state();s=self.control(c);msg=c.message();self.assertEqual(msg['type'],'set_baud');self.assertEqual(msg['baud'],921600)
  self.assertEqual(json.loads(Path(c.ready['status']).read_text())['baud'],460800)
  c.send({'type':'baud_result','id':msg['id'],'ok':True,'baud':921600});response=self.response(s);self.assertTrue(response['ok']);self.assertEqual(response['baud'],921600)
  d=c.wait_status(lambda x:x['baud']==921600);self.assertEqual(d['default_baud'],460800)
  s=self.control(c,'restore');msg=c.message();self.assertEqual(msg['baud'],460800);c.send({'type':'baud_result','id':msg['id'],'ok':True,'baud':460800});self.assertEqual(self.response(s)['baud'],460800)
 def test_wrong_session_and_invalid_baud_never_forward_control(self):
  c=self.start();c.state()
  for kw in [{'session':'b'*32},{'baud':True},{'baud':4000001}]:
   with self.subTest(kw=kw):self.assertFalse(self.response(self.control(c,**kw))['ok'])
  self.assertFalse(select.select([c.process.stdout],[],[],.1)[0])
 def test_tx_boundary_holds_new_pty_data_until_ack_while_rx_continues(self):
  c=self.start();c.state();os.write(c.slave,b'before');s=self.control(c);frames=[]
  while True:
   m=c.message();frames.append(m)
   if m['type']=='set_baud':break
  import base64
  self.assertEqual(b''.join(base64.b64decode(m['data']) for m in frames if m['type']=='write'),b'before')
  os.write(c.slave,b'after');c.send({'type':'rx','data':base64.b64encode(b'RX-live').decode()});self.assertEqual(c.read_slave(7),b'RX-live')
  self.assertFalse(select.select([c.process.stdout],[],[],.1)[0]);c.send({'type':'baud_result','id':frames[-1]['id'],'ok':True,'baud':921600});self.assertTrue(self.response(s)['ok'])
  self.assertEqual(base64.b64decode(c.message()['data']),b'after')
 def test_stop_cleans_socket_and_pending_control_without_hanging(self):
  c=self.start();c.state();s=self.control(c);c.message();endpoint=Path(c.ready['control']);c.send({'type':'stop'});self.assertEqual(c.process.wait(timeout=3),0);self.assertFalse(endpoint.exists())
  self.assertFalse(json.loads(Path(c.ready['status']).read_text())['connected'])
 def test_recovered_socket_rejects_previous_session(self):
  c=self.start();c.state();old=c.ready['control_session'];c.process.kill();c.process.wait(timeout=2)
  new=self.start();new.state();self.assertNotEqual(old,new.ready['control_session']);self.assertFalse(self.response(self.control(new,session=old))['ok'])

 def test_offline_transition_cancels_pending_request_and_never_acknowledges_success(self):
  c=self.start();c.state();s=self.control(c);m=c.message();c.send({'type':'state','connected':False,'baud':460800})
  r=self.response(s);self.assertFalse(r['ok']);self.assertEqual(r['baud'],460800)
  c.send({'type':'baud_result','id':m['id'],'ok':True,'baud':921600})
  d=c.wait_status(lambda x:x['connected'] is False);self.assertEqual(d['baud'],460800)
 def test_foreign_existing_socket_is_never_deleted(self):
  self.root.mkdir();path=self.root/'.ttyT3.control.sock';foreign=socket.socket(socket.AF_UNIX);foreign.bind(str(path));self.addCleanup(foreign.close)
  with self.assertRaises(AssertionError):RemoteProcess(self.root,'--allow-remote-baud')
  self.assertTrue(path.exists());self.assertTrue(stat.S_ISSOCK(path.lstat().st_mode))
