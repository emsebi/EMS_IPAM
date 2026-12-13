import importlib.util
from pathlib import Path
import sys
import json
import subprocess
import unittest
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


if __name__ == '__main__':
    unittest.main()
