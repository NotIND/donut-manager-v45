#!/usr/bin/env python3
"""Donut Manager maintenance. Run as the normal Ubuntu installation user."""
import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import ssl
import getpass
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.request import Request, build_opener, HTTPSHandler, ProxyHandler

HOME = Path.home()
SRC = Path(__file__).resolve().parents[1]
APP = HOME / 'donut-manager'
VPN = Path('/etc/donut-vpn')
NODE = APP / '.runtime/node/bin/node'
UNITS = Path('/etc/systemd/system')
DASH = 'donut-manager.service'
SOCKET = 'donut-vpn-admin.socket'
SLOTS = range(1, 6)
BACKUPS = HOME / 'donut-private'
VERSION = '4.5.0'
CODE = ('public','scripts','src','tests','package.json','README.md','TESTING.md',
        'INSTALL_4.5.txt','install.sh','start.sh','.gitignore')
PROFILES = ['owned-server.json'] + [f'slot{i}/{name}' for i in SLOTS for name in ('client.ovpn','auth.txt')]

def require(condition, message):
    if not condition:
        raise ValueError(message)

def run(*args, capture=False, cwd=None):
    result = subprocess.run([str(v) for v in args], cwd=cwd, check=True,
                            stdout=subprocess.PIPE if capture else None)
    return result.stdout

def service(*args):
    run('sudo','systemctl',*args)

def status(unit, flag='is-active'):
    return subprocess.run(['systemctl',flag,'--quiet',unit]).returncode == 0

def worker(i):
    return f'dmvpn-worker@{i}.service'

def root_file(path):
    if path.name not in run('sudo','ls','-1A','--',path.parent,capture=True).decode().splitlines():
        return None
    run('sudo','test','-f',path)
    return run('sudo','cat','--',path,capture=True)

def digest(file):
    h = hashlib.sha256()
    with file.open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):
            h.update(block)
    return h.hexdigest()

def copy_tree(src, dest):
    require(not src.is_symlink(),'Unexpected symbolic link at '+str(src))
    if src.is_dir():
        dest.mkdir(mode=0o700,parents=True,exist_ok=True)
        for child in src.iterdir():
            if child.name in ('__pycache__',) or child.is_socket():
                continue
            copy_tree(child,dest/child.name)
    elif src.is_file():
        dest.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        shutil.copyfile(src,dest)
        dest.chmod(0o700 if src.stat().st_mode & 0o100 else 0o600)
    else:
        raise ValueError('Unsupported file in backup '+str(src))

def seal(folder, info):
    info['files'] = {str(f.relative_to(folder)):digest(f) for f in folder.rglob('*') if f.is_file()}
    (folder/'manifest.json').write_text(json.dumps(info,indent=2))

def verify(folder):
    m = json.loads((folder/'manifest.json').read_text())
    require(m['format']==1 and m['version'] in ('4.2.0','4.3.0','4.4.0',VERSION),'Unsupported backup version.')
    checks = {str(f.relative_to(folder)):digest(f) for f in folder.rglob('*')
              if f.is_file() and f!=folder/'manifest.json'}
    require(m['files']==checks,'Backup file verification failed.')
    require(all(type(i) is int and i in SLOTS for i in m['slots']+m['enabled']),'Invalid worker number.')
    d = json.loads((folder/'data/accounts.json').read_text())
    require(isinstance(d['accounts'],list) and len(d['accounts'])==m['count'],'Account count mismatch.')
    require(len((folder/'data/dashboard-password').read_text().strip())>=24,'Dashboard password missing.')
    cfg=json.loads((folder/'vpn/owned-server.json').read_text())
    require(isinstance(cfg,dict),'VPN endpoint backup is invalid.')
    for i in set(m['slots']+m['enabled']):
        for name in ('client.ovpn','auth.txt'):
            require((folder/f'vpn/slot{i}'/name).is_file(),'Missing configuration for VPN '+str(i))
    return m

def archive(folder,file):
    with tarfile.open(file,'x:gz',dereference=True) as tf:
        for p in folder.rglob('*'):
            if p.is_file():
                tf.add(p,arcname=str(p.relative_to(folder)),recursive=False)
    file.chmod(0o600)

def unpack(file,folder):
    # Extract data as the user. No links, devices, original ownership or permissions.
    with tarfile.open(file,'r:gz') as tf:
        for entry in tf:
            name=PurePosixPath(entry.name)
            require(entry.isfile() and not name.is_absolute() and '..' not in name.parts and
                    name.parts and name.parts[0] in ('manifest.json','vpn','data','code','host','env'),
                    'Unsafe or unexpected archive entry.')
            target=folder/name
            target.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
            with tf.extractfile(entry) as src, target.open('xb') as dest:
                shutil.copyfileobj(src,dest)
            target.chmod(0o700 if entry.mode & 0o100 else 0o600)
    return verify(folder)

