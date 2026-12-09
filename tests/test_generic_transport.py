import json,struct,sys,tempfile,unittest
from pathlib import Path
HELPERS=Path(__file__).resolve().parents[1]/'helpers';sys.path.insert(0,str(HELPERS))
import flash_client as client

class GenericCliTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)
  (self.root/'main.c').write_bytes(b'int main(void){return 0;}')
  self.image=struct.pack('<II',0x20005000,0x08000009)+b'\0'*248
  (self.root/'app.bin').write_bytes(self.image);(self.root/'app.elf').write_bytes(b'ELF-fixture')
  self.profile={'schema':1,'name':'nonzero-flash','target':'stm32f103c8','image_address':'0x08000000','image_fill':255,'flash':[{'start':'0x08000000','length':65536}],'ram':[{'start':'0x20000000','length':20480}],'program':[{'start':'0x08000000','length':64512}],'protected':[{'start':'0x0800fc00','length':1024}],'identity':[{'address':'0xe0042000','width':32,'mask':'0xfff','value':'0x410'}]}
  self.profile_path=self.root/'chip.json';self.profile_path.write_text(json.dumps(self.profile))
  self.manifest={'files':{'bin':{'sha256':client.digest(self.image),'bytes':len(self.image)},'elf':{'sha256':client.digest(b'ELF-fixture'),'bytes':11}},'source_sha256':{'main.c':client.digest((self.root/'main.c').read_bytes())}}
  (self.root/'manifest.json').write_text(json.dumps(self.manifest));(self.root/'actions.json').write_text('[{"op":"registers"}]')
 def args(self,*extra):
  try:return client.parse_args(['--status','unused','--project',str(self.root),'--chip-config',str(self.profile_path),'--image',str(self.root/'app.bin'),'--manifest',str(self.root/'manifest.json'),*extra])
  except SystemExit as e:self.fail('Generic chip CLI unavailable: '+str(e))
 def test_generic_target_is_project_configured_and_does_not_require_a_pack(self):
  r,a=client.prepare_request(self.args('--check'))
  self.assertEqual(r['target'],'stm32f103c8');self.assertEqual(r['profile_kind'],'generic');self.assertFalse(r['has_pack'])
  self.assertEqual(list(a),['image.bin','manifest.json','chip-profile.json']);self.assertEqual(list(client.asset_limits(r)),list(a))
 def test_explicit_target_must_match_profile(self):
  with self.assertRaisesRegex(ValueError,'target|device|chip'):client.prepare_request(self.args('--device','hc32f002c4pb','--check'))
 def test_generic_source_freshness_is_still_required(self):
  args=self.args('--program');(self.root/'main.c').write_bytes(b'changed')
  with self.assertRaisesRegex(ValueError,'source|Source'):client.prepare_request(args)
 def test_generic_debug_uses_matching_elf_and_actions_without_f002_metadata(self):
  r,a=client.prepare_request(self.args('--debug','--elf',str(self.root/'app.elf'),'--actions',str(self.root/'actions.json')))
  self.assertEqual(r['operation'],'debug');self.assertEqual(a['firmware.elf'],b'ELF-fixture');self.assertEqual(r['actions'],[{'op':'registers'}])
 def test_unrecognized_profile_protocol_is_rejected(self):
  with self.assertRaises(ValueError):client.asset_limits({'operation':'flash','profile_kind':'untrusted-runner','has_pack':False})
 def receipt(self):
  raw=self.profile_path.read_bytes();(self.root/'chip-profile.json').write_bytes(raw);backup=b'B'*65536;(self.root/'preflash.bin').write_bytes(backup)
  return {'state':'succeeded','profile_kind':'generic','target':'stm32f103c8','verified':True,'hardware_programmed':True,'full_readback_matches':True,'boot_journal_preserved_during_flash':True,'chip_profile_sha256':client.digest(raw),'backup_bytes':65536,'backup_regions':[{'start':0x08000000,'length':65536,'offset':0}],'backup_sha256':client.digest(backup),'image_sha256':client.digest(self.image)}
 def test_generic_receipt_accepts_complete_non_f002_backup_and_bound_profile(self):
  r=self.receipt()
  try:got=client.validate_completion(r,self.root,{'operation':'flash','profile_kind':'generic','chip_profile_sha256':r['chip_profile_sha256'],'image_sha256':r['image_sha256']})
  except client.ProtocolError as e:self.fail('Generic full backup receipt unavailable: '+str(e))
  self.assertEqual(got['state'],'succeeded')
 def test_generic_receipt_refuses_wrong_backup_offsets_or_profile_bytes(self):
  r=self.receipt();r['backup_regions'][0]['start']=0
  with self.assertRaises(client.ProtocolError):client.validate_completion(r,self.root)
  r=self.receipt();(self.root/'chip-profile.json').write_bytes(b'{}')
  with self.assertRaises(client.ProtocolError):client.validate_completion(r,self.root)
 def test_generic_receipt_cannot_claim_a_short_backup_is_complete(self):
  r=self.receipt();(self.root/'preflash.bin').write_bytes(b'B'*0x4800);r['backup_bytes']=0x4800;r['backup_sha256']=client.digest(b'B'*0x4800)
  with self.assertRaises(client.ProtocolError):client.validate_completion(r,self.root)
