"""Baud-control regressions use fake ports and synthetic PTYs, never USB."""
import base64
import importlib.util
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import termios
import time
import unittest
from unittest.mock import patch

HELPER=Path(__file__).resolve().parents[1]/'helpers/local_serial.py'

def module():
 spec=importlib.util.spec_from_file_location('local_baud_owner',HELPER)
 result=importlib.util.module_from_spec(spec);spec.loader.exec_module(result);return result

class Port:
 def __init__(self,baud=115200):
  self.rate=baud;self.out_waiting=0;self.bytesize=8;self.parity='N';self.stopbits=1;self.is_open=True
  self.events=[];self.fail_rates=set();self.reset_error=False
 def fileno(self):return 42
 @property
 def baudrate(self):return self.rate
 @baudrate.setter
 def baudrate(self,value):
  self.rate=value;self.events.append(('configure',value))
  if value in self.fail_rates:raise ValueError('driver refused requested rate')
 def reset_output_buffer(self):
  self.events.append(('purge',))
  if self.reset_error:raise OSError('device disappeared')
  self.out_waiting=0

class LocalBaudTests(unittest.TestCase):
 def setUp(self):self.m=module();self.clock=100.;self.port=Port()
 def bridge(self,allow=True,default=115200):
  try:return self.m.Bridge(self.port,default_baud=default,allow_remote_baud=allow)
  except TypeError as error:self.fail('Local temporary baud control unavailable: '+str(error))
 def command(self,b,baud=921600,identifier='baud-1',**extra):
  with patch.object(self.m.time,'monotonic',side_effect=lambda:self.clock):
   b.command({'type':'set_baud','id':identifier,'baud':baud,'timeout_ms':5000,**extra})
 def service(self,b):
  with patch.object(self.m.time,'monotonic',side_effect=lambda:self.clock):b.service_baud()
 def events(self,b):return [json.loads(bytes(raw)) for raw in b.output]
 def test_enabled_control_rejects_default_outside_its_range_before_open(self):
  with self.assertRaises(ValueError):self.m.arguments(['--port','/unused','--baud','49','--allow-remote-baud'])
  args=self.m.arguments(['--port','/unused','--baud','49'])
  self.assertEqual(args.baud,49)
 def test_disabled_switch_is_rejected_without_touching_uart(self):
  b=self.bridge(False);self.command(b);self.service(b)
  self.assertTrue(b.running);self.assertEqual(self.port.events,[])
  self.assertEqual(self.events(b)[-1]['type'],'baud_result');self.assertFalse(self.events(b)[-1]['ok'])
  self.assertEqual(self.events(b)[-1]['baud'],115200)
 def test_prior_python_and_driver_bytes_drain_before_switch_ack(self):
  b=self.bridge();b.command({'type':'write','id':'old','data':base64.b64encode(b'old').decode()})
  self.command(b);self.service(b);self.assertEqual(self.port.events,[])
  with patch.object(self.m.os,'write',return_value=3),patch.object(self.m.time,'monotonic',side_effect=lambda:self.clock):b.write_serial()
  self.port.out_waiting=3;self.clock+=1;self.service(b);self.assertEqual(self.port.events,[])
  self.port.out_waiting=0;self.service(b);self.assertEqual(self.port.events,[])
  self.clock+=.1;self.service(b)
  self.assertEqual(self.port.events,[('configure',921600)])
  events=self.events(b);self.assertEqual([e['type'] for e in events],['tx','baud_result']);self.assertTrue(events[-1]['ok'])
  self.assertEqual(b.default_baud,115200);self.assertEqual(b.current_baud,921600)
 def test_wire_guard_uses_old_rate_and_framing_after_driver_reports_empty(self):
  self.port=Port(9600);self.port.bytesize=7;self.port.parity='E';self.port.stopbits=2;b=self.bridge(default=9600)
  b.command({'type':'write','id':'old','data':base64.b64encode(b'A'*100).decode()})
  with patch.object(self.m.os,'write',return_value=100),patch.object(self.m.time,'monotonic',side_effect=lambda:self.clock):b.write_serial()
  self.command(b,115200);self.service(b);self.clock+=.05;self.service(b)
  self.assertEqual(self.port.events,[])
  self.clock+=.2;self.service(b);self.assertEqual(self.port.events,[('configure',115200)])
 def test_usb_tail_settle_is_added_after_the_full_wire_budget(self):
  self.port=Port(9600);self.port.bytesize=7;self.port.parity='E';self.port.stopbits=2;b=self.bridge(default=9600)
  b.command({'type':'write','id':'old','data':base64.b64encode(b'A'*100).decode()})
  with patch.object(self.m.os,'write',return_value=100),patch.object(self.m.time,'monotonic',side_effect=lambda:self.clock):b.write_serial()
  self.command(b,115200);self.service(b);self.clock+=100*11/9600+.001;self.service(b)
  self.assertEqual(self.port.events,[],'USB settle must not be hidden behind the longer wire budget')
  self.clock+=.04;self.service(b);self.assertEqual(self.port.events,[('configure',115200)])
 def test_unsupported_rate_reconfigures_previous_rate_before_nonfatal_failure(self):
  self.port.fail_rates={921600};b=self.bridge();self.command(b);self.service(b);self.clock+=.1;self.service(b)
  self.assertEqual(self.port.events,[('configure',921600),('configure',115200)])
  self.assertTrue(b.running);self.assertEqual(b.current_baud,115200)
  event=self.events(b)[-1];self.assertEqual(event['id'],'baud-1');self.assertFalse(event['ok']);self.assertEqual(event['baud'],115200)
 def test_failed_rollback_stops_channel_instead_of_releasing_queued_writes(self):
  self.port.fail_rates={921600,115200};b=self.bridge();self.command(b);self.service(b);self.clock+=.1;self.service(b)
  self.assertFalse(b.running);self.assertNotEqual(b.exit_code,0)
  self.assertEqual([e['type'] for e in self.events(b)],['baud_result','error'])
  self.assertIn('uncertain',self.events(b)[0]['message'].lower())
 def test_driver_drain_timeout_fails_closed_without_changing_rate(self):
  b=self.bridge();self.port.out_waiting=1;self.command(b,timeout_ms=50);self.clock+=.06;self.service(b)
  self.assertFalse(b.running);self.assertEqual(self.port.events,[])
  self.assertNotEqual(b.exit_code,0);self.assertFalse(self.events(b)[0]['ok'])
 def test_writes_during_switch_are_rejected_and_stop_remains_immediate(self):
  b=self.bridge();self.command(b)
  with self.assertRaises(ValueError):b.command({'type':'write','id':'late','data':'YQ=='})
  b.command({'type':'stop'});self.assertFalse(b.running);self.assertEqual(self.port.events,[])
 def test_restore_purges_driver_bytes_before_reconfiguring_default(self):
  b=self.bridge();self.command(b);self.service(b);self.clock+=.1;self.service(b);self.port.events.clear()
  self.port.out_waiting=100;b.stop();b.restore_default()
  self.assertEqual(self.port.events,[('purge',),('configure',115200)])
  self.assertEqual(b.current_baud,115200);self.assertEqual(b.default_baud,115200)
  b.restore_default();self.assertEqual(len(self.port.events),2)
 def test_uncertain_rollback_still_attempts_purge_and_default_on_shutdown(self):
  self.port.fail_rates={921600,115200};b=self.bridge();self.command(b);self.service(b);self.clock+=.1;self.service(b)
  self.assertFalse(b.running);self.port.events.clear();self.port.fail_rates.clear();b.restore_default()
  self.assertEqual(self.port.events,[('purge',),('configure',115200)])
  self.assertEqual(b.current_baud,115200)
 def test_drain_timeout_purges_driver_queue_even_if_default_rate_never_changed(self):
  b=self.bridge();self.port.out_waiting=10;self.command(b,timeout_ms=1);self.clock+=.002;self.service(b);b.restore_default()
  self.assertIn(('purge',),self.port.events);self.assertEqual(self.port.out_waiting,0)
 def test_failed_driver_purge_prevents_shutdown_rate_change(self):
  b=self.bridge();self.command(b);self.service(b);self.clock+=.1;self.service(b);self.port.events.clear();self.port.reset_error=True
  b.stop();b.restore_default();self.assertEqual(self.port.events,[('purge',)])
  self.assertEqual(b.current_baud,921600)
 def test_hardware_or_software_flow_control_rejects_remote_rate_change(self):
  for field in ['rtscts','xonxoff','dsrdtr']:
   port=Port();setattr(port,field,True);self.port=port;b=self.bridge()
   self.command(b);self.service(b)
   self.assertTrue(b.running);self.assertEqual(port.events,[]);self.assertFalse(self.events(b)[-1]['ok'])
 def test_malformed_controls_fail_before_uart_access(self):
  for change in [{'baud':True},{'baud':49},{'baud':4000001},{'id':'bad\nframe'},{'timeout_ms':True},{'timeout_ms':5001},{'extra':1}]:
   b=self.bridge()
   with self.subTest(change=change),self.assertRaises(ValueError):self.command(b,**change)
  self.assertEqual(self.port.events,[])

