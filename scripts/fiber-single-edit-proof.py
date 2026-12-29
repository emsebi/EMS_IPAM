#!/usr/bin/env python3
"""One missing acceptance case on the installed build; no activation or restart.

Only the browser's new temporary scope is writable. Existing-record fingerprints,
module bytes, schema and container identities must match after its owned cleanup.
No restore is attempted if concurrent real data changes: stop and report instead.
"""
import importlib.util
import json
import os
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location('saved_edit_activation', Path(__file__).with_name('fiber-saved-edit-activation.py'))
saved = importlib.util.module_from_spec(spec)
spec.loader.exec_module(saved)
base = saved.base
PREPARATION = '52461086183'


def capture():
    app = base.inspect(base.APP)
    return {
        'configuration': base.configuration(app),
        'app_identity': {k: app[k] for k in ('Id', 'Image', 'RestartCount')},
        'app_started': app['State']['StartedAt'],
        'app_running': app['State']['Running'],
        'protected': base.identity(),
        'modules': base.node(base.APP, base.TREE_JS),
        'data': base.node(base.APP, 'const includeFiber=true;\n' + base.SNAPSHOT_JS),
        'schema': base.schema(base.DB, include_fiber=True),
    }


def main():
    report_path = Path(os.environ['FIBER_EVIDENCE']) / 'single-edit-proof.json'
    report = {'status': 'failed', 'source': saved.SOURCE, 'version': '0.17.0-lab.1',
              'deployment': False, 'url': 'http://10.1.1.5:8888', 'checks': [], 'user_acceptance': 'pending'}
    before = None
    expected_modules = None
    try:
        base.require(os.environ['FIBER_SOURCE_SHA'] == saved.SOURCE, 'Wrong source')
        base.require(base.module_tree(base.CODE / 'modules/fiber-planner') == saved.CANDIDATE, 'Unexpected test checkout module')
        # Module directories include disabled modules and retained backups. The
        # successful exact-source rehearsal recorded the active module IDs.
        reviewed = saved.SavedEditActivation(PREPARATION).load()
        base.require(reviewed.state['rehearsed'] and reviewed.state['source'] == saved.SOURCE, 'Missing exact-source rehearsal')
        expected_modules = reviewed.state['modules']
        base.require(base.MODULE in expected_modules, 'Fiber was not an active baseline module')
        before = capture()
        base.require(before['modules'].get(base.MODULE) == saved.CANDIDATE, 'Installed Fiber is not the proven exact 0.17 build; no test writes')
        base.require(not before['data']['pendingExisting'], 'Migration ledger mismatch; no test writes')
        base.require(before['app_running'] and base.wait_health(base.APP, expected_modules), 'Baseline not healthy; no test writes')
        report['checks'].append('exact-installed-0.17-and-healthy-before-owned-fixture')
        base.command('env', 'FIBER_BROWSER_APP=' + base.APP, 'FIBER_BROWSER_PHASE=installed',
                     'FIBER_SAVED_EDIT_PROOF=single', 'FIBER_SOURCE_SHA=' + saved.SOURCE,
                     'node', str(base.CODE / 'docker-app/tests/fiber-installed-saved-edit-browser.mjs'), timeout=240)
        result = json.loads((report_path.parent / 'installed/browser-result.json').read_text())
        base.require(result['status'] == 'passed' and result['fixtureCleanup'] and not result['errors'], 'Owned fixture or cleanup did not pass')
        report['checks'].append('occupied-conflict-and-single-25-to-27-edit-with-26-and-cassette-preserved')
        report['checks'].append('reopen-reverse-trace-old-gap-and-one-rear-termination')
        report['status'] = 'passed'
    except Exception as error:
        report['failure'] = str(error) if isinstance(error, RuntimeError) else type(error).__name__
    finally:
        if before is not None:
            try:
                after = capture()
                report['unchanged'] = {key: before[key] == after[key] for key in before}
                base.require(all(report['unchanged'].values()), 'Installed baseline changed; stop without touching existing data')
                base.require(base.wait_health(base.APP, expected_modules), 'Post-test health failed')
                report['checks'].append('owned-fixture-cleanup-and-all-baseline-records-schema-modules-identities-unchanged')
                report['checks'].append('post-test-health-no-restart-or-redeploy')
            except Exception as error:
                report['status'] = 'failed'
                report['preservation_failure'] = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        base.private_json(report_path, report)
        print(json.dumps(report))
    return 0 if report['status'] == 'passed' else 1


if __name__ == '__main__':
    sys.exit(main())
