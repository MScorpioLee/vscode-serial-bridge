import importlib.util,tempfile,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('bootstrap',Path(__file__).resolve().parents[1]/'helpers/remote_bootstrap.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
class BindingTests(unittest.TestCase):
 def check(self,address):
  with tempfile.TemporaryDirectory() as d:
   (Path(d)/'tcp').write_text('  sl local_address rem_address st\n 0: '+address+':4A85 00000000:0000 0A\n')
   return module.check_loopback(19077,Path(d))
 def test_only_loopback_is_accepted(self):self.assertEqual(self.check('0100007F'),['127.0.0.1'])
 def test_sshd_forced_wildcard_is_rejected(self):
  with self.assertRaises(ValueError):self.check('00000000')
 def test_missing_listener_is_not_success(self):
  with tempfile.TemporaryDirectory() as d:
   with self.assertRaises(ValueError):module.check_loopback(19077,Path(d))
if __name__=='__main__':unittest.main()
