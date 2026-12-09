#!/usr/bin/env python3
"""Install a private NAS CLI and maintain one authenticated local-flash channel."""
import argparse
import base64
from datetime import datetime,timezone
import fcntl
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import re
import select
import signal
import socket
import stat
import sys
import tempfile
import time


def emit(value):print(json.dumps(value,separators=(',',':')),flush=True)

def check_listener_binding(port,proc_root='/proc/net'):
    addresses=[]
    for name,size in [('tcp',4),('tcp6',16)]:
        path=Path(proc_root)/name
        if not path.exists():continue
        for row in path.read_text().splitlines():
            fields=row.split()
            if len(fields)<4 or fields[3]!='0A':continue
            address,_,encoded_port=fields[1].rpartition(':')
            if int(encoded_port,16)!=port:continue
            raw=bytes.fromhex(address)
            if len(raw)!=size:raise ValueError('Invalid listener address')
            if sys.byteorder=='little':raw=b''.join(raw[i:i+4][::-1] for i in range(0,size,4))
            ip=ipaddress.ip_address(raw);effective=ip.ipv4_mapped if isinstance(ip,ipaddress.IPv6Address) and ip.ipv4_mapped else ip
            if not effective.is_loopback:raise ValueError('Local flash endpoint is exposed outside loopback')
            addresses.append(str(ip))
    if not addresses:raise ValueError('Cannot verify actual loopback listener')
    return addresses


