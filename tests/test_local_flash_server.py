import hashlib,json,os
from pathlib import Path
import select,socket,sys,tempfile,threading,time,unittest
from unittest.mock import patch
from uuid import uuid4
from types import SimpleNamespace
import subprocess
HELPERS=Path(__file__).resolve().parents[1]/'helpers';sys.path.insert(0,str(HELPERS))
from flash_client import send_json,recv_json,recv_exact,digest,private_json,connection_details
from local_flash_server import FlashServer,LocalClientStatus


class LocalFlashClientEntryTests(unittest.TestCase):
 def test_reusing_a_loopback_port_cannot_redirect_a_previous_probe_command(self):
  with tempfile.TemporaryDirectory() as directory:
   root=Path(directory)/'status'
   a=SimpleNamespace(uid='PROBE_A',driver='cmsisdap',server_address=('127.0.0.1',23456),token='a'*64,stopping=threading.Event())
   b=SimpleNamespace(uid='PROBE_B',driver='cmsisdap',server_address=('127.0.0.1',23456),token='b'*64,stopping=threading.Event())
   old=LocalClientStatus(root,str(uuid4()),a)
   old.write(True)
   self.assertEqual(connection_details(private_json(old.path)),(23456,'a'*64))
   a.stopping.set();old.write(False)
   new=LocalClientStatus(root,str(uuid4()),b)
   new.write(True)
   with self.assertRaises(FileExistsError):LocalClientStatus(root,old.session,b)
   self.assertNotEqual(old.path,new.path)
   with self.assertRaisesRegex(ValueError,'offline'):connection_details(private_json(old.path))
   self.assertEqual(private_json(old.path)['probe_uid'],'PROBE_A')
   self.assertEqual(private_json(new.path)['probe_uid'],'PROBE_B')
   self.assertEqual(connection_details(private_json(new.path)),(23456,'b'*64))

 def test_local_controller_exposes_a_private_authenticated_status_and_clears_it_at_stop(self):
  with tempfile.TemporaryDirectory() as directory:
   root=Path(directory)
   session=str(uuid4())
   # Keep the synthetic probe’s OS lock under the test directory.
   launcher="""
import sys
sys.path.insert(0, sys.argv.pop(1))
import local_flash_server as helper
from probe_lock import ProbeLock
locks=sys.argv.pop(1)
helper.ProbeLock=lambda uid, driver, unused=None: ProbeLock(uid, driver, locks)
raise SystemExit(helper.main())
"""
   proc=subprocess.Popen([sys.executable,'-u','-c',launcher,str(HELPERS),str(root/'locks'),
                          '--uid','TEST_LOCAL','--driver','cmsisdap','--job-root',str(root/'jobs'),
                          '--local-status-dir',str(root/'status'),'--local-session',session],stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,stderr=subprocess.PIPE)
   try:
    self.assertTrue(select.select([proc.stdout],[],[],3)[0])
    ready=json.loads(proc.stdout.readline())
    self.assertEqual(ready['type'],'ready')
    self.assertNotIn('token',ready)
    status=Path(ready['status'])
    self.assertEqual(status.parent,root/'status')
    self.assertEqual(status.name,f'local-flash-{session}.status.json')
    self.assertEqual(ready['session'],session)
    self.assertEqual(status.stat().st_mode&0o777,0o600)
    port,token=connection_details(private_json(status))
    self.assertEqual(port,ready['port'])
    proc.stdin.write(b'{"type":"heartbeat","id":"test"}\n');proc.stdin.flush()
    with socket.create_connection(('127.0.0.1',port),timeout=2) as connection:
     send_json(connection,{'op':'hello','token':token})
     self.assertEqual(recv_json(connection)['uid'],'TEST_LOCAL')
    self.assertEqual(list((root/'jobs').iterdir()),[])
    proc.stdin.write(b'{"type":"stop"}\n');proc.stdin.flush()
    self.assertEqual(proc.wait(timeout=3),0)
    stopped=private_json(status)
    self.assertFalse(stopped['connected']);self.assertIsNone(stopped['capability_token'])
   finally:
    if proc.poll() is None:
     proc.kill();proc.wait()
    for stream in (proc.stdin,proc.stdout,proc.stderr):stream.close()

class LocalFlashTransportTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
  self.root=Path(self.temp.name)
  self.worker=self.root/'worker.py';self.worker.write_text('''import json,sys,pathlib
p=pathlib.Path(sys.argv[sys.argv.index('--job-dir')+1])
(p/'preflash.bin').write_bytes(b'original-flash')
print(json.dumps({'type':'progress','phase':'backup','message':'backup retained'}),flush=True)
print(json.dumps({'type':'result','result':{'verified':True}}),flush=True)
''')
  self.server=FlashServer(('127.0.0.1',0),uid='TEST_PROBE',driver='cmsisdap',job_root=self.root/'jobs',worker_script=self.worker,probe_lock_dir=self.root/'locks')
  self.thread=threading.Thread(target=self.server.serve_forever,daemon=True);self.thread.start()
  self.addCleanup(self.server.server_close);self.addCleanup(self.server.shutdown)
 def connect(self):
  c=socket.create_connection(self.server.server_address,timeout=2);c.settimeout(3);self.addCleanup(c.close);return c
 def test_hello_is_authenticated_and_does_not_launch_worker(self):
  c=self.connect();send_json(c,{'op':'hello','token':'wrong'});self.assertEqual(recv_json(c)['type'],'error')
  c=self.connect();send_json(c,{'op':'hello','token':self.server.token});hello=recv_json(c)
  self.assertEqual(hello['uid'],'TEST_PROBE');self.assertEqual(hello['driver'],'cmsisdap')
  self.assertEqual(list((self.root/'jobs').iterdir()),[])
 def upload(self,c,operation='flash'):
  assets={'image.bin':b'image','device.pack':b'pack','manifest.json':b'{}'}
  if operation=='debug':assets['firmware.elf']=b'ELF'
  send_json(c,{'op':'submit','token':self.server.token,'request':{'operation':operation,'timeout':10},'assets':[{'name':k,'size':len(v),'sha256':digest(v)} for k,v in assets.items()]})
  self.assertEqual(recv_json(c)['type'],'upload')
  for data in assets.values():c.sendall(data)
  accepted=recv_json(c);self.assertEqual(accepted['type'],'accepted');return accepted['job_id']
 def test_results_transfer_retained_backup_and_report_hashes(self):
  c=self.connect();job=self.upload(c)
  while True:
   frame=recv_json(c)
   if frame['type']=='complete':break
  self.assertEqual(frame['result']['state'],'succeeded')
  received={}
  for asset in frame['artifacts']:
   data=recv_exact(c,asset['size']);self.assertEqual(digest(data),asset['sha256']);received[asset['name']]=data
  self.assertEqual(received['preflash.bin'],b'original-flash')
  self.assertTrue((self.root/'jobs'/job/'preflash.bin').is_file())
 def test_eof_cancels_worker_and_never_replays_programming(self):
  self.worker.write_text('''import pathlib,sys,time,json
p=pathlib.Path(sys.argv[sys.argv.index('--job-dir')+1]);(p/'preflash.bin').write_bytes(b'backup')
print(json.dumps({'type':'progress','phase':'program','message':'started'}),flush=True)
time.sleep(30)
''')
  c=self.connect();job=self.upload(c);self.assertEqual(recv_json(c)['type'],'progress');c.close()
  report=self.root/'jobs'/job/'result.json'
  deadline=time.monotonic()+4
  while not report.exists() and time.monotonic()<deadline:time.sleep(.05)
  result=json.loads(report.read_text());self.assertEqual(result['state'],'indeterminate')
  self.assertEqual((self.root/'jobs'/job/'preflash.bin').read_bytes(),b'backup')
  self.assertEqual(len(list((self.root/'jobs').iterdir())),1)
 def test_asset_paths_and_invalid_digests_are_rejected_before_worker(self):
  c=self.connect();send_json(c,{'op':'submit','token':self.server.token,'request':{'operation':'flash','timeout':10},'assets':[{'name':'../evil','size':1,'sha256':'0'*64}]})
  self.assertEqual(recv_json(c)['type'],'error');self.assertEqual(list((self.root/'jobs').iterdir()),[])

 def test_shutdown_waits_for_inflight_spawn_and_cancels_registered_child(self):
  self.worker.write_text("import time; time.sleep(30)\n")
  spawned=threading.Event();allow_return=threading.Event();real_popen=subprocess.Popen
  children=[]
  def delayed_popen(*args,**kwargs):
   child=real_popen(*args,**kwargs);children.append(child);spawned.set()
   allow_return.wait(2);return child
  c=self.connect()
  with patch('local_flash_server.subprocess.Popen',side_effect=delayed_popen):
   self.upload(c);self.assertTrue(spawned.wait(2))
   closed=threading.Event()
   def close_server():
    self.server.server_close();closed.set()
   closer=threading.Thread(target=close_server,daemon=True);closer.start()
   try:
    time.sleep(.05);self.assertFalse(closed.is_set(),'close returned while an unregistered worker was running')
   finally:allow_return.set()
   closer.join(3);self.assertTrue(closed.is_set());self.assertIsNotNone(children[0].poll())

 def test_fetch_recovers_retained_backup_without_replaying_an_orphaned_job(self):
  job=self.root/'jobs'/('a'*32);job.mkdir()
  (job/'owner.json').write_text(json.dumps({'uid':'TEST_PROBE','driver':'cmsisdap'}))
  (job/'request.json').write_text(json.dumps({'operation':'flash'}))
  (job/'preflash.bin').write_bytes(b'backup-before-disconnect')
  self.worker.unlink()
  c=self.connect();send_json(c,{'op':'fetch','token':self.server.token,'job_id':job.name})
  frame=recv_json(c);self.assertEqual(frame['type'],'complete')
  self.assertEqual(frame['result']['state'],'indeterminate');self.assertFalse(frame['result']['automatic_retry'])
  received={a['name']:recv_exact(c,a['size']) for a in frame['artifacts']}
  self.assertEqual(received['preflash.bin'],b'backup-before-disconnect')
  self.assertTrue((job/'result.json').is_file())

 def test_selector_setup_failure_cancels_worker_before_returning(self):
  self.worker.write_text("import time; time.sleep(30)\n")
  c=self.connect()
  with patch('local_flash_server.selectors.DefaultSelector',side_effect=OSError('selector unavailable')):
   self.upload(c);frame=recv_json(c)
  self.assertEqual(frame['type'],'complete');self.assertEqual(frame['result']['state'],'indeterminate')
  self.assertEqual(list(self.server.children),[])

 def test_debug_routes_to_mac_worker_and_returns_explicit_non_programming_result(self):
  self.server.debug_worker_script=self.worker
  self.worker.write_text("import json; print(json.dumps({'type':'result','result':{'debugged':True,'verified':True,'flash_unchanged':True}}),flush=True)\n")
  c=self.connect();self.upload(c,operation='debug')
  while True:
   frame=recv_json(c)
   if frame['type']=='complete':break
  self.assertEqual(frame['result']['state'],'debugged');self.assertFalse(frame['result']['hardware_programmed'])
 def test_disconnected_debug_job_is_indeterminate_and_never_retried(self):
  self.server.debug_worker_script=self.worker
  self.worker.write_text("import pathlib,sys,time,json; p=pathlib.Path(sys.argv[sys.argv.index('--job-dir')+1]);(p/'preflash.bin').write_bytes(b'backup');print(json.dumps({'type':'progress','message':'halted'}),flush=True);time.sleep(30)\n")
  c=self.connect();job=self.upload(c,operation='debug');self.assertEqual(recv_json(c)['type'],'progress');c.close()
  report=self.root/'jobs'/job/'result.json';deadline=time.monotonic()+4
  while not report.exists() and time.monotonic()<deadline:time.sleep(.05)
  result=json.loads(report.read_text());self.assertEqual(result['state'],'indeterminate');self.assertFalse(result['automatic_retry'])
  self.assertEqual((self.root/'jobs'/job/'preflash.bin').read_bytes(),b'backup')

 def test_debug_client_returns_success_only_after_full_backup_receipt(self):
  from datetime import datetime,timezone
  from flash_client import transact
  self.server.debug_worker_script=self.worker
  self.worker.write_text("import json,sys,pathlib,hashlib; p=pathlib.Path(sys.argv[sys.argv.index('--job-dir')+1]); r=json.loads((p/'request.json').read_text());b=b'B'*0x4800;(p/'preflash.bin').write_bytes(b);print(json.dumps({'type':'result','result':{'debugged':True,'verified':True,'flash_unchanged':True,'full_readback_matches':True,'boot_journal_preserved_during_flash':True,'backup_sha256':hashlib.sha256(b).hexdigest(),'image_sha256':r['image_sha256'],'elf_sha256':r['elf_sha256']}}),flush=True)\n")
  assets={'image.bin':b'image','device.pack':b'pack','manifest.json':b'{}','firmware.elf':b'ELF'}
  request={'operation':'debug','timeout':10,'image_sha256':digest(assets['image.bin']),'elf_sha256':digest(assets['firmware.elf'])}
  status={'kind':'flash','connected':True,'last_seen':datetime.now(timezone.utc).isoformat(),'port':'127.0.0.1:'+str(self.server.server_address[1]),'capability_token':self.server.token}
  output=self.root/'received';result=transact(status,request,assets,output)
  self.assertEqual(result['state'],'debugged');self.assertEqual((output/'preflash.bin').read_bytes(),b'B'*0x4800)

 def test_finished_worker_does_not_leave_native_debugger_descendants(self):
  import signal
  self.worker.write_text("import pathlib,sys,subprocess,json; p=pathlib.Path(sys.argv[sys.argv.index('--job-dir')+1]);child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(30)'],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);(p/'descendant.pid').write_text(str(child.pid));print(json.dumps({'type':'result','result':{'verified':True}}),flush=True)\n")
  c=self.connect();job=self.upload(c)
  while recv_json(c)['type']!='complete':pass
  pid=int((self.root/'jobs'/job/'descendant.pid').read_text())
  def alive():
   try:return not subprocess.check_output(['ps','-p',str(pid),'-o','stat='],text=True).strip().startswith('Z')
   except subprocess.CalledProcessError:return False
  def cleanup():
   if alive():
    try:os.kill(pid,signal.SIGKILL)
    except ProcessLookupError:pass
  self.addCleanup(cleanup)
  deadline=time.monotonic()+1
  while alive() and time.monotonic()<deadline:time.sleep(.05)
  self.assertFalse(alive(),'Native debugger descendant survived its worker')

 def test_generic_profile_routes_fixed_generic_worker_and_returns_profile_artifact(self):
  generic=self.root/'generic.py';generic.write_text("import json;print(json.dumps({'type':'result','result':{'validated':True,'profile_kind':'generic'}}),flush=True)\n");self.server.generic_worker_script=generic
  assets={'image.bin':b'generic-image','manifest.json':b'{}','chip-profile.json':b'{}'}
  c=self.connect();send_json(c,{'op':'submit','token':self.server.token,'request':{'operation':'validate','timeout':10,'profile_kind':'generic','has_pack':False},'assets':[{'name':k,'size':len(v),'sha256':digest(v)} for k,v in assets.items()]})
  self.assertEqual(recv_json(c)['type'],'upload')
  for data in assets.values():c.sendall(data)
  self.assertEqual(recv_json(c)['type'],'accepted')
  while True:
   frame=recv_json(c)
   if frame['type']=='complete':break
  self.assertEqual(frame['result']['state'],'validated');self.assertEqual(frame['result']['profile_kind'],'generic')
  self.assertIn('chip-profile.json',[a['name'] for a in frame['artifacts']])

 def test_generic_client_receives_profile_bound_multi_chip_backup(self):
  from datetime import datetime,timezone
  from flash_client import transact
  self.server.generic_worker_script=self.worker
  self.worker.write_text("import json,sys,pathlib,hashlib; p=pathlib.Path(sys.argv[sys.argv.index('--job-dir')+1]);r=json.loads((p/'request.json').read_text());b=b'B'*65536;(p/'preflash.bin').write_bytes(b);print(json.dumps({'type':'result','result':{'profile_kind':'generic','target':'stm32f103c8','chip_profile_sha256':r['chip_profile_sha256'],'verified':True,'full_readback_matches':True,'boot_journal_preserved_during_flash':True,'backup_bytes':65536,'backup_regions':[{'start':0x08000000,'length':65536,'offset':0}],'backup_sha256':hashlib.sha256(b).hexdigest(),'image_sha256':r['image_sha256']}}),flush=True)\n")
  profile={'schema':1,'target':'stm32f103c8','flash':[{'start':0x08000000,'length':65536}]}
  assets={'image.bin':b'image','manifest.json':b'{}','chip-profile.json':json.dumps(profile).encode()}
  request={'operation':'flash','timeout':10,'profile_kind':'generic','has_pack':False,'image_sha256':digest(assets['image.bin']),'chip_profile_sha256':digest(assets['chip-profile.json'])}
  status={'kind':'flash','connected':True,'last_seen':datetime.now(timezone.utc).isoformat(),'port':'127.0.0.1:'+str(self.server.server_address[1]),'capability_token':self.server.token}
  output=self.root/'received';result=transact(status,request,assets,output)
  self.assertEqual(result['state'],'succeeded');self.assertEqual((output/'preflash.bin').read_bytes(),b'B'*65536)
  self.assertEqual((output/'chip-profile.json').read_bytes(),assets['chip-profile.json'])
