"""Disposable filesystem tests. No sudo, actual VPS or service control."""
import io, json, os, shutil, subprocess, sys, tarfile, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import vps as v
ID='11111111-1111-4111-8111-111111111111'

class BackupTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=r=Path(tmp.name)
        app=r/'old'
        patcher=patch.multiple(v,APP=app,VPN=r/'vpn',UNITS=r/'units',NODE=Path(shutil.which('node')),BACKUPS=r/'private')
        patcher.start()
        self.addCleanup(patcher.stop)
        for path in [app/'data/auth'/ID/'java',app/'data/vpn-workers/1',app/'.runtime',v.UNITS,v.BACKUPS,r/'gnupg']:
            path.mkdir(parents=True,mode=0o700)
        self.secret='local test passphrase only'
        env=patch.dict(os.environ,{'GNUPGHOME':str(r/'gnupg')})
        env.start()
        self.addCleanup(env.stop)
        for name in v.CODE:
            v.copy_tree(ROOT/name,app/name)
        self.manifest=json.loads((app/'package.json').read_text())
        self.manifest['version']='4.3.0'
        (app/'package.json').write_text(json.dumps(self.manifest))
        (app/'.runtime/deps.sha256').write_text(v.digest(app/'package.json'))
        (app/'src/manager.js').write_text('// Simulated old version')
        (app/'data/accounts.json').write_text(json.dumps({'accounts':[dict(id=ID,name='Test',email='bot@example.invalid',edition='java',vpnSlot=1)],'settings':{'java':{'host':'localhost','port':25565,'version':'1.21.11'}}}))
        (app/'data/dashboard-password').write_text('test-only-password-never-deploy')
        (app/'data/auth'/ID/'java/cache').write_bytes(b'SAMPLE CACHE')
        (app/'data/tls-key.pem').write_bytes(b'OLD TEST TLS KEY')
        (app/'data/tls-cert.pem').write_bytes(b'OLD TEST TLS CERT')
        (app/'.env').write_text('TEST=fixture')
        (v.UNITS/v.DASH).write_text('fixture')
        for i in v.SLOTS:(v.VPN/f'slot{i}').mkdir(parents=True)
        (v.VPN/'slot1/client.ovpn').write_text('simulated vpn')
        (v.VPN/'slot1/auth.txt').write_text('test\ntest\n')
        (v.VPN/'owned-server.json').write_text('{}')
        (v.VPN/'underlay').write_text('old-gateway')
        self.info={'format':1,'version':'4.3.0','count':1,'legacyIds':[ID],'enabled':[1],'slots':[1]}
        self.snap=r/'snapshot'
        self.snap.mkdir()
        with patch.object(v,'root_file',lambda p:p.read_bytes() if p.is_file() else None):
            v.snapshot(self.snap,self.info)
    def test_checksum_and_auth(self):
        self.assertEqual(v.verify(self.snap)['count'],1)
        self.assertEqual((self.snap/'data/auth'/ID/'java/cache').read_bytes(),b'SAMPLE CACHE')
        (self.snap/'data/dashboard-password').write_text('modified')
        with self.assertRaisesRegex(ValueError,'verification'):v.verify(self.snap)
    def test_reject_archive_escape(self):
        for name in ('../bad','/bad','data/../bad','data/bad'):
            file=self.root/'bad.tar.gz'
            with tarfile.open(file,'w:gz') as tar:
                entry=tarfile.TarInfo(name)
                if name=='data/bad': entry.type=tarfile.SYMTYPE;entry.linkname='/etc'
                tar.addfile(entry,io.BytesIO(b''))
            with self.assertRaisesRegex(ValueError,'Unsafe'):v.unpack(file,self.root/'dest')
    def test_upgrading_keeps_profiles_and_seeds_legacy_intent(self):
        with patch.multiple(v,service=lambda *s:None,verify_live=lambda *s:None):
            v.upgrade(self.snap,self.info)
        self.assertEqual(json.loads((v.APP/'package.json').read_text())['version'],'4.5.0')
        self.assertEqual(v.digest(v.APP/'data/accounts.json'),v.digest(self.snap/'data/accounts.json'))
        self.assertIn(ID,json.loads((v.APP/'data/vpn-workers/1/recoverable-sessions.json').read_text()))
        self.assertEqual((v.APP/'.runtime/deps.sha256').read_text().strip(),v.digest(v.APP/'package.json'))
        self.assertEqual(v.digest(v.APP/'data/dashboard-password'),v.digest(self.snap/'data/dashboard-password'))
    def test_upgrade_44_preserves_reconnect_and_seeds_cumulative_timer(self):
        v.run(v.NODE,ROOT/'scripts/active-profiles.js','seed',v.APP/'data',ID)
        file=v.APP/'data/vpn-workers/1/recoverable-sessions.json'
        records=json.loads(file.read_text())
        records[ID].update(attempt=3,failures=2,retryAt=75000)
        file.write_text(json.dumps(records))
        info={**self.info,'legacyIds':[],'version':'4.4.0','timers':[
            {'id':ID,'slot':1,'onlineMs':3600000,'firstStartedAt':1000},
            {'id':'absent','slot':1,'onlineMs':42,'firstStartedAt':1000}]}
        v.seed(info)
        result=json.loads(file.read_text())
        self.assertEqual(list(result),[ID])
        self.assertEqual(result[ID]['runOnlineMs'],3600000)
        self.assertEqual(result[ID]['attempt'],3)
        self.assertEqual(result[ID]['retryAt'],75000)
        file.write_text('{}')
        v.seed(info)
        self.assertEqual(json.loads(file.read_text()),{})
    def test_failing_health_check_restores_old_source_and_journal(self):
        def fail(*args):raise ValueError('simulated failure')
        with patch.multiple(v,service=lambda *s:None,verify_live=fail):
            with self.assertRaisesRegex(ValueError,'simulated failure'):v.upgrade(self.snap,self.info)
        self.assertEqual((v.APP/'src/manager.js').read_text(),'// Simulated old version')
        self.assertFalse((v.APP/'data/vpn-workers/1/recoverable-sessions.json').exists())
        self.assertEqual(json.loads((v.APP/'package.json').read_text())['version'],'4.3.0')
        self.assertEqual(v.digest(v.APP/'data/accounts.json'),v.digest(self.snap/'data/accounts.json'))
    def test_encrypted_transfer_and_restore(self):
        out=self.root/'private.gpg'
        v.export(self.snap,out,self.secret)
        self.assertEqual(out.stat().st_mode&0o777,0o600)
        with self.assertRaises(ValueError):v.export(self.snap,out,self.secret)
        with self.assertRaises(subprocess.CalledProcessError):v.gpg(out,self.root/'no-access','incorrect test secret')
        new=self.root/'new'
        new.mkdir()
        for name in v.CODE:v.copy_tree(ROOT/name,new/name)
        real=v.run
        calls=[]
        def fake(*a,**kwargs):
            if a[0]=='sudo':
                if a[1]=='install':return real(*a[1:],**kwargs)
                calls.append(a)
                return
            if a[0]=='bash':
                (v.UNITS/v.DASH).write_text('installed')
                (v.VPN/'underlay').write_text('new-gateway')
                return
            return real(*a,**kwargs)
        (v.UNITS/v.DASH).unlink()
        with patch.multiple(v,APP=new,SRC=new,VPN=self.root/'new-vpn',run=fake,
                            password=lambda:self.secret,verify_live=lambda *a:None,status=lambda *a:False):
            v.restore(out)
            for f in ['data/dashboard-password','data/accounts.json','data/auth/'+ID+'/java/cache','.env']:
                self.assertEqual(v.digest(new/f),v.digest(self.root/'old'/f))
            self.assertEqual((v.VPN/'slot1/auth.txt').read_text(),'test\ntest\n')
            self.assertEqual((v.VPN/'slot1/auth.txt').stat().st_mode&0o777,0o600)
            self.assertFalse((new/'data/tls-key.pem').exists())
            self.assertEqual((v.VPN/'underlay').read_text(),'new-gateway')
            self.assertIn(ID,json.loads((new/'data/vpn-workers/1/recoverable-sessions.json').read_text()))
            self.assertIn(('sudo','systemctl','enable','--now',v.SOCKET,v.DASH,v.worker(1)),calls)
            with self.assertRaisesRegex(ValueError,'fresh destination'):v.restore(out)
    def test_migration_disables_old_host_only_after_the_backup_verifies(self):
        out=self.root/'transfer.gpg'
        events=[]
        original=v.run
        def fake(*args,**kwargs):
            if args[0]=='sudo':
                events.append(args[1:])
                return
            if 'capture' in args:return json.dumps([ID]).encode()
            return original(*args,**kwargs)
        def status(unit,flag='is-active'):
            return unit==v.worker(1) and not any('stop' in e for e in events)
        with patch.multiple(v,run=fake,status=status,root_file=lambda p:p.read_bytes() if p.is_file() else None,
                            password=lambda *_:self.secret):
            v.maintenance('migrate',out)
        self.assertTrue(out.is_file())
        self.assertIn(('systemctl','disable',v.DASH,v.SOCKET,v.worker(1)),events)
        self.assertFalse(any('start' in e for e in events))
        self.assertEqual(json.loads((v.BACKUPS/'cutover.json').read_text())['legacyIds'],[ID])
    def test_failed_backup_restarts_services_without_disabling_the_old_host(self):
        events=[]
        def fake(*args,**kwargs):events.append(args)
        def fail(*args):raise ValueError('simulated disk failure')
        with patch.multiple(v,run=fake,status=lambda *args:False,snapshot=fail,password=lambda *_:self.secret):
            with self.assertRaisesRegex(ValueError,'disk failure'):
                v.maintenance('migrate',self.root/'bad.gpg')
        self.assertFalse(any('disable' in e for e in events))
        self.assertIn(('sudo','systemctl','start',v.SOCKET,v.DASH),events)
    def test_invalid_export_does_not_stop_live_service(self):
        out=self.root/'exists.gpg';out.touch()
        with patch.object(v,'service') as service:
            with self.assertRaisesRegex(ValueError,'unused backup'):v.maintenance('migrate',out)
            service.assert_not_called()

if __name__=='__main__':unittest.main(verbosity=2)
