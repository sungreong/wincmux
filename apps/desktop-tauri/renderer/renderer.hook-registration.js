// Ask before changing project hook settings when launching an agent in the UI.
(() => {
  const byId = (id) => document.getElementById(id);
  let queue = Promise.resolve();

  function installDialog(status) {
    const dialog = byId('localInstallDialog');
    const command = byId('localInstallCommand');
    const info = byId('localInstallStatus');
    const run = byId('localInstallRun');
    const controller = new AbortController();
    const { signal } = controller;
    const cursor = status.dependency === 'cursor-agent';
    byId('localInstallTitle').textContent = window.wincmuxI18n.t(cursor ? 'Cursor 설치' : 'Gemini CLI 설치');
    byId('localInstallHelp').textContent = cursor
      ? window.wincmuxI18n.t('Cursor를 설치한 뒤 추가 터미널에서 Cursor를 다시 선택하세요.')
      : status.dependency === 'node'
      ? 'Node.js와 npm이 필요합니다. 먼저 Node.js LTS를 설치하고 WinCMux를 다시 시작한 뒤 Gemini를 선택하세요.'
      : 'PATH에서 Gemini CLI를 찾을 수 없습니다. npm으로 전역 설치한 뒤 Gemini를 다시 실행하세요.';
    command.value = status.command;
    info.textContent = status.can_run ? '' : 'WinGet을 찾지 못했습니다. nodejs.org에서 Node.js LTS를 설치하거나 WinGet이 있는 환경에서 이 명령을 실행하세요.';
    run.disabled = !status.can_run;
    byId('localInstallCopy').addEventListener('click', async () => {
      try {
        await window.wincmux.clipboardWrite(status.command);
        if (!signal.aborted) info.textContent = '명령어를 복사했습니다.';
      } catch {
        if (signal.aborted) return;
        command.select();
        info.textContent = '복사하지 못했습니다. 명령어를 선택하고 Ctrl+C를 누르세요.';
      }
    }, { signal });
    byId('localInstallCancel').addEventListener('click', () => dialog.close('cancel'), { signal });
    run.addEventListener('click', () => dialog.close('install'), { signal });
    dialog.returnValue = 'cancel';
    return new Promise(resolve => {
      dialog.addEventListener('close', () => {
        controller.abort();
        resolve(status.can_run && dialog.returnValue === 'install');
      }, { once:true });
      dialog.showModal();
      byId('localInstallCopy').focus();
    });
  }

  async function prepareLocal(paneId, workspace, provider, command, profiles, installInNewPane) {
    const tool = window.wincmuxProviders.find(p => p.id === provider && p.localInstall);
    assertProviderEnabled(provider);
    // Explicit paths and custom wrappers must not be rejected based on PATH.
    if (!tool || ![provider, ...(tool.aliases || [])].includes(command.trimStart().split(/\s+/, 1)[0].toLowerCase())) return command;
    const status = await rpc('agent.launch_status', {provider, account_profiles:profiles});
    if (status.installed) return command.replace(/^(\s*)\S+/, (_, space) => space + status.executable);
    const choice = queue.then(() => installDialog(status));
    queue = choice.catch(() => {});
    const install = await choice;
    if (installInNewPane) {
      if (install) await installInNewPane(status.command);
      return null;
    }
    const view = state.paneViews.get(paneId);
    if (!view || state.selectedWorkspaceId !== workspace.id) return null;
    if (!install) {
      if (!view.sessionId) setPaneOverlay(view, 'empty', '어떤 도구로 시작할까요?', '프로젝트 폴더에서 바로 실행합니다.');
      return null;
    }
    if (view.sessionId || state.paneSessions[paneId]) throw new Error(window.wincmuxI18n.t('설치할 빈 터미널을 선택하세요.'));
    // Send only once. A restored pane must never replay a global install.
    const session = await paneHandlers.startSessionForPane(paneId, {
      workspaceId:workspace.id, cmd:'powershell.exe', args:['-NoLogo','-NoProfile'],
      accountProfiles:profiles, force:false, hookPromptChecked:true, focusTerm:true
    });
    if (session) await rpc('session.write', { session_id:session, data:status.command + '\r' });
    return null;
  }

  async function ask(workspace, provider, activity) {
    const { label: name, hookPath: relative } = window.wincmuxProviders.find(p => p.id === provider);
    let status = null;
    let statusError = null;
    try {
      status = await rpc('workspace.hooks.status', { workspace_id: workspace.id, provider });
      if (status.registered) return 'registered';
    } catch (error) { statusError = error; }

    const dialog = byId('workspaceHookDialog');
    const help = byId('workspaceHookHelp');
    const statusLine = byId('workspaceHookState');
    const errorBox = byId('workspaceHookError');
    const errorText = byId('workspaceHookErrorText');
    const prompt = byId('workspaceHookPrompt');
    const register = byId('workspaceHookRegister');
    const copy = byId('workspaceHookCopy');
    const controller = new AbortController();
    const { signal } = controller;
    byId('workspaceHookTitle').textContent = `${name} 훅 등록`;
    help.textContent = `${workspace.name} (${workspace.path})에서 ${name}을 시작합니다. 훅을 등록하면 승인 대기와 작업 완료 상태를 직접 받을 수 있습니다. 기존 설정과 훅은 유지됩니다.`;
    if (activity) help.textContent = `${workspace.name} (${workspace.path})의 ${name} 작업 상태와 대화 연결에 사용할 훅을 등록합니다.`;
    byId('workspaceHookWithout').hidden = !!activity;
    statusLine.textContent = status
      ? `현재 ${status.events}/${status.total}개 등록 · 작업 요약 비활성 · 훅 등록 후 새 세션에서 작업 요청과 최종 응답의 첫 줄을 표시합니다.`
      : '훅 상태를 읽지 못했습니다. 등록을 다시 시도하거나 출력 기반 감지로 시작할 수 있습니다.';
    errorBox.hidden = true;
    register.disabled = false;
    copy.textContent = '프롬프트 복사';

    const showFailure = (error) => {
      const reason = String(error?.message ?? error);
      errorText.textContent = reason;
      prompt.value = window.wincmuxI18n.language === 'en' ? `WinCMux could not register ${name} hooks.\nWorkspace: ${workspace.path}\nSettings: ${relative}\nError: ${reason}\nDiagnose the failure and register WinCMux status hooks for this workspace while preserving existing settings and hooks. Verify the configuration and registered events.` : `WinCMux에서 ${name} 훅을 등록하려고 했지만 실패했습니다.\n워크스페이스: ${workspace.path}\n설정 파일: ${relative}\n오류: ${reason}\n기존 설정과 다른 훅을 보존하면서 등록 실패 원인을 확인하고, 이 워크스페이스에 WinCMux 상태 감지 훅을 추가해 주세요. 수정 후 설정 파일과 등록된 이벤트를 확인해 주세요.`;
      errorBox.hidden = false;
      statusLine.textContent = `${name} 작업 요약 비활성 · 훅 등록을 다시 시도하거나 아래 문제 해결 프롬프트를 복사할 수 있습니다.`;
      setStatus(`${name} Hook 등록 실패: ${reason}`, true);
    };
    if (statusError) showFailure(statusError);
    copy.addEventListener('click', async () => {
      try {
        await window.wincmux.clipboardWrite(prompt.value);
        copy.textContent = '복사됨';
      } catch (error) { setStatus(`프롬프트 복사 실패: ${error?.message ?? error}`, true); }
    }, { signal });
    register.addEventListener('click', async () => {
      register.disabled = true;
      statusLine.textContent = `${name} 훅 등록 중…`;
      try {
        const result = await rpc('workspace.hooks.ensure', { workspace_id: workspace.id, provider });
        if (!result.registered) throw new Error('등록 결과에 필요한 이벤트가 모두 포함되지 않았습니다.');
        const verified = await rpc('workspace.hooks.status', { workspace_id: workspace.id, provider });
        if (!verified.registered) throw new Error('설정 파일을 다시 확인했지만 훅이 완전히 등록되지 않았습니다.');
        setStatus(`${workspace.name}: ${name} Hook 등록 완료 (${verified.events}/${verified.total})`, false, { priority: 100, holdMs: 8000 });
        if (!byId('workspaceViewer').hidden && state.selectedWorkspaceId === workspace.id) byId('viewerRefresh').click();
        dialog.close('registered');
      } catch (error) { showFailure(error); register.disabled = false; }
    }, { signal });
    byId('workspaceHookWithout').addEventListener('click', () => {
      setStatus(`${name} 훅 없이 시작 · 터미널 출력에서 상태를 추정합니다.`, false, { priority: 100, holdMs: 8000 });
      dialog.close('fallback');
    }, { signal });
    byId('workspaceHookCancel').addEventListener('click', () => dialog.close('cancel'), { signal });
    dialog.returnValue = 'cancel';
    return await new Promise((resolve) => {
      dialog.addEventListener('close', () => {
        controller.abort();
        resolve(['registered', 'fallback'].includes(dialog.returnValue) ? dialog.returnValue : 'cancel');
      }, { once: true });
      dialog.showModal();
      register.focus();
    });
  }

  function promptForLaunch(workspace, provider, activity = false) {
    if (window.wincmuxProviders.some(p => p.id === provider && p.uiEnabled === false)) return Promise.resolve("cancel");
    if (!workspace?.id || !window.wincmuxProviders.some(p => p.id === provider && p.hookPath)) return Promise.resolve('fallback');
    const task = queue.then(() => ask(workspace, provider, activity));
    queue = task.catch(() => {});
    return task;
  }

  window.wincmuxHookRegistration = { prepareLocal, promptForLaunch, forActivity: (workspace, provider) => promptForLaunch(workspace, provider, true) };
})();
