import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../packages/workbench/src/lib-api.ts';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';
import {
  DEFAULT_INTERNAL_ERROR_MESSAGE,
  describeErrorNote,
  errorHint,
  localizeBackendErrorMessage,
} from '../packages/workbench/src/lib-labels.ts';
import {
  CLONE_PHASES,
  applyCloneStatusUpdate,
  clonePhaseLabel,
  createInitialCloneProgress,
  deriveDirectoryNameFromGitUrl,
  formatCloneBytes,
  formatCloneCount,
  formatCloneElapsed,
  formatCloneRate,
  getProjectCloneStatus,
  isWindowsPath,
  normalizeCloneStatusResult,
  resolveAddProjectModeSync,
  startCloneStatusPolling,
  validateDirectoryNameInput,
  type CloneStatusResult,
} from '../packages/workbench/src/lib-project-roots.ts';

test('directory name validation aligns with backend rules including colons, control chars, and Windows trailing dot/space', () => {
  assert.equal(validateDirectoryNameInput('', { windows: true }), 'empty');
  assert.equal(validateDirectoryNameInput('   ', { windows: true }), 'empty');
  assert.equal(validateDirectoryNameInput('deepwrite', { windows: true }), 'ok');
  assert.equal(validateDirectoryNameInput('my-repo_2', { windows: true }), 'ok');
  assert.equal(validateDirectoryNameInput('项目目录', { windows: true }), 'ok');

  for (const invalid of ['.', '..', 'a/b', 'a\\b', 'C:repo', 'foo:bar', 'a\x00b', 'a\nb', 'a\tb']) {
    assert.equal(validateDirectoryNameInput(invalid, { windows: true }), 'invalid', `win32 should reject ${JSON.stringify(invalid)}`);
    assert.equal(validateDirectoryNameInput(invalid, { windows: false }), 'invalid', `posix should reject ${JSON.stringify(invalid)}`);
  }

  // Windows forbids trailing dot and trailing space; POSIX permits them.
  assert.equal(validateDirectoryNameInput('deepwrite.', { windows: true }), 'invalid');
  assert.equal(validateDirectoryNameInput('deepwrite ', { windows: true }), 'invalid');
  assert.equal(validateDirectoryNameInput('v1.0.', { windows: false }), 'ok');

  assert.equal(isWindowsPath('J:\\ai-projects'), true);
  assert.equal(isWindowsPath('C:/work/repos'), true);
  assert.equal(isWindowsPath('/home/user/repos'), false);

  assert.equal(deriveDirectoryNameFromGitUrl('https://github.com/swjybky/deepwrite.git'), 'deepwrite');
  assert.equal(deriveDirectoryNameFromGitUrl('https://github.com/org/repo..git'), 'repo');
});

test('clone byte, rate, count, elapsed formatting and all 10 phase labels', async () => {
  assert.equal(formatCloneBytes(null), null);
  assert.equal(formatCloneBytes(undefined), null);
  assert.equal(formatCloneBytes(-1), null);
  assert.equal(formatCloneBytes(Number.NaN), null);
  assert.equal(formatCloneBytes(0), '0 B');
  assert.equal(formatCloneBytes(512), '512 B');
  assert.equal(formatCloneBytes(1536), '1.5 KiB');
  assert.equal(formatCloneBytes(Math.round(12.4 * 1024 * 1024)), '12.4 MiB');
  assert.equal(formatCloneBytes(Math.round(2.5 * 1024 * 1024 * 1024)), '2.50 GiB');

  assert.equal(formatCloneRate(null), null);
  assert.equal(formatCloneRate(0), null);
  assert.equal(formatCloneRate(-10), null);
  assert.equal(formatCloneRate(Math.round(3.1 * 1024 * 1024)), '3.1 MiB/s');

  assert.equal(formatCloneCount(1240, 3000), '1,240 / 3,000');
  assert.equal(formatCloneCount(42, null), '42');
  assert.equal(formatCloneCount(0, null), null);
  assert.equal(formatCloneCount(null, 100), null);

  assert.equal(formatCloneElapsed(0), '0:00');
  assert.equal(formatCloneElapsed(-500), '0:00');
  assert.equal(formatCloneElapsed(18_900), '0:18');
  assert.equal(formatCloneElapsed(125_000), '2:05');
  assert.equal(formatCloneElapsed(3_661_000), '1:01:01');

  assert.equal(CLONE_PHASES.length, 10);
  await setLocale('zh-CN');
  for (const phase of CLONE_PHASES) {
    assert.ok(clonePhaseLabel(phase).length > 0, `zh-CN label missing for ${phase}`);
  }
  assert.equal(clonePhaseLabel('checking_out'), '正在检出工作区文件…');
  assert.equal(clonePhaseLabel('publishing'), '正在完成目录写入与项目注册…');

  await setLocale('en');
  for (const phase of CLONE_PHASES) {
    assert.ok(clonePhaseLabel(phase).length > 0, `en label missing for ${phase}`);
  }
  assert.equal(clonePhaseLabel('checking_out'), 'Checking out files…');
  assert.equal(clonePhaseLabel('publishing'), 'Finalizing folder and registering project…');
  await setLocale('zh-CN');
});

