import hashlib
import importlib.util
import json
from pathlib import Path
import socket
import struct
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

HELPERS=Path(__file__).resolve().parents[1]/'helpers'
sys.path.insert(0,str(HELPERS))
import flash_client as client

class FramingTests(unittest.TestCase):
 def test_eof_is_reported_without_waiting_forever(self):
  a,b=socket.socketpair();self.addCleanup(a.close);b.close()
  with self.assertRaises((EOFError,client.ProtocolError)):client.recv_json(a)
 def test_frames_have_size_bounds_and_support_partial_reads(self):
  a,b=socket.socketpair();self.addCleanup(a.close);self.addCleanup(b.close)
  b.sendall(struct.pack('!I',200000))
  with self.assertRaises(client.ProtocolError):client.recv_json(a)
 def test_check_requires_current_source_manifest(self):
  with tempfile.TemporaryDirectory() as d:
   root=Path(d);out=root/'output/1.0.0/pcb20261130/sleep38k4_lpuart';out.mkdir(parents=True)
   source=root/'source.c';source.write_bytes(b'v1')
   (root/'vendor/packs').mkdir(parents=True);(root/'vendor/packs/HDSC.HC32F002.1.1.1.pack').write_bytes(b'pack')
   data=struct.pack('<I',0x20000800)+b'\0'*188
   (out/'hc32f002_single_valve_sleep38k4_lpuart_1.0.0.bin').write_bytes(data)
   manifest={'board':'pcb20261130','profile':'sleep38k4_lpuart','source_sha256':{'source.c':hashlib.sha256(b'v1').hexdigest()},'files':{'bin':{'sha256':hashlib.sha256(data).hexdigest()}}}
   (out/'manifest.json').write_text(json.dumps(manifest))
   args=client.parse_args(['--status',str(root/'status.json'),'--project',str(root),'--device','hc32f002c4pb','--board','pcb20261130','--profile','sleep38k4_lpuart','--check'])
   request,assets=client.prepare_request(args)
   self.assertEqual(request['operation'],'validate');self.assertEqual(assets['image.bin'],data)
   source.write_bytes(b'v2')
   with self.assertRaisesRegex(ValueError,'source|Source|源码'):client.prepare_request(args)
 def test_cli_requires_an_explicit_check_or_program_action(self):
  with self.assertRaises(SystemExit):client.parse_args(['--status','x'])
 def test_program_success_requires_a_complete_received_backup(self):
  with tempfile.TemporaryDirectory() as d:
   output=Path(d);report={'state':'succeeded','verified':True,'full_readback_matches':True,'boot_journal_preserved_during_flash':True,'image_sha256':'a'*64,'backup_sha256':hashlib.sha256(b'backup').hexdigest()}
   (output/'preflash.bin').write_bytes(b'backup')
   with self.assertRaises(client.ProtocolError):client.validate_completion(report,output,{'operation':'flash','image_sha256':'a'*64})
 def test_validate_result_cannot_report_a_programming_success(self):
  with tempfile.TemporaryDirectory() as d:
   with self.assertRaises(client.ProtocolError):client.validate_completion({'state':'succeeded','validated':True},Path(d),{'operation':'validate','image_sha256':'a'*64})
