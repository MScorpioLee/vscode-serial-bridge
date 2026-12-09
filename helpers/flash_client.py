#!/usr/bin/env python3
"""NAS CLI for guarded chip-configured flashing and Mac-local GDB batch debugging."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import struct
import sys
import time
import uuid

MAX_HEADER=128*1024
TARGETS=['hc32f002c4pb','hc32f002c4pz','hc32f002d4pb','hc32f002d4pz']
ASSETS={'image.bin':0x4400,'device.pack':32*1024*1024,'manifest.json':1024*1024}
DEBUG_ASSETS={**ASSETS,'firmware.elf':16*1024*1024}

def asset_limits(request):
    if not isinstance(request,dict) or request.get('operation') not in {'validate','flash','debug'}:raise ValueError('Invalid job operation')
    if 'debug_materials' in request and type(request['debug_materials']) is not bool:raise ValueError('Invalid debug materials flag')
    if request['operation']=='flash' and request.get('debug_materials'):raise ValueError('Programming uses the guarded flash runner')
    kind=request.get('profile_kind')
    if kind is not None and kind!='generic':raise ValueError('Unsupported chip profile kind')
    if kind=='generic':
        if type(request.get('has_pack')) is not bool:raise ValueError('Generic jobs must explicitly declare pack usage')
        limits={'image.bin':16*1024*1024,'manifest.json':1024*1024,'chip-profile.json':64*1024}
        if request['has_pack']:limits['device.pack']=32*1024*1024
        if request['operation']=='debug' or request.get('debug_materials'):limits['firmware.elf']=16*1024*1024
        return limits
    return DEBUG_ASSETS if request['operation']=='debug' or request.get('debug_materials') else ASSETS
ARTIFACTS={'preflash.bin':32*1024*1024,'chip-profile.json':64*1024,'report.json':1024*1024,'result.json':1024*1024,'log.txt':4*1024*1024}
HEX=re.compile(r'[0-9a-f]{64}\Z')

class ProtocolError(RuntimeError):
    pass

def recv_exact(connection,size,deadline=None):
    previous=connection.gettimeout()
    deadline=deadline if deadline is not None else time.monotonic()+(previous if previous is not None else 10)
    chunks=[]
    try:
        while size:
            remaining=deadline-time.monotonic()
            if remaining<=0:raise ProtocolError('Protocol read deadline expired')
            connection.settimeout(min(previous,remaining) if previous is not None else remaining)
            block=connection.recv(min(size,65536))
            if not block:raise ProtocolError('Connection closed before the complete response; no automatic programming retry')
            chunks.append(block);size-=len(block)
        return b''.join(chunks)
    finally:
        connection.settimeout(previous)

def recv_json(connection):
    size=struct.unpack('!I',recv_exact(connection,4))[0]
    if not 1<=size<=MAX_HEADER:raise ProtocolError('Protocol frame is too large or empty')
    try:value=json.loads(recv_exact(connection,size))
    except (ValueError,UnicodeDecodeError) as error:raise ProtocolError('Invalid protocol JSON') from error
    if not isinstance(value,dict):raise ProtocolError('Protocol frame must be an object')
    return value

def send_json(connection,value):
    raw=json.dumps(value,separators=(',',':'),allow_nan=False).encode()
    if not 1<=len(raw)<=MAX_HEADER:raise ProtocolError('Protocol frame is too large')
    connection.sendall(struct.pack('!I',len(raw))+raw)

def digest(data):return hashlib.sha256(data).hexdigest()

def private_json(path):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as f:
        info=os.fstat(f.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.geteuid() or info.st_mode&0o077:
            raise ValueError('Status must be a private regular file owned by this user')
        raw=f.read(MAX_HEADER+1)
    if len(raw)>MAX_HEADER:raise ValueError('Status is too large')
    value=json.loads(raw)
    if not isinstance(value,dict):raise ValueError('Invalid status')
    return value

def connection_details(status):
    if status.get('kind')!='flash' or status.get('connected') is not True:raise ValueError('Local flash channel is offline')
    last=datetime.fromisoformat(status['last_seen'])
    age=(datetime.now(timezone.utc)-last).total_seconds()
    if not -5<=age<=10:raise ValueError('Local flash channel heartbeat is stale')
    match=re.fullmatch(r'127\.0\.0\.1:(\d+)',status.get('port',''))
    token=status.get('capability_token','')
    if not match or not HEX.fullmatch(token):raise ValueError('Invalid local flash endpoint or capability')
    port=int(match[1])
    if not 1024<=port<=65535:raise ValueError('Invalid local flash endpoint')
    return port,token

def checked_asset(path,maximum):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as f:
        if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):raise ValueError('Artifact must be a regular file')
        raw=f.read(maximum+1)
    if not raw or len(raw)>maximum:raise ValueError('Artifact is empty or exceeds its size limit')
    return raw

def verify_sources(project,manifest):
    sources=manifest.get('source_sha256')
    if not isinstance(sources,dict) or not sources:raise ValueError('Manifest has no source verification records')
    for name,want in sources.items():
        if not isinstance(name,str) or not name or '\\' in name:raise ValueError('Invalid source record')
        relative=Path(name)
        if relative.is_absolute() or any(part in {'.','..'} for part in relative.parts):raise ValueError('Unsafe source path')
        source=project/relative
        if not source.resolve(strict=True).is_relative_to(project):raise ValueError('Source is outside the project')
        if not isinstance(want,str) or not HEX.fullmatch(want):raise ValueError('Invalid source hash')
        if digest(checked_asset(source,16*1024*1024))!=want:raise ValueError('Stale source: '+name)

def _profile_flash(profile):
    def integer(value):
        if isinstance(value,str) and re.fullmatch(r'0x[0-9a-fA-F]{1,8}',value):value=int(value,16)
        if type(value) is not int or not 0<=value<=0xffffffff:raise ValueError('Invalid chip Flash geometry')
        return value
    if not isinstance(profile,dict) or type(profile.get('schema')) is not int or profile.get('schema')!=1:raise ValueError('Invalid chip profile schema')
    target=profile.get('target')
    if not isinstance(target,str) or not re.fullmatch(r'[a-z0-9][a-z0-9_.-]{0,127}',target):raise ValueError('Invalid chip target')
    ranges=profile.get('flash')
    if not isinstance(ranges,list) or not 1<=len(ranges)<=16:raise ValueError('Invalid chip Flash regions')
    regions=[]
    for item in ranges:
        if not isinstance(item,dict):raise ValueError('Invalid chip Flash region')
        start,length=integer(item.get('start')),integer(item.get('length'))
        if not length or start+length>0x100000000:raise ValueError('Invalid chip Flash range')
        regions.append({'start':start,'length':length})
    regions.sort(key=lambda r:r['start']);total=0;previous_end=-1
    for region in regions:
        if region['start']<previous_end:raise ValueError('Overlapping chip Flash regions')
        region['offset']=total;total+=region['length'];previous_end=region['start']+region['length']
    if not 1<=total<=32*1024*1024:raise ValueError('Chip backup exceeds size bounds')
    return regions,total

def prepare_generic_request(args):
    if args.project is None or args.image is None or args.manifest is None:raise ValueError('Generic chip jobs require --project, --image and --manifest')
    project=args.project.resolve(strict=True)
    if not project.is_dir():raise ValueError('Project directory not found')
    profile_raw=checked_asset(args.chip_config,64*1024);profile=json.loads(profile_raw);_profile_flash(profile)
    target=profile['target']
    if args.device is not None and args.device.lower()!=target:raise ValueError('Explicit device does not match chip target')
    image=checked_asset(args.image,16*1024*1024);manifest_raw=checked_asset(args.manifest,1024*1024);manifest=json.loads(manifest_raw)
    if not isinstance(manifest,dict):raise ValueError('Firmware manifest must be an object')
    binary=manifest.get('files',{}).get('bin',{})
    if not isinstance(binary,dict) or binary.get('sha256')!=digest(image):raise ValueError('Image does not match the manifest')
    for key in ('bytes','size'):
        if key in binary and (type(binary[key]) is not int or binary[key]!=len(image)):raise ValueError('Image size does not match manifest')
    verify_sources(project,manifest)
    request={'operation':'validate' if args.check else 'debug' if args.debug else 'flash','profile_kind':'generic','target':target,'has_pack':args.pack is not None,
             'frequency':args.frequency,'timeout':args.timeout,'image_sha256':digest(image),'manifest_sha256':digest(manifest_raw),
             'chip_profile_sha256':digest(profile_raw),'source_manifest_verified':True}
    assets={'image.bin':image,'manifest.json':manifest_raw,'chip-profile.json':profile_raw}
    if args.pack is not None:
        pack=checked_asset(args.pack,32*1024*1024);assets['device.pack']=pack;request['pack_sha256']=digest(pack)
    if args.debug or args.elf is not None:
        if args.program:raise ValueError('--elf is only available for debug/check')
        elf=checked_asset(args.elf or args.image.with_suffix('.elf'),16*1024*1024)
        record=manifest.get('files',{}).get('elf',{})
        if not isinstance(record,dict) or record.get('sha256')!=digest(elf):raise ValueError('ELF does not match the manifest')
        for key in ('bytes','size'):
            if key in record and (type(record[key]) is not int or record[key]!=len(elf)):raise ValueError('ELF size does not match manifest')
        request.update({'debug_materials':True,'elf_sha256':digest(elf)});assets['firmware.elf']=elf
    if args.debug and args.actions is None:raise ValueError('--debug requires --actions')
    if args.actions is not None:
        if not (args.debug or args.check and args.elf is not None):raise ValueError('--actions requires --debug or --check --elf')
        actions=json.loads(checked_asset(args.actions,64*1024))
        if not isinstance(actions,list) or not 1<=len(actions)<=32 or not all(isinstance(a,dict) for a in actions):raise ValueError('Debug actions must be a nonempty array of at most32 objects')
        request['actions']=actions
    return request,assets

def prepare_request(args):
    if args.chip_config is not None:return prepare_generic_request(args)
    if args.device is not None and args.device not in TARGETS:raise ValueError('This device requires a --chip-config profile')
    if args.project is None or args.device is None:raise ValueError('--project and --device are required for check/program')
    project=args.project.resolve(strict=True)
    if not project.is_dir():raise ValueError('Project directory not found')
    base=project/'output'/args.version
    if args.board!='devboard':base/=args.board
    base/=args.profile
    image=args.image or base/f'hc32f002_single_valve_{args.profile}_{args.version}.bin'
    manifest_path=args.manifest or base/'manifest.json'
    pack=args.pack or project/'vendor/packs/HDSC.HC32F002.1.1.1.pack'
    assets={'image.bin':checked_asset(image,ASSETS['image.bin']),
            'device.pack':checked_asset(pack,ASSETS['device.pack']),
            'manifest.json':checked_asset(manifest_path,ASSETS['manifest.json'])}
    manifest=json.loads(assets['manifest.json'])
    if (manifest.get('board')!=args.board or manifest.get('profile')!=args.profile
            or manifest.get('files',{}).get('bin',{}).get('sha256')!=digest(assets['image.bin'])):
        raise ValueError('Image/board/profile does not match the manifest')
    verify_sources(project,manifest)
    request={'operation':'validate' if args.check else 'debug' if args.debug else 'flash','target':args.device,'frequency':args.frequency,
             'board':args.board,'profile':args.profile,'image_sha256':digest(assets['image.bin']),
             'pack_sha256':digest(assets['device.pack']),'manifest_sha256':digest(assets['manifest.json']),
             'timeout':args.timeout,'source_manifest_verified':True}
    if args.actions is not None and not (args.debug or args.check):raise ValueError('--actions is only available for debug/check')
    if args.debug and args.actions is None:raise ValueError('--debug requires an --actions JSON file')
    if args.debug or args.elf is not None:
        if args.program:raise ValueError('--elf is only available for debug/check')
        elf=args.elf or image.with_suffix('.elf')
        data=checked_asset(elf,DEBUG_ASSETS['firmware.elf'])
        record=manifest.get('files',{}).get('elf',{})
        if not isinstance(record,dict) or record.get('sha256')!=digest(data):raise ValueError('ELF does not match the manifest')
        for size_field in ('bytes','size'):
            if size_field in record and (type(record[size_field]) is not int or record[size_field]!=len(data)):raise ValueError('ELF size does not match the manifest')
        assets['firmware.elf']=data;request.update({'debug_materials':True,'elf_sha256':digest(data)})
        if args.actions is not None:
            actions=json.loads(checked_asset(args.actions,64*1024))
            if not isinstance(actions,list) or not 1<=len(actions)<=32 or not all(isinstance(a,dict) for a in actions):raise ValueError('Debug actions must be a nonempty JSON array of at most32 objects')
            request['actions']=actions
    elif args.actions is not None:raise ValueError('--check --actions requires --elf')
    return request,assets

def receive_artifacts(connection,frame,output):
    records=frame.get('artifacts',[])
    if not isinstance(records,list) or len(records)>len(ARTIFACTS):raise ProtocolError('Invalid result artifact list')
    seen=set()
    for item in records:
        name=item.get('name');size=item.get('size');sha=item.get('sha256')
        if (name not in ARTIFACTS or name in seen or type(size) is not int or not 0<=size<=ARTIFACTS[name]
                or not isinstance(sha,str) or not HEX.fullmatch(sha)):
            raise ProtocolError('Invalid result artifact')
        seen.add(name);data=recv_exact(connection,size,time.monotonic()+max(10,min(120,size/65536+5)))
        if digest(data)!=sha:raise ProtocolError('Result artifact checksum mismatch')
        path=output/name
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno())

def validate_completion(result,output,request=None):
    if not isinstance(result,dict):raise ProtocolError('Invalid completion record')
    state=result.get('state')
    if state not in {'validated','succeeded','debugged','failed','indeterminate'}:raise ProtocolError('Unknown completion state')
    if request is not None:
        if state in {'validated','succeeded','debugged'} and result.get('image_sha256')!=request['image_sha256']:
            raise ProtocolError('Completion does not match the submitted image')
        expected={'validate':'validated','flash':'succeeded','debug':'debugged'}[request['operation']]
        if state in {'validated','succeeded','debugged'} and state!=expected:raise ProtocolError('Completion does not match the requested operation')
        if request.get('elf_sha256') and state in {'validated','debugged'} and result.get('elf_sha256')!=request['elf_sha256']:raise ProtocolError('Completion does not match the submitted ELF')
    generic=result.get('profile_kind')=='generic'
    if state in {'validated','succeeded','debugged'}:
        if request is not None and request.get('profile_kind')=='generic' and not generic:raise ProtocolError('Generic job returned an unbound profile')
        if generic:
            try:
                raw=checked_asset(output/'chip-profile.json',64*1024);profile=json.loads(raw)
                regions,backup_bytes=_profile_flash(profile)
            except (OSError,ValueError,TypeError) as error:raise ProtocolError('Returned chip profile is missing or invalid') from error
            if digest(raw)!=result.get('chip_profile_sha256') or result.get('target')!=profile['target']:raise ProtocolError('Returned chip profile does not match the result')
            if request is not None and request.get('chip_profile_sha256')!=result.get('chip_profile_sha256'):raise ProtocolError('Completion does not match the submitted chip profile')
            if state in {'succeeded','debugged'} and (result.get('backup_regions')!=regions or result.get('backup_bytes')!=backup_bytes):raise ProtocolError('Backup layout does not match the configured Flash regions')
    if state=='validated' and (result.get('validated') is not True or result.get('hardware_programmed') is not False):
        raise ProtocolError('Invalid check-only completion')
    if state=='debugged' and (result.get('debugged') is not True or result.get('hardware_programmed') is not False or result.get('flash_unchanged') is not True):raise ProtocolError('Debug operation did not preserve Flash')
    if state in {'succeeded','debugged'}:
        if not all(result.get(k) is True for k in ['verified','full_readback_matches','boot_journal_preserved_during_flash']):
            raise ProtocolError('Programming checks did not all pass')
        backup=output/'preflash.bin'
        if not backup.is_file() or backup.is_symlink():raise ProtocolError('Complete preflash backup was not returned')
        raw=backup.read_bytes()
        if len(raw)!=(backup_bytes if generic else 0x4800) or digest(raw)!=result.get('backup_sha256'):
            raise ProtocolError('Returned preflash backup is incomplete or mismatched')
    return result

def transact(status,request,assets,output):
    port,token=connection_details(status)
    output.mkdir(mode=0o700,parents=True,exist_ok=False)
    deadline=time.monotonic()+request.get('timeout',180)+30
    with socket.create_connection(('127.0.0.1',port),timeout=8) as connection:
        connection.settimeout(10)
        header={'op':'submit','token':token,'request':request,'assets':[
            {'name':name,'size':len(assets[name]),'sha256':digest(assets[name])} for name in asset_limits(request)]}
        send_json(connection,header)
        ready=recv_json(connection)
        if ready.get('type')!='upload':raise ProtocolError(ready.get('message','Request refused'))
        for name in asset_limits(request):connection.sendall(assets[name])
        while True:
            if time.monotonic()>deadline:raise ProtocolError('Local flash deadline expired; no automatic retry')
            connection.settimeout(min(10,max(.1,deadline-time.monotonic())))
            event=recv_json(connection)
            if event.get('type')=='accepted':
                job_id=event.get('job_id')
                if not isinstance(job_id,str) or not re.fullmatch(r'[0-9a-f]{32}',job_id):raise ProtocolError('Invalid job identity')
                (output/'request-receipt.json').write_text(json.dumps({'job_id':job_id,'operation':request['operation'],'endpoint':status['port']}))
            if event.get('type')=='complete':
                receive_artifacts(connection,event,output)
                return validate_completion(event.get('result',{}),output,request)
            if event.get('type')=='error':raise ProtocolError(event.get('message','Local job failed'))
            print(json.dumps(event,ensure_ascii=False),flush=True)

def fetch(status,job_id,output):
    port,token=connection_details(status)
    output.mkdir(mode=0o700,parents=True,exist_ok=False)
    with socket.create_connection(('127.0.0.1',port),timeout=8) as c:
        c.settimeout(10);send_json(c,{'op':'fetch','token':token,'job_id':job_id})
        event=recv_json(c)
        if event.get('type')!='complete':raise ProtocolError(event.get('message','Fetch refused'))
        receive_artifacts(c,event,output)
        return validate_completion(event.get('result',{}),output)

def parse_args(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--status',type=Path,required=True)
    mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check',action='store_true',help='Validate files and transport without opening the probe')
    mode.add_argument('--program',action='store_true',help='Explicitly program and verify the selected F002')
    mode.add_argument('--debug',action='store_true',help='Run typed debug actions with Mac-local GDB, without programming')
    mode.add_argument('--fetch',metavar='JOB_ID',help='Retrieve retained artifacts, never repeat programming')
    parser.add_argument('--project',type=Path)
    parser.add_argument('--device',help='Explicit target; generic jobs use the chip configuration target')
    parser.add_argument('--chip-config',type=Path,help='Project chip JSON for generic Cortex-M mode')
    parser.add_argument('--board',choices=['devboard','pcb20261130'],default='pcb20261130')
    parser.add_argument('--profile',choices=['sleep38k4_lpuart','run38k4_lpuart','sleep32k_8192','run32k_8192'],default='sleep38k4_lpuart')
    parser.add_argument('--version',default='1.0.0')
    parser.add_argument('--frequency',type=int,default=100000)
    parser.add_argument('--timeout',type=int,default=180)
    parser.add_argument('--image',type=Path);parser.add_argument('--manifest',type=Path);parser.add_argument('--pack',type=Path)
    parser.add_argument('--elf',type=Path,help='Matching ELF for --debug or a check-only validation')
    parser.add_argument('--actions',type=Path,help='JSON array of typed debug actions')
    parser.add_argument('--output',type=Path)
    args=parser.parse_args(argv)
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,39}',args.version):parser.error('Invalid version')
    if not 10000<=args.frequency<=2000000 or not 10<=args.timeout<=600:parser.error('Frequency or timeout out of bounds')
    if args.fetch and not re.fullmatch(r'[0-9a-f]{32}',args.fetch):parser.error('Invalid job identity')
    return args

def main(argv=None):
    os.umask(0o077);args=parse_args(argv)
    try:
        status=private_json(args.status)
        output=args.output or args.status.parent/'flash-results'/uuid.uuid4().hex
        if args.fetch:result=fetch(status,args.fetch,output)
        else:
            request,assets=prepare_request(args);result=transact(status,request,assets,output)
        print(json.dumps({'result':result,'artifacts_directory':str(output)},ensure_ascii=False))
        return 0 if result.get('state') in {'validated','succeeded','debugged'} else 1
    except (OSError,ValueError,KeyError,TypeError,ProtocolError) as error:
        print('Local flash failed: '+str(error)+'; do not automatically retry programming. Use --fetch with the retained job ID.',file=sys.stderr)
        return 1

if __name__=='__main__':raise SystemExit(main())