class LocalBaudPtyTests(unittest.TestCase):
 def setUp(self):
  self.master,self.observer=os.openpty();self.path=os.ttyname(self.observer);self.child=None;self.buffer=bytearray()
 def tearDown(self):
  if self.child:
   if self.child.poll() is None:self.child.kill();self.child.wait(timeout=3)
   for f in [self.child.stdin,self.child.stdout,self.child.stderr]:
    if not f.closed:f.close()
  os.close(self.master);os.close(self.observer)
 def start(self):
  self.child=subprocess.Popen([sys.executable,str(HELPER),'--port',self.path,'--baud','115200','--allow-remote-baud'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
  first=self.event();self.assertEqual(first['type'],'ready',first)
 def send(self,event):self.child.stdin.write(json.dumps(event).encode()+b'\n');self.child.stdin.flush()
 def event(self):
  end=time.monotonic()+3
  while b'\n' not in self.buffer:
   remaining=end-time.monotonic();self.assertGreater(remaining,0)
   self.assertTrue(select.select([self.child.stdout],[],[],remaining)[0])
   chunk=os.read(self.child.stdout.fileno(),65536)
   if not chunk:self.fail('Child exited: '+self.child.stderr.read().decode())
   self.buffer.extend(chunk)
  line,_,rest=self.buffer.partition(b'\n');self.buffer[:]=rest;return json.loads(line)
 def test_real_pty_changes_without_reopen_and_eof_restores_default(self):
  self.start();self.send({'type':'set_baud','id':'pty-baud','baud':9600,'timeout_ms':5000})
  event=self.event();self.assertEqual(event,{'type':'baud_result','id':'pty-baud','ok':True,'baud':9600})
  self.assertEqual(termios.tcgetattr(self.observer)[4:6],[termios.B9600,termios.B9600])
  self.child.stdin.close();self.assertEqual(self.child.wait(timeout=1),0)
  self.assertEqual(termios.tcgetattr(self.observer)[4:6],[termios.B115200,termios.B115200])
 def test_stop_under_backpressure_during_pending_switch_does_not_wait_for_drain(self):
  self.start();self.send({'type':'write','id':'large','data':base64.b64encode(b'x'*1048576).decode()});self.assertEqual(self.event()['type'],'tx')
  self.send({'type':'set_baud','id':'draining','baud':9600,'timeout_ms':5000});self.send({'type':'stop'})
  self.assertEqual(self.child.wait(timeout=.8),0)
