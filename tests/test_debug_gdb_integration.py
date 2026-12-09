"""Real ARM GDB/MI integration against a loopback-only simulated RSP target.

No pyOCD, USB enumeration, physical probe, or target MCU is used. The minimal
stub is intentionally limited to the packets exercised by these tests.
"""
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HELPERS = Path(__file__).resolve().parents[1] / 'helpers'
GDB = Path(os.environ.get('SERIALBRIDGE_TEST_GDB', str(Path.home()/'.local/share/serialbridge/toolchain/bin/arm-none-eabi-gdb')))
GCC = GDB.with_name('arm-none-eabi-gcc')


def arm_target_xml():
    regs = [(f'r{i}', 'uint32') for i in range(13)] + [('sp', 'data_ptr'), ('lr', 'code_ptr'), ('pc', 'code_ptr'), ('xpsr', 'uint32')]
    body = ''.join(f'<reg name="{name}" bitsize="32" type="{kind}" regnum="{i}"/>' for i, (name, kind) in enumerate(regs))
    return ('<?xml version="1.0"?><!DOCTYPE target SYSTEM "gdb-target.dtd">'
            '<target version="1.0"><architecture>arm</architecture>'
            '<feature name="org.gnu.gdb.arm.m-profile">'+body+'</feature></target>').encode('ascii')


