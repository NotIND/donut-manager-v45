import pathlib,sys,tempfile,json,os
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'scripts/vpn'))
import admin
from prepare import normalize
profile='client\nremote 8.8.8.8 1194\nproto udp\n<ca>\n-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n</ca>\n<tls-crypt>\n-----BEGIN OpenVPN Static key V1-----\n0123456789abcdef\n-----END OpenVPN Static key V1-----\n</tls-crypt>\nup /tmp/untrusted\n'
assert 'up /tmp' not in normalize(profile)[0]
for malicious in ['plugin /tmp/evil.so','config /tmp/evil.conf','verify-x509-name "hello\\\\world"','<connection>\nremote 1.1.1.1 1194\n</connection>']:
    try:normalize(profile+malicious+'\n');raise AssertionError('invalid directive accepted')
    except ValueError:pass
# Resolve domains deterministically without external DNS. Keep every approved A record.
from unittest.mock import patch
from types import SimpleNamespace
with patch.object(admin.subprocess,'run',return_value=SimpleNamespace(returncode=0,stdout='8.8.8.8 STREAM x\n8.8.4.4 STREAM x\n8.8.8.8 DGRAM x\n')) as lookup:
    resolved=admin.endpoint({'java':{'host':'mc.example.net','port':25565},'bedrock':{'host':'mc.example.net','port':19132}})
    assert resolved['java']=={'host':'mc.example.net','port':25565,'addresses':['8.8.4.4','8.8.8.8']}
    assert resolved['bedrock']['addresses']==resolved['java']['addresses']
    assert lookup.call_count==1
for host in ('localhost','127.0.0.1','10.0.0.1','224.0.0.1','https://example.net','-bad.example.net'):
    try:admin.resolve_host(host);raise AssertionError('invalid endpoint accepted')
    except ValueError:pass
with patch.object(admin.subprocess,'run',return_value=SimpleNamespace(returncode=0,stdout='8.8.8.8 STREAM x\n10.0.0.1 STREAM x\n')):
    try:admin.resolve_host('mc.example.net');raise AssertionError('private DNS record accepted')
    except ValueError:pass
with patch.object(admin.subprocess,'run',return_value=SimpleNamespace(returncode=2,stdout='')):
    try:admin.resolve_host('missing.example.net');raise AssertionError('failed lookup accepted')
    except ValueError:pass
with tempfile.TemporaryDirectory() as temp:
    admin.ROOT=pathlib.Path(temp);admin.TARGET=admin.ROOT/'owned-server.json';calls=[];active=set()
    for i in range(1,6):(admin.ROOT/f'slot{i}').mkdir()
    def system(*args):
        calls.append(args)
        if args[0]=='show':return 'active' if args[-1] in active else 'inactive'
        return ''
    admin.system=system
    settings={'java':{'host':'8.8.8.8','port':25565},'bedrock':{'host':'8.8.4.4','port':19132}}
    def denied(r):
        try:admin.dispatch(r);raise AssertionError('invalid operation accepted')
        except ValueError:pass
    denied({'op':'targets','settings':settings});denied({'op':'connect','slot':1});denied({'op':'upload','slot':6});
    assert admin.dispatch({'op':'targets','owned':True,'settings':settings})['changed']
    denied({'op':'connect','slot':1})
    denied({'op':'upload','slot':1,'profile':profile,'username':'test\nuser','password':'test'})
    assert admin.dispatch({'op':'upload','slot':1,'profile':profile,'username':'test','password':'secret'})['saved']
    assert (admin.ROOT/'slot1'/'auth.txt').stat().st_mode&0o777==0o600
    status=admin.dispatch({'op':'status'})
    assert 'secret' not in json.dumps(status)
    assert status['slots'][0]['tunnelState']=='inactive'
    assert status['slots'][0]['networkState']=='inactive'
    assert admin.dispatch({'op':'connect','slot':1})['requested']
    assert ('start','--no-block','dmvpn-worker@1.service') in calls
    active.add('dmvpn-worker@1.service')
    calls.clear()
    assert admin.dispatch({'op':'connect','slot':1})['requested']
    assert ('start','--no-block','dmvpn-openvpn@1.service') in calls
    assert ('start','--no-block','dmvpn-worker@1.service') in calls
    status=admin.dispatch({'op':'status'})['slots'][0]
    assert status['state']=='active' and status['tunnelState']=='inactive'
    denied({'op':'upload','slot':1,'profile':profile,'username':'test','password':'secret'})
    denied({'op':'targets','owned':True,'settings':{'java':{'host':'1.1.1.1','port':25565},'bedrock':settings['bedrock']}})
    assert admin.dispatch({'op':'disconnect','slot':1})['requested']
print('broker checks passed')