def atomic_bytes(path,data,mode=0o600):
    if os.path.lexists(path):
        info=path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.geteuid():raise ValueError('Runtime file must be an owned regular file')
    fd,name=tempfile.mkstemp(prefix='.local-flash-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as f:os.fchmod(f.fileno(),mode);f.write(data);f.flush();os.fsync(f.fileno())
        os.replace(name,path)
    finally:
        if os.path.exists(name):os.unlink(name)


class Endpoint:
    def __init__(self,args):
        self.args=args;self.directory=Path(os.path.abspath(os.path.expanduser(args.directory)))
        if self.directory in {Path(self.directory.anchor),Path.home().resolve()}:raise ValueError('Use a dedicated runtime subdirectory')
        self.status=self.directory/f'local-flash-{args.port}.status.json'
        self.log=self.directory/f'local-flash-{args.port}.log';self.client=self.directory/'flash.py'
        self.can_write_status=False;self.lock=None;self.running=True;self.connected=False;self.token=None;self.error=None;self.last_heartbeat_id=None
    def state(self):
        return {'kind':'flash','connected':self.connected,'probe_uid':self.args.uid,'driver':self.args.driver,
                'port':f'127.0.0.1:{self.args.port}','endpoint':f'flash:127.0.0.1:{self.args.port}',
                'client':str(self.client),'log':str(self.log),'capability_token':self.token,
                'last_seen':datetime.now(timezone.utc).isoformat(timespec='milliseconds'),
                'last_heartbeat_id':self.last_heartbeat_id,'last_error':self.error,'pid':os.getpid()}
    def write_status(self):
        if self.lock is not None and self.can_write_status:atomic_bytes(self.status,json.dumps(self.state()).encode())
    def prepare(self):
        self.directory.mkdir(mode=0o700,parents=True,exist_ok=True)
        info=self.directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid!=os.geteuid():raise ValueError('Runtime directory must be owned and not a symlink')
        self.directory.chmod(0o700)
        fd=os.open(self.directory/f'.local-flash-{self.args.port}.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
        try:
            info=os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.geteuid():raise ValueError('Invalid channel lock')
            os.fchmod(fd,0o600);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BaseException:os.close(fd);raise
        self.lock=fd
        # Validate all existing paths before making any of them writable.
        for p in [self.status,self.client,self.log]:
            if os.path.lexists(p):
                info=p.lstat()
                if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.geteuid():raise ValueError('Unsafe local flash runtime path')
        self.can_write_status=True
        source=globals().get('CLIENT_SOURCE_B64')
        if not isinstance(source,str) or len(source)>128*1024:raise ValueError('Missing or oversized NAS CLI payload')
        data=base64.b64decode(source,validate=True)
        compile(data,str(self.client),'exec')
        atomic_bytes(self.client,data)
        self.write_status()
    def setup(self):
        if not select.select([sys.stdin],[],[],8)[0]:raise ValueError('Controller setup timeout')
        raw=sys.stdin.buffer.readline(8193)
        if len(raw)>8192 or not raw.endswith(b'\n'):raise ValueError('Invalid setup frame')
        setup=json.loads(raw)
        if not isinstance(setup,dict) or setup.get('type')!='setup' or not re.fullmatch(r'[0-9a-f]{64}',setup.get('token','')):raise ValueError('Invalid controller capability')
        self.token=setup['token']
    def verify(self):
        spec=importlib.util.spec_from_file_location('serialbridge_flash_client',self.client)
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        with socket.create_connection(('127.0.0.1',self.args.port),timeout=3) as c:
            c.settimeout(3);module.send_json(c,{'op':'hello','token':self.token});value=module.recv_json(c)
        if (value.get('type')!='hello' or value.get('protocol')!=1 or value.get('uid')!=self.args.uid or value.get('driver')!=self.args.driver):raise ValueError('Local flash service identity mismatch')
    def stop(self,*_):self.running=False
    def run(self):
        self.prepare();self.setup();check_listener_binding(self.args.port);self.verify()
        self.connected=True;self.write_status()
        atomic_bytes(self.log,b'Local flash channel ready. Explicit --check or --program is required.\n')
        emit({'type':'ready','uid':self.args.uid,'driver':self.args.driver,'port':f'127.0.0.1:{self.args.port}',
              'endpoint':f'flash:127.0.0.1:{self.args.port}','status':str(self.status),'client':str(self.client),'log':str(self.log)})
        signal.signal(signal.SIGTERM,self.stop);signal.signal(signal.SIGINT,self.stop)
        last=time.monotonic();updated=last;buffer=bytearray()
        while self.running:
            now=time.monotonic()
            if now-last>self.args.lease_seconds:raise ValueError('Controller heartbeat expired; local flash is offline')
            if now-updated>.5:self.write_status();updated=now
            if not select.select([sys.stdin],[],[],.05)[0]:continue
            data=os.read(sys.stdin.fileno(),8193)
            if not data:break
            buffer.extend(data)
            if len(buffer)>8192:raise ValueError('Controller frame too large')
            while b'\n' in buffer:
                line,_,tail=buffer.partition(b'\n');buffer[:]=tail;message=json.loads(line)
                if not isinstance(message,dict):raise ValueError('Invalid controller frame')
                if message.get('type')=='stop':self.stop();break
                if message.get('type')=='heartbeat':
                    identifier=message.get('id')
                    if not isinstance(identifier,str) or len(identifier)>256:raise ValueError('Invalid heartbeat')
                    last=time.monotonic();self.last_heartbeat_id=identifier
                elif message.get('type')!='state':raise ValueError('Controller does not accept hardware commands')
        return 0
    def close(self):
        if self.lock is not None:
            self.connected=False;self.token=None
            try:self.write_status()
            finally:os.close(self.lock);self.lock=None

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory',required=True);parser.add_argument('--port',type=int,required=True)
    parser.add_argument('--uid',required=True);parser.add_argument('--driver',choices=['cmsisdap','jlink'],required=True)
    parser.add_argument('--lease-seconds',type=float,default=8)
    args=parser.parse_args();os.umask(0o077)
    if not 1024<=args.port<=65535 or not .1<=args.lease_seconds<=60 or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}',args.uid):parser.error('Invalid endpoint or probe')
    endpoint=None
    try:endpoint=Endpoint(args);return endpoint.run()
    except Exception as e:
        if endpoint:endpoint.error=str(e)
        emit({'type':'error','message':str(e)[:2000]});return 1
    finally:
        if endpoint:endpoint.close()

if __name__=='__main__':raise SystemExit(main())