test('applyCloneStatusUpdate enforces clone_id binding, monotonic seq, and never settles on active=false', () => {
  const initial = createInitialCloneProgress('clone-1', 1000);
  assert.equal(initial.status, 'starting');
  assert.equal(initial.indeterminate, true);
  assert.equal(initial.percent, null);

  // Mismatched clone_id is ignored.
  const wrongId: CloneStatusResult = {
    clone_id: 'clone-other',
    active: true,
    phase: 'receiving',
    percent: 50,
    indeterminate: false,
    current: 50,
    total: 100,
    received_bytes: 1024,
    bytes_per_second: 512,
    started_at: '2026-12-24T00:00:00.000Z',
    updated_at: '2026-12-24T00:00:02.000Z',
    seq: 2,
  };
  assert.equal(applyCloneStatusUpdate(initial, wrongId, 2000), initial);

  // Valid update advances seq and switches to determinate receiving progress.
  const s2 = applyCloneStatusUpdate(
    initial,
    {
      clone_id: 'clone-1',
      active: true,
      phase: 'receiving',
      percent: 64,
      indeterminate: false,
      current: 1240,
      total: 3000,
      received_bytes: 13_002_342,
      bytes_per_second: 3_250_585,
      started_at: '2026-12-24T00:00:00.000Z',
      updated_at: '2026-12-24T00:00:05.000Z',
      seq: 3,
    },
    5000,
  );
  assert.equal(s2.status, 'running');
  assert.equal(s2.phase, 'receiving');
  assert.equal(s2.percent, 64);
  assert.equal(s2.indeterminate, false);
  assert.equal(s2.current, 1240);
  assert.equal(s2.total, 3000);
  assert.equal(s2.seq, 3);
  assert.equal(s2.lastProgressAtMs, 5000);

  // Out-of-order / duplicate seq is ignored.
  const stale = applyCloneStatusUpdate(
    s2,
    { ...wrongId, clone_id: 'clone-1', phase: 'counting', percent: 10, seq: 2 },
    6000,
  );
  assert.equal(stale, s2);
  const dup = applyCloneStatusUpdate(
    s2,
    { ...wrongId, clone_id: 'clone-1', phase: 'receiving', percent: 64, seq: 3 },
    6500,
  );
  assert.equal(dup, s2);

  // active=false must NOT settle or reset state; only projects.clone RPC decides outcome.
  const inactive = normalizeCloneStatusResult({ clone_id: 'clone-1', active: false, seq: 0 }, 'clone-1');
  assert.equal(inactive.active, false);
  assert.equal(inactive.indeterminate, false);
  assert.equal(applyCloneStatusUpdate(s2, inactive, 7000), s2);

  // Publishing transitions to indeterminate cleanly.
  const pub = applyCloneStatusUpdate(
    s2,
    {
      clone_id: 'clone-1',
      active: true,
      phase: 'publishing',
      percent: null,
      indeterminate: true,
      current: null,
      total: null,
      received_bytes: null,
      bytes_per_second: null,
      started_at: '2026-12-24T00:00:00.000Z',
      updated_at: '2026-12-24T00:00:08.000Z',
      seq: 4,
    },
    8000,
  );
  assert.equal(pub.phase, 'publishing');
  assert.equal(pub.percent, null);
  assert.equal(pub.indeterminate, true);
  assert.equal(pub.seq, 4);

  // Unknown future phase normalizes to phase=null and indeterminate=true without throwing.
  const unknownPhase = normalizeCloneStatusResult(
    { clone_id: 'clone-1', active: true, phase: 'future_phase', percent: null, indeterminate: true, seq: 5 },
    'clone-1',
  );
  assert.equal(unknownPhase.phase, null);
  assert.equal(unknownPhase.indeterminate, true);
});

