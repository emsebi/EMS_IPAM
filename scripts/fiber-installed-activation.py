#!/usr/bin/env python3
"""Install only Fiber into the observed app mount; never replace any service.

Rehearsal restores a private backup into an internal Docker network, exercises
the installed image, migration idempotence and removal rollback. Apply requires
that exact evidence and unchanged installed identity/data. Backups and inspect
files stay on the VM. Only redacted reports may leave it.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import uuid

from app_only_transition import AppBaseline, TransitionFailure
from app_only_journal import execute_journaled_transition

APP = 'ems-ipam-app-1'
DB = 'ems-ipam-db-1'
PROTECTED = (DB, 'ems-ipam-radius_ops-1')
ROOT = Path('/home/emsrunner/ems-ipam-lab/fiber-activation')
MODULE = 'fiber-planner'
SOURCE_SHA = 'f3702689642e680c1da383b750c84124c5b4c5d0'
CODE = Path(__file__).resolve().parents[1]


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def command(*args, data=None, timeout=120):
    p = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    require(p.returncode == 0, 'Command failed: ' + ' '.join(args[:3]))
    return p.stdout


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def inspect(name):
    return json.loads(command('docker', 'inspect', name))[0]


def private_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2))
    path.chmod(0o600)


def configuration(obj):
    return digest({k: obj[k] for k in ('Id', 'Image', 'Config', 'HostConfig', 'Mounts')})


def identity():
    return {name: {'id': o['Id'], 'image': o['Image'], 'started_at': o['State']['StartedAt'],
                   'running': o['State']['Running'], 'restarts': o['RestartCount']}
            for name in PROTECTED for o in [inspect(name)]}


TREE_JS = r'''
const fs=require('fs'),p=require('path'),c=require('crypto');
const root=process.env.EMS_MODULES_DIR||'/modules', result={};
function tree(dir){const entries=[];function walk(base,rel=''){for(const name of fs.readdirSync(base).sort()){
 const file=p.join(base,name),key=p.join(rel,name),s=fs.lstatSync(file);
 if(s.isSymbolicLink()||(!s.isDirectory()&&!s.isFile()))throw Error('Unsupported module source');
 if(s.isDirectory())walk(file,key);else entries.push([key,s.mode&511,c.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]);
}}walk(dir);return c.createHash('sha256').update(JSON.stringify(entries)).digest('hex');}
for(const name of fs.readdirSync(root).sort())if(!name.startsWith('_fiber_activation_')){
 const file=p.join(root,name);if(fs.lstatSync(file).isDirectory())result[name]=tree(file);
}
console.log(JSON.stringify(result));
'''

SNAPSHOT_JS = r'''
const {Pool}=require('pg');const fs=require('fs'),p=require('path'),c=require('crypto');
const pool=new Pool(),q=(s,a)=>pool.query(s,a), result={tables:{},ledger:[]};
const skip=new Set(['sessions','audit_log','radacct','radpostauth','ping_results']);
const sha=x=>c.createHash('sha256').update(x).digest('hex');
(async()=>{try{
 await q("SET statement_timeout='30s'");
 const tables=(await q("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
 for(const {tablename:t} of tables){if(skip.has(t)||t.startsWith('fiber_planner_')||t==='schema_migrations')continue;
  if(!/^[a-z0-9_]+$/.test(t))throw Error('Unexpected table');
  const rows=(await q('SELECT md5(row_to_json(t)::text) AS h FROM "'+t+'" t ORDER BY h')).rows;
  result.tables[t]={count:rows.length,sha:sha(JSON.stringify(rows))};
 }
 result.ledger=(await q("SELECT module_id,version,checksum FROM schema_migrations WHERE module_id <> 'fiber-planner' ORDER BY module_id,version")).rows;
 const ledger=new Map(result.ledger.map(x=>[x.module_id+'/'+x.version,x.checksum]));
 const expected=[['core','001-baseline-1.7','/app/server/schema.sql']];
 for(const f of fs.readdirSync('/app/server/migrations').filter(x=>x.endsWith('.sql')))expected.push(['core',f.slice(0,-4),'/app/server/migrations/'+f]);
 const root=process.env.EMS_MODULES_DIR||'/modules';
 for(const name of fs.readdirSync(root)){
  if(name=== 'fiber-planner'||name.startsWith('_'))continue;
  const mf=p.join(root,name,'module.json');if(!fs.existsSync(mf))continue;
  const m=JSON.parse(fs.readFileSync(mf));if(m.enabled===false)continue;
  const dir=p.join(root,name,'migrations');if(!fs.existsSync(dir))continue;
  for(const f of fs.readdirSync(dir).filter(x=>x.endsWith('.sql')))expected.push([name,f.slice(0,-4),p.join(dir,f)]);
 }
 result.pendingExisting=expected.filter(([m,v,f])=>ledger.get(m+'/'+v)!==sha(fs.readFileSync(f))).map(([m,v])=>m+'/'+v);
 console.log(JSON.stringify(result));
}finally{await pool.end();}})().catch(()=>process.exit(1));
'''


def node(name, source):
    return json.loads(command('docker', 'exec', name, 'node', '-e', source, timeout=90))


def schema_fingerprint(raw, portable=False):
    # pg_dump random restrict markers and restore-only ownership comments do
    # not represent a DDL mismatch. SQL statements themselves remain intact.
    lines = [x for x in raw.splitlines() if not x.startswith((b'\\restrict ', b'\\unrestrict '))]
    if not portable:
        return hashlib.sha256(b'\n'.join(lines)).hexdigest()
    blocks = []
    current = []
    for line in lines:
        if line.startswith(b'-- Name: '):
            if current:
                blocks.append(b'\n'.join(current).strip())
            current = [re.sub(rb'; Owner: .*('docker', 'exec', db, 'sh', '-c',
                  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --schema-only --no-owner --no-acl --exclude-table="fiber_planner_*"')
    return schema_fingerprint(raw, portable)


def wait_health(app, modules):
    for _ in range(45):
        try:
            result = node(app, "fetch('http://127.0.0.1:8080/health',{signal:AbortSignal.timeout(2000)}).then(async r=>{if(!r.ok)process.exit(1);console.log(JSON.stringify(await r.json()))}).catch(()=>process.exit(1))")
            if result.get('ok') and result.get('database') == 'ready' and sorted(result.get('modules', [])) == sorted(modules):
                return True
        except Exception:
            pass
        time.sleep(1)
    return False


AUTH_CHECK_JS = r'''
(async()=>{
 const base='http://127.0.0.1:8080';
 const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-EMS-CSRF':'1'},body:JSON.stringify({username:process.env.EMS_ADMIN_USERNAME,password:process.env.EMS_ADMIN_PASSWORD})});
 if(!login.ok)throw Error('Configured panel authentication failed');
 const cookie=login.headers.get('set-cookie').split(';')[0],h={Cookie:cookie,'X-EMS-CSRF':'1'};
 const paths=['/api/modules','/api/fiber-planner/companies','/m/fiber-planner/public/index.mjs','/m/fiber-planner/public/style.css'];
 for(const path of paths){const r=await fetch(base+path,{headers:h});if(!r.ok)throw Error('Module read failed');}
 const a=await fetch(base+'/api/fiber-planner/companies');if(a.status!==401)throw Error('Authentication guard failed');
 await fetch(base+'/api/auth/logout',{method:'POST',headers:h});
 console.log(JSON.stringify({authenticatedReads:paths.length,unauthenticatedStatus:a.status}));
})().catch(()=>process.exit(1));
'''


class Activation:
    def __init__(self, preparation):
        self.directory = ROOT / preparation
        require(re.fullmatch(r'[0-9]+', preparation), 'Invalid preparation ID')
        self.evidence = self.directory / 'evidence.json'
        self.state = None
        self.staged = False

    def save(self):
        private_json(self.evidence, self.state)

    def prepare(self):
        os.umask(0o077)
        ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.directory.mkdir(mode=0o700)
        obj = inspect(APP)
        require(obj['State']['Running'], 'Existing app is stopped')
        mounts = [m for m in obj['Mounts'] if m['Destination'] == '/modules']
        require(len(mounts) == 1 and mounts[0]['Type'] == 'bind' and mounts[0]['RW'] is False, 'Unsupported installed module mount')
        self.state = {'source': SOURCE_SHA, 'image': obj['Image'], 'config': configuration(obj),
                      'protected': identity(), 'source_dir': mounts[0]['Source'], 'tree': node(APP, TREE_JS),
                      'data': node(APP, SNAPSHOT_JS), 'schema': schema(DB), 'portable_schema': schema(DB, portable=True), 'rehearsed': False}
        require(MODULE not in self.state['tree'], 'Fiber is already installed; explicit upgrade review required')
        require(not self.state['data']['pendingExisting'], 'Installed modules have pending or changed migrations')
        health = node(APP, "fetch('http://127.0.0.1:8080/health').then(r=>r.json()).then(x=>console.log(JSON.stringify(x)))")
        self.state['modules'] = health['modules']
        require(wait_health(APP, self.state['modules']), 'Baseline app unhealthy')
        private_json(self.directory / 'installed-container-private.json', obj)
        self.save()
        dump = command('docker', 'exec', DB, 'sh', '-c', 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"', timeout=180)
        (self.directory / 'database.dump').write_bytes(dump)
        self.state['backup_sha256'] = hashlib.sha256(dump).hexdigest()
        command('docker', 'cp', APP + ':/modules/.', str(self.directory / 'modules'))
        # The private parent stays 0700. The clone's read-only bind mount must
        # be traversable by the installed app's non-root UID.
        (self.directory / 'modules').chmod(0o755)
        shutil.copytree(CODE / 'modules' / MODULE, self.directory / 'candidate')
        self.rehearse(obj, dump)
        require(self.current_unchanged(), 'Installed state changed during rehearsal')
        self.state['rehearsed'] = True
        self.save()
        return {'status': 'rehearsed', 'preparation': self.directory.name, 'source': SOURCE_SHA,
                'checks': self.state['checks'], 'live_mutation': False}

    def rehearse(self, original, dump):
        tag = 'ems-fiber-check-' + uuid.uuid4().hex[:12]
        db, app, network = tag + '-db', tag + '-app', tag + '-net'
        self.state['checks'] = []
        def check(label):
            self.state['checks'].append(label)
            print('PASS '+label, flush=True)
        password = uuid.uuid4().hex
        env = dict(x.split('=', 1) for x in original['Config']['Env'])
        db_user, db_name = env['PGUSER'], env['PGDATABASE']
        db_env = self.directory / 'clone-db.env'
        db_env.write_text('POSTGRES_DB='+db_name+'\nPOSTGRES_USER='+db_user+'\nPOSTGRES_PASSWORD=' + password + '\n')
        env.update(PGHOST=db, PGPORT='5432', PGPASSWORD=password, EMS_MODULES_DIR='/modules', BACKUP_DIR='/backups', PORT='8080')
        env.pop('DATABASE_URL', None)
        require(all('\n' not in v and '\r' not in v for v in env.values()), 'Unsupported environment value')
        app_env = self.directory / 'clone-app.env'
        app_env.write_text(''.join(k+'='+v+'\n' for k,v in env.items()))
        backups = self.directory / 'clone-backups'
        backups.mkdir(mode=0o777)
        backups.chmod(0o777)
        modules = self.directory / 'modules'
        candidate = modules / MODULE
        try:
            command('docker', 'network', 'create', '--internal', '--label', 'ems.fiber-check='+tag, network)
            command('docker', 'run', '-d', '--name', db, '--label', 'ems.fiber-check='+tag, '--network', network,
                    '--env-file', str(db_env), '--tmpfs', '/var/lib/postgresql/data:rw', inspect(DB)['Image'])
            for _ in range(45):
                p = subprocess.run(['docker', 'exec', db, 'pg_isready', '-U', db_user], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if p.returncode == 0:
                    break
                time.sleep(1)
            command('docker', 'exec', '-i', db, 'pg_restore', '--exit-on-error', '--no-owner', '--no-acl', '-U', db_user, '-d', db_name, data=dump, timeout=180)
            check('private-backup-restored-on-VM')
            require(schema(db, portable=True) == self.state['portable_schema'], 'Backup schema restore mismatch')
            command('docker', 'run', '-d', '--name', app, '--label', 'ems.fiber-check='+tag, '--network', network,
                    '--env-file', str(app_env), '--read-only', '--tmpfs', '/tmp:rw,size=64m,mode=1777',
                    '--cap-drop', 'ALL', '--cap-add', 'NET_RAW', '--security-opt', 'no-new-privileges:true',
                    '--mount', 'type=bind,src='+str(modules)+',dst=/modules,readonly',
                    '--mount', 'type=bind,src='+str(backups)+',dst=/backups', original['Image'])
            require(wait_health(app, self.state['modules']), 'Installed baseline failed restored startup')
            require(node(app, SNAPSHOT_JS) == self.state['data'], 'Existing records or ledger changed at startup')
            require(schema(db, portable=True) == self.state['portable_schema'], 'Existing schema changed at startup')
            check('installed-image-and-frozen-modules-startup-preserved')
            shutil.copytree(self.directory / 'candidate', candidate)
            command('docker', 'restart', app)
            expected = self.state['modules'] + [MODULE]
            require(wait_health(app, expected), 'Fiber did not load with installed runtime')
            check('fiber-migrations-and-installed-SDK-compatible')
            self.state['candidate_tree'] = node(app, TREE_JS)[MODULE]
            require(node(app, SNAPSHOT_JS) == self.state['data'] and schema(db, portable=True) == self.state['portable_schema'], 'Fiber changed existing schema or rows')
            check('existing-schema-records-permissions-and-migration-ledger-preserved')
            self.state['api'] = node(app, AUTH_CHECK_JS)
            check('configured-admin-and-fiber-API-authentication')
            command('docker', 'restart', app)
            require(wait_health(app, expected) and node(app, SNAPSHOT_JS) == self.state['data'], 'Fiber restart failed or changed existing data')
            check('fiber-restart-idempotence')
            candidate.rename(modules / ('_fiber_activation_rollback_'+tag))
            command('docker', 'restart', app)
            require(wait_health(app, self.state['modules']), 'Module removal rollback failed')
            require(node(app, SNAPSHOT_JS) == self.state['data'] and schema(db, portable=True) == self.state['portable_schema'], 'Rollback changed existing data/schema')
            check('original-app-module-removal-rollback-verified')
        finally:
            # Only unique owned disposable objects may be removed; never a live service.
            for name in (app, db):
                try:
                    obj = inspect(name)
                    if obj['Config'].get('Labels', {}).get('ems.fiber-check') == tag:
                        command('docker', 'rm', '-f', '-v', name)
                except Exception:
                    pass
            subprocess.run(['docker', 'network', 'rm', network], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for p in (db_env, app_env):
                p.unlink(missing_ok=True)

    def load(self):
        self.state = json.loads(self.evidence.read_text())
        require(self.state['source'] == SOURCE_SHA and self.state['rehearsed'], 'Missing compatible preparation')
        return self

    def current_unchanged(self):
        return (configuration(inspect(APP)) == self.state['config'] and identity() == self.state['protected']
                and node(APP, TREE_JS) == self.state['tree'] and node(APP, SNAPSHOT_JS) == self.state['data']
                and schema(DB) == self.state['schema'])

    def capture_baseline(self):
        return AppBaseline(self.state['image'], self.state['config'])

    def protected_identity(self):
        return identity()

    def verify_preconditions(self, baseline):
        require(self.state['rehearsed'] and self.current_unchanged(), 'Preparation no longer matches installed state')
        require(hashlib.sha256((self.directory / 'database.dump').read_bytes()).hexdigest() == self.state['backup_sha256'], 'Backup identity changed')
        return True

    def verify_baseline_identity(self, baseline):
        return configuration(inspect(APP)) == baseline.configuration_sha256 and node(APP, TREE_JS) == self.state['tree']

    def baseline_healthy(self):
        return wait_health(APP, self.state['modules'])

    def verify_preserved_data(self):
        return node(APP, SNAPSHOT_JS) == self.state['data'] and schema(DB) == self.state['schema']

    def edit_module(self, operation):
        # A helper with no network touches only the new module. The mounted
        # source is observed, not guessed from a checkout or Compose location.
        script = {'install': 'test ! -e /dest/fiber-planner && test ! -e /dest/_fiber_activation_staging && cp -a /candidate /dest/_fiber_activation_staging && mv /dest/_fiber_activation_staging /dest/fiber-planner',
                  'rollback': 'if test -d /dest/fiber-planner; then test ! -e /dest/_fiber_activation_rollback && mv /dest/fiber-planner /dest/_fiber_activation_rollback; fi'}[operation]
        command('docker', 'run', '--rm', '--network', 'none', '--read-only', '--user', '0',
                '--mount', 'type=bind,src='+self.state['source_dir']+',dst=/dest',
                '--mount', 'type=bind,src='+str(self.directory / 'candidate')+',dst=/candidate,readonly',
                '--entrypoint', '/bin/sh', self.state['image'], '-ec', script)

    def install_candidate(self):
        self.edit_module('install')
        self.staged = True
        tree = node(APP, TREE_JS)
        require(tree == {**self.state['tree'], MODULE: self.state['candidate_tree']}, 'Installed module bytes differ from rehearsal')
        command('docker', 'restart', APP)
        return True

    def verify_candidate(self):
        require(wait_health(APP, self.state['modules']+[MODULE]), 'Fiber not loaded on main panel')
        require(configuration(inspect(APP)) == self.state['config'], 'App configuration changed')
        require(node(APP, TREE_JS) == {**self.state['tree'], MODULE:self.state['candidate_tree']}, 'Module source changed')
        self.state['installed_api'] = node(APP, AUTH_CHECK_JS)
        return True

    def restore_baseline(self, baseline):
        tree = node(APP, TREE_JS)
        if MODULE in tree:
            require(tree[MODULE] == self.state['candidate_tree'], 'Unexpected Fiber source; refusing rollback overwrite')
            self.edit_module('rollback')
            command('docker', 'restart', APP)
        return True

    def apply(self):
        report = execute_journaled_transition(self, ROOT / 'journal')
        self.state['applied'] = report
        self.state['installed_container'] = inspect(APP)['Id']
        self.save()
        return {**report, 'source': SOURCE_SHA, 'preparation': self.directory.name,
                'fiber_version':json.loads((self.directory / 'candidate' / 'module.json').read_text())['version'], 'url':'http://10.1.1.5:8888',
                'core_image_unchanged': True, 'protected_containers_unchanged': identity() == self.state['protected'],
                'existing_data_unchanged': self.verify_preserved_data(),
                'whole_application_sha': None, 'user_acceptance': 'pending'}


def main():
    p = argparse.ArgumentParser()
    p.add_argument('action', choices=['prepare', 'apply', 'prepare-apply'])
    p.add_argument('--preparation', required=True)
    p.add_argument('--report', required=True)
    args = p.parse_args()
    activation = Activation(args.preparation)
    try:
        if args.action == 'prepare-apply':
            preparation = activation.prepare()
            print(json.dumps(preparation), flush=True)
            result = activation.load().apply()
        else:
            result = activation.prepare() if args.action == 'prepare' else activation.load().apply()
    except Exception as error:
        result = error.report if isinstance(error, TransitionFailure) else {'status':'failed','reason':str(error) if isinstance(error, RuntimeError) else type(error).__name__}
        private_json(Path(args.report), result)
        print(json.dumps(result))
        return 1
    private_json(Path(args.report), result)
    print(json.dumps(result))
    return 0


if __name__ == '__main__':
    sys.exit(main())
, b'; Owner: <portable>', line)]
        elif line not in (b'--', b'-- PostgreSQL database dump', b'-- PostgreSQL database dump complete') and not line.startswith((b'-- Dumped from database version ', b'-- Dumped by pg_dump version ')):
            current.append(line)
    if current:
        blocks.append(b'\n'.join(current).strip())
    return hashlib.sha256(b'\n\n'.join(sorted(x for x in blocks if x))).hexdigest()


def schema(db, portable=False):
    raw = command('docker', 'exec', db, 'sh', '-c',
                  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --schema-only --no-owner --no-acl --exclude-table="fiber_planner_*"')
    # PostgreSQL random dump guard markers are not schema changes.
    normalized = b'\n'.join(x for x in raw.splitlines() if not x.startswith((b'\\restrict ', b'\\unrestrict ')))
    return hashlib.sha256(normalized).hexdigest()


def wait_health(app, modules):
    for _ in range(45):
        try:
            result = node(app, "fetch('http://127.0.0.1:8080/health',{signal:AbortSignal.timeout(2000)}).then(async r=>{if(!r.ok)process.exit(1);console.log(JSON.stringify(await r.json()))}).catch(()=>process.exit(1))")
            if result.get('ok') and result.get('database') == 'ready' and sorted(result.get('modules', [])) == sorted(modules):
                return True
        except Exception:
            pass
        time.sleep(1)
    return False


AUTH_CHECK_JS = r'''
(async()=>{
 const base='http://127.0.0.1:8080';
 const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-EMS-CSRF':'1'},body:JSON.stringify({username:process.env.EMS_ADMIN_USERNAME,password:process.env.EMS_ADMIN_PASSWORD})});
 if(!login.ok)throw Error('Configured panel authentication failed');
 const cookie=login.headers.get('set-cookie').split(';')[0],h={Cookie:cookie,'X-EMS-CSRF':'1'};
 const paths=['/api/modules','/api/fiber-planner/companies','/m/fiber-planner/public/index.mjs','/m/fiber-planner/public/style.css'];
 for(const path of paths){const r=await fetch(base+path,{headers:h});if(!r.ok)throw Error('Module read failed');}
 const a=await fetch(base+'/api/fiber-planner/companies');if(a.status!==401)throw Error('Authentication guard failed');
 await fetch(base+'/api/auth/logout',{method:'POST',headers:h});
 console.log(JSON.stringify({authenticatedReads:paths.length,unauthenticatedStatus:a.status}));
})().catch(()=>process.exit(1));
'''


class Activation:
    def __init__(self, preparation):
        self.directory = ROOT / preparation
        require(re.fullmatch(r'[0-9]+', preparation), 'Invalid preparation ID')
        self.evidence = self.directory / 'evidence.json'
        self.state = None
        self.staged = False

    def save(self):
        private_json(self.evidence, self.state)

    def prepare(self):
        os.umask(0o077)
        ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.directory.mkdir(mode=0o700)
        obj = inspect(APP)
        require(obj['State']['Running'], 'Existing app is stopped')
        mounts = [m for m in obj['Mounts'] if m['Destination'] == '/modules']
        require(len(mounts) == 1 and mounts[0]['Type'] == 'bind' and mounts[0]['RW'] is False, 'Unsupported installed module mount')
        self.state = {'source': SOURCE_SHA, 'image': obj['Image'], 'config': configuration(obj),
                      'protected': identity(), 'source_dir': mounts[0]['Source'], 'tree': node(APP, TREE_JS),
                      'data': node(APP, SNAPSHOT_JS), 'schema': schema(DB), 'rehearsed': False}
        require(MODULE not in self.state['tree'], 'Fiber is already installed; explicit upgrade review required')
        require(not self.state['data']['pendingExisting'], 'Installed modules have pending or changed migrations')
        health = node(APP, "fetch('http://127.0.0.1:8080/health').then(r=>r.json()).then(x=>console.log(JSON.stringify(x)))")
        self.state['modules'] = health['modules']
        require(wait_health(APP, self.state['modules']), 'Baseline app unhealthy')
        private_json(self.directory / 'installed-container-private.json', obj)
        self.save()
        dump = command('docker', 'exec', DB, 'sh', '-c', 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"', timeout=180)
        (self.directory / 'database.dump').write_bytes(dump)
        self.state['backup_sha256'] = hashlib.sha256(dump).hexdigest()
        command('docker', 'cp', APP + ':/modules/.', str(self.directory / 'modules'))
        shutil.copytree(CODE / 'modules' / MODULE, self.directory / 'candidate')
        self.rehearse(obj, dump)
        require(self.current_unchanged(), 'Installed state changed during rehearsal')
        self.state['rehearsed'] = True
        self.save()
        return {'status': 'rehearsed', 'preparation': self.directory.name, 'source': SOURCE_SHA,
                'checks': self.state['checks'], 'live_mutation': False}

    def rehearse(self, original, dump):
        tag = 'ems-fiber-check-' + uuid.uuid4().hex[:12]
        db, app, network = tag + '-db', tag + '-app', tag + '-net'
        self.state['checks'] = []
        def check(label):
            self.state['checks'].append(label)
            print('PASS '+label, flush=True)
        password = uuid.uuid4().hex
        env = dict(x.split('=', 1) for x in original['Config']['Env'])
        db_user, db_name = env['PGUSER'], env['PGDATABASE']
        db_env = self.directory / 'clone-db.env'
        db_env.write_text('POSTGRES_DB='+db_name+'\nPOSTGRES_USER='+db_user+'\nPOSTGRES_PASSWORD=' + password + '\n')
        env.update(PGHOST=db, PGPORT='5432', PGPASSWORD=password, EMS_MODULES_DIR='/modules', BACKUP_DIR='/backups', PORT='8080')
        env.pop('DATABASE_URL', None)
        require(all('\n' not in v and '\r' not in v for v in env.values()), 'Unsupported environment value')
        app_env = self.directory / 'clone-app.env'
        app_env.write_text(''.join(k+'='+v+'\n' for k,v in env.items()))
        backups = self.directory / 'clone-backups'
        backups.mkdir(mode=0o777)
        backups.chmod(0o777)
        modules = self.directory / 'modules'
        candidate = modules / MODULE
        try:
            command('docker', 'network', 'create', '--internal', '--label', 'ems.fiber-check='+tag, network)
            command('docker', 'run', '-d', '--name', db, '--label', 'ems.fiber-check='+tag, '--network', network,
                    '--env-file', str(db_env), '--tmpfs', '/var/lib/postgresql/data:rw', inspect(DB)['Image'])
            for _ in range(45):
                p = subprocess.run(['docker', 'exec', db, 'pg_isready', '-U', db_user], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if p.returncode == 0:
                    break
                time.sleep(1)
            command('docker', 'exec', '-i', db, 'pg_restore', '--exit-on-error', '--no-owner', '--no-acl', '-U', db_user, '-d', db_name, data=dump, timeout=180)
            check('private-backup-restored-on-VM')
            require(schema(db, portable=True) == self.state['portable_schema'], 'Backup schema restore mismatch')
            command('docker', 'run', '-d', '--name', app, '--label', 'ems.fiber-check='+tag, '--network', network,
                    '--env-file', str(app_env), '--read-only', '--tmpfs', '/tmp:rw,size=64m,mode=1777',
                    '--cap-drop', 'ALL', '--cap-add', 'NET_RAW', '--security-opt', 'no-new-privileges:true',
                    '--mount', 'type=bind,src='+str(modules)+',dst=/modules,readonly',
                    '--mount', 'type=bind,src='+str(backups)+',dst=/backups', original['Image'])
            require(wait_health(app, self.state['modules']), 'Installed baseline failed restored startup')
            require(node(app, SNAPSHOT_JS) == self.state['data'], 'Existing records or ledger changed at startup')
            require(schema(db, portable=True) == self.state['portable_schema'], 'Existing schema changed at startup')
            check('installed-image-and-frozen-modules-startup-preserved')
            shutil.copytree(self.directory / 'candidate', candidate)
            command('docker', 'restart', app)
            expected = self.state['modules'] + [MODULE]
            require(wait_health(app, expected), 'Fiber did not load with installed runtime')
            check('fiber-migrations-and-installed-SDK-compatible')
            self.state['candidate_tree'] = node(app, TREE_JS)[MODULE]
            require(node(app, SNAPSHOT_JS) == self.state['data'] and schema(db, portable=True) == self.state['portable_schema'], 'Fiber changed existing schema or rows')
            check('existing-schema-records-permissions-and-migration-ledger-preserved')
            self.state['api'] = node(app, AUTH_CHECK_JS)
            check('configured-admin-and-fiber-API-authentication')
            command('docker', 'restart', app)
            require(wait_health(app, expected) and node(app, SNAPSHOT_JS) == self.state['data'], 'Fiber restart failed or changed existing data')
            check('fiber-restart-idempotence')
            candidate.rename(modules / ('_fiber_activation_rollback_'+tag))
            command('docker', 'restart', app)
            require(wait_health(app, self.state['modules']), 'Module removal rollback failed')
            require(node(app, SNAPSHOT_JS) == self.state['data'] and schema(db, portable=True) == self.state['portable_schema'], 'Rollback changed existing data/schema')
            check('original-app-module-removal-rollback-verified')
        finally:
            # Only unique owned disposable objects may be removed; never a live service.
            for name in (app, db):
                try:
                    obj = inspect(name)
                    if obj['Config'].get('Labels', {}).get('ems.fiber-check') == tag:
                        command('docker', 'rm', '-f', '-v', name)
                except Exception:
                    pass
            subprocess.run(['docker', 'network', 'rm', network], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for p in (db_env, app_env):
                p.unlink(missing_ok=True)

    def load(self):
        self.state = json.loads(self.evidence.read_text())
        require(self.state['source'] == SOURCE_SHA and self.state['rehearsed'], 'Missing compatible preparation')
        return self

    def current_unchanged(self):
        return (configuration(inspect(APP)) == self.state['config'] and identity() == self.state['protected']
                and node(APP, TREE_JS) == self.state['tree'] and node(APP, SNAPSHOT_JS) == self.state['data']
                and schema(DB) == self.state['schema'])

    def capture_baseline(self):
        return AppBaseline(self.state['image'], self.state['config'])

    def protected_identity(self):
        return identity()

    def verify_preconditions(self, baseline):
        require(self.state['rehearsed'] and self.current_unchanged(), 'Preparation no longer matches installed state')
        require(hashlib.sha256((self.directory / 'database.dump').read_bytes()).hexdigest() == self.state['backup_sha256'], 'Backup identity changed')
        return True

    def verify_baseline_identity(self, baseline):
        return configuration(inspect(APP)) == baseline.configuration_sha256 and node(APP, TREE_JS) == self.state['tree']

    def baseline_healthy(self):
        return wait_health(APP, self.state['modules'])

    def verify_preserved_data(self):
        return node(APP, SNAPSHOT_JS) == self.state['data'] and schema(DB) == self.state['schema']

    def edit_module(self, operation):
        # A helper with no network touches only the new module. The mounted
        # source is observed, not guessed from a checkout or Compose location.
        script = {'install': 'test ! -e /dest/fiber-planner && test ! -e /dest/_fiber_activation_staging && cp -a /candidate /dest/_fiber_activation_staging && mv /dest/_fiber_activation_staging /dest/fiber-planner',
                  'rollback': 'if test -d /dest/fiber-planner; then test ! -e /dest/_fiber_activation_rollback && mv /dest/fiber-planner /dest/_fiber_activation_rollback; fi'}[operation]
        command('docker', 'run', '--rm', '--network', 'none', '--read-only', '--user', '0',
                '--mount', 'type=bind,src='+self.state['source_dir']+',dst=/dest',
                '--mount', 'type=bind,src='+str(self.directory / 'candidate')+',dst=/candidate,readonly',
                '--entrypoint', '/bin/sh', self.state['image'], '-ec', script)

    def install_candidate(self):
        self.edit_module('install')
        self.staged = True
        tree = node(APP, TREE_JS)
        require(tree == {**self.state['tree'], MODULE: self.state['candidate_tree']}, 'Installed module bytes differ from rehearsal')
        command('docker', 'restart', APP)
        return True

    def verify_candidate(self):
        require(wait_health(APP, self.state['modules']+[MODULE]), 'Fiber not loaded on main panel')
        require(configuration(inspect(APP)) == self.state['config'], 'App configuration changed')
        require(node(APP, TREE_JS) == {**self.state['tree'], MODULE:self.state['candidate_tree']}, 'Module source changed')
        self.state['installed_api'] = node(APP, AUTH_CHECK_JS)
        return True

    def restore_baseline(self, baseline):
        tree = node(APP, TREE_JS)
        if MODULE in tree:
            require(tree[MODULE] == self.state['candidate_tree'], 'Unexpected Fiber source; refusing rollback overwrite')
            self.edit_module('rollback')
            command('docker', 'restart', APP)
        return True

    def apply(self):
        report = execute_journaled_transition(self, ROOT / 'journal')
        self.state['applied'] = report
        self.state['installed_container'] = inspect(APP)['Id']
        self.save()
        return {**report, 'source': SOURCE_SHA, 'preparation': self.directory.name,
                'fiber_version':'0.4.0-lab.6', 'url':'http://10.1.1.5:8888',
                'core_image_unchanged': True, 'protected_containers_unchanged': identity() == self.state['protected'],
                'existing_data_unchanged': self.verify_preserved_data(),
                'whole_application_sha': None, 'user_acceptance': 'pending'}


def main():
    p = argparse.ArgumentParser()
    p.add_argument('action', choices=['prepare', 'apply'])
    p.add_argument('--preparation', required=True)
    p.add_argument('--report', required=True)
    args = p.parse_args()
    activation = Activation(args.preparation)
    try:
        result = activation.prepare() if args.action == 'prepare' else activation.load().apply()
    except Exception as error:
        result = error.report if isinstance(error, TransitionFailure) else {'status':'failed','reason':str(error) if isinstance(error, RuntimeError) else type(error).__name__}
        private_json(Path(args.report), result)
        print(json.dumps(result))
        return 1
    private_json(Path(args.report), result)
    print(json.dumps(result))
    return 0


if __name__ == '__main__':
    sys.exit(main())