def preflight():
    require(APP.is_dir() and not APP.is_symlink() and NODE.is_file(),'Expected ~/donut-manager with the bundled Node runtime.')
    old=json.loads((APP/'package.json').read_text())
    require(old['version'] in ['4.2.0','4.3.0','4.4.0',VERSION],'Requires installed version 4.2, 4.3, 4.4 or 4.5.')
    require((APP/'data/accounts.json').is_file(),'Missing accounts.json. No changes made.')
    require((UNITS/DASH).is_file() and VPN.is_dir(),'Requires an existing systemd installation with isolated VPN workers.')
    return old

def check(old):
    require(SRC!=APP,'Run upgrade from a separate 4.5 extraction.')
    new=json.loads((SRC/'package.json').read_text())
    require(new['version']==VERSION and all(old[k]==new[k] for k in ('dependencies','overrides','engines')),
            'Runtime dependencies differ. No upgrade performed.')
    with tempfile.TemporaryDirectory() as tmp:
        work=Path(tmp)
        for name in CODE:
            copy_tree(SRC/name,work/name)
        run(NODE,'--test',cwd=work)
        (work/'.runtime').symlink_to(APP/'.runtime',target_is_directory=True)
        (work/'node_modules').symlink_to(APP/'node_modules',target_is_directory=True)
        run(NODE,'scripts/check-bedrock.js',cwd=work)
        run(NODE,'scripts/check-java-menu.js',cwd=work)
    print('Application tests and installed codec checks passed.',flush=True)

def snapshot(folder,info):
    copy_tree(APP/'data',folder/'data')
    for name in (*CODE,'package-lock.json','INSTALL_4.4.txt','INSTALL_4.3.txt','INSTALL_4.2.txt'):
        if (APP/name).exists():
            copy_tree(APP/name,folder/'code'/name)
    for f in APP.glob('.env*'):
        if f.is_file(): copy_tree(f,folder/'env'/f.name)
    for name in PROFILES:
        content=root_file(VPN/name)
        if content is not None:
            out=folder/'vpn'/name
            out.parent.mkdir(parents=True,exist_ok=True)
            out.write_bytes(content)
    for path in [UNITS/DASH,UNITS/SOCKET,*UNITS.glob('dmvpn-*@.service'),VPN/'underlay',APP/'.runtime/deps.sha256']:
        if path.is_file():
            copy_tree(path,folder/'host'/path.name)
    seal(folder,info)
    verify(folder)

def install_code(source):
    for name in CODE:
        root=source/name
        if not root.exists(): continue
        for f in root.rglob('*') if root.is_dir() else [root]:
            if f.is_dir(): continue
            require(f.is_file() and not f.is_symlink(),'Invalid release entry.')
            dest=APP/f.relative_to(source)
            require(dest.resolve()==dest and not dest.is_symlink(),'Unexpected link in application path.')
            dest.parent.mkdir(parents=True,exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=dest.parent,delete=False) as temp:
                with f.open('rb') as src: shutil.copyfileobj(src,temp)
            os.chmod(temp.name,0o700 if f.stat().st_mode&0o100 else 0o600)
            os.replace(temp.name,dest)

def verify_live(slots):
    env=run('systemctl','show','-p','Environment','--value',DASH,capture=True).decode().split()
    port=next((v[5:] for v in env if v.startswith('PORT=')),'3000')
    require(port.isdecimal(),'Cannot read configured dashboard port.')
    for _ in range(45):
        try:
            ctx=ssl.create_default_context(cafile=str(APP/'data/tls-cert.pem'))
            client=build_opener(ProxyHandler({}),HTTPSHandler(context=ctx))
            password=(APP/'data/dashboard-password').read_text().strip()
            auth=base64.b64encode(('admin:'+password).encode()).decode()
            req=Request('https://127.0.0.1:'+port+'/api/health',
                        headers={'Authorization':'Basic '+auth,'X-Dashboard-Request':'1'})
            with client.open(req,timeout=2) as r:
                if json.load(r).get('version')==VERSION and all(status(worker(i)) and
                        (APP/f'data/vpn-workers/{i}/rpc.sock').is_socket() for i in slots):
                    print('Verified the 4.5 HTTPS dashboard and worker sockets.')
                    return
        except (OSError,ValueError): pass
        time.sleep(1)
    raise ValueError('Dashboard or worker health check failed. Inspect systemd logs.')