test('startCloneStatusPolling polls serially without overlap and stops/aborts immediately', async () => {
  let inFlight = 0;
  let maxConcurrent = 0;
  let calls = 0;
  let aborted = false;
  const snapshots: CloneStatusResult[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const handle = startCloneStatusPolling({
    cloneId: 'clone-serial',
    initialDelayMs: 5,
    intervalMs: 10,
    poll: async (cloneId, signal) => {
      calls += 1;
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      signal.addEventListener('abort', () => {
        aborted = true;
      });
      try {
        if (calls === 1) {
          await firstGate;
        } else if (calls === 3) {
          await new Promise<void>((_, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          });
        }
        return normalizeCloneStatusResult(
          { clone_id: cloneId, active: true, phase: 'receiving', percent: calls * 20, indeterminate: false, seq: calls },
          cloneId,
        );
      } finally {
        inFlight -= 1;
      }
    },
    onSnapshot: (snap) => snapshots.push(snap),
  });

  // Wait > 3x intervalMs while poll #1 is still blocked; poll #2 must not start yet.
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(calls, 1);
  assert.equal(maxConcurrent, 1);

  releaseFirst();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(maxConcurrent, 1);
  assert.ok(snapshots.length >= 2);

  handle.stop();
  const callsAtStop = calls;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls, callsAtStop);
  assert.equal(aborted, true);
});

test('startCloneStatusPolling degrades gracefully on INVALID_REQUEST/NOT_FOUND and retries on transient error', async () => {
  // 1. Old server returning INVALID_REQUEST stops polling and notifies onUnsupported.
  let unsupportedCount = 0;
  let oldServerCalls = 0;
  const h1 = startCloneStatusPolling({
    cloneId: 'clone-old',
    initialDelayMs: 5,
    intervalMs: 10,
    poll: async () => {
      oldServerCalls += 1;
      throw new ApiError('INVALID_REQUEST', 'Unknown procedure projects.clone_status', null, false);
    },
    onSnapshot: () => assert.fail('should not emit snapshot'),
    onUnsupported: () => {
      unsupportedCount += 1;
    },
  });
  await new Promise((r) => setTimeout(r, 50));
  h1.stop();
  assert.equal(oldServerCalls, 1);
  assert.equal(unsupportedCount, 1);

  // 2. Transient TRANSPORT_UNKNOWN error does NOT disable polling and recovers on next attempt.
  let transientCalls = 0;
  let transientUnsupported = 0;
  const recovered: CloneStatusResult[] = [];
  const h2 = startCloneStatusPolling({
    cloneId: 'clone-transient',
    initialDelayMs: 5,
    intervalMs: 10,
    poll: async (id) => {
      transientCalls += 1;
      if (transientCalls === 1) {
        throw new ApiError('TRANSPORT_UNKNOWN', 'temporary drop', null, false);
      }
      return getProjectCloneStatus(id, undefined, async () => ({
        clone_id: id,
        active: true,
        phase: 'resolving',
        percent: 80,
        indeterminate: false,
        seq: 4,
      }));
    },
    onSnapshot: (snap) => recovered.push(snap),
    onUnsupported: () => {
      transientUnsupported += 1;
    },
  });
  // Transient backoff is 800ms; wait briefly past it to verify recovery.
  await new Promise((r) => setTimeout(r, 900));
  h2.stop();
  assert.equal(transientUnsupported, 0);
  assert.ok(recovered.length >= 1);
  assert.equal(recovered[0]!.phase, 'resolving');
  assert.equal(recovered[0]!.percent, 80);
});

