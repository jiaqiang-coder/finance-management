"""Check the Git index or reachable history without printing matched values."""
import re
import subprocess
import sys
from pathlib import PurePosixPath

RULES = {
    'provider key': r'(?<!\w)(?:gh[pousr]_|github_pat_|sk-|re_|LTAI|AKIA|AIza|xox[baprs]-)[\w-]{16,}',
    'private key': r'-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----',
    'literal credential': r"""(?i)(?<![\w])(?:APP_PASSWORD|SMTP_(?:PASS(?:WORD)?|AUTH_CODE)|(?:[\w]+_)?API_?KEY|ACCESS_TOKEN|GITHUB_TOKEN|password|secret|授权码)["']?\s*[:=]\s*(?:process\.env\.\w+\s*\|\|\s*)?["'](?!\$[A-Za-z_][A-Za-z0-9_]*["'])[^"'\n]{6,}["']""",
    'config credential': r'(?im)^\s*(?:export\s+)?(?:APP_PASSWORD|SMTP_PASSWORD|\w*API_KEY|GITHUB_TOKEN)\s*=\s*[\w.-]{8,}\s*$',
    'personal email': r'\b[0-9]{5,}@qq\.com\b',
    'account seed': r'function\s+seed\s*\(',
    'database': 'SQLite format 3\\x00',
}
patterns = [(k,re.compile(v)) for k,v in RULES.items()]

def git(*args):
    return subprocess.check_output(['git',*args])

def scan(path, data):
    p=PurePosixPath(path)
    if ('data' in p.parts or (p.name.startswith('.env') and p.name!='.env.example')
            or re.search(r'(?i)\.(?:db(?:-.*)?|sqlite3?|pem|p12|pfx|key|csv|xlsx|bak|sql|log)$',p.name)):
        yield 'private file',0
    for n,line in enumerate(data.decode('utf-8','replace').split('\n'),1):
        for label,pat in patterns:
            if pat.search(line):
                yield label,n

def main():
    history='--history' in sys.argv
    refs=git('rev-list','--all').decode().split() if history else [None]
    seen=set()
    hits=0
    for ref in refs:
        entries=git('ls-tree','-rz',ref) if ref else git('ls-files','-sz')
        for entry in entries.split(b'\0'):
            if not entry:continue
            meta,raw=entry.split(b'\t',1)
            oid=meta.split()[2 if ref else 1].decode()
            if (raw,oid) in seen:continue
            seen.add((raw,oid))
            path=raw.decode('utf8','replace')
            for label,n in scan(path,git('cat-file','blob',oid)):
                print((ref or 'index')[:9],repr(path),n,label)
                hits+=1
    print(len(refs),'revisions,',len(seen),'file versions,',hits,'findings')
    return int(hits>0)

if __name__=='__main__':
    sys.exit(main())
