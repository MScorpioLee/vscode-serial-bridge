import hashlib,json,struct,sys,tempfile,unittest
from pathlib import Path
HELPERS=Path(__file__).resolve().parents[1]/'helpers';sys.path.insert(0,str(HELPERS))
import flash_client as client

class DebugCliTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)
  self.out=self.root/'output/1.0.0/pcb20261130/sleep38k4_lpuart';self.out.mkdir(parents=True)
  source=self.root/'source.c';source.write_bytes(b'int main(void){return 0;}')
  self.image=struct.pack('<I',0x20000800)+b'\0'*188
  self.elf=b'\x7fELF\x01\x01\x01'+b'\0'*11+struct.pack('<H',40)+b'\0'*44
  name='hc32f002_single_valve_sleep38k4_lpuart_1.0.0'
  (self.out/(name+'.bin')).write_bytes(self.image);self.elf_path=self.out/(name+'.elf');self.elf_path.write_bytes(self.elf)
  (self.root/'vendor/packs').mkdir(parents=True);(self.root/'vendor/packs/HDSC.HC32F002.1.1.1.pack').write_bytes(b'pack')
  self.manifest={'board':'pcb20261130','profile':'sleep38k4_lpuart','source_sha256':{'source.c':client.digest(source.read_bytes())},'files':{'bin':{'sha256':client.digest(self.image)},'elf':{'sha256':client.digest(self.elf),'bytes':len(self.elf)}}}
  (self.out/'manifest.json').write_text(json.dumps(self.manifest));self.actions=self.root/'actions.json';self.actions.write_text(json.dumps([{'op':'halt'},{'op':'registers'}]))
 def args(self,*extra):
  try:return client.parse_args(['--status','unused','--project',str(self.root),'--device','hc32f002c4pb',*extra])
  except SystemExit as e:self.fail('Debug CLI is unavailable: '+str(e))
 def test_debug_uploads_immutable_elf_and_structured_actions(self):
  request,assets=client.prepare_request(self.args('--debug','--actions',str(self.actions)))
  self.assertEqual(request['operation'],'debug');self.assertEqual(assets['firmware.elf'],self.elf)
  self.assertEqual(request['elf_sha256'],client.digest(self.elf));self.assertEqual(request['actions'],[{'op':'halt'},{'op':'registers'}])
 def test_check_with_elf_only_validates_debug_materials(self):
  request,assets=client.prepare_request(self.args('--check','--elf',str(self.elf_path)))
  self.assertEqual(request['operation'],'validate');self.assertTrue(request['debug_materials']);self.assertIn('firmware.elf',assets)
 def test_debug_refuses_stale_elf_even_when_image_matches(self):
  args=self.args('--debug','--actions',str(self.actions));self.elf_path.write_bytes(self.elf+b'changed')
  with self.assertRaisesRegex(ValueError,'ELF|elf'):client.prepare_request(args)
 def test_debug_requires_actions_and_disallows_local_executable_override(self):
  args=self.args('--debug')
  with self.assertRaisesRegex(ValueError,'actions'):client.prepare_request(args)
  self.actions.write_text(json.dumps({'gdb_path':'/tmp/untrusted','actions':[]}))
  with self.assertRaises(ValueError):client.prepare_request(self.args('--debug','--actions',str(self.actions)))
 def test_debug_receipt_requires_complete_backup_and_unchanged_flash(self):
  backup=b'A'*0x4800;(self.root/'preflash.bin').write_bytes(backup)
  request={'operation':'debug','image_sha256':'a'*64,'elf_sha256':'b'*64}
  result={'state':'debugged','debugged':True,'hardware_programmed':False,'verified':True,'full_readback_matches':True,'boot_journal_preserved_during_flash':True,'flash_unchanged':True,'image_sha256':'a'*64,'elf_sha256':'b'*64,'backup_sha256':client.digest(backup)}
  try:got=client.validate_completion(result,self.root,request)
  except client.ProtocolError as e:self.fail('Debug success receipt unavailable: '+str(e))
  self.assertEqual(got['state'],'debugged')
  result['flash_unchanged']=False
  with self.assertRaises(client.ProtocolError):client.validate_completion(result,self.root,request)
 def test_debug_cannot_accept_results_for_a_different_elf(self):
  backup=b'A'*0x4800;(self.root/'preflash.bin').write_bytes(backup)
  result={'state':'debugged','debugged':True,'hardware_programmed':False,'verified':True,'full_readback_matches':True,'boot_journal_preserved_during_flash':True,'flash_unchanged':True,'image_sha256':'a'*64,'elf_sha256':'c'*64,'backup_sha256':client.digest(backup)}
  with self.assertRaises(client.ProtocolError):client.validate_completion(result,self.root,{'operation':'debug','image_sha256':'a'*64,'elf_sha256':'b'*64})

 def test_debug_refuses_inconsistent_manifest_elf_byte_count(self):
  self.manifest['files']['elf']['bytes']=len(self.elf)+1
  (self.out/'manifest.json').write_text(json.dumps(self.manifest))
  with self.assertRaisesRegex(ValueError,'ELF.*size|ELF.*bytes'):client.prepare_request(self.args('--debug','--actions',str(self.actions)))
