import importlib.util
from pathlib import Path
import sys
import json
import subprocess
import unittest
import tempfile
import shutil
import hashlib
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
spec = importlib.util.spec_from_file_location('fiber_activation', Path(__file__).resolve().parents[1] / 'fiber-installed-activation.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class ActivationGuardTests(unittest.TestCase):
    def test_api_probe_uses_public_asset_urls_and_does_not_log_credentials(self):
        fixture="""
        const assert=require('node:assert/strict');let loggedOut=false;
        process.env.EMS_ADMIN_PASSWORD='private-fixture-password';
        global.fetch=async (url,options={})=>{
         const path=new URL(url).pathname;
         if(path==='/api/auth/login')return {ok:true,headers:{get:()=> 'session=private-cookie; HttpOnly'}};
         if(path==='/api/auth/logout'){loggedOut=true;return {ok:true};}
         if(path==='/api/fiber-planner/companies'&&!options.headers)return {status:401};
         const ok=['/api/modules','/api/fiber-planner/companies','/m/fiber-planner/index.mjs','/m/fiber-planner/style.css'].includes(path);
         return {ok,status:ok?200:404};
        };process.on('beforeExit',()=>assert.equal(loggedOut,true));
        """
        result=subprocess.run(['node','-e',fixture+m.AUTH_CHECK_JS],capture_output=True,text=True,check=True)
        self.assertEqual(json.loads(result.stdout),{'ok':True,'authenticatedReads':4,'unauthenticatedStatus':401})
        self.assertNotIn('private',result.stdout+result.stderr)

    def test_api_probe_reports_authentication_failure_without_secret(self):
        fixture="process.env.EMS_ADMIN_PASSWORD='private-password';global.fetch=async()=>({ok:false,status:401});"
        result=subprocess.run(['node','-e',fixture+m.AUTH_CHECK_JS],capture_output=True,text=True,check=True)
        self.assertEqual(json.loads(result.stdout),{'ok':False,'stage':'login','status':401})
        self.assertNotIn('private',result.stdout+result.stderr)

    def test_literal_array_cast_restore_is_equivalent_but_strict_identity_is_not_relaxed(self):
        before=b" CONSTRAINT vendor_check CHECK (((vendor)::text = ANY ((ARRAY['one'::character varying, 'two'::character varying])::text[])))"
        after=b" CONSTRAINT vendor_check CHECK (((vendor)::text = ANY (ARRAY[('one'::character varying)::text, ('two'::character varying)::text])))"
        self.assertEqual(m.canonical_constraint_cast(before),after)
        self.assertEqual(m.schema_fingerprint(before,True),m.schema_fingerprint(after,True))
        self.assertNotEqual(m.schema_fingerprint(before),m.schema_fingerprint(after))
        for changed in (after.replace(b'two',b'three'),after.replace(b'ANY',b'ALL'),after.replace(b'character varying',b'character'),after+b' NOT VALID'):
            if changed!=after:self.assertNotEqual(m.schema_fingerprint(before,True),m.schema_fingerprint(changed,True))

    def test_cast_canonicalization_keeps_literal_order_and_escaped_quotes(self):
        before=b"CONSTRAINT c CHECK (x = ANY ((ARRAY['a''b'::character varying, 'a,b'::character varying])::text[])))"
        after=b"CONSTRAINT c CHECK (x = ANY (ARRAY[('a''b'::character varying)::text, ('a,b'::character varying)::text])))"
        self.assertEqual(m.canonical_constraint_cast(before),after)
        self.assertNotEqual(m.canonical_constraint_cast(before),after.replace(b"'a''b'",b"__first__").replace(b"'a,b'",b"'a''b'").replace(b"__first__",b"'a,b'"))

    def test_general_array_expressions_and_nonconstraint_sql_remain_strict(self):
        for line in (b"CONSTRAINT c CHECK (x = ANY ((ARRAY[column_value::character varying])::text[])))",
                     b"CONSTRAINT c CHECK (x = ANY ((ARRAY['a'::text])::text[])))",
                     b"SELECT ((ARRAY['a'::character varying])::text[])",
                     b"CONSTRAINT c CHECK (x = '((ARRAY[''a''::character varying])::text[])')",
                     b"CONSTRAINT c CHECK (x = $$((ARRAY['a'::character varying])::text[])$$)",
                     b'CONSTRAINT "c" CHECK (x = ANY ((ARRAY[\'a\'::character varying])::text[])))'):
            self.assertEqual(m.canonical_constraint_cast(line),line)

    def test_schema_diagnostics_do_not_publish_sql_values_or_comments(self):
        before=b"-- Name: t; Type: TABLE; Schema: public; Owner: old\nCREATE TABLE t(id integer);\n\\restrict abc\n"
        after=b"-- Name: t; Type: TABLE; Schema: public; Owner: new\nCREATE TABLE t(id text DEFAULT 'private-value');\n-- private-comment\n\\restrict def\n"
        report=m.schema_difference(before, after)
        self.assertEqual(report['changed_lines'], 3)
        self.assertFalse(report['truncated'])
        self.assertNotIn('private', str(report))
        self.assertNotIn('Owner:', str(report))
        self.assertIn('+SQL CREATE (redacted)', report['changes'])

    def test_schema_diagnostics_do_not_confuse_dump_guards_with_ddl(self):
        before=b"\\restrict abc\n-- Name: t; Type: TABLE; Schema: public; Owner: old\nCREATE TABLE t(id integer);\n\\unrestrict abc\n"
        after=before.replace(b'old', b'new').replace(b'abc', b'xyz')
        self.assertEqual(m.schema_difference(before, after)['changed_lines'], 0)

    def test_constraint_diagnostics_hide_escaped_literal_values(self):
        report=m.schema_difference(b" CONSTRAINT t CHECK (value = 'private''value');", b" CONSTRAINT t CHECK (value = 'another-private-value');")
        self.assertNotIn('private', str(report))
        self.assertIn('CONSTRAINT t CHECK', str(report))

    def adapter(self):
        a = m.Activation('123')
        a.state = {'tree': {'radius': 'original'}, 'candidate_tree': 'reviewed',
                   'modules': ['radius'], 'config': 'config'}
        return a

    def test_portable_schema_ignores_restore_owner_metadata_not_ddl(self):
        before = b"-- PostgreSQL database dump\n\\restrict abc\n-- Name: t; Type: TABLE; Schema: public; Owner: old\n--\nCREATE TABLE t (id integer);\n\\unrestrict abc\n"
        restored = before.replace(b"Owner: old", b"Owner: new").replace(b"abc", b"xyz")
        self.assertNotEqual(m.schema_fingerprint(before), m.schema_fingerprint(restored))
        self.assertEqual(m.schema_fingerprint(before, True), m.schema_fingerprint(restored, True))
        self.assertNotEqual(m.schema_fingerprint(before, True), m.schema_fingerprint(restored.replace(b"integer", b"text"), True))

    def test_preparation_path_cannot_escape_private_root(self):
        for value in ('../other', '/tmp/other', '', 'a123'):
            with self.assertRaises(RuntimeError):
                m.Activation(value)

    def test_source_mismatch_never_restarts_live_app(self):
        a = self.adapter()
        with patch.object(a, 'edit_module') as edit, patch.object(m, 'node', return_value={'radius': 'changed', m.MODULE:'reviewed'}), patch.object(m, 'command') as run:
            with self.assertRaises(RuntimeError):
                a.install_candidate()
            edit.assert_called_once_with('install')
            run.assert_not_called()

    def test_install_restarts_only_existing_app_after_source_check(self):
        a = self.adapter()
        with patch.object(a, 'edit_module'), patch.object(m, 'node', return_value={'radius':'original', m.MODULE:'reviewed'}), patch.object(m, 'command') as run:
            self.assertTrue(a.install_candidate())
            run.assert_called_once_with('docker', 'restart', m.APP)

    def test_rollback_refuses_to_overwrite_unrecognized_fiber(self):
        a = self.adapter()
        with patch.object(m, 'node', return_value={m.MODULE:'someone-else'}), patch.object(a, 'edit_module') as edit, patch.object(m, 'command') as run:
            with self.assertRaises(RuntimeError):
                a.restore_baseline(None)
            edit.assert_not_called()
            run.assert_not_called()

    def test_rollback_keeps_database_and_protected_services(self):
        a = self.adapter()
        with patch.object(m, 'node', return_value={'radius':'original',m.MODULE:'reviewed'}), patch.object(a, 'edit_module') as edit, patch.object(m, 'command') as run:
            self.assertTrue(a.restore_baseline(None))
            edit.assert_called_once_with('rollback')
            run.assert_called_once_with('docker', 'restart', m.APP)

    def test_missing_candidate_does_not_restart_app_on_preinstall_failure(self):
        a = self.adapter()
        with patch.object(m, 'node', return_value={'radius':'original'}), patch.object(a, 'edit_module') as edit, patch.object(m, 'command') as run:
            self.assertTrue(a.restore_baseline(None))
            edit.assert_not_called()
            run.assert_not_called()


class UIUpgradeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.old = self.root / 'old'
        self.new = self.root / 'new'
        (self.old / 'public').mkdir(parents=True)
        (self.old / 'migrations').mkdir()
        (self.old / 'server').mkdir()
        (self.old / 'module.json').write_text(json.dumps({'id':'fiber-planner','version':'0.5.2-lab.9','permissions':['fiber:view','fiber:edit']}))
        for path, body in [('public/index.mjs','old UI'), ('public/style.css','old style'), ('server/index.mjs','unchanged backend'), ('migrations/001.sql','unchanged migration')]:
            (self.old / path).write_text(body)
        shutil.copytree(self.old, self.new)
        (self.new / 'public/index.mjs').write_text('new UI')
        (self.new / 'module.json').write_text((self.new / 'module.json').read_text().replace('0.5.2-lab.9','0.5.3-lab.10'))

    def test_only_reviewed_ui_and_version_are_allowed(self):
        self.assertEqual(m.assert_ui_upgrade(self.old, self.new), ['module.json','public/index.mjs'])
        (self.new / 'public/style.css').write_text('new style')
        self.assertEqual(m.assert_ui_upgrade(self.old, self.new), ['module.json','public/index.mjs','public/style.css'])

    def test_backend_or_migration_changes_are_rejected(self):
        for path in ('server/index.mjs','migrations/001.sql'):
            with self.subTest(path=path):
                original=(self.new/path).read_bytes()
                (self.new/path).write_text('changed')
                with self.assertRaisesRegex(RuntimeError,'backend, migration'):
                    m.assert_ui_upgrade(self.old,self.new)
                (self.new/path).write_bytes(original)

    def test_added_or_missing_files_are_rejected(self):
        extra=self.new/'public/extra.mjs'
        extra.write_text('extra')
        with self.assertRaisesRegex(RuntimeError,'add or remove'):
            m.assert_ui_upgrade(self.old,self.new)
        extra.unlink()
        (self.new/'public/style.css').unlink()
        with self.assertRaisesRegex(RuntimeError,'add or remove'):
            m.assert_ui_upgrade(self.old,self.new)

    def test_manifest_permissions_or_unsupported_version_are_rejected(self):
        manifest=json.loads((self.new/'module.json').read_text())
        for change in ({'permissions':['admin']}, {'version':'0.6.0'}):
            with self.subTest(change=change):
                (self.new/'module.json').write_text(json.dumps({**manifest,**change}))
                with self.assertRaises(RuntimeError):m.assert_ui_upgrade(self.old,self.new)

    def test_permissions_symlinks_and_special_files_are_rejected(self):
        path=self.new/'public/index.mjs'
        mode=path.stat().st_mode
        path.chmod(0o777)
        with self.assertRaisesRegex(RuntimeError,'permissions'):m.assert_ui_upgrade(self.old,self.new)
        path.chmod(mode)
        path.unlink()
        path.symlink_to(self.old/'public/index.mjs')
        with self.assertRaisesRegex(RuntimeError,'Linked'):m.assert_ui_upgrade(self.old,self.new)
        path.unlink()
        import os
        os.mkfifo(path)
        with self.assertRaisesRegex(RuntimeError,'Unsupported'):m.assert_ui_upgrade(self.old,self.new)

    def test_candidate_digest_matches_container_verification(self):
        fixture="process.env.EMS_MODULES_DIR="+json.dumps(str(self.root))+";"
        result=subprocess.run(['node','-e',fixture+m.TREE_JS],capture_output=True,text=True,check=True)
        self.assertEqual(json.loads(result.stdout)['new'],m.module_tree(self.new))

    def adapter(self):
        a=m.Activation('123',upgrade=True)
        a.state={'tree':{'radius':'original',m.MODULE:'old'},'candidate_tree':'reviewed','modules':['radius',m.MODULE]}
        return a

    def test_upgrade_does_not_duplicate_existing_module(self):
        self.assertEqual(self.adapter().expected_modules(),['radius',m.MODULE])

    def test_upgrade_snapshot_includes_fiber_rows_ledger_and_migration_checksums(self):
        fixture=r"""
        const realRequire=require,fixtureCrypto=realRequire('crypto');
        const checksum=fixtureCrypto.createHash('sha256').update('SQL').digest('hex');
        const ledger=[{module_id:'core',version:'001-baseline-1.7',checksum},{module_id:'fiber-planner',version:'001',checksum}];
        const fakeFs={
          readdirSync:p=>p==='/modules'?['fiber-planner']:p.endsWith('/fiber-planner/migrations')?['001.sql']:[],
          existsSync:()=>true,
          readFileSync:p=>p.endsWith('module.json')?'{}':'SQL'
        };
        class FixturePool{async query(sql){
          if(sql.includes('pg_tables'))return {rows:[{tablename:'fiber_planner_cables'},{tablename:'companies'},{tablename:'sessions'}]};
          if(sql.includes('schema_migrations'))return {rows:sql.includes('WHERE module_id')?ledger.slice(0,1):ledger};
          if(sql.startsWith('SELECT md5'))return {rows:[{h:sql.includes('fiber_planner_cables')?'fiber-content':'company-content'}]};
          return {rows:[]};
        }async end(){}}
        require=name=>name==='pg'?{Pool:FixturePool}:name==='fs'?fakeFs:realRequire(name);
        """
        with patch.object(m,'node',side_effect=lambda name,source:json.loads(subprocess.run(['node','-e',fixture+source],capture_output=True,text=True,check=True).stdout)):
            full=self.adapter().snapshot('fixture')
            initial=m.Activation('123').snapshot('fixture')
        self.assertIn('fiber_planner_cables',full['tables'])
        self.assertNotIn('fiber_planner_cables',initial['tables'])
        self.assertEqual(len(full['ledger']),2)
        self.assertEqual(len(initial['ledger']),1)
        self.assertEqual(full['pendingExisting'],[])
        self.assertNotIn('sessions',full['tables'])

    def test_upgrade_schema_dump_includes_fiber_schema(self):
        with patch.object(m,'command',return_value=b'schema') as command:
            self.adapter().schema_dump('fixture-db')
            self.assertNotIn('--exclude-table',command.call_args.args[-1])
            m.Activation('123').schema_dump('fixture-db')
            self.assertIn('--exclude-table="fiber_planner_*"',command.call_args.args[-1])

    def run_swap(self,operation,dest):
        return subprocess.run(['sh','-ec',m.upgrade_script(operation,'123',str(dest),str(self.new))],capture_output=True)

    def test_real_swap_rollback_retains_both_versions_and_other_modules(self):
        dest=self.root/'installed'
        dest.mkdir()
        shutil.copytree(self.old,dest/m.MODULE)
        (dest/'unrelated').mkdir()
        (dest/'unrelated/config').write_text('untouched')
        before=m.module_inventory(dest/'unrelated')
        self.assertEqual(self.run_swap('install',dest).returncode,0)
        self.assertEqual(m.module_tree(dest/m.MODULE),m.module_tree(self.new))
        self.assertEqual(m.module_tree(dest/'_fiber_activation_previous_123'),m.module_tree(self.old))
        self.assertEqual(self.run_swap('rollback',dest).returncode,0)
        self.assertEqual(m.module_tree(dest/m.MODULE),m.module_tree(self.old))
        self.assertEqual(m.module_tree(dest/'_fiber_activation_failed_123'),m.module_tree(self.new))
        self.assertEqual(m.module_inventory(dest/'unrelated'),before)

    def test_partial_swap_with_missing_active_directory_can_be_restored(self):
        dest=self.root/'installed'
        dest.mkdir()
        shutil.copytree(self.old,dest/'_fiber_activation_previous_123')
        self.assertEqual(self.run_swap('rollback',dest).returncode,0)
        self.assertEqual(m.module_tree(dest/m.MODULE),m.module_tree(self.old))

    def test_existing_previous_version_is_never_overwritten(self):
        dest=self.root/'installed'
        dest.mkdir()
        shutil.copytree(self.old,dest/m.MODULE)
        shutil.copytree(self.old,dest/'_fiber_activation_previous_123')
        before=m.module_inventory(dest)
        self.assertNotEqual(self.run_swap('install',dest).returncode,0)
        self.assertEqual(m.module_inventory(dest),before)

    def test_rollback_checks_previous_bytes_and_restarts_only_app(self):
        for active in (None,'reviewed'):
            with self.subTest(active=active):
                a=self.adapter()
                tree={'radius':'original'} if active is None else {'radius':'original',m.MODULE:active}
                with patch.object(m,'node',return_value=tree),patch.object(a,'previous_tree',return_value='old'),patch.object(a,'edit_module') as edit,patch.object(m,'command') as run:
                    self.assertTrue(a.restore_baseline(None))
                    edit.assert_called_once_with('rollback')
                    run.assert_called_once_with('docker','restart',m.APP)

    def test_changed_previous_or_active_module_refuses_rollback(self):
        for active,previous in (('reviewed','unknown'),('unknown','old')):
            a=self.adapter()
            with patch.object(m,'node',return_value={m.MODULE:active}),patch.object(a,'previous_tree',return_value=previous),patch.object(a,'edit_module') as edit,patch.object(m,'command') as run:
                with self.assertRaises(RuntimeError):a.restore_baseline(None)
                edit.assert_not_called()
                run.assert_not_called()

    def test_no_restart_if_upgrade_failed_before_swap(self):
        a=self.adapter()
        with patch.object(m,'node',return_value=a.state['tree']),patch.object(a,'edit_module') as edit,patch.object(m,'command') as run:
            self.assertTrue(a.restore_baseline(None))
            edit.assert_not_called()
            run.assert_not_called()

    def test_changed_candidate_is_rejected_before_live_edit(self):
        a=self.adapter()
        a.directory=self.root
        shutil.copytree(self.new,self.root/'candidate')
        (self.root/'database.dump').write_bytes(b'backup')
        a.state.update(rehearsed=True,backup_sha256=hashlib.sha256(b'backup').hexdigest(),candidate_tree=m.module_tree(self.new))
        with patch.object(a,'current_unchanged',return_value=True):
            self.assertTrue(a.verify_preconditions(None))
            (self.root/'candidate/public/index.mjs').write_text('changed after rehearsal')
            with self.assertRaisesRegex(RuntimeError,'candidate identity'):a.verify_preconditions(None)


    def test_precondition_diagnostics_are_read_only_and_redact_exceptions(self):
        a=self.adapter()
        a.directory=self.root
        a.state.update(config='expected',protected={'identity':'expected'},data={'stored':'expected'},schema='expected',backup_sha256='expected')
        original={key:[] for key in m.CONFIGURATION_FIELDS}
        (self.root/'installed-container-private.json').write_text(json.dumps(original))
        with patch.object(m,'inspect',return_value=original),patch.object(m,'configuration',return_value='expected'),patch.object(m,'identity',return_value={'identity':'expected'}),patch.object(m,'node',return_value=a.state['tree']),patch.object(a,'snapshot',return_value={'stored':'changed'}),patch.object(a,'schema',side_effect=RuntimeError('private database details')),patch.object(a,'edit_module') as edit:
            report=a.precondition_status()
            self.assertTrue(report['preconditions']['app_configuration'])
            self.assertTrue(report['preconditions']['protected_identity'])
            self.assertFalse(report['preconditions']['stored_rows_and_ledger'])
            self.assertEqual(report['preconditions']['schema'],{'error_type':'RuntimeError'})
            self.assertFalse(report['live_mutation'])
            self.assertNotIn('private',str(report))
            edit.assert_not_called()


class ConfigurationIdentityTests(unittest.TestCase):
    def fixture(self):
        return {'Id':'same-id','Image':'same-image','Config':{'Env':['VALUE=same']},'HostConfig':{'ReadonlyRootfs':True},
                'Mounts':[{'Type':'bind','Source':'/a','Destination':'/modules','RW':False},
                          {'Type':'bind','Source':'/b','Destination':'/backups','RW':True}]}

    def test_mount_order_is_equivalent_but_every_mount_field_is_preserved(self):
        import copy
        original=self.fixture()
        reversed_mounts=copy.deepcopy(original)
        reversed_mounts['Mounts'].reverse()
        self.assertEqual(m.configuration(original),m.configuration(reversed_mounts))
        for field,value in [('Source','/different'),('RW',True),('Destination','/different'),('Type','volume')]:
            changed=copy.deepcopy(original);changed['Mounts'][0][field]=value
            self.assertNotEqual(m.configuration(original),m.configuration(changed))
        for field,value in [('Id','new-id'),('Image','new-image'),('Config',{'Env':['VALUE=changed']}),('HostConfig',{'ReadonlyRootfs':False})]:
            changed=copy.deepcopy(original);changed[field]=value
            self.assertNotEqual(m.configuration(original),m.configuration(changed))
        self.assertEqual(original,self.fixture())

    def test_duplicate_mount_destinations_are_rejected(self):
        obj=self.fixture();obj['Mounts'].append(dict(obj['Mounts'][0]))
        with self.assertRaisesRegex(RuntimeError,'Ambiguous'):m.configuration(obj)

    def test_legacy_evidence_is_bound_to_original_private_inspect(self):
        with tempfile.TemporaryDirectory() as d:
            a=m.Activation('123',upgrade=True);a.directory=Path(d)
            original=self.fixture()
            (a.directory/'installed-container-private.json').write_text(json.dumps(original))
            a.state={'config':m.digest({k:original[k] for k in m.CONFIGURATION_FIELDS})}
            a.normalize_preparation_configuration()
            self.assertEqual(a.state['config'],m.configuration(original))
            self.assertEqual(a.state['configuration_format'],'mount-destination-order-v1')
            a.state={'config':'not-the-original-hash'}
            with self.assertRaisesRegex(RuntimeError,'identity changed'):a.normalize_preparation_configuration()
            a.state={'config':'irrelevant','configuration_format':'unknown'}
            with self.assertRaisesRegex(RuntimeError,'Unsupported'):a.normalize_preparation_configuration()


class AdditiveUpgradeTests(unittest.TestCase):
    def function_dump(self, signature, body=b'RETURN NEW;', schema=b'public'):
        return (b'-- Name: '+signature+b'; Type: FUNCTION; Schema: '+schema+b'; Owner: fixture\n'
                b'--\n\nCREATE FUNCTION '+schema+b'.'+signature+b' RETURNS trigger\n'
                b'LANGUAGE plpgsql AS $$ BEGIN '+body+b' END $$;\n\n--\n')

    def test_function_projection_excludes_only_exact_new_public_signatures(self):
        baseline=b'-- Name: cables; Type: TABLE; Schema: public; Owner: fixture\nCREATE TABLE cables(id int);\n'
        for signature in sorted(m.ADDED_FUNCTIONS):
            raw=baseline+self.function_dump(signature)
            existing,added,names=m.split_added_functions(raw)
            self.assertEqual(existing,baseline);self.assertEqual(names,{signature})
            self.assertIn(b'CREATE FUNCTION',added)
        for raw in (self.function_dump(b'fiber_planner_refresh_panel_sockets(text)'),
                    self.function_dump(b'fiber_planner_sync_panel_sockets()',schema=b'other'),
                    self.function_dump(b'existing_function()')):
            self.assertEqual(m.split_added_functions(raw),(raw,b'',set()))

    def test_added_function_changes_are_preserved_for_rollback_identity(self):
        signature=b'fiber_planner_sync_panel_sockets()'
        before=m.split_added_functions(self.function_dump(signature))[1]
        after=m.split_added_functions(self.function_dump(signature,b'RETURN OLD;'))[1]
        self.assertNotEqual(m.schema_fingerprint(before,True),m.schema_fingerprint(after,True))
        with self.assertRaisesRegex(RuntimeError,'Duplicate'):
            m.split_added_functions(before+before)

    def test_preexisting_additive_functions_stop_before_any_backup_or_mutation(self):
        a=m.AdditiveActivation('123')
        raw=self.function_dump(b'fiber_planner_sync_panel_sockets()')
        with patch.object(a,'additions_absent',return_value=True),patch.object(m,'schema_dump',return_value=raw),patch.object(m.Activation,'prepare') as prepare:
            with self.assertRaisesRegex(RuntimeError,'functions already exist'):a.prepare()
            prepare.assert_not_called()

    def test_added_schema_requires_both_functions_and_detects_body_change(self):
        a=m.AdditiveActivation('123')
        raw=b''.join(self.function_dump(s) for s in sorted(m.ADDED_FUNCTIONS))
        with patch.object(m,'command',return_value=b'table schema'),patch.object(m,'schema_dump',return_value=raw):
            before=a.added_schema('clone')
        with patch.object(m,'command',return_value=b'table schema'),patch.object(m,'schema_dump',return_value=raw.replace(b'RETURN NEW',b'RETURN OLD')):
            self.assertNotEqual(a.added_schema('clone'),before)
        with patch.object(m,'command',return_value=b'table schema'),patch.object(m,'schema_dump',return_value=b''):
            with self.assertRaisesRegex(RuntimeError,'Incomplete'):a.added_schema('clone')

    def test_exact_candidate_module_and_all_new_migration_bytes(self):
        import os
        directory=os.environ.get('FIBER_CANDIDATE_DIR')
        if not directory:self.skipTest('Exact candidate directory supplied by activation workflow')
        candidate=Path(directory)
        self.assertEqual(m.module_tree(candidate),m.ADDITIVE_TREE)
        for version,checksum in m.ADDED_MIGRATIONS.items():
            self.assertEqual(hashlib.sha256((candidate/'migrations'/(version+'.sql')).read_bytes()).hexdigest(),checksum)
        self.assertEqual(set(m.ADDED_MIGRATIONS),{'006-map-links','007-geographic-points','008-optical-terminations','009-termination-faces','010-panel-revisions','011-panel-sockets','012-patch-cords','013-adapter-continuity'})

    def baseline(self):
        return {'tables': {'companies': {'count': 1, 'sha': 'company'}, 'fiber_planner_cables': {'count': 2, 'sha': 'cables'}, 'radius_fixture': {'count': 1, 'sha': 'frozen'}},
                'ledger': [{'module_id': 'core', 'version': '001', 'checksum': 'core'}, {'module_id': m.MODULE, 'version': '006-network-cable-types', 'checksum': 'copper'}], 'pendingExisting': []}

    def upgraded(self):
        raw = self.baseline()
        raw['tables'].update({t: {'count': 1, 'sha': 'retained-new-record'} for t in m.ADDED_TABLES})
        raw['ledger'] += [{'module_id': m.MODULE, 'version': v, 'checksum': c} for v,c in m.ADDED_MIGRATIONS.items()]
        return raw

    def test_only_exact_new_tables_and_ledger_are_excluded_from_old_data_comparison(self):
        raw = self.upgraded()
        self.assertEqual(m.stable_snapshot(raw), self.baseline())
        self.assertEqual(len(raw['tables']), len(self.baseline()['tables'])+len(m.ADDED_TABLES))
        for name in ('companies', 'fiber_planner_cables', 'radius_fixture'):
            changed = self.upgraded();changed['tables'][name]['sha']='changed'
            self.assertNotEqual(m.stable_snapshot(changed), self.baseline())

    def test_missing_tables_partial_ledger_and_altered_checksums_fail_closed(self):
        for change in ('table', 'ledger', 'checksum', 'duplicate'):
            raw = self.upgraded()
            if change == 'table':raw['tables'].pop(next(iter(m.ADDED_TABLES)))
            elif change == 'ledger':raw['ledger'].pop()
            elif change == 'checksum':raw['ledger'][-1]['checksum']='tampered'
            else:raw['ledger'].append(dict(raw['ledger'][-1]))
            with self.subTest(change=change), self.assertRaises(RuntimeError):m.stable_snapshot(raw)

    def test_other_schema_migration_and_new_unreviewed_table_remain_visible(self):
        raw=self.upgraded();raw['ledger'][0]['checksum']='changed'
        self.assertNotEqual(m.stable_snapshot(raw),self.baseline())
        raw=self.upgraded();raw['tables']['fiber_planner_unknown']={'count':0,'sha':'unknown'}
        self.assertIn('fiber_planner_unknown',m.stable_snapshot(raw)['tables'])
        raw=self.upgraded();raw['pendingExisting']=['radius/changed']
        self.assertNotEqual(m.stable_snapshot(raw),self.baseline())

    def test_review_binds_both_installed_and_candidate_bytes(self):
        a=m.AdditiveActivation('123')
        for trees in (['unexpected',m.ADDITIVE_TREE],[m.PREVIOUS_TREE,'unexpected']):
            with patch.object(m,'module_tree',side_effect=trees), self.assertRaises(RuntimeError):a.review_upgrade(Path('old'),Path('new'))

    def test_preexisting_addition_blocks_preparation_without_backup_or_mutation(self):
        a=m.AdditiveActivation('123')
        with patch.object(a,'full_snapshot',return_value=self.upgraded()), patch.object(m.Activation,'prepare') as prepare:
            with self.assertRaisesRegex(RuntimeError,'already present'):a.prepare()
            prepare.assert_not_called()

    def test_new_additions_appearing_after_preparation_block_apply(self):
        a=m.AdditiveActivation('123')
        with patch.object(a,'full_snapshot',return_value=self.upgraded()), patch.object(m.Activation,'current_unchanged',return_value=True):
            self.assertFalse(a.current_unchanged())

    def test_preparation_fails_with_no_new_table_but_new_ledger(self):
        a=m.AdditiveActivation('123');raw=self.baseline();raw['ledger']+=self.upgraded()['ledger'][2:]
        with patch.object(a,'full_snapshot',return_value=raw):self.assertFalse(a.additions_absent('fixture'))

    def test_schema_projection_retains_all_preexisting_fiber_schema(self):
        a=m.AdditiveActivation('123')
        with patch.object(m,'command',return_value=b'schema') as run:
            a.schema_dump('fixture-db');sql=run.call_args.args[-1]
            self.assertNotIn('fiber_planner_*',sql)
            self.assertEqual(sql.count('--exclude-table='),len(m.ADDED_TABLES))
            self.assertNotIn('DROP',sql);self.assertNotIn('DELETE',sql)

    def test_rollback_checks_include_new_data_and_new_schema(self):
        a=m.AdditiveActivation('123');raw=self.upgraded();a.state={'added_schema':'expected','checks':[]}
        with patch.object(a,'full_snapshot',return_value=raw), patch.object(a,'added_schema',return_value='expected'):
            self.assertEqual(a.rehearsal_snapshot('clone'),raw)
            a.verify_rehearsal_extension('clone','clone-db')
            raw['tables'][next(iter(m.ADDED_TABLES))]['count']=0
            with self.assertRaisesRegex(RuntimeError,'lost new'):a.verify_rehearsal_extension('clone','clone-db')
        with patch.object(a,'added_schema',return_value='changed'),self.assertRaisesRegex(RuntimeError,'schema'):a.verify_rehearsal_extension('clone','clone-db')

    def test_rollback_without_committed_migrations_preserves_the_original_baseline(self):
        a=m.AdditiveActivation('123');a.staged=True
        with patch.object(m.Activation,'verify_preserved_data',return_value=True), patch.object(a,'full_snapshot',return_value=self.baseline()):
            self.assertTrue(a.verify_preserved_data())

    def test_live_preservation_checks_new_schema_even_after_code_rollback(self):
        a=m.AdditiveActivation('123');a.state={'added_schema':'expected'}
        with patch.object(m.Activation,'verify_preserved_data',return_value=True), patch.object(a,'full_snapshot',return_value=self.upgraded()),patch.object(a,'added_schema',return_value='changed'):
            self.assertFalse(a.verify_preserved_data())

    def test_browser_failure_is_inside_candidate_verification(self):
        a=m.AdditiveActivation('123')
        with patch.object(m.Activation,'verify_candidate',return_value=True), patch.object(a,'full_snapshot',return_value=self.upgraded()), patch.object(m,'command',side_effect=RuntimeError('browser failure')):
            with self.assertRaisesRegex(RuntimeError,'browser failure'):a.verify_candidate()


    def test_candidate_cannot_pass_with_missing_migrations(self):
        a=m.AdditiveActivation('123')
        with patch.object(m.Activation,'verify_candidate',return_value=True),patch.object(a,'full_snapshot',return_value=self.baseline()),patch.object(m,'command') as run:
            with self.assertRaisesRegex(RuntimeError,'did not apply'):a.verify_candidate()
            run.assert_not_called()

    def test_preparation_reuse_requires_all_original_preconditions(self):
        a=m.AdditiveActivation('123');a.state={'checks':['original rehearsal']}
        with tempfile.TemporaryDirectory() as d:
            a.evidence=Path(d)/'evidence.json';a.evidence.write_text('{}')
            with patch.object(a,'load',return_value=a) as load,patch.object(a,'capture_baseline',return_value='baseline'),patch.object(a,'verify_preconditions',side_effect=RuntimeError('candidate changed')),patch.object(m.Activation,'prepare') as prepare:
                with self.assertRaisesRegex(RuntimeError,'candidate changed'):a.prepare()
                load.assert_called_once();prepare.assert_not_called()
            with patch.object(a,'load',return_value=a),patch.object(a,'capture_baseline',return_value='baseline'),patch.object(a,'verify_preconditions',return_value=True),patch.object(m.Activation,'prepare') as prepare:
                self.assertTrue(a.prepare()['reused_verified_preparation']);prepare.assert_not_called()


if __name__ == '__main__':
    unittest.main()
