#!/usr/bin/env python3
"""Request acknowledged UART baud overrides through a private NAS control socket."""
import argparse
import json
import os
from pathlib import Path
import re
import socket
import stat
import struct
import sys
import time

MAX_MESSAGE=8192

def rate(value):
    if type(value) is not int or not 50<=value<=4000000:raise ValueError('Baud must be an integer from50 to4000000')
    return value

def read_status(path):
    path=Path(path)
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as f:
        info=os.fstat(f.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.geteuid() or info.st_mode&0o077:raise ValueError('Status must be a private regular file owned by this user')
        raw=f.read(65537)
    if len(raw)>65536:raise ValueError('Status exceeds size bounds')
    value=json.loads(raw)
    if not isinstance(value,dict):raise ValueError('Invalid serial status')
    rate(value.get('baud'));rate(value.get('default_baud'))
    return value

def request(path,operation,baud=None):
    path=Path(path);value=read_status(path)
    if operation=='status':
        result={k:value.get(k) for k in ('connected','baud','default_baud','allow_remote_baud','baud_changing','control_socket','control_client','control_session','last_error')}
        stamp=value.get('updated_at_unix');result['fresh']=type(stamp) in (int,float) and -5<=time.time()-stamp<=5
        return result
    if operation not in {'set_baud','restore'}:raise ValueError('Unsupported serial control operation')
    if operation=='set_baud':rate(baud)
    if value.get('connected') is not True or value.get('allow_remote_baud') is not True:raise ValueError('Remote baud control is disabled or channel is offline')
    now=time.time();stamp=value.get('updated_at_unix')
    if type(stamp) not in (int,float) or not -5<=now-stamp<=5:raise ValueError('Serial channel heartbeat is stale')
    session=value.get('control_session')
    if not isinstance(session,str) or not re.fullmatch(r'[0-9a-f]{32}',session):raise ValueError('Invalid control session')
    endpoint=Path(value.get('control_socket',''))
    suffix='.status.json'
    if not path.name.endswith(suffix):raise ValueError('Unexpected serial status filename')
    expected=path.parent/('.'+path.name[:-len(suffix)]+'.control.sock')
    if not endpoint.is_absolute() or endpoint!=expected.absolute():raise ValueError('Control endpoint is outside this channel runtime')
    info=endpoint.lstat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid!=os.geteuid() or info.st_mode&0o077:raise ValueError('Control endpoint is not an owned private socket')
    body={'session':session,'op':operation}
    if operation=='set_baud':body['baud']=baud
    wanted=baud if operation=='set_baud' else value['default_baud']
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as c:
        c.settimeout(12);c.connect(str(endpoint))
        if hasattr(socket,'SO_PEERCRED'):
            _,uid,_=struct.unpack('3i',c.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
            if uid!=os.geteuid():raise ValueError('Control socket peer does not match current user')
        elif callable(getattr(c,'getpeereid',None)):
            if c.getpeereid()[0]!=os.geteuid():raise ValueError('Control socket peer does not match current user')
        c.sendall(json.dumps(body,separators=(',',':')).encode()+b'\n');raw=bytearray();deadline=time.monotonic()+12
        while b'\n' not in raw:
            remaining=deadline-time.monotonic()
            if remaining<=0:raise RuntimeError('Baud change acknowledgement deadline expired; inspect status before retrying')
            c.settimeout(min(remaining,12));block=c.recv(min(4096,MAX_MESSAGE+1-len(raw)))
            if not block:raise RuntimeError('Control channel closed before an acknowledgement; no automatic retry')
            raw.extend(block)
            if len(raw)>MAX_MESSAGE:raise RuntimeError('Control response exceeds size bounds')
    response=json.loads(raw.split(b'\n',1)[0])
    if not isinstance(response,dict) or response.get('session')!=session:raise RuntimeError('Control session changed; response was not acknowledged')
    if response.get('ok') is not True:raise RuntimeError(str(response.get('message','Baud change was not accepted'))[:1000])
    if response.get('baud')!=wanted or response.get('default_baud')!=value['default_baud']:raise RuntimeError('Driver acknowledgement does not match the requested baud/default')
    return response

def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--status',type=Path,required=True)
    sub=parser.add_subparsers(dest='operation',required=True);sub.add_parser('status');p=sub.add_parser('set-baud');p.add_argument('baud',type=int);sub.add_parser('restore')
    args=parser.parse_args(argv)
    try:
        result=request(args.status,args.operation.replace('-','_'),getattr(args,'baud',None));print(json.dumps(result,ensure_ascii=False));return 0
    except (OSError,ValueError,TypeError,RuntimeError) as error:
        print(json.dumps({'ok':False,'error':str(error),'automatic_retry':False}),file=sys.stderr);return 1

if __name__=='__main__':raise SystemExit(main())