test('clone error hints, backend message localization, and INTERNAL_ERROR rejected vs uncertain branches', async () => {
  const cloneCodes = [
    'CLONE_PARENT_NOT_FOUND',
    'CLONE_PARENT_NOT_DIRECTORY',
    'CLONE_ACCESS_DENIED',
    'CLONE_NO_SPACE',
    'CLONE_DESTINATION_BUSY',
    'CLONE_IO_FAILED',
    'GIT_NOT_FOUND',
    'CLONE_FAILED',
    'CLONE_TIMEOUT',
    'DIRECTORY_NOT_EMPTY',
    'CANCELLED',
  ] as const;

  await setLocale('zh-CN');
  for (const code of cloneCodes) {
    assert.ok(errorHint[code] && errorHint[code].length > 0, `zh-CN errorHint missing for ${code}`);
  }
  assert.match(
    localizeBackendErrorMessage('CLONE_FAILED', 'Git clone exited with 128. Check the URL, network and local Git credentials.'),
    /退出码 128/,
  );
  assert.match(
    localizeBackendErrorMessage('CLONE_IO_FAILED', 'Filesystem I/O failed during rename.'),
    /阶段：rename/,
  );
  assert.match(
    localizeBackendErrorMessage('CLONE_IO_FAILED', '[rename] Check the local drive and folder availability.'),
    /阶段：rename/,
  );
  assert.match(
    localizeBackendErrorMessage('CLONE_PARENT_NOT_FOUND', '[parent] Check that the drive is available and choose an existing parent folder.'),
    /父文件夹/,
  );

  // CANCELLED + rejected vs CANCELLED + unknown (including [cleanup] suffix preservation).
  const cancelledRejected = describeErrorNote({
    code: 'CANCELLED',
    message: 'Git clone was cancelled.',
    uncertain: false,
  });
  assert.equal(cancelledRejected.tone, 'bad');
  assert.equal(cancelledRejected.body, '操作已取消。');
  assert.equal(cancelledRejected.detailMessage, '已取消 Git 克隆。');

  const cleanupMsg =
    'Git clone was cancelled. [cleanup] Cleanup could not be confirmed. Check the destination before retrying.';
  const cancelledUnknown = describeErrorNote({
    code: 'CANCELLED',
    message: cleanupMsg,
    uncertain: true,
  });
  assert.equal(cancelledUnknown.tone, 'unknown');
  assert.equal(cancelledUnknown.title, '结果未确认');
  assert.match(cancelledUnknown.body ?? '', /清理|目标位置/);
  assert.match(cancelledUnknown.detailMessage ?? '', /\[cleanup\]/);
  assert.match(cancelledUnknown.detailMessage ?? '', /清理未确认/);

  // [cleanup] suffix is preserved on other clone error codes too (e.g. CLONE_FAILED).
  const failedWithCleanup = localizeBackendErrorMessage(
    'CLONE_FAILED',
    'Git clone exited with 128. Check the URL, network and local Git credentials. [cleanup] Cleanup could not be confirmed. Check the destination before retrying.',
  );
  assert.match(failedWithCleanup, /退出码 128/);
  assert.match(failedWithCleanup, /\[cleanup\]/);
  assert.match(failedWithCleanup, /清理未确认/);

  // INTERNAL_ERROR with uncertain=false (outcome: rejected): clear non-redundant copy, no "不要盲目重试" contradiction.
  const rejectedInternal = describeErrorNote({
    code: 'INTERNAL_ERROR',
    message: DEFAULT_INTERNAL_ERROR_MESSAGE,
    uncertain: false,
  });
  assert.equal(rejectedInternal.tone, 'bad');
  assert.equal(rejectedInternal.title, '操作未完成');
  assert.match(rejectedInternal.body ?? '', /操作未执行/);
  assert.doesNotMatch(rejectedInternal.body ?? '', /不要盲目重试/);
  assert.equal(rejectedInternal.detailMessage, null);

  // INTERNAL_ERROR with uncertain=true (outcome: unknown): strictly preserves conservative warning and unknown tone.
  const uncertainInternal = describeErrorNote({
    code: 'INTERNAL_ERROR',
    message: DEFAULT_INTERNAL_ERROR_MESSAGE,
    uncertain: true,
    tracked: true,
  });
  assert.equal(uncertainInternal.tone, 'unknown');
  assert.equal(uncertainInternal.title, '结果未确认');
  assert.equal(uncertainInternal.body, '后端内部错误。请先检查本机状态，不要盲目重试。');
  assert.equal(uncertainInternal.detailMessage, null);
  assert.match(uncertainInternal.trackedSuffix, /未确认的操作/);

  // Custom non-default INTERNAL_ERROR diagnostic message is preserved.
  const customInternal = describeErrorNote({
    code: 'INTERNAL_ERROR',
    message: 'Fixture offline',
    uncertain: false,
  });
  assert.equal(customInternal.detailMessage, 'Fixture offline');

  await setLocale('en');
  for (const code of cloneCodes) {
    assert.ok(errorHint[code] && errorHint[code].length > 0, `en errorHint missing for ${code}`);
  }
  const rejectedEn = describeErrorNote({
    code: 'INTERNAL_ERROR',
    message: DEFAULT_INTERNAL_ERROR_MESSAGE,
    uncertain: false,
  });
  assert.equal(rejectedEn.title, 'Action incomplete');
  assert.match(rejectedEn.body ?? '', /did not run/i);
  assert.equal(rejectedEn.detailMessage, null);

  const cancelledUnknownEn = describeErrorNote({
    code: 'CANCELLED',
    message: cleanupMsg,
    uncertain: true,
  });
  assert.equal(cancelledUnknownEn.tone, 'unknown');
  assert.equal(cancelledUnknownEn.title, 'Outcome unconfirmed');
  assert.match(cancelledUnknownEn.body ?? '', /cleanup|destination/i);
  assert.match(cancelledUnknownEn.detailMessage ?? '', /\[cleanup\] Cleanup could not be confirmed/);
  await setLocale('zh-CN');
});

test('OpenProjectDialog mode sync does not bounce user back to browse when action.busy resets', () => {
  // Dialog opened with initialMode='browse', user switched to 'clone', picker/clone busy -> idle.
  assert.equal(resolveAddProjectModeSync('browse', 'browse', true), null);
  assert.equal(resolveAddProjectModeSync('browse', 'browse', false), null);

  // Route actually changes initialMode from 'browse' to 'clone': waits while busy, syncs when idle.
  assert.equal(resolveAddProjectModeSync('browse', 'clone', true), null);
  assert.equal(resolveAddProjectModeSync('browse', 'clone', false), 'clone');
});
