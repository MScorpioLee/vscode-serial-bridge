#!/usr/bin/env python3
"""A loopback-only service. A channel start never opens a physical probe."""
import argparse
from datetime import datetime, timezone
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import select
import selectors
import signal
import socket
import socketserver
import stat
import subprocess
import sys
import threading
import time
import uuid
from probe_lock import ProbeLock
from flash_client import asset_limits,ARTIFACTS,HEX,ProtocolError,digest,recv_exact,recv_json,send_json
from local_flash_remote import atomic_bytes
from local_runtime import private_directory


def atomic_json(path,value):
    temp=path.with_name('.'+path.name+'.tmp')
    fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        with os.fdopen(fd,'w') as f:json.dump(value,f,ensure_ascii=False);f.flush();os.fsync(f.fileno())
        os.replace(temp,path)
    finally:temp.unlink(missing_ok=True)


_PROCESS_STOP_LOCK=threading.Lock()

def stop_process(process):
    with _PROCESS_STOP_LOCK:_stop_process(process)

def _stop_process(process):
    # A native debugger may outlive a failed/exited Python worker. The process
    # group remains ours until every descendant exits, even after its leader.
    try:os.killpg(process.pid,signal.SIGTERM)
    except ProcessLookupError:return
    if process.poll() is None:
        try:process.wait(timeout=1)
        except subprocess.TimeoutExpired:pass
    try:os.killpg(process.pid,signal.SIGKILL)
    except ProcessLookupError:pass
    if process.poll() is None:process.wait(timeout=2)


class FlashServer(socketserver.ThreadingTCPServer):
    daemon_threads=True
    allow_reuse_address=False
    def __init__(self,address,*,uid,driver,job_root,worker_script=None,debug_worker_script=None,generic_worker_script=None,probe_lock_dir=None,event_sink=None):
        if address[0]!='127.0.0.1':raise ValueError('Local flash only listens on loopback')
        self.uid,self.driver=uid,driver
        self.token=secrets.token_hex(32)
        self.job_root=Path(job_root)
        self.job_root.mkdir(mode=0o700,parents=True,exist_ok=True)
        info=self.job_root.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid!=os.geteuid():raise ValueError('Job directory must be owned and not a symlink')
        self.job_root.chmod(0o700)
        self.worker_script=worker_script or Path(__file__).with_name('flash_worker.py')
        self.debug_worker_script=debug_worker_script or Path(__file__).with_name('debug_worker.py')
        self.generic_worker_script=generic_worker_script or Path(__file__).with_name('generic_worker.py')
        self.job_lock=threading.Lock();self.stopping=threading.Event();self.active_job=None
        self.connections=set();self.connection_lock=threading.Lock()
        self.children=set();self.child_lock=threading.Lock()
        self.last_heartbeat=time.monotonic();self.controller_started=False
        self.event_sink=event_sink;self.event_lock=threading.Lock()
        self.probe_lock=ProbeLock(uid,driver,probe_lock_dir).acquire()
        try:super().__init__(address,FlashHandler)
        except BaseException:
            self.probe_lock.close();raise
    def emit(self,event):
        if self.event_sink is not None:
            with self.event_lock:self.event_sink(event)
    def server_close(self):
        self.stopping.set()
        with self.child_lock:children=list(self.children)
        with self.connection_lock:connections=list(self.connections)
        for connection in connections:
            try:connection.shutdown(socket.SHUT_RDWR)
            except OSError:pass
        for child in children:stop_process(child)
        # Give terminal records a bounded opportunity to reach disk. Fetch can
        # recover retained jobs even if the parent is forcibly killed first.
        if self.job_lock.acquire(timeout=.5):self.job_lock.release()
        super().server_close()
        self.probe_lock.close()


