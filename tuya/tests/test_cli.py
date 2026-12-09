import importlib.util,json,os,tempfile,time,unittest
from pathlib import Path
p=Path(__file__).resolve().parents[1]/'helpers/tuyactl.py'
spec=importlib.util.spec_from_file_location('tuyactl',p);module=importlib.util.module_from_spec(spec)
if p.exists():spec.loader.exec_module(module)
class ConfigTests(unittest.TestCase):
 def test_private_fresh_loopback_config_is_accepted(self):
  with tempfile.TemporaryDirectory() as d:
   path=Path(d)/'session.json';path.write_text(json.dumps({'url':'http://127.0.0.1:19077/rpc','token':'a'*64}));path.chmod(0o600)
   self.assertEqual(module.load_config(path)['url'],'http://127.0.0.1:19077/rpc')
 def test_stale_public_and_nonloopback_configs_are_rejected(self):
  with tempfile.TemporaryDirectory() as d:
   path=Path(d)/'session.json';path.write_text(json.dumps({'url':'http://example.com/rpc','token':'a'*64}));path.chmod(0o600)
   with self.assertRaises(ValueError):module.load_config(path)
   path.write_text(json.dumps({'url':'http://127.0.0.1:19077/rpc','token':'a'*64}));path.chmod(0o644)
   with self.assertRaises(ValueError):module.load_config(path)
   path.chmod(0o600);os.utime(path,(time.time()-30,)*2)
   with self.assertRaises(ValueError):module.load_config(path)
 def test_value_is_json_typed_and_not_shell_evaluated(self):
  self.assertIs(module.parse_value('true'),True)
  self.assertEqual(module.parse_value('123'),123)
  self.assertEqual(module.parse_value('"$(touch bad)"'),'$(touch bad)')
  with self.assertRaises(ValueError):module.parse_value('NaN')
 def test_symlink_configuration_is_rejected(self):
  with tempfile.TemporaryDirectory() as d:
   actual=Path(d)/'actual';actual.write_text('{}');actual.chmod(0o600);link=Path(d)/'link';link.symlink_to(actual)
   with self.assertRaises(ValueError):module.load_config(link)
if __name__=='__main__':unittest.main()
