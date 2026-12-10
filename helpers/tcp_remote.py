#!/usr/bin/env python3
"""Verify an SSH reverse TCP listener and retain it only while control is alive."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import select
import signal
import sys
import time


def emit(frame):
    print(json.dumps(frame,ensure_ascii=False,separators=(',',':')),flush=True)


def check_listener_binding(port,proc_root=Path('/proc/net')):
    addresses=[]
    found_proc=False
    for name,size in [('tcp',4),('tcp6',16)]:
        source=Path(proc_root)/name
        if not source.exists():continue
        found_proc=True
        for line in source.read_text().splitlines():
            fields=line.split()
            if len(fields)<4 or fields[3]!='0A':continue
            encoded,_,port_text=fields[1].rpartition(':')
            if int(port_text,16)!=port:continue
            raw=bytes.fromhex(encoded)
            if len(raw)!=size:raise ValueError('远端监听地址无效')
            if sys.byteorder=='little':raw=b''.join(raw[i:i+4][::-1] for i in range(0,size,4))
            address=ipaddress.ip_address(raw)
            if isinstance(address,ipaddress.IPv6Address) and address.ipv4_mapped:address=address.ipv4_mapped
            if str(address) not in {'127.0.0.1','::1'}:raise ValueError('SSH 监听已暴露到回环之外，TCP 通道已拒绝启动')
            if str(address) not in addresses:addresses.append(str(address))
    if not found_proc:raise ValueError('TCP 映射需要 Linux 远端以核对实际监听范围')
    if '127.0.0.1' not in addresses:raise ValueError('未能核对请求的 127.0.0.1 TCP 监听端口')
    return addresses


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port',type=int,required=True)
    parser.add_argument('--lease-seconds',type=float,default=10)
    args=parser.parse_args()
    if not 1024<=args.port<=65535:raise ValueError('远端端口应为 1024–65535')
    if not .05<=args.lease_seconds<=60:raise ValueError('控制连接保留时间无效')
    running=[True]
    def stop(*_):running[0]=False
    for name in ['SIGTERM','SIGINT','SIGHUP']:
        if hasattr(signal,name):signal.signal(getattr(signal,name),stop)
    addresses=check_listener_binding(args.port)
    emit({'type':'ready','port':args.port,'addresses':addresses})
    last_heartbeat=time.monotonic();buffer=bytearray()
    while running[0] and time.monotonic()-last_heartbeat<args.lease_seconds:
        if not select.select([sys.stdin],[],[],min(.05,args.lease_seconds))[0]:continue
        chunk=os.read(sys.stdin.fileno(),4096)
        if not chunk:return 0
        buffer.extend(chunk)
        if len(buffer)>8192:raise ValueError('TCP 控制帧超过上限')
        while b'\n' in buffer:
            line,_,rest=buffer.partition(b'\n');buffer=bytearray(rest)
            frame=json.loads(line)
            if not isinstance(frame,dict):raise ValueError('TCP 控制协议无效')
            if frame.get('type')=='stop':return 0
            # The shared process owner sends its disconnected boundary before
            # stop/EOF; it is also an explicit request to close this tunnel.
            if frame.get('type')=='state' and frame.get('connected') is False:return 0
            if frame.get('type')!='heartbeat':raise ValueError('TCP 控制命令无效')
            last_heartbeat=time.monotonic()
    return 0


if __name__=='__main__':
    try:raise SystemExit(main())
    except Exception as error:
        emit({'type':'error','message':str(error)[:500]});raise SystemExit(1)
