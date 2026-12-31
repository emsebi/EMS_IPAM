#!/usr/bin/env python3
"""Resume the proven 0.18 release after a pre-mutation refusal.

Never edit a prior backup or relax the installer guards. If only persisted rows
have changed, capture a new backup and repeat the required isolated rehearsal
once, immediately followed by the unchanged journaled apply. Everything else
fails closed with redacted, named checks rather than configuration or row data.
"""
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sys


def import_sibling(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


release = import_sibling('duplex_activation', 'fiber-duplex-activation.py')
base = release.base
from app_only_journal import TransitionJournal
from app_only_transition import protected_snapshot

OLD_PREPARATION = '52660973456'
GUARDS = frozenset(('app_configuration', 'protected_identity', 'module_sources',
                    'stored_rows_and_ledger', 'schema', 'backup', 'candidate_source',
                    'additions_absent', 'ledger_and_tables_unchanged', 'baseline_healthy'))


def decide(guards):
    """Only an exact False for stored rows can request a fresh rehearsal."""
    if set(guards) != GUARDS:
        return 'blocked'
    if all(v is True for v in guards.values()):
        return 'reuse'
    if guards['stored_rows_and_ledger'] is False and all(v is True for k,v in guards.items() if k != 'stored_rows_and_ledger'):
        return 'refresh'
    return 'blocked'


def inspect_ready(activation):
    checks = activation.precondition_status()['preconditions']
    def check(key, operation):
        try:
            checks[key] = operation() is True
        except Exception as error:
            checks[key] = {'error_type':type(error).__name__}
    check('additions_absent', lambda: activation.additions_absent(base.APP) and not base.split_added_functions(base.schema_dump(base.DB, include_fiber=True))[2])
    def compatible_ledger():
        saved, current = activation.state['data'], activation.snapshot(base.APP)
        return (saved['ledger'] == current['ledger'] and set(saved['tables']) == set(current['tables'])
                and not current['pendingExisting'])
    check('ledger_and_tables_unchanged', compatible_ledger)
    check('baseline_healthy', lambda: base.wait_health(base.APP, activation.state['modules']))
    return checks


def main():
    os.umask(0o077)
    out = Path(os.environ['FIBER_EVIDENCE'])
    report = {'status':'blocked', 'source':release.SOURCE, 'old_preparation':OLD_PREPARATION,
              'live_mutation':False, 'user_acceptance':'pending'}
    rc = 1
    try:
        run = os.environ['GITHUB_RUN_ID']
        base.require(re.fullmatch(r'[0-9]+',run) and run != OLD_PREPARATION, 'Invalid fresh preparation ID')
        base.require(os.environ['FIBER_SOURCE_SHA'] == release.SOURCE and
                     base.module_tree(base.CODE/'modules/fiber-planner') == release.CANDIDATE, 'Unexpected candidate')
        # Never remove or rewrite a previous journal fence.
        old = release.DuplexActivation(OLD_PREPARATION).load()
        with TransitionJournal(base.ROOT/'journal') as journal:
            journal.require_idle()
            protected_snapshot(old)
            guards = inspect_ready(old)
        report['preconditions'] = guards
        decision = decide(guards)
        report['decision'] = decision
        base.private_json(out/'resume-result.json',report)
        print(json.dumps(report),flush=True)
        if decision == 'blocked':
            return 1
        selected = old
        if decision == 'refresh':
            # Preparation uses only our private backup and owned isolated clones.
            # Prior evidence and live records are not overwritten.
            selected = release.DuplexActivation(run)
            rehearsal = selected.prepare()
            base.private_json(out/'fresh-rehearsal.json',rehearsal)
            base.require(rehearsal['status']=='rehearsed' and rehearsal['live_mutation'] is False, 'Missing fresh rehearsal')
            for key in ('config','protected','tree','schema','portable_schema','modules'):
                base.require(selected.state[key] == old.state[key], 'Baseline identity or schema changed during fresh rehearsal')
            base.require(selected.state['data']['ledger'] == old.state['data']['ledger'] and
                         set(selected.state['data']['tables']) == set(old.state['data']['tables']), 'Baseline ledger or tables changed')
        report['preparation'] = selected.directory.name
        report['apply_started'] = True
        result = selected.apply()
        base.private_json(out/'report.json',result)
        report.update(status='applied', live_mutation=True, protected_install=result)
        base.private_json(out/'resume-result.json',report)
        print(json.dumps(report),flush=True)
        shutil.copyfile(out/'installed/browser-result.json',out/'installed/activation-browser-result.json')
        # Use the independently green physical-socket fixture on the exact
        # installed module, with the same complete baseline preservation check.
        proof = import_sibling('duplex_socket_proof','fiber-duplex-socket-proof.py')
        proof.PREPARATION = selected.directory.name
        rc = proof.main()
        report['physical_socket_proof'] = 'passed' if rc == 0 else 'failed'
    except base.TransitionFailure as error:
        report['transition'] = error.report
        report['status'] = error.report['status']
        report['live_mutation'] = error.report['rollback']['attempted']
    except Exception as error:
        # Unexpected exception details may contain private information.
        report['failure'] = type(error).__name__
        if report.get('apply_started') and report['status'] != 'applied':
            report['status'] = 'unverified'
            report['live_mutation'] = None
    finally:
        base.private_json(out/'resume-result.json',report)
        print(json.dumps(report),flush=True)
    return rc


if __name__ == '__main__':
    sys.exit(main())
