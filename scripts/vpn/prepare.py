#!/usr/bin/env python3
"""Normalize a trusted, inline-certificate OpenVPN client profile for one isolated slot."""
import ipaddress,json,os,pathlib,re,shlex,sys
SAFE={'client','tls-client','nobind','remote-random','resolv-retry','cipher','data-ciphers','data-ciphers-fallback','auth','auth-nocache','tun-mtu','mssfix','persist-key','reneg-sec','remote-cert-tls','verify-x509-name','tls-version-min','tls-version-max','tls-cipher','tls-ciphersuites','key-direction','verb','mute','explicit-exit-notify','connect-retry','connect-retry-max','connect-timeout','ping','ping-restart','keepalive','fast-io','setenv','auth-retry','pull','float','sndbuf','rcvbuf','allow-compression'}
# Never run provider DNS scripts or allow the profile to change namespace policy.
DROP={'persist-tun','dev','dev-type','auth-user-pass','script-security','up','down','up-restart','down-pre','route-nopull','redirect-gateway','route','route-ipv6','redirect-private','dhcp-option','block-outside-dns','register-dns','pull-filter','route-noexec','ifconfig-noexec','user','group','daemon','log','log-append','status','writepid'}
BLOCKS={'ca','cert','key','tls-auth','tls-crypt','tls-crypt-v2','extra-certs'}
def normalize(text):
    if not isinstance(text,str) or len(text.encode('utf-8'))>48000 or any(ord(c)<32 and c not in '\r\n\t' or ord(c)>126 for c in text):raise ValueError('Invalid or oversized VPN profile')
    lines=[]; remotes=[]; proto='udp4'; block=None; ca=False
    for raw in text.splitlines():
        s=raw.strip()
        if block:
            if s==f'</{block}>':block=None
            elif not re.fullmatch(r'(?:[A-Za-z0-9+/=]+|-----[A-Za-z0-9 ]+-----|#[^<>]*|)',s):raise ValueError('Invalid inline certificate/key data')
            lines.append(s);continue
        if not s or s.startswith(('#',';')):continue
        m=re.fullmatch(r'<([a-z0-9-]+)>',s)
        if m:
            block=m.group(1)
            if block not in BLOCKS:raise ValueError('Unsupported inline block: '+block)
            ca=ca or block=='ca';lines.append(s);continue
        parts=shlex.split(s,comments=True,posix=True)
        if not parts:continue
        key=parts[0]
        if key in DROP or key=='auth-retry':continue
        if key=='proto':
            if len(parts)!=2 or parts[1] not in ('udp','udp4','tcp','tcp-client','tcp4','tcp4-client'):raise ValueError('Only IPv4 UDP or TCP client profiles are supported')
            proto='udp4' if parts[1].startswith('udp') else 'tcp4-client';continue
        if key=='remote':
            if len(parts) not in (3,4):raise ValueError('Use a numeric IPv4 VPN remote and explicit port')
            addr=ipaddress.IPv4Address(parts[1]); port=int(parts[2]);
            if not 1<=port<=65535 or not addr.is_global:raise ValueError('Invalid public VPN endpoint')
            remotes.append((str(addr),port,parts[3] if len(parts)==4 else None));continue
        if key not in SAFE:raise ValueError('Unsupported OpenVPN option')
        if any(not re.fullmatch(r'[A-Za-z0-9_.:@/+*=-]+',a) for a in parts[1:]):raise ValueError('Unsupported VPN option argument')
        if key=='setenv' and parts[1:]!=['CLIENT_CERT','0']:raise ValueError('Unsupported setenv option')
        if key=='remote-cert-tls' and parts[1:]!=['server']:raise ValueError('VPN certificate must be a server certificate')
        if key=='allow-compression' and parts[1:]!=['no']:raise ValueError('Compression is not supported')
        lines.append(' '.join(parts))
    if block or not ca or not remotes:raise ValueError('Profile must contain inline CA and at least one IPv4 remote')
    out=[]
    for addr,port,override in remotes:
        p=proto
        if override:
            if override in ('udp','udp4'):p='udp4'
            elif override in ('tcp','tcp-client','tcp4','tcp4-client'):p='tcp4-client'
            else:raise ValueError('Unsupported remote protocol')
        lines.append(f'remote {addr} {port} {p}');out.append((addr,port,'udp' if p=='udp4' else 'tcp'))
    if 'client' not in lines:lines.insert(0,'client')
    if 'remote-cert-tls server' not in lines:lines.append('remote-cert-tls server')
    lines.extend(['dev tun0','proto '+proto,'script-security 1','auth-user-pass auth.txt','auth-nocache','pull-filter ignore "redirect-gateway"','redirect-gateway def1','allow-compression no','auth-retry none'])
    return '\n'.join(lines)+'\n',list(dict.fromkeys(out))
def main():
    slot=int(sys.argv[1]); assert 1<=slot<=5
    root=pathlib.Path('/etc/donut-vpn')/f'slot{slot}'; dest=pathlib.Path('/run/donut-vpn')/f'slot{slot}'
    for f in (root/'client.ovpn',root/'auth.txt'):
        st=f.stat();assert st.st_uid==0 and not st.st_mode&0o077, f'{f} must be root-owned with mode 600'
    if len((root/'auth.txt').read_text().splitlines())!=2:raise ValueError('auth.txt must contain exactly two lines: OpenVPN username and password')
    config,endpoints=normalize((root/'client.ovpn').read_text())
    os.umask(0o077);(dest/'client.conf').write_text(config);(dest/'auth.txt').write_bytes((root/'auth.txt').read_bytes());(dest/'endpoints').write_text(''.join(f'{a} {p} {proto}\n' for a,p,proto in endpoints))
if __name__=='__main__':main()
