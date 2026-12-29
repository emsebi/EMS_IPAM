#!/usr/bin/env python3
"""Install only Fiber into the observed app mount; never replace any service.

Rehearsal restores a private backup into an internal Docker network, exercises
the installed image, migration idempotence and removal rollback. Apply requires
that exact evidence and unchanged installed identity/data. Backups and inspect
files stay on the VM. Only redacted reports may leave it.
"""
import argparse
import difflib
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
SOURCE_SHA = 'f2db993b5cbfd1c1a7e43b6f756fd64322ad235b'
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


CONFIGURATION_FIELDS = ('Id', 'Image', 'Config', 'HostConfig', 'Mounts')


def configuration(obj):
    value = {k: obj[k] for k in CONFIGURATION_FIELDS}
    # Docker's inspect Mounts array has no semantic ordering. Compare every
    # field of every mount, but not the order produced by Docker's map traversal.
    destinations = [mount['Destination'] for mount in value['Mounts']]
    require(len(destinations) == len(set(destinations)), 'Ambiguous installed mount destinations')
    value['Mounts'] = sorted(value['Mounts'], key=lambda mount: mount['Destination'])
    return digest(value)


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
 for(const {tablename:t} of tables){if(skip.has(t)||(!includeFiber&&t.startsWith('fiber_planner_'))||t==='schema_migrations')continue;
  if(!/^[a-z0-9_]+$/.test(t))throw Error('Unexpected table');
  const rows=(await q('SELECT md5(row_to_json(t)::text) AS h FROM "'+t+'" t ORDER BY h')).rows;
  result.tables[t]={count:rows.length,sha:sha(JSON.stringify(rows))};
 }
 result.ledger=(await q("SELECT module_id,version,checksum FROM schema_migrations "+(includeFiber?"":"WHERE module_id <> 'fiber-planner'")+" ORDER BY module_id,version")).rows;
 const ledger=new Map(result.ledger.map(x=>[x.module_id+'/'+x.version,x.checksum]));
 const expected=[['core','001-baseline-1.7','/app/server/schema.sql']];
 for(const f of fs.readdirSync('/app/server/migrations').filter(x=>x.endsWith('.sql')))expected.push(['core',f.slice(0,-4),'/app/server/migrations/'+f]);
 const root=process.env.EMS_MODULES_DIR||'/modules';
 for(const name of fs.readdirSync(root)){
  if((!includeFiber&&name==='fiber-planner')||name.startsWith('_'))continue;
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


def canonical_constraint_cast(line):
    """Normalize only PostgreSQL's equivalent varchar-literal array -> text cast.

    Restore reparses an array cast as individual element casts. Keep every
    literal, its order, the varchar cast and all surrounding CHECK SQL. Do not
    normalize general expressions, quoted identifiers or escape/dollar strings.
    Live pre/post identity uses the strict fingerprint, never this conversion.
    """
    if not line.lstrip().startswith(b'CONSTRAINT ') or any(x in line for x in (b'\\', b'$', b'"')):
        return line
    literal = rb"'(?:[^']|'')*'::character varying"
    pattern = re.compile(rb"\(\(ARRAY\[(" + literal + rb"(?:, " + literal + rb")*)\]\)::text\[\]\)")
    strings = [(m.start(), m.end()) for m in re.finditer(rb"'(?:[^']|'')*'", line)]
    def replace(match):
        if any(start <= match.start() < end for start, end in strings):
            return match.group()
        items = re.findall(literal, match.group(1))
        return b'(ARRAY[' + b', '.join(b'(' + item + b')::text' for item in items) + b'])'
    return pattern.sub(replace, line)


def schema_fingerprint(raw, portable=False):
    lines = [x for x in raw.splitlines() if not x.startswith((b'\\restrict ', b'\\unrestrict '))]
    if not portable:
        return hashlib.sha256(b'\n'.join(lines)).hexdigest()
    blocks, current = [], []
    for line in lines:
        if line.startswith(b'-- Name: '):
            if current:
                blocks.append(b'\n'.join(current).strip())
            current = [line.split(b'; Owner: ', 1)[0]]
        elif line not in (b'--', b'-- PostgreSQL database dump', b'-- PostgreSQL database dump complete') and not line.startswith((b'-- Dumped from database version ', b'-- Dumped by pg_dump version ')):
            current.append(canonical_constraint_cast(line))
    if current:
        blocks.append(b'\n'.join(current).strip())
    return hashlib.sha256(b'\n\n'.join(sorted(x for x in blocks if x))).hexdigest()


def schema_dump(db, include_fiber=False):
    return command('docker', 'exec', db, 'sh', '-c',
                  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --schema-only --no-owner --no-acl' +
                  ('' if include_fiber else ' --exclude-table="fiber_planner_*"'))


def schema(db, portable=False, include_fiber=False):
    return schema_fingerprint(schema_dump(db, include_fiber), portable)


def schema_difference(before, after):
    """Public diagnostics describe structure, never SQL literals or row data."""
    def safe(line):
        if line.startswith('-- Name: '):
            name = line.split('; Owner: ', 1)[0]
            if re.fullmatch(r'[-;: A-Za-z0-9_]+', name):
                return name
        if not line.strip():
            return 'blank'
        if line.startswith('--'):
            return 'dump comment'
        if line.startswith('\\'):
            return 'psql dump guard'
        if line.lstrip().startswith('CONSTRAINT '):
            # Constraint expressions are schema, but literal values may be
            # private. Keep only SQL structure and stable hashes of literals.
            value = re.sub(r"'(?:[^']|'')*'", lambda v: "'<literal:"+hashlib.sha256(v.group().encode()).hexdigest()[:10]+">'", line.strip())
            return value[:1200]
        token = re.match(r'[A-Z]+\b', line.lstrip())
        return 'SQL ' + (token.group() if token else 'body') + ' (redacted)'
    def lines(raw):
        return [x.split('; Owner: ', 1)[0] if x.startswith('-- Name: ') else x
                for x in raw.decode().splitlines() if not x.startswith(('\\restrict ', '\\unrestrict '))]
    delta = list(difflib.unified_diff(lines(before), lines(after), n=0))
    changed = [x for x in delta if x[:1] in ('+', '-') and not x.startswith(('+++', '---'))]
    return {'changed_lines': len(changed), 'changes': [x[0]+safe(x[1:]) for x in changed[:80]],
            'truncated': len(changed)>80, 'before_sha256': hashlib.sha256(before).hexdigest(),
            'after_sha256': hashlib.sha256(after).hexdigest()}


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
 let stage='login',cookie;
 try{
 const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-EMS-CSRF':'1'},body:JSON.stringify({username:process.env.EMS_ADMIN_USERNAME,password:process.env.EMS_ADMIN_PASSWORD})});
 if(!login.ok){console.log(JSON.stringify({ok:false,stage,status:login.status}));return;}
 cookie=login.headers.get('set-cookie').split(';')[0];const h={Cookie:cookie,'X-EMS-CSRF':'1'};
 const paths=['/api/modules','/api/fiber-planner/companies','/m/fiber-planner/index.mjs','/m/fiber-planner/style.css'];
 for(const path of paths){stage=path;const r=await fetch(base+path,{headers:h});if(!r.ok){console.log(JSON.stringify({ok:false,stage,status:r.status}));return;}}
 stage='unauthenticated-guard';const a=await fetch(base+'/api/fiber-planner/companies');
 if(a.status!==401){console.log(JSON.stringify({ok:false,stage,status:a.status}));return;}
 console.log(JSON.stringify({ok:true,authenticatedReads:paths.length,unauthenticatedStatus:a.status}));
 }catch{console.log(JSON.stringify({ok:false,stage,status:null}));}
 finally{if(cookie)await fetch(base+'/api/auth/logout',{method:'POST',headers:{Cookie:cookie,'X-EMS-CSRF':'1'}}).catch(()=>{});}
})();
'''


UI_FILES = frozenset(('public/index.mjs', 'public/style.css', 'module.json'))


def module_inventory(directory):
    """Include file/directory permissions and reject links before any live edit."""
    result = {}
    def walk(path):
        require(not path.is_symlink(), 'Linked module source is forbidden')
        mode = path.stat().st_mode & 0o777
        key = path.relative_to(directory).as_posix()
        if path.is_dir():
            result[key] = ('directory', mode, None)
            for child in sorted(path.iterdir()):
                walk(child)
        else:
            require(path.is_file(), 'Unsupported module source')
            result[key] = ('file', mode, hashlib.sha256(path.read_bytes()).hexdigest())
    walk(directory)
    return result


def module_tree(directory):
    entries = [[path, mode, checksum] for path, (kind, mode, checksum) in module_inventory(directory).items() if kind == 'file']
    return hashlib.sha256(json.dumps(entries, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def assert_owned_clone_removed(tag):
    require(re.fullmatch(r'ems-fiber-check-[a-f0-9]{12}', tag), 'Invalid owned clone label')
    selector = 'label=ems.fiber-check='+tag
    require(not command('docker', 'ps', '-aq', '--filter', selector).strip(), 'Owned rehearsal containers remain; cleanup not confirmed')
    require(not command('docker', 'network', 'ls', '-q', '--filter', selector).strip(), 'Owned rehearsal network remains; cleanup not confirmed')


def assert_ui_upgrade(previous, candidate):
    before, after = module_inventory(previous), module_inventory(candidate)
    require(before.keys() == after.keys(), 'UI upgrade cannot add or remove module files')
    changed = []
    for path in before:
        require(before[path][:2] == after[path][:2], 'UI upgrade cannot change file type or permissions')
        if before[path] != after[path]:
            require(path in UI_FILES, 'UI upgrade contains backend, migration or unsupported asset changes')
            changed.append(path)
    old = json.loads((previous / 'module.json').read_text())
    new = json.loads((candidate / 'module.json').read_text())
    require(old.pop('version') == '0.5.2-lab.9' and new.pop('version') == '0.5.3-lab.10', 'Unreviewed UI upgrade versions')
    require(old == new, 'UI upgrade cannot change module permissions or configuration')
    require('module.json' in changed and len(changed) > 1, 'No UI upgrade to install')
    return sorted(changed)


def upgrade_script(operation, preparation, destination='/dest', candidate='/candidate'):
    """Stage before swapping; retain both versions for a recoverable partial swap."""
    import shlex
    require(re.fullmatch(r'[0-9]+', preparation), 'Invalid preparation ID')
    active = shlex.quote(destination + '/' + MODULE)
    staging = shlex.quote(destination + '/_fiber_activation_staging_' + preparation)
    previous = shlex.quote(destination + '/_fiber_activation_previous_' + preparation)
    failed = shlex.quote(destination + '/_fiber_activation_failed_' + preparation)
    if operation == 'install':
        return (f'test -d {active} && test ! -e {previous} && test ! -e {staging} && '
                f'cp -a {shlex.quote(candidate)} {staging} && mv {active} {previous} && mv {staging} {active}')
    require(operation == 'rollback', 'Invalid upgrade operation')
    return (f'test -d {previous} && test ! -e {failed} && '
            f'if test -e {active}; then mv {active} {failed}; fi && mv {previous} {active}')


class Activation:
    def __init__(self, preparation, upgrade=False):
        self.directory = ROOT / preparation
        require(re.fullmatch(r'[0-9]+', preparation), 'Invalid preparation ID')
        self.evidence = self.directory / 'evidence.json'
        self.state = None
        self.staged = False
        self.upgrade = upgrade
        self.source = SOURCE_SHA
        self.migration_upgrade = False
        self.backend_upgrade = False

    def upgrade_flags(self):
        return {'ui_only_upgrade': self.upgrade and not (self.migration_upgrade or self.backend_upgrade),
                'additive_migration_upgrade': self.migration_upgrade, 'backend_module_upgrade': self.backend_upgrade}

    def review_upgrade(self, previous, candidate):
        return assert_ui_upgrade(previous, candidate)

    def prepare_rehearsal_records(self, app, db):
        pass

    def rehearsal_snapshot(self, app):
        return self.snapshot(app)

    def verify_rehearsal_extension(self, app, db):
        pass

    def snapshot(self, app):
        return node(app, 'const includeFiber='+json.dumps(self.upgrade)+';\n'+SNAPSHOT_JS)

    def schema(self, db, portable=False):
        return schema(db, portable, include_fiber=self.upgrade)

    def schema_dump(self, db):
        return schema_dump(db, include_fiber=self.upgrade)

    def expected_modules(self):
        return self.state['modules'] if self.upgrade else self.state['modules'] + [MODULE]

    def previous_tree(self):
        name = '_fiber_activation_previous_' + self.directory.name
        source = TREE_JS.replace("!name.startsWith('_fiber_activation_')", 'name==='+json.dumps(name))
        return node(APP, source).get(name)

    def save(self):
        private_json(self.evidence, self.state)

    def inspect_restore(self):
        return {'status': 'diagnosed', 'live_mutation': False,
                'schema_difference': schema_difference((self.directory / 'schema-before-private.sql').read_bytes(),
                                                       (self.directory / 'schema-restored-private.sql').read_bytes())}

    def prepare(self):
        os.umask(0o077)
        ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.directory.mkdir(mode=0o700)
        obj = inspect(APP)
        require(obj['State']['Running'], 'Existing app is stopped')
        mounts = [m for m in obj['Mounts'] if m['Destination'] == '/modules']
        require(len(mounts) == 1 and mounts[0]['Type'] == 'bind' and mounts[0]['RW'] is False, 'Unsupported installed module mount')
        self.state = {'source': self.source, 'upgrade': self.upgrade, 'configuration_format': 'mount-destination-order-v1', 'image': obj['Image'], 'config': configuration(obj),
                      'protected': identity(), 'source_dir': mounts[0]['Source'], 'tree': node(APP, TREE_JS),
                      'data': self.snapshot(APP), 'schema': self.schema(DB), 'portable_schema': self.schema(DB, portable=True), 'rehearsed': False}
        (self.directory / 'schema-before-private.sql').write_bytes(self.schema_dump(DB))
        require((MODULE in self.state['tree']) == self.upgrade, 'Installed Fiber state does not match explicit operation')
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
        (self.directory / 'modules').chmod(0o755)
        shutil.copytree(CODE / 'modules' / MODULE, self.directory / 'candidate')
        if self.upgrade:
            self.state['changed_ui_files'] = self.review_upgrade(self.directory / 'modules' / MODULE, self.directory / 'candidate')
        self.rehearse(obj, dump)
        require(self.current_unchanged(), 'Installed state changed during rehearsal')
        self.state['rehearsed'] = True
        self.save()
        return {'status': 'rehearsed', 'preparation': self.directory.name, 'source': self.source,
                'checks': self.state['checks'], **self.upgrade_flags(),
                'changed_ui_files': self.state.get('changed_ui_files', []), 'live_mutation': False}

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
            restored_schema = self.schema_dump(db)
            if schema_fingerprint(restored_schema, True) != self.state['portable_schema']:
                (self.directory / 'schema-restored-private.sql').write_bytes(restored_schema)
                print(json.dumps({'schema_difference': schema_difference((self.directory / 'schema-before-private.sql').read_bytes(), restored_schema)}), flush=True)
                raise RuntimeError('Backup schema restore mismatch; private structural evidence retained')
            command('docker', 'run', '-d', '--name', app, '--label', 'ems.fiber-check='+tag, '--network', network,
                    '--env-file', str(app_env), '--read-only', '--tmpfs', '/tmp:rw,size=64m,mode=1777',
                    '--cap-drop', 'ALL', '--cap-add', 'NET_RAW', '--security-opt', 'no-new-privileges:true',
                    '--mount', 'type=bind,src='+str(modules)+',dst=/modules,readonly',
                    '--mount', 'type=bind,src='+str(backups)+',dst=/backups', original['Image'])
            require(wait_health(app, self.state['modules']), 'Installed baseline failed restored startup')
            require(self.snapshot(app) == self.state['data'], 'Existing records or ledger changed at startup')
            require(self.schema(db, portable=True) == self.state['portable_schema'], 'Existing schema changed at startup')
            check('installed-image-and-frozen-modules-startup-preserved')
            if self.upgrade:
                candidate.rename(modules / ('_fiber_activation_previous_'+self.directory.name))
                check('reviewed-additive-module-migrations' if self.migration_upgrade else 'exact-module-backend-allowlist-and-unchanged-migrations' if self.backend_upgrade else 'UI-only-allowlist-and-unchanged-backend-migrations')
            shutil.copytree(self.directory / 'candidate', candidate)
            command('docker', 'restart', app)
            expected = self.expected_modules()
            require(wait_health(app, expected), 'Fiber did not load with installed runtime')
            check('fiber-migrations-and-installed-SDK-compatible' if self.migration_upgrade or not self.upgrade else 'fiber-backend-upgrade-and-installed-SDK-compatible' if self.backend_upgrade else 'fiber-UI-upgrade-and-installed-SDK-compatible')
            self.state['candidate_tree'] = node(app, TREE_JS)[MODULE]
            require(self.snapshot(app) == self.state['data'] and self.schema(db, portable=True) == self.state['portable_schema'], 'Fiber changed existing schema or rows')
            check('existing-schema-records-permissions-and-migration-ledger-preserved')
            self.state['api'] = node(app, AUTH_CHECK_JS)
            require(self.state['api'].get('ok') is True, 'Fiber API compatibility failed at '+str(self.state['api'].get('stage'))+' status '+str(self.state['api'].get('status')))
            check('configured-admin-and-fiber-API-authentication')
            self.prepare_rehearsal_records(app, db)
            retained_data = self.rehearsal_snapshot(app)
            command('docker', 'restart', app)
            require(wait_health(app, expected) and self.rehearsal_snapshot(app) == retained_data, 'Fiber restart failed or changed existing data')
            check('fiber-restart-idempotence')
            candidate.rename(modules / ('_fiber_activation_rollback_'+tag))
            if self.upgrade:
                (modules / ('_fiber_activation_previous_'+self.directory.name)).rename(candidate)
            command('docker', 'restart', app)
            require(wait_health(app, self.state['modules']), 'Module rollback failed')
            require(node(app, TREE_JS) == self.state['tree'], 'Rollback did not restore exact module bytes')
            require(self.rehearsal_snapshot(app) == retained_data and self.schema(db, portable=True) == self.state['portable_schema'], 'Rollback changed existing data/schema')
            self.verify_rehearsal_extension(app, db)
            check('original-Fiber-version-rollback-verified' if self.upgrade else 'original-app-module-removal-rollback-verified')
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
            assert_owned_clone_removed(tag)
            check('owned-restored-clone-and-network-cleanup-verified')

    def load(self):
        self.state = json.loads(self.evidence.read_text())
        require(self.state['source'] == self.source and self.state.get('upgrade', False) == self.upgrade and self.state['rehearsed'], 'Missing compatible preparation')
        self.normalize_preparation_configuration()
        return self

    def normalize_preparation_configuration(self):
        if self.state.get('configuration_format') == 'mount-destination-order-v1':
            return
        require('configuration_format' not in self.state, 'Unsupported preparation configuration format')
        original = json.loads((self.directory / 'installed-container-private.json').read_text())
        require(digest({k: original[k] for k in CONFIGURATION_FIELDS}) == self.state['config'], 'Original private configuration identity changed')
        self.state['config'] = configuration(original)
        self.state['configuration_format'] = 'mount-destination-order-v1'

    def current_unchanged(self):
        return (configuration(inspect(APP)) == self.state['config'] and identity() == self.state['protected']
                and node(APP, TREE_JS) == self.state['tree'] and self.snapshot(APP) == self.state['data']
                and self.schema(DB) == self.state['schema'])

    def precondition_status(self):
        checks = {
            'app_configuration': lambda: configuration(inspect(APP)) == self.state['config'],
            'protected_identity': lambda: identity() == self.state['protected'],
            'module_sources': lambda: node(APP, TREE_JS) == self.state['tree'],
            'stored_rows_and_ledger': lambda: self.snapshot(APP) == self.state['data'],
            'schema': lambda: self.schema(DB) == self.state['schema'],
            'backup': lambda: hashlib.sha256((self.directory / 'database.dump').read_bytes()).hexdigest() == self.state['backup_sha256'],
            'candidate_source': lambda: module_tree(self.directory / 'candidate') == self.state['candidate_tree'],
        }
        result = {}
        for name, check in checks.items():
            try:
                result[name] = check()
            except Exception as error:
                result[name] = {'error_type': type(error).__name__}
        original = json.loads((self.directory / 'installed-container-private.json').read_text())
        current = inspect(APP)
        differences = [key for key in CONFIGURATION_FIELDS if original[key] != current[key]]
        return {'status': 'inspected', 'live_mutation': False, 'preconditions': result,
                'raw_configuration_fields_differ': differences,
                'equivalent_after_mount_order_normalization': configuration(original) == configuration(current)}

    def capture_baseline(self):
        return AppBaseline(self.state['image'], self.state['config'])

    def protected_identity(self):
        return identity()

    def verify_preconditions(self, baseline):
        require(self.state['rehearsed'] and self.current_unchanged(), 'Preparation no longer matches installed state')
        require(hashlib.sha256((self.directory / 'database.dump').read_bytes()).hexdigest() == self.state['backup_sha256'], 'Backup identity changed')
        require(module_tree(self.directory / 'candidate') == self.state['candidate_tree'], 'Prepared candidate identity changed')
        return True

    def verify_baseline_identity(self, baseline):
        return configuration(inspect(APP)) == baseline.configuration_sha256 and node(APP, TREE_JS) == self.state['tree']

    def baseline_healthy(self):
        return wait_health(APP, self.state['modules'])

    def verify_preserved_data(self):
        return self.snapshot(APP) == self.state['data'] and self.schema(DB) == self.state['schema']

    def edit_module(self, operation):
        # A helper with no network touches only the new module. The mounted
        # source is observed, not guessed from a checkout or Compose location.
        script = {'install': 'test ! -e /dest/fiber-planner && test ! -e /dest/_fiber_activation_staging && cp -a /candidate /dest/_fiber_activation_staging && mv /dest/_fiber_activation_staging /dest/fiber-planner',
                  'rollback': 'if test -d /dest/fiber-planner; then test ! -e /dest/_fiber_activation_rollback && mv /dest/fiber-planner /dest/_fiber_activation_rollback; fi'}[operation]
        if self.upgrade:
            script = upgrade_script(operation, self.directory.name)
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
        require(wait_health(APP, self.expected_modules()), 'Fiber not loaded on main panel')
        require(configuration(inspect(APP)) == self.state['config'], 'App configuration changed')
        require(node(APP, TREE_JS) == {**self.state['tree'], MODULE:self.state['candidate_tree']}, 'Module source changed')
        self.state['installed_api'] = node(APP, AUTH_CHECK_JS)
        require(self.state['installed_api'].get('ok') is True, 'Installed Fiber API compatibility failed')
        return True

    def restore_baseline(self, baseline):
        tree = node(APP, TREE_JS)
        if self.upgrade:
            if tree.get(MODULE) == self.state['tree'][MODULE]:
                return True
            require(tree.get(MODULE) in (None, self.state['candidate_tree']), 'Unexpected Fiber source; refusing rollback overwrite')
            require(self.previous_tree() == self.state['tree'][MODULE], 'Previous Fiber identity changed; refusing rollback')
            self.edit_module('rollback')
            command('docker', 'restart', APP)
            return True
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
        return {**report, 'source': self.source, **self.upgrade_flags(), 'preparation': self.directory.name,
                'fiber_version':json.loads((self.directory / 'candidate' / 'module.json').read_text())['version'], 'url':'http://10.1.1.5:8888',
                'core_image_unchanged': True, 'protected_containers_unchanged': identity() == self.state['protected'],
                'existing_data_unchanged': self.verify_preserved_data(),
                'whole_application_sha': None, 'user_acceptance': 'pending'}


REHEARSAL_FIXTURE_JS = r"""
(async()=>{
 let cookie,stage='login';
 try{
 const login=await fetch('http://127.0.0.1:8080/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-EMS-CSRF':'1'},body:JSON.stringify({username:process.env.EMS_ADMIN_USERNAME,password:process.env.EMS_ADMIN_PASSWORD})});
 if(!login.ok)throw Error('Login failed');cookie=login.headers.get('set-cookie').split(';')[0];
 const api=async(method,path,body,status=200)=>{
  stage=method+' '+path.split('?')[0].replace(/[a-f0-9-]{36}/g,'<fixture>');
  const r=await fetch('http://127.0.0.1:8080'+path,{method,headers:{Cookie:cookie,'Content-Type':'application/json','X-EMS-CSRF':'1'},...(body?{body:JSON.stringify(body)}:{})});
  if(r.status!==status)throw Error('Unexpected API result');return r.json();
 };
 const {items}=await api('GET','/api/fiber-planner/companies');if(!items.length)throw Error('No existing company');
 await createFixture(api,items[0].id,background,'all');
 console.log(JSON.stringify({ok:true}));
 }catch{console.log(JSON.stringify({ok:false,stage}));}
 finally{if(cookie)await fetch('http://127.0.0.1:8080/api/auth/logout',{method:'POST',headers:{Cookie:cookie,'X-EMS-CSRF':'1'}}).catch(()=>{});}
})();
"""

# Exact reviewed additive release. Rollback keeps these tables and all new rows;
# old Fiber ignores them. No live database restore or DROP is permitted.
ADDITIVE_SOURCE = '031ce689b2af1c4f5d7e45a0df45adae1fa24ada'
PREVIOUS_TREE = '681e7dfa5d968f242afa426a4cd263de09c9e1ff717ce42d2fb3d46143e22044'
ADDITIVE_TREE = '62bf44da27b1fa7d864c8287eb1c3e7638313831a604c7e8cebbf12c062a36d8'
ADDED_TABLES = frozenset(('fiber_planner_map_links', 'fiber_planner_geo_points',
                          'fiber_planner_panels', 'fiber_planner_optical_links', 'fiber_planner_optical_ends',
                          'fiber_planner_termination_faces', 'fiber_planner_panel_sockets',
                          'fiber_planner_patch_cords', 'fiber_planner_adapter_continuity'))
ADDED_MIGRATIONS = {
 '006-map-links': '6674f42833ed2291447622e97287c4e257c17e59445613e9be6a84d2af171751',
 '007-geographic-points': 'ae80c7bd3b06c9e3a724a51c78923a392c5d511ed09547062d0d151abd78407e',
 '008-optical-terminations': '90ef82103391b3683d139ce4b64845d0d7bc33d39a52218e0853a60acc84a1a8',
 '009-termination-faces': 'ed91f589daecabc81bfc9927f3446ba7918cff3140ca8913105438fc807e9b75',
 '010-panel-revisions': 'b82672b2f787a4250d42aeadf5e41f32614c82d36f2e68add4c02b2dbbdcf9a0',
 '011-panel-sockets': '854bcbe13e65ae93d301de3f42daa43e2c31f4e10c40017dd0b02593a993a733',
 '012-patch-cords': 'da4e95654a367927df54c855636217a7f911bb9d78335d59f96b7b4abf8ffa6e',
 '013-adapter-continuity': 'c64d45bd5c174c57b869be10df7cb533b29a22dcaa8890479af67aa82d68d1da',
}

# These two functions belong entirely to the new socket tables. Retain every
# other function and every pre-existing table in the strict baseline fingerprint.
ADDED_FUNCTIONS = frozenset((b'fiber_planner_refresh_panel_sockets(uuid)',
                            b'fiber_planner_sync_panel_sockets()'))


def split_added_functions(raw):
    existing, added, names = [], [], set()
    for block in re.split(rb'(?m)(?=^-- Name: )', raw):
        header = re.match(rb'-- Name: ([^;]+); Type: FUNCTION; Schema: public; Owner: [^\n]*\n', block)
        if header and header[1] in ADDED_FUNCTIONS:
            require(header[1] not in names, 'Duplicate additive function in schema dump')
            names.add(header[1])
            added.append(block)
        else:
            existing.append(block)
    return b''.join(existing), b''.join(added), names


def added_ledger(snapshot):
    return [r for r in snapshot['ledger'] if r['module_id'] == MODULE and r['version'] in ADDED_MIGRATIONS]


def stable_snapshot(snapshot):
    tables = set(snapshot['tables']) & ADDED_TABLES
    ledger = added_ledger(snapshot)
    if tables or ledger:
        require(tables == ADDED_TABLES, 'Incomplete additive Fiber schema')
        require(len(ledger) == len(ADDED_MIGRATIONS) and
                {r['version']: r['checksum'] for r in ledger} == ADDED_MIGRATIONS, 'Unexpected additive migration ledger')
    return {**snapshot, 'tables': {k:v for k,v in snapshot['tables'].items() if k not in ADDED_TABLES},
            'ledger': [r for r in snapshot['ledger'] if r not in ledger]}


class AdditiveActivation(Activation):
    def __init__(self, preparation):
        super().__init__(preparation, upgrade=True)
        self.source = ADDITIVE_SOURCE
        self.migration_upgrade = True

    def full_snapshot(self, app):
        return super().snapshot(app)

    def snapshot(self, app):
        return stable_snapshot(self.full_snapshot(app))

    def schema_dump(self, db):
        # Exact new tables only; every pre-existing Fiber and other schema stays checked.
        raw = command('docker', 'exec', db, 'sh', '-c',
                       'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --schema-only --no-owner --no-acl ' +
                       ' '.join('--exclude-table=public.'+t for t in sorted(ADDED_TABLES)))
        return split_added_functions(raw)[0]

    def schema(self, db, portable=False):
        return schema_fingerprint(self.schema_dump(db), portable)

    def added_schema(self, db):
        raw = command('docker', 'exec', db, 'sh', '-c',
                      'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --schema-only --no-owner --no-acl ' +
                      ' '.join('--table=public.'+t for t in sorted(ADDED_TABLES)))
        full = schema_dump(db, include_fiber=True)
        _, functions, names = split_added_functions(full)
        require(names == ADDED_FUNCTIONS, 'Incomplete additive Fiber functions')
        return digest({'tables': schema_fingerprint(raw, True),
                       'functions': schema_fingerprint(functions, True)})

    def additions_absent(self, app):
        raw = self.full_snapshot(app)
        return not(set(raw['tables']) & ADDED_TABLES) and not added_ledger(raw)

    def prepare(self):
        if self.evidence.exists():
            # Reuse only this exact source/backup after all installed preconditions.
            # This avoids a second backup/rehearsal when a queued run resumes.
            self.load()
            self.verify_preconditions(self.capture_baseline())
            return {'status': 'rehearsed', 'preparation': self.directory.name, 'source': self.source,
                    'checks': self.state['checks'], 'additive_migration_upgrade': True,
                    'reused_verified_preparation': True, 'live_mutation': False}
        require(self.additions_absent(APP), 'Additive release is already present or partially applied; inspect before proceeding')
        require(not split_added_functions(schema_dump(DB, include_fiber=True))[2],
                'Additive Fiber functions already exist; inspect before proceeding')
        return super().prepare()

    def review_upgrade(self, previous, candidate):
        require(module_tree(previous) == PREVIOUS_TREE, 'Installed Fiber is not the reviewed 0.5.3 baseline')
        require(module_tree(candidate) == ADDITIVE_TREE, 'Candidate is not the reviewed 0.12.0 source')
        before, after = module_inventory(previous), module_inventory(candidate)
        require(before.keys() <= after.keys(), 'Additive upgrade cannot remove existing module files')
        require(all(before[p][:2] == after[p][:2] for p in before), 'Existing module permissions changed')
        return sorted(p for p in after if before.get(p) != after[p])

    def current_unchanged(self):
        return self.additions_absent(APP) and super().current_unchanged()

    def prepare_rehearsal_records(self, app, db):
        raw = self.full_snapshot(app)
        stable_snapshot(raw)
        require(all(raw['tables'][t]['count'] == 0 for t in ADDED_TABLES), 'New Fiber tables must start empty')
        self.state['added_schema'] = self.added_schema(db)
        helper = (CODE / 'scripts/fiber-installed-fixture.cjs').read_text()
        fixture = node(app, helper + REHEARSAL_FIXTURE_JS)
        require(fixture.get('ok') is True, 'Isolated Fiber fixture failed at '+str(fixture.get('stage')))
        self.state['checks'].append('saved-map-links-geographic-positions-splices-panel-faces-sockets-cords-adapters-and-trace')

    def rehearsal_snapshot(self, app):
        return self.full_snapshot(app)

    def verify_rehearsal_extension(self, app, db):
        require(self.added_schema(db) == self.state['added_schema'], 'Rollback changed new Fiber schema')
        require(all(self.full_snapshot(app)['tables'][t]['count'] > 0 for t in ADDED_TABLES), 'Rollback lost new Fiber records')
        self.state['checks'].append('old-Fiber-rollback-retains-all-new-records-and-ledger')

    def verify_preserved_data(self):
        if not super().verify_preserved_data():
            return False
        raw = self.full_snapshot(APP)
        if set(raw['tables']) & ADDED_TABLES:
            return self.added_schema(DB) == self.state['added_schema']
        # A failed startup may commit no migrations at all. Restored baseline
        # data is still valid; verify_candidate separately requires every addition.
        return True

    def verify_candidate(self):
        super().verify_candidate()
        require(set(self.full_snapshot(APP)['tables']) >= ADDED_TABLES, 'New Fiber migrations did not apply')
        # Browser checks participate in the transition, so a failed UI check rolls back.
        command('node', str(CODE / 'docker-app/tests/fiber-installed-additive-browser.mjs'), timeout=180)
        return True


def main():
    p = argparse.ArgumentParser()
    p.add_argument('action', choices=['prepare', 'apply', 'prepare-apply', 'inspect-restore', 'prepare-upgrade', 'apply-upgrade', 'inspect-upgrade', 'prepare-additive', 'apply-additive', 'inspect-additive'])
    p.add_argument('--preparation', required=True)
    p.add_argument('--report', required=True)
    args = p.parse_args()
    activation = AdditiveActivation(args.preparation) if args.action.endswith('-additive') else Activation(args.preparation, upgrade=args.action.endswith('-upgrade'))
    try:
        if args.action in ('inspect-upgrade', 'inspect-additive'):
            result = activation.load().precondition_status()
        elif args.action == 'inspect-restore':
            result = activation.inspect_restore()
        elif args.action == 'prepare-apply':
            preparation = activation.prepare()
            print(json.dumps(preparation), flush=True)
            result = activation.load().apply()
        else:
            result = activation.prepare() if args.action in ('prepare', 'prepare-upgrade', 'prepare-additive') else activation.load().apply()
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