class FlashHandler(socketserver.BaseRequestHandler):
    def setup(self):
        with self.server.connection_lock:self.server.connections.add(self.request)
    def finish(self):
        with self.server.connection_lock:self.server.connections.discard(self.request)
    def handle(self):
        self.request.settimeout(10)
        try:
            if self.server.stopping.is_set():raise ValueError('Controller is stopping')
            header=recv_json(self.request)
            token=header.get('token')
            if not isinstance(token,str) or not HEX.fullmatch(token) or not hmac.compare_digest(token,self.server.token):
                raise ValueError('Local flash authentication failed')
            operation=header.get('op')
            if operation=='hello':
                send_json(self.request,{'type':'hello','protocol':1,'uid':self.server.uid,'driver':self.server.driver,'busy':self.server.job_lock.locked()})
            elif operation=='submit':self.submit(header)
            elif operation=='fetch':self.fetch(header.get('job_id'))
            else:raise ValueError('Unsupported local flash operation')
        except (OSError,ValueError,KeyError,TypeError,ProtocolError) as e:
            try:send_json(self.request,{'type':'error','message':str(e)[:2000]})
            except (OSError,ProtocolError):pass
    def assets(self,header):
        records=header.get('assets')
        request=header.get('request')
        limits=asset_limits(request)
        timeout=request.get('timeout',180)
        if type(timeout) is not int or not 10<=timeout<=600:raise ValueError('Invalid job timeout')
        if not isinstance(records,list) or len(records)!=len(limits):raise ValueError('Invalid job assets')
        for record,name in zip(records,limits):
            if (not isinstance(record,dict) or record.get('name')!=name or type(record.get('size')) is not int
                    or not 0<record['size']<=limits[name] or not isinstance(record.get('sha256'),str)
                    or not HEX.fullmatch(record['sha256'])):raise ValueError('Invalid asset name, size or hash')
        return request,records
    def submit(self,header):
        request,records=self.assets(header)
        if not self.server.job_lock.acquire(blocking=False):raise ValueError('The selected probe already has a programming job')
        job=None
        try:
            if self.server.stopping.is_set():raise ValueError('Controller is stopping')
            job=self.server.job_root/uuid.uuid4().hex;job.mkdir(mode=0o700);self.server.active_job=job.name
            send_json(self.request,{'type':'upload'})
            upload_deadline=time.monotonic()+30
            for record in records:
                data=recv_exact(self.request,record['size'],upload_deadline)
                if digest(data)!=record['sha256']:raise ValueError('Uploaded asset checksum mismatch')
                fd=os.open(job/record['name'],os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
                with os.fdopen(fd,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno())
            atomic_json(job/'request.json',request)
            atomic_json(job/'owner.json',{'uid':self.server.uid,'driver':self.server.driver})
            send_json(self.request,{'type':'accepted','job_id':job.name})
            result=self.run_job(job,request)
            self.transfer(job,result)
        except (OSError,ValueError,KeyError,TypeError,ProtocolError) as error:
            if job is not None and not (job/'result.json').exists():atomic_json(job/'result.json',{'state':'failed','message':str(error)[:2000]})
            raise
        finally:
            self.server.active_job=None;self.server.job_lock.release()
    def run_job(self,job,request):
        worker=self.server.generic_worker_script if request.get('profile_kind')=='generic' else self.server.debug_worker_script if request['operation']=='debug' or request.get('debug_materials') else self.server.worker_script
        command=[sys.executable,'-u',str(worker),'--request',str(job/'request.json'),'--job-dir',str(job),'--uid',self.server.uid,'--driver',self.server.driver,'--probe-lock-fd',str(self.server.probe_lock.fd)]
        # Shutdown must see every spawned worker, including one whose Popen
        # constructor has not returned yet. Never spawn after stopping begins.
        with self.server.child_lock:
            if self.server.stopping.is_set():raise ProtocolError('Controller is stopping')
            process=subprocess.Popen(command,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,stdin=subprocess.DEVNULL,start_new_session=True,pass_fds=(self.server.probe_lock.fd,))
            self.server.children.add(process)
        selector=None
        started=time.monotonic();last_sent=started;buffer=bytearray();result=None;failure=None
        log=job/'log.txt'
        try:
            selector=selectors.DefaultSelector()
            selector.register(process.stdout,selectors.EVENT_READ)
            log_fd=os.open(log,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
            with os.fdopen(log_fd,'wb') as logfile:
                while True:
                    if self.server.stopping.is_set():raise ProtocolError('Controller disconnected; target operation was not retried')
                    if time.monotonic()-started>request.get('timeout',180):raise ProtocolError('Local job deadline expired')
                    readable,_,_=select.select([self.request],[],[],0)
                    if readable:
                        data=self.request.recv(1,socket.MSG_PEEK)
                        if not data:raise ProtocolError('NAS client disconnected; target operation was not retried')
                        raise ProtocolError('Unexpected client input during target operation')
                    for key,_ in selector.select(.1):
                        chunk=os.read(key.fileobj.fileno(),65536)
                        if not chunk:
                            selector.unregister(key.fileobj)
                            continue
                        if logfile.tell()+len(chunk)<=4*1024*1024:logfile.write(chunk);logfile.flush()
                        buffer.extend(chunk)
                        if len(buffer)>128*1024:raise ProtocolError('Worker output exceeded its limit')
                        while b'\n' in buffer:
                            line,_,remaining=buffer.partition(b'\n');buffer[:]=remaining
                            try:event=json.loads(line)
                            except (ValueError,UnicodeDecodeError):continue
                            if not isinstance(event,dict):continue
                            if event.get('type')=='result':result=event.get('result')
                            elif event.get('type')=='progress':
                                self.server.emit({'type':'job','job_id':job.name,'message':event.get('message','Local flash job in progress')})
                                send_json(self.request,event);last_sent=time.monotonic()
                            elif event.get('type')=='error':failure=event.get('message','Worker failed')
                    if time.monotonic()-last_sent>=1:
                        send_json(self.request,{'type':'heartbeat','job_id':job.name});last_sent=time.monotonic()
                    if process.poll() is not None and not selector.get_map():break
            if process.returncode or not isinstance(result,dict):
                final={'state':'failed','message':failure or 'Worker did not return a verified result'}
            elif request['operation']=='validate' and result.get('validated') is True:
                final={**result,'state':'validated','job_id':job.name,'hardware_programmed':False}
            elif request['operation']=='flash' and (result.get('verified') is True or result.get('result')=='flash_verified'):
                final={**result,'state':'succeeded','job_id':job.name,'hardware_programmed':True}
            elif request['operation']=='debug' and result.get('debugged') is True and result.get('verified') is True and result.get('flash_unchanged') is True:
                final={**result,'state':'debugged','job_id':job.name,'hardware_programmed':False}
            else:final={'state':'failed','message':'Worker result did not confirm the requested operation'}
        except (OSError,ValueError,ProtocolError) as error:
            stop_process(process)
            final={'state':'indeterminate' if request['operation'] in {'flash','debug'} else 'failed','job_id':job.name,'message':str(error)[:2000],'automatic_retry':False}
        finally:
            stop_process(process)
            if selector is not None:selector.close()
            process.stdout.close()
            with self.server.child_lock:self.server.children.discard(process)
        atomic_json(job/'result.json',final)
        self.server.emit({'type':'job','job_id':job.name,'message':'Local flash job '+final['state']+' · '+job.name})
        return final
    def transfer(self,job,result):
        contents={}
        for name,limit in ARTIFACTS.items():
            path=job/name
            if not path.exists():continue
            info=path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_size>limit:raise ValueError('Unsafe result artifact')
            contents[name]=path.read_bytes()
        send_json(self.request,{'type':'complete','job_id':job.name,'result':result,'artifacts':[{'name':name,'size':len(raw),'sha256':digest(raw)} for name,raw in contents.items()]})
        previous_timeout=self.request.gettimeout();self.request.settimeout(120)
        try:
            for data in contents.values():self.request.sendall(data)
        finally:self.request.settimeout(previous_timeout)
    def fetch(self,identifier):
        if not isinstance(identifier,str) or not re.fullmatch(r'[0-9a-f]{32}',identifier):raise ValueError('Invalid job identity')
        job=self.server.job_root/identifier
        if job.is_symlink() or not job.is_dir():raise ValueError('Retained job not found')
        owner=json.loads((job/'owner.json').read_text())
        if owner!={'uid':self.server.uid,'driver':self.server.driver}:raise ValueError('Job belongs to a different probe channel')
        path=job/'result.json'
        if not path.exists():
            if self.server.active_job==identifier:raise ValueError('Job is still running')
            # The service owns this probe's process-shared lock. A previous
            # service may have died between preserving the backup and result.
            # This path only recovers files and never starts a worker.
            request_path=job/'request.json'
            if request_path.is_symlink() or not request_path.is_file():raise ValueError('Retained request not found')
            request=json.loads(request_path.read_text())
            if request.get('operation') not in {'flash','validate','debug'}:raise ValueError('Invalid retained request')
            atomic_json(path,{'state':'indeterminate' if request['operation'] in {'flash','debug'} else 'failed',
                'job_id':identifier,'automatic_retry':False,'message':'Previous controller exited before a terminal result was saved; retained artifacts only'})
        if not path.is_file() or path.is_symlink():raise ValueError('Unsafe retained result')
        self.transfer(job,json.loads(path.read_text()))


class LocalClientStatus:
    def __init__(self, directory, session, server):
        if not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', session):
            raise ValueError('Invalid local flash session')
        self.path=private_directory(directory)/f'local-flash-{session}.status.json'
        self.session=session
        self.server=server
        self.lock=threading.Lock()
        # A session path already issued to a client cannot be assigned to a new service.
        os.close(os.open(self.path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600))

    def write(self,connected):
        server=self.server
        with self.lock:
            if connected and server.stopping.is_set():return
            value={'kind':'flash','connected':connected,'probe_uid':server.uid,'driver':server.driver,
                   'port':f'127.0.0.1:{server.server_address[1]}','session':self.session,
                   'last_seen':datetime.now(timezone.utc).isoformat(timespec='milliseconds'),
                   'capability_token':server.token if connected else None}
            atomic_bytes(self.path,json.dumps(value).encode())


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--uid',required=True);parser.add_argument('--driver',choices=['cmsisdap','jlink'],required=True)
    parser.add_argument('--job-root',type=Path,default=Path.home()/'.local/share/serialbridge/flash-jobs')
    parser.add_argument('--local-status-dir',type=Path)
    parser.add_argument('--local-session')
    args=parser.parse_args();os.umask(0o077)
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}',args.uid):parser.error('Invalid probe identity')
    if (args.local_status_dir is None) != (args.local_session is None):parser.error('A local status directory requires a local session and vice versa')
    with FlashServer(('127.0.0.1',0),uid=args.uid,driver=args.driver,job_root=args.job_root,event_sink=lambda event: print(json.dumps(event),flush=True)) as server:
        port=server.server_address[1]
        status=LocalClientStatus(args.local_status_dir,args.local_session,server) if args.local_status_dir is not None else None
        def write_status(connected):
            if status is not None:status.write(connected)
        def stop(*_):server.stopping.set()
        signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
        def controller():
            try:
                while True:
                    line=sys.stdin.buffer.readline(8193)
                    if not line or len(line)>8192 or not line.endswith(b'\n'):break
                    try:message=json.loads(line)
                    except ValueError:break
                    if not isinstance(message,dict) or message.get('type')=='stop':break
                    if message.get('type')=='heartbeat':
                        server.last_heartbeat=time.monotonic();server.controller_started=True
                        write_status(True)
                    elif message.get('type')!='state':break
            except (OSError,ValueError) as error:
                server.emit({'type':'error','message':str(error)[:2000]})
            finally:server.stopping.set()
        def lease():
            while not server.stopping.wait(.2):
                if time.monotonic()-server.last_heartbeat>(8 if server.controller_started else 30):server.stopping.set()
            server.shutdown()
        ready={'type':'ready','uid':args.uid,'driver':args.driver,'port':port}
        if status is None:ready['token']=server.token
        else:ready.update(status=str(status.path),session=status.session)
        write_status(True)
        threading.Thread(target=controller,daemon=True).start()
        threading.Thread(target=lease,daemon=True).start()
        server.emit(ready)
        try:server.serve_forever(poll_interval=.1)
        finally:write_status(False)
    return 0

if __name__=='__main__':raise SystemExit(main())
