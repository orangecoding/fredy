/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React from 'react';
import { Banner, Spin } from '@douyinfe/semi-ui-19';
import { useSearchParams } from 'react-router';

import { useTranslation } from '../../../services/i18n/i18n.jsx';
import { errorMessage } from '../../../services/xhr.js';
import { subscribeJobEvents } from '../../../services/sse/jobEvents.js';
import { confirmWithPasskey, getPasskeyStatus, passkeyProblem } from '../../../services/passkey/passkeyClient.js';
import { cancelMigration, checkTarget, getDatabase, startMigration } from '../../../services/databaseClient.js';
import { problemText } from '../../settings/pages/components/PasskeyDialogs.jsx';
import AtRest from './database/AtRest.jsx';
import StepBar from './database/StepBar.jsx';
import TargetStep, { EMPTY_FORM } from './database/TargetStep.jsx';
import CheckStep from './database/CheckStep.jsx';
import OverviewStep from './database/OverviewStep.jsx';
import CopyStep from './database/CopyStep.jsx';
import ResultStep from './database/ResultStep.jsx';
import { isNewer, isRunning, isWorthFollowing, targetBody } from './database/migrationView.js';

import './DatabasePage.less';

/** Problems of the identity check that PasskeyDialogs already words. */
/** How often a page re-reads a run in progress, besides its events. */
const RESYNC_MS = 2000;

const IDENTITY_PROBLEMS = new Set([
  'cancelled',
  'wrong-password',
  'rate-limited',
  'passkey-wrong-host',
  'passkey-failed',
]);

/**
 * The database Fredy runs on, and the assistant that moves it from SQLite to PostgreSQL or back while
 * Fredy keeps running. The assistant replaces the page while it is open; its progress comes from the
 * server over SSE, so a second administrator, or this one after a reload, sees the same run.
 *
 * @returns {React.ReactElement}
 */
