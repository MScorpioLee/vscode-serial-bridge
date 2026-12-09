#!/usr/bin/env python3
"""Private NAS client for a live Tuya Debug extension session."""
import argparse
import json
import os
from pathlib import Path
import stat
import sys
import time
import urllib.request
from urllib.parse import urlsplit

def load_config(path):
    path=Path(path)
    info=path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_mode&0o077:
        raise ValueError('调用配置权限无效，请在 VS Code 重新连接远端')
    if time.time()-info.st_mtime>12:
        raise ValueError('连接已过期，请在 VS Code 重新连接远端')
    data=json.loads(path.read_text())
    parsed=urlsplit(data.get('url',''))
    if parsed.scheme!='http' or parsed.hostname!='127.0.0.1' or not parsed.port or parsed.path!='/rpc' or parsed.username or parsed.query:
        raise ValueError('调用地址不是受限本机端点')
    token=data.get('token','')
    if len(token)!=64 or any(c not in '0123456789abcdef' for c in token):
        raise ValueError('调用凭据无效')
    return data

def parse_value(value):
    def invalid(_):raise ValueError('不支持非有限数值')
    return json.loads(value,parse_constant=invalid)

def invoke(config_path,op,args=None):
    config=load_config(config_path)
    body=json.dumps({'op':op,'args':args or {}},allow_nan=False).encode()
    req=urllib.request.Request(config['url'],data=body,headers={'Authorization':'Bearer '+config['token'],'Content-Type':'application/json'})
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req,timeout=20) as response:
            raw=response.read(2*1024*1024+1)
    except urllib.error.HTTPError as error:
        raw=error.read(65536)
        try:message=json.loads(raw).get('error','调用失败')
        except Exception:message='调用失败'
        raise ValueError(message) from None
    if len(raw)>2*1024*1024:raise ValueError('响应超过上限')
    result=json.loads(raw)
    if not result.get('ok'):raise ValueError(result.get('error','调用失败'))
    return result['result']

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config',default=str(Path(__file__).with_name('session.json')))
    parser.add_argument('operation',choices=['status','homes','devices','schema','get','set','events','serial'])
    parser.add_argument('--device',default='')
    parser.add_argument('--code')
    parser.add_argument('--value')
    parser.add_argument('--since',type=int,default=0)
    parser.add_argument('--follow',action='store_true')
    parser.add_argument('--duration',type=float,default=60)
    args=parser.parse_args()
    payload={'deviceId':args.device} if args.device else {}
    if args.operation=='set':
        if args.code is None or args.value is None:parser.error('set 需要 --code 和 JSON --value')
        payload.update(code=args.code,value=parse_value(args.value))
    if args.follow and args.operation not in ['events','serial']:parser.error('--follow 只支持 events 或 serial')
    if not 0<args.duration<=3600:parser.error('--duration 应在 0–3600 秒内')
    deadline=time.monotonic()+args.duration
    while True:
        if args.operation in ['events','serial']:payload['after']=args.since
        result=invoke(args.config,args.operation,payload)
        if args.follow:
            if result.get('gap'):print(json.dumps({'source':'system','message':'显示历史已截断，请读取完整 NAS 串口日志'},ensure_ascii=False),flush=True)
            for event in result.get('events',[]):print(json.dumps(event,ensure_ascii=False),flush=True)
            args.since=result.get('next',args.since)
        else:print(json.dumps(result,ensure_ascii=False,indent=2),flush=True)
        if not args.follow or time.monotonic()>=deadline:break
        time.sleep(0.5)

if __name__=='__main__':
    try:main()
    except KeyboardInterrupt:pass
    except Exception as error:
        print(json.dumps({'ok':False,'error':str(error)},ensure_ascii=False),file=sys.stderr)
        sys.exit(1)