def start(info,legacy=False):
    service('start',SOCKET,DASH,*map(worker,info['slots']))
    if legacy and info['legacyIds']:
        run(NODE,SRC/'scripts/active-profiles.js','resume-legacy',APP/'data',*info['legacyIds'])

def seed(info):
    if info.get('timers') and info['version']=='4.4.0':
        run(NODE,SRC/'scripts/active-profiles.js','seed-timers',APP/'data',json.dumps(info['timers']))
    if info['legacyIds']:
        run(NODE,SRC/'scripts/active-profiles.js','seed',APP/'data',*info['legacyIds'])

def upgrade(folder,info):
    before=APP/'.runtime/deps.sha256'
    oldhash=digest(APP/'package.json')
    try:
        install_code(SRC)
        if before.exists() and before.read_text().strip()==oldhash:
            before.write_text(digest(APP/'package.json')+'\n')
        seed(info)
        service('enable',SOCKET,DASH,*map(worker,info['slots']))
        start(info)
        verify_live(info['slots'])
    except BaseException:
        print('Upgrade failed. Restoring previous code from',folder,flush=True)
        service('stop',DASH,*map(worker,info['slots']))
        install_code(folder/'code')
        for name in CODE:
            root=SRC/name
            for f in root.rglob('*') if root.is_dir() else [root]:
                rel=f.relative_to(SRC)
                dest=APP/rel
                if (f.is_file() and not (folder/'code'/rel).exists() and
                        dest.is_file() and not dest.is_symlink() and dest.resolve()==dest and digest(dest)==digest(f)):
                    dest.unlink()
        if (folder/'host/deps.sha256').exists(): copy_tree(folder/'host/deps.sha256',before)
        # Restore retry records only. Never roll back accounts or renewed auth tokens.
        for i in SLOTS:
            rel=f'data/vpn-workers/{i}/recoverable-sessions.json'
            if (folder/rel).is_file(): copy_tree(folder/rel,APP/rel)
            else: (APP/rel).unlink(missing_ok=True)
        raise

def gpg(source,dest,secret,encrypt=False):
    args=['gpg','--batch','--pinentry-mode','loopback','--no-symkey-cache',
          '--passphrase-fd','0','--output',str(dest)]
    if encrypt: args+=['--s2k-count','65011712','--symmetric']
    else: args+=['--decrypt']
    subprocess.run([*args,str(source)],input=secret.encode()+b'\n',check=True)

def password(confirm=False):
    secret=getpass.getpass('Private backup passphrase: ')
    require(len(secret)>=12,'Use a passphrase of at least 12 characters.')
    if confirm:
        require(secret==getpass.getpass('Confirm backup passphrase: '),'Passphrases did not match.')
    return secret

def export(folder,file,secret):
    require(not file.exists(),'Choose a new backup filename. Existing files are never replaced.')
    with tempfile.TemporaryDirectory(dir=BACKUPS) as tmp:
        tmp=Path(tmp)
        archive(folder,tmp/'backup.tar.gz')
        gpg(tmp/'backup.tar.gz',tmp/'backup.gpg',secret,True)
        gpg(tmp/'backup.gpg',tmp/'check.tar.gz',secret)
        require(digest(tmp/'backup.tar.gz')==digest(tmp/'check.tar.gz'),'Encrypted backup verification failed.')
        unpack(tmp/'check.tar.gz',tmp/'verify')
        with (tmp/'backup.gpg').open('rb') as src, file.open('xb') as dest:
            shutil.copyfileobj(src,dest)
        file.chmod(0o600)
        require(digest(file)==digest(tmp/'backup.gpg'),'Backup write failed.')
    print('Verified encrypted backup',file,flush=True)