class FakeArmRsp:
    """Small reusable M-profile RSP target; changes affect only Python memory."""
    def __init__(self):
        self.listener = socket.socket()
        self.listener.bind(('127.0.0.1', 0))
        self.listener.listen(1)
        self.listener.settimeout(0.1)
        self.port = self.listener.getsockname()[1]
        self.connection = None
        self.closed = threading.Event()
        self.packets = []
        self.errors = []
        self.running = False
        self.breakpoints = set()
        self.registers = [0x12345678] + list(range(1, 13)) + [0x20000700, 0xffffffff, 0x100, 0x01000000]
        self.flash = bytearray(b'\xff'*0x4800)
        self.flash[0:8] = struct.pack('<II', 0x20000800, 0x101)
        self.flash[0x100:0x108] = bytes.fromhex('00bf00bf00bffbe7')
        self.ram = bytearray(bytes(range(256))*8)
        self.xml = arm_target_xml()
        self.thread = threading.Thread(target=self._serve, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.close()

    def close(self):
        self.closed.set()
        if self.connection is not None:
            try:self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:pass
            self.connection.close()
        self.listener.close()
        if self.thread.is_alive():self.thread.join(timeout=2)

    @staticmethod
    def _packet(payload):
        if isinstance(payload, str):payload=payload.encode('ascii')
        escaped=bytearray()
        for value in payload:
            if value in b'$#}*':escaped.extend((ord('}'), value^0x20))
            else:escaped.append(value)
        return b'$'+escaped+b'#'+f'{sum(escaped)&255:02x}'.encode('ascii')

    @staticmethod
    def _unescape(payload):
        result=bytearray();escaped=False
        for value in payload:
            if escaped:result.append(value^0x20);escaped=False
            elif value==ord('}'):escaped=True
            else:result.append(value)
        return bytes(result)

    def _serve(self):
        try:
            while not self.closed.is_set():
                try:self.connection,_=self.listener.accept();break
                except socket.timeout:continue
            if self.connection is None:return
            self.connection.settimeout(0.1)
            data=bytearray()
            while not self.closed.is_set():
                try:chunk=self.connection.recv(65536)
                except socket.timeout:continue
                if not chunk:return
                data.extend(chunk)
                while data:
                    if data[0] in b'+-':del data[0];continue
                    if data[0]==3:
                        del data[0];self.packets.append('interrupt');self.running=False
                        self.connection.sendall(self._packet('T02thread:1;'));continue
                    if data[0]!=ord('$'):raise AssertionError(f'unexpected RSP prefix {data[0]}')
                    index=data.find(b'#')
                    if index<0 or len(data)<index+3:break
                    body=bytes(data[1:index]);checksum=int(bytes(data[index+1:index+3]),16)
                    del data[:index+3]
                    if sum(body)&255 != checksum:
                        self.connection.sendall(b'-');continue
                    command=self._unescape(body).decode('ascii')
                    self.packets.append(command)
                    response=self._reply(command)
                    self.connection.sendall(b'+')
                    if response is not None:self.connection.sendall(self._packet(response))
        except (ConnectionResetError, BrokenPipeError):
            pass  # The owned GDB process may close without a detach packet.
        except (OSError, AssertionError, ValueError) as error:
            if not self.closed.is_set():self.errors.append(str(error))

    def _reply(self, command):
        if command.startswith('qSupported'):
            return 'PacketSize=4000;qXfer:features:read+;hwbreak+;vContSupported+'
        if command.startswith('qXfer:features:read:target.xml:'):
            offset,length=(int(item,16) for item in command.rsplit(':',1)[1].split(','))
            content=self.xml[offset:offset+length]
            return (b'l' if offset+length>=len(self.xml) else b'm')+content
        if command=='?':return 'T05thread:1;'
        if command=='g':return b''.join(struct.pack('<I',r) for r in self.registers).hex()
        if command.startswith('p'):
            index=int(command[1:],16)
            return struct.pack('<I',self.registers[index]).hex() if index<len(self.registers) else 'xxxxxxxx'
        if command.startswith('m'):
            address,length=(int(item,16) for item in command[1:].split(','))
            if 0<=address and address+length<=len(self.flash):return self.flash[address:address+length].hex()
            offset=address-0x20000000
            if 0<=offset and offset+length<=len(self.ram):return self.ram[offset:offset+length].hex()
            return 'E01'
        if command.startswith(('Z1,','z1,')):
            address=int(command.split(',')[1],16)
            if command.startswith('Z'):self.breakpoints.add(address)
            else:self.breakpoints.discard(address)
            return 'OK'
        if command.startswith(('Z','z','M','X','P','G')):return 'E01'
        if command=='vCont?':return 'vCont;c;s'
        if command.startswith(('vCont;s','s')):
            self.running=False;self.registers[15]+=2
            return 'T05thread:1;'
        if command.startswith(('vCont;c','c')):
            self.running=True
            return None
        if command.startswith('vCont;t'):
            self.running=False
            return 'T02thread:1;'
        if command.startswith('H') or command.startswith('T'):return 'OK'
        if command=='qC':return 'QC1'
        if command.startswith('qAttached'):return '1'
        if command=='qfThreadInfo':return 'm1'
        if command=='qsThreadInfo':return 'l'
        if command.startswith('qThreadExtraInfo'):return b'Loopback ARM test target'.hex()
        if command=='qOffsets':return 'Text=0;Data=0;Bss=0'
        if command.startswith('qSymbol'):return 'OK'
        if command.startswith('D'):return 'OK'
        return ''


def build_fixture_elf(root):
    """Build only a tiny symbol-bearing ELF; never run it on hardware."""
    source=root/'fixture.S'
    source.write_text('.syntax unified\n.cpu cortex-m0plus\n.thumb\n.text\n.global main\n.type main,%function\n.thumb_func\nmain:\n nop\n nop\n nop\n b main\n.size main,.-main\n')
    result=subprocess.run([str(GCC),'-nostdlib','-mcpu=cortex-m0plus','-mthumb','-g',
                           '-Wl,-Ttext=0x100,--entry=main',str(source),'-o',str(root/'firmware.elf')],
                          capture_output=True,text=True,timeout=10)
    if result.returncode:raise AssertionError(result.stderr)


@unittest.skipUnless(GDB.is_file() and GCC.is_file(), 'optional real ARM GDB/GCC toolchain is not installed')
class RealGdbMiIntegrationTests(unittest.TestCase):
    def test_real_mi_engine_connects_reads_breaks_continues_interrupts_and_steps(self):
        # Import only the product MI engine. Its pyOCD backend remains unused.
        sys.path.insert(0,str(HELPERS))
        try:
            from debug_worker import _run_gdb
            with tempfile.TemporaryDirectory() as directory, FakeArmRsp() as target:
                root=Path(directory);build_fixture_elf(root)
                actions=[{'op':'registers'}, {'op':'read_memory','address':0x20000000,'length':8},
                         {'op':'breakpoint','address':0x104}, {'op':'continue','wait_ms':100},
                         {'op':'step','count':1,'wait_ms':1000}]
                try:results=_run_gdb(GDB,root,target.port,actions,time.monotonic()+20)
                except Exception as error:
                    raise AssertionError(f'{error}; RSP tail={target.packets[-30:]}; stub errors={target.errors}') from error
                self.assertEqual([r['op'] for r in results],[a['op'] for a in actions])
                records='\n'.join(str(record) for result in results for record in result['records'])
                self.assertIn('0x12345678',records)
                self.assertIn('0001020304050607',records)
                self.assertNotIn('^error',records)
                self.assertTrue(results[3]['interrupted'])
                self.assertTrue(any(p.startswith('qXfer:features:read:target.xml:') for p in target.packets))
                self.assertTrue(any(p.startswith('Z1,104,') for p in target.packets))
                self.assertIn('interrupt',target.packets)
                self.assertTrue(any(p.startswith(('vCont;s','s')) for p in target.packets))
                self.assertFalse(any(p.startswith(('M','X','P','G','Z0,')) for p in target.packets))
                self.assertFalse(target.running,'batch must leave simulated target halted')
                self.assertEqual(target.errors,[])
        finally:sys.path.remove(str(HELPERS))
