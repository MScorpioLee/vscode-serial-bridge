#!/usr/bin/env python3
"""Keep one private NAS bridge alive while its authenticated SSH controller lives."""
import argparse
import base64
import codecs
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import re
import select
import signal
import stat
import sys
import tempfile
import time

def emit(data):print(json.dumps(data,ensure_ascii=False,separators=(',',':')),flush=True)

def check_loopback(port,proc_root=Path('/proc/net')):
    addresses=[]
    for name,size in [('tcp',4),('tcp6',16)]:
        source=Path(proc_root)/name
        if not source.exists():continue
        for line in source.read_text().splitlines():
            fields=line.split()
            if len(fields)<4 or fields[3]!='0A':continue
            address,_,encoded=fields[1].rpartition(':')
            if int(encoded,16)!=port:continue
            raw=bytes.fromhex(address)
            if len(raw)!=size:raise ValueError('转发监听地址无效')
            if sys.byteorder=='little':raw=b''.join(raw[i:i+4][::-1] for i in range(0,size,4))
            ip=ipaddress.ip_address(raw)
            if isinstance(ip,ipaddress.IPv6Address) and ip.ipv4_mapped:ip=ip.ipv4_mapped
            if not ip.is_loopback:raise ValueError('SSH 将接口暴露到回环之外，已拒绝启动')
            addresses.append(str(ip))
    if not addresses:raise ValueError('未能验证 SSH 实际监听范围')
    return addresses

def atomic(path,data):
    if path.exists() or path.is_symlink():
        info=path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid():raise ValueError('运行文件身份无效')
    descriptor,temp=tempfile.mkstemp(dir=path.parent,prefix='.'+path.name)
    try:
        os.fchmod(descriptor,0o600)
        with os.fdopen(descriptor,'w') as out:out.write(data)
        os.replace(temp,path)
    finally:
        if os.path.exists(temp):os.unlink(temp)

def main():
    running=[True]
    def stop(*_):running[0]=False
    for name in ['SIGTERM','SIGINT','SIGHUP']:
        if hasattr(signal,name):signal.signal(getattr(signal,name),stop)
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,required=True);args=parser.parse_args()
    if not 1024<=args.port<=65535:raise ValueError('端口无效')
    directory=Path.home()/'.local/share/tuya-debug'
    directory.mkdir(parents=True,exist_ok=True,mode=0o700)
    info=directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid!=os.getuid():raise ValueError('运行目录身份无效')
    directory.chmod(0o700)
    lock_path=directory/'bridge.lock'
    lock_fd=os.open(lock_path,os.O_RDWR|os.O_CREAT|getattr(os,'O_NOFOLLOW',0),0o600)
    lock=os.fdopen(lock_fd,'w')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    source=base64.b64decode(CLIENT_SOURCE_B64,validate=True)
    compile(source,'tuyactl.py','exec')
    atomic(directory/'tuyactl.py',source.decode())
    if not select.select([sys.stdin],[],[],8)[0]:raise ValueError('连接设置超时')
    raw=sys.stdin.buffer.readline(8193)
    if len(raw)>8192 or not raw.endswith(b'\n'):raise ValueError('连接设置无效')
    setup=json.loads(raw)
    if setup.get('type')!='setup' or not re.fullmatch('[0-9a-f]{64}',setup.get('token','')):raise ValueError('调用凭据无效')
    check_loopback(args.port)
    session=directory/'session.json';status=directory/'status.json'
    value={'url':f'http://127.0.0.1:{args.port}/rpc','token':setup['token']}
    atomic(session,json.dumps(value))
    emit({'type':'ready','client':str(directory/'tuyactl.py'),'status':str(status)})
    last=time.monotonic();last_write=0;log_path='';binding_id='';tail=None;identity=None;position=0;decoder=codecs.getincrementaldecoder('utf8')('replace');last_error=''
    try:
        while running[0] and time.monotonic()-last<10:
            if select.select([sys.stdin],[],[],0.25)[0]:
                raw=sys.stdin.buffer.readline(8193)
                if not raw:break
                if len(raw)>8192 or not raw.endswith(b'\n'):raise ValueError('控制帧过大')
                command=json.loads(raw)
                if command.get('type')=='stop':break
                if command.get('type')=='heartbeat':last=time.monotonic()
                elif command.get('type')=='tail':
                    candidate=command.get('path','')
                    if candidate and (not isinstance(candidate,str) or not candidate.startswith('/') or len(candidate)>4096 or any(c in candidate for c in '\x00\n\r')):raise ValueError('日志路径无效')
                    binding_id=str(command.get('bindingId',''))[:100]
                    log_path=candidate;identity=None;position=0;last_error='';decoder=codecs.getincrementaldecoder('utf8')('replace')
                    if tail:tail.close();tail=None
            now=time.monotonic()
            if now-last_write>=1:
                os.utime(session,None);atomic(status,json.dumps({'running':True,'last_seen':time.time(),'client':str(directory/'tuyactl.py'),'serialPath':log_path}));last_write=now
            if log_path:
                try:
                    current=os.stat(log_path,follow_symlinks=False)
                    if not stat.S_ISREG(current.st_mode):raise ValueError('日志不是普通文件')
                    marker=(current.st_dev,current.st_ino)
                    if marker!=identity or current.st_size<position:
                        if tail:tail.close()
                        descriptor=os.open(log_path,os.O_RDONLY|getattr(os,'O_NOFOLLOW',0))
                        tail=os.fdopen(descriptor,'rb');identity=marker;position=max(0,current.st_size-32768);tail.seek(position);decoder=codecs.getincrementaldecoder('utf8')('replace')
                        emit({'type':'serial_boundary','path':log_path,'bindingId':binding_id})
                    chunk=tail.read(16384)
                    if chunk:
                        position+=len(chunk);text=decoder.decode(chunk)
                        if text:emit({'type':'serial','path':log_path,'text':text,'bindingId':binding_id})
                    last_error=''
                except Exception as error:
                    message=str(error)[:400]
                    if message!=last_error:emit({'type':'serial_error','message':message,'bindingId':binding_id});last_error=message
    finally:
        if tail:tail.close()
        session.unlink(missing_ok=True)
        atomic(status,json.dumps({'running':False,'last_seen':time.time()}))
        lock.close()

if __name__=='__main__':
    try:main()
    except Exception as error:
        emit({'type':'error','message':str(error)[:500]});sys.exit(1)