def maintenance(action,output=None):
    old=preflight()
    if action in ('check','upgrade'): check(old)
    if action=='check': return
    if action in ('backup','migrate'):
        require(shutil.which('gpg') and output and not output.exists() and output.parent.is_dir(),
                'Install gnupg and choose an unused backup path.')
        require(APP not in output.resolve().parents,'Keep backups outside the application directory.')
        secret=password(True)
    run('sudo','-v')
    slots=[i for i in SLOTS if status(worker(i))]
    info={'format':1,'version':old['version'],'slots':slots,
          'enabled':[i for i in SLOTS if status(worker(i),'is-enabled')],
          'legacyIds':[],'count':len(json.loads((APP/'data/accounts.json').read_text())['accounts'])}
    if old['version']=='4.4.0' and slots:
        info['timers']=json.loads(run(NODE,SRC/'scripts/active-profiles.js','capture-timers',APP/'data',*slots,capture=True))
    if old['version'] in ('4.2.0','4.3.0') and slots:
        info['legacyIds']=json.loads(run(NODE,SRC/'scripts/active-profiles.js','capture',APP/'data',*slots,capture=True))
    folder=Path(tempfile.mkdtemp(prefix='snapshot-',dir=BACKUPS))
    restart=True
    try:
        service('stop',DASH,*map(worker,slots))
        require(not any(status(worker(i)) for i in SLOTS),'A worker is still running. Stop it before backup.')
        snapshot(folder,info)
        print('Verified local snapshot of',info['count'],'profiles in',folder,flush=True)
        if action=='upgrade':
            upgrade(folder,info)
            restart=False
            print('Upgrade complete. Original source and data are in the private snapshot.')
        else:
            export(folder,output,secret)
            if action=='migrate':
                (BACKUPS/'cutover.json').write_text(json.dumps(info))
                service('disable',DASH,SOCKET,*map(worker,sorted(set(info['enabled']+slots))))
                service('stop',SOCKET,*[f'dmvpn-{kind}@{i}.service' for i in SLOTS for kind in ('openvpn','net')])
                restart=False
                print('Old services are stopped and disabled. Keep this host off during cutover.')
            shutil.rmtree(folder)
    finally:
        if restart:
            if action=='migrate':
                service('enable',DASH,SOCKET,*map(worker,info['enabled']))
            start(info,True)

def restore(file):
    require(APP.resolve()==SRC and APP.is_dir() and not APP.is_symlink(),'Extract 4.5 into ~/donut-manager first.')
    require(not (UNITS/DASH).exists() and not (APP/'data').exists() and not (APP/'data').is_symlink() and not VPN.exists() and not VPN.is_symlink() and
            not list(APP.glob('.env*')),'Restore requires a fresh destination. No existing installation will be overwritten.')
    run('sudo','-v')
    with tempfile.TemporaryDirectory(dir=BACKUPS) as tmp:
        tmp=Path(tmp)
        gpg(file,tmp/'restore.tar.gz',password())
        files=tmp/'files'
        info=unpack(tmp/'restore.tar.gz',files)
        print('Verified',info['count'],'profiles. Preparing the new installation.',flush=True)
        for f in (files/'env').glob('.env*'):
            if f.is_file(): copy_tree(f,APP/f.name)
        for name in PROFILES:
            f=files/'vpn'/name
            if not f.is_file(): continue
            dest=VPN/name
            run('sudo','install','-d','-m','0755' if dest.parent==VPN else '0700',dest.parent)
            run('sudo','install','-m','0644' if name=='owned-server.json' else '0600',f,dest)
        copy_tree(files/'data',APP/'data')
        for key in ['tls-key.pem','tls-cert.pem']:
            (APP/'data'/key).unlink(missing_ok=True)
        (BACKUPS/'restore.json').write_text(json.dumps(info))
    run('bash',APP/'install.sh',cwd=APP)
    finish_restore()

def finish_restore():
    info=json.loads((BACKUPS/'restore.json').read_text())
    require((UNITS/DASH).is_file() and NODE.exists(),'Finish bash install.sh first.')
    require(not any(status(worker(i)) for i in SLOTS),'Workers already running. Check dashboard before resuming.')
    seed(info)
    slots=sorted(set(info['enabled']+info['slots']))
    service('enable','--now',SOCKET,DASH,*map(worker,slots))
    verify_live(slots)
    (BACKUPS/'restore.json').rename(BACKUPS/'restored.json')
    print('Restore complete. Check the new TLS fingerprint and each bot in the dashboard.')

def main(args):
    os.umask(0o077)
    require(os.getuid()!=0,'Use the normal sudo-enabled installation user.')
    BACKUPS.mkdir(mode=0o700,exist_ok=True)
    require(not BACKUPS.is_symlink() and BACKUPS.stat().st_uid==os.getuid(),'Invalid private backup directory.')
    BACKUPS.chmod(0o700)
    if len(args)==1 and args[0] in ('check','upgrade'): return maintenance(args[0])
    if len(args)==2 and args[0] in ('backup','migrate'): return maintenance(args[0],Path(args[1]).absolute())
    if len(args)==2 and args[0]=='restore': return restore(Path(args[1]).absolute())
    if args==['finish-restore']: return finish_restore()
    if args==['resume-old']:
        info=json.loads((BACKUPS/'cutover.json').read_text())
        service('enable',DASH,SOCKET,*map(worker,info['enabled']))
        start(info,True)
        return
    raise ValueError('Use check, upgrade, backup FILE, migrate FILE, restore FILE, finish-restore or resume-old.')

if __name__=='__main__':
    try: main(sys.argv[1:])
    except (ValueError,KeyError,OSError,subprocess.CalledProcessError,tarfile.TarError) as e:
        sys.exit('Maintenance stopped. '+str(e))