export default function DatabasePage() {
  const t = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [page, setPage] = React.useState(null);
  const [loadError, setLoadError] = React.useState(null);
  const [assistant, setAssistant] = React.useState(null);
  const [run, setRun] = React.useState(null);
  const [progress, setProgress] = React.useState({});
  const [startedAt, setStartedAt] = React.useState(Date.now());
  const [cancelling, setCancelling] = React.useState(false);
  const [passkey, setPasskey] = React.useState({ has: false, passwordLocked: false });
  const runId = React.useRef(null);
  const shownRun = React.useRef(null);

  const update = React.useCallback(
    (changes) => setAssistant((open) => (open == null ? open : { ...open, ...changes })),
    [],
  );

  const load = React.useCallback(async () => {
    try {
      const data = await getDatabase();
      setPage(data);
      setLoadError(null);
      return data;
    } catch (rejection) {
      setLoadError(errorMessage(rejection, t('admin.database.loadError')));
      return null;
    }
  }, [t]);

  const follow = React.useCallback((next) => {
    if (!isNewer(next, shownRun.current)) return;
    shownRun.current = next;
    if (next.id !== runId.current) {
      runId.current = next.id;
      setProgress({});
      setStartedAt(Date.now());
    }
    setRun(next);
    if (next.table != null) setProgress((copied) => ({ ...copied, [next.table]: next.copied ?? 0 }));
    // Started by another administrator, or before this page was opened.
    setAssistant((open) => open ?? (isRunning(next) ? { step: 'copy', direction: next.direction } : open));
  }, []);

  const sync = React.useCallback(async () => {
    const data = await load();
    if (isWorthFollowing(data?.run, runId.current)) follow(data.run);
  }, [load, follow]);

  React.useEffect(() => {
    sync();
  }, [sync]);

  // Sent on every (re)connection of the stream: whatever happened while it was down is read again.
  React.useEffect(() => subscribeJobEvents('hello', sync), [sync]);

  // A stream can look open and carry nothing, such as one a proxy kept from before Fredy restarted.
  // While a run goes on, the page reads it again now and then, so it never stands still.
  const running = isRunning(run);
  React.useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(sync, RESYNC_MS);
    return () => clearInterval(timer);
  }, [running, sync]);

  React.useEffect(
    () =>
      subscribeJobEvents('db-migration', (event) => {
        const next = JSON.parse(event.data);
        follow(next);
        if (!isRunning(next)) load();
      }),
    [follow, load],
  );

  const runCheck = async (target, emptyMisfits) => {
    update({ step: 'check', target, emptyMisfits, checking: true, check: null });
    let check;
    try {
      check = await checkTarget(target, emptyMisfits);
    } catch (rejection) {
      check = {
        items: [
          {
            id: 'reachable',
            status: 'error',
            params: { message: errorMessage(rejection, t('admin.database.checkFailed')) },
          },
        ],
        canContinue: false,
        misfits: [],
      };
    }
    const sqlitePath = check.items.find((item) => item.id === 'folder-writable')?.params.path;
    update({ check, checking: false, ...(sqlitePath != null && { target: { ...target, path: sqlitePath } }) });
  };

  const open = () => {
    const toPostgres = page.current.client === 'sqlite';
    const base = {
      direction: toPostgres ? 'to-postgres' : 'to-sqlite',
      emptyMisfits: false,
      deleteBakFiles: true,
      form: EMPTY_FORM,
    };
    setAssistant({ ...base, step: toPostgres ? 'target' : 'check' });
    if (!toPostgres) runCheck({ client: 'sqlite' }, false);
  };

  // "Use PostgreSQL" on the first-run card links here with ?step=target: straight to step 1, once.
  React.useEffect(() => {
    if (page == null || searchParams.get('step') !== 'target') return;
    setSearchParams({}, { replace: true });
    if (assistant == null && page.current.client === 'sqlite') open();
  }, [page, searchParams]);

  const toOverview = async () => {
    update({ step: 'overview', error: null });
    try {
      const status = await getPasskeyStatus();
      setPasskey({ has: status.passkey != null, passwordLocked: status.passwordLocked === true });
    } catch {
      setPasskey({ has: false, passwordLocked: false });
    }
  };

  const start = async (identity) => {
    update({ starting: true, error: null });
    try {
      const body = {
        target: assistant.target,
        deleteBakFiles: assistant.deleteBakFiles,
        emptyMisfits: assistant.emptyMisfits,
      };
      if (identity.passkey) body.passkeyResponse = await confirmWithPasskey();
      else body.password = identity.password;
      follow(await startMigration(body));
      update({ step: 'copy', starting: false });
    } catch (rejection) {
      const code = rejection?.json?.code;
      if (code === 'check-failed') {
        update({
          step: 'check',
          starting: false,
          check: { items: rejection.json.items, canContinue: false, misfits: [] },
        });
        return;
      }
      update({ starting: false, error: startProblem(t, rejection) });
    }
  };

  const cancel = async () => {
    setCancelling(true);
    try {
      await cancelMigration();
    } finally {
      setCancelling(false);
    }
  };

  const close = () => {
    setAssistant(null);
    setRun(null);
    load();
  };

  if (loadError) return <Banner type="danger" fullMode={false} closeIcon={null} description={loadError} />;
  if (page == null) return <Spin />;
  if (assistant == null) return <AtRest page={page} onStart={open} onChanged={load} />;

  const totalRows = page.current.rows ?? 0;
  const ended = assistant.step === 'copy' && run != null && !isRunning(run);
  const step = ended ? 'result' : assistant.step;

  return (
    <div className="settingsShell__page databasePage">
      <div className="databasePage__head">
        <h2 className="databasePage__title">
          {assistant.direction === 'to-postgres'
            ? t('admin.database.migrateToPostgres')
            : t('admin.database.migrateToSqlite')}
        </h2>
        <StepBar step={step} />
      </div>

      {step === 'target' && (
        <TargetStep
          form={assistant.form}
          onChange={(form) => update({ form })}
          onCancel={close}
          onCheck={() => runCheck(targetBody(assistant.form), assistant.emptyMisfits)}
        />
      )}
      {step === 'check' && (
        <CheckStep
          direction={assistant.direction}
          target={assistant.target}
          current={page.current}
          check={assistant.check}
          checking={assistant.checking}
          emptyMisfits={assistant.emptyMisfits}
          onEmptyMisfits={(on) => runCheck(assistant.target, on)}
          onBack={assistant.direction === 'to-postgres' ? () => update({ step: 'target' }) : close}
          onAgain={() => runCheck(assistant.target, assistant.emptyMisfits)}
          onContinue={toOverview}
        />
      )}
      {step === 'overview' && (
        <OverviewStep
          direction={assistant.direction}
          target={assistant.target}
          page={page}
          deleteBakFiles={assistant.deleteBakFiles}
          onDeleteBakFiles={(on) => update({ deleteBakFiles: on })}
          passkey={passkey}
          starting={assistant.starting === true}
          error={assistant.error}
          onBack={() => update({ step: 'check' })}
          onStart={start}
        />
      )}
      {step === 'copy' && run != null && (
        <CopyStep
          run={run}
          progress={progress}
          totalRows={totalRows}
          startedAt={startedAt}
          cancelling={cancelling}
          onCancel={cancel}
        />
      )}
      {step === 'result' && (
        <ResultStep
          run={run}
          onDone={close}
          onAgain={() => {
            setRun(null);
            runCheck(assistant.target ?? { client: 'sqlite' }, assistant.emptyMisfits);
          }}
        />
      )}
    </div>
  );
}

/**
 * Why "Start migration" did not start anything, in words.
 *
 * @param {(key: string, params?: object) => string} t
 * @param {unknown} rejection
 * @returns {string|null}
 */
function startProblem(t, rejection) {
  const problem = passkeyProblem(rejection);
  if (problem === 'passkey-required') return t('admin.database.passkeyRequired');
  if (problem === 'busy') return t('admin.database.busy');
  if (IDENTITY_PROBLEMS.has(problem)) return problemText(t, rejection);
  return errorMessage(rejection, t('admin.database.startFailed'));
}
