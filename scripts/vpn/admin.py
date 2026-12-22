#!/usr/bin/env python3
"""Root-owned, socket-activated, bounded VPN management API. Never executes uploaded scripts."""
import fcntl,ipaddress,json,os,pathlib,subprocess,sys,tempfile,re
from prepare import normalize
ROOT=pathlib.Path('/etc/donut-vpn')
SLOTS=range(1,6)
TARGET=ROOT/'owned-server.json'
LIMIT=65536

def public_ipv4(value):
    a=ipaddress.IPv4Address(value)
    if not a.is_global or a.is_multicast or a.is_reserved:
        raise ValueError('Server must resolve to public unicast IPv4 addresses.')
    return str(a)

def resolve_host(host):
    if not isinstance(host,str) or not 1<=len(host)<=253:
        raise ValueError('Enter a valid hostname or public IPv4 address.')
    try: addr=ipaddress.IPv4Address(host)
    except ipaddress.AddressValueError: addr=None
    if addr is not None:return [public_ipv4(addr)]
    if not re.fullmatch(r'(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.?',host):
        raise ValueError('Enter a fully qualified domain name or public IPv4 address.')
    try:
        result=subprocess.run(['/usr/bin/getent','ahostsv4',host],capture_output=True,text=True,timeout=5)
        if result.returncode:raise ValueError('Cannot resolve server domain. Check DNS and try again.')
        addrs=sorted({public_ipv4(line.split()[0]) for line in result.stdout.splitlines() if line.strip()},key=ipaddress.IPv4Address)
    except subprocess.TimeoutExpired:raise ValueError('Server DNS lookup timed out. Try again.') from None
    if not 1<=len(addrs)<=16:raise ValueError('Server domain must resolve to 1–16 public IPv4 addresses.')
    return addrs

def endpoint(data):
    result={};cache={}
    for edition in ('java','bedrock'):
        entry=data[edition];host=entry['host'];port=entry['port']
        if type(port) is not int or not 1<=port<=65535:raise ValueError('Enter a valid server port.')
        if not isinstance(host,str):raise ValueError('Invalid server hostname.')
        if host not in cache:cache[host]=resolve_host(host)
        result[edition]={'host':host,'port':port,'addresses':cache[host]}
    return result

def credentials(username,password):
    for value in (username,password):
        if not isinstance(value,str) or not 1<=len(value.encode('utf-8'))<=512 or any(ord(c)<33 or ord(c)>126 for c in value):
            raise ValueError('Enter both OpenVPN credentials, without whitespace or line breaks.')
    return username+'\n'+password+'\n'

def write(path,data,mode=0o600):
    fd,name=tempfile.mkstemp(dir=path.parent,prefix='.upload-')
    try:
        with os.fdopen(fd,'w') as file:
            os.fchmod(file.fileno(),mode);file.write(data);file.flush();os.fsync(file.fileno())
        os.replace(name,path)
    finally:
        if os.path.exists(name):os.unlink(name)

def system(*args):
    p=subprocess.run(['/usr/bin/systemctl',*args],capture_output=True,text=True,timeout=18,env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LANG':'C'})
    if p.returncode:raise ValueError('System service operation failed. Check the VPN service journal on the VPS.')
    return p.stdout.strip()

def units(slot):return [f'dmvpn-{kind}@{slot}.service' for kind in ('worker','openvpn','net')]
def state(unit):return system('show','-p','ActiveState','--value',unit)
def stopped(slot):return all(state(u) in ('inactive','failed') for u in units(slot))
def configured(slot):
    d=ROOT/f'slot{slot}'
    return all((d/name).is_file() for name in ('client.ovpn','auth.txt'))
def targets():return json.loads(TARGET.read_text()) if TARGET.exists() else {}
def dispatch(req):
    op=req.get('op')
    if op=='status':
        return {'targets':targets(),'slots':[{'slot':s,'configured':configured(s),'state':state(units(s)[0]),'tunnelState':state(units(s)[1]),'networkState':state(units(s)[2])} for s in SLOTS]}
    if op=='targets':
        if req.get('owned') is not True:raise ValueError('Confirm that you have permission to use automated clients on both endpoints.')
        new=endpoint(req['settings'])
        if new==targets():return {'changed':False}
        if not all(stopped(s) for s in SLOTS):raise ValueError('Disconnect all five VPN workers before changing server addresses or ports.')
        write(TARGET,json.dumps(new,indent=2)+'\n',0o644);return {'changed':True}
    slot=req.get('slot')
    if type(slot) is not int or slot not in SLOTS:raise ValueError('Invalid VPN slot.')
    if op=='upload':
        # Validate everything before writing. Root-only original profile is normalized again at startup.
        profile=req['profile']
        try:normalize(profile)
        except (ValueError,TypeError,AttributeError,UnicodeError):raise ValueError('Unsupported OpenVPN profile. Use a trusted IPv4 client configuration with inline CA and no executable hooks.') from None
        auth=credentials(req['username'],req['password'])
        if not stopped(slot):raise ValueError('Disconnect this VPN slot before replacing its profile.')
        directory=ROOT/f'slot{slot}'
        write(directory/'client.ovpn',profile);write(directory/'auth.txt',auth)
        return {'saved':True}
    if op=='connect':
        if not targets():raise ValueError('Save authorized server settings first.')
        if not configured(slot):raise ValueError('Upload a VPN configuration and credentials first.')
        worker,tunnel,network=units(slot)
        # Start both units explicitly: a running worker does not start a failed tunnel.
        for unit in (network,tunnel,worker):
            if state(unit)=='failed':system('reset-failed',unit)
        system('enable',worker);system('start','--no-block',tunnel);system('start','--no-block',worker);return {'requested':True}
    if op=='disconnect':
        # Disable the worker before stopping; network teardown also stops dependent services.
        system('disable',units(slot)[0]);system('stop','--no-block',*units(slot));return {'requested':True}
    raise ValueError('Unsupported management operation.')

def main():
    try:
        raw=sys.stdin.buffer.readline(LIMIT+1)
        if len(raw)>LIMIT or not raw.endswith(b'\n'):raise ValueError('Invalid or oversized request.')
        req=json.loads(raw)
        if not isinstance(req,dict):raise ValueError('Invalid request.')
        with open('/run/donut-vpn-admin.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB);result=dispatch(req)
        out={'ok':True,'value':result}
    except BlockingIOError:out={'ok':False,'error':'Another VPN management operation is running. Try again.'}
    except (KeyError,TypeError,ValueError,UnicodeError,subprocess.TimeoutExpired) as exc:
        # Do not reflect uploaded configuration lines, credentials or raw parser input.
        msg=str(exc) if type(exc) is ValueError and not isinstance(exc,(json.JSONDecodeError,UnicodeError)) else 'Invalid VPN management request or service timeout.'
        if 'does not appear to be' in msg or 'invalid literal' in msg:msg='Invalid VPN endpoint or port.'
        out={'ok':False,'error':msg[:240]}
    except Exception:out={'ok':False,'error':'VPN management service error. Check service status.'}
    print(json.dumps(out),flush=True)
if __name__=='__main__':main()
