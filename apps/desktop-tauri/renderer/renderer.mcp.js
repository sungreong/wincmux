(() => {
  const dialog = document.getElementById('mcpSettingsDialog');
  const enabled = document.getElementById('mcpSettingsEnabled');
  const developmentFolder = document.getElementById('mcpDevelopmentFolder');
  const stateText = document.getElementById('mcpSettingsState');
  const error = document.getElementById('mcpSettingsError');
  const command = document.getElementById('mcpSettingsCommand');
  const copy = document.getElementById('mcpSettingsCopy');
  const infoCopy = document.getElementById('mcpSettingsInfoCopy');
  const promptCopy = document.getElementById('mcpSettingsPromptCopy');
  const prompt = document.getElementById('mcpAgentPrompt');
  const list = document.getElementById('mcpSettingsTools');
  const button = document.getElementById('mcpSettingsBtn');
  const toolbarState = document.getElementById('mcpToolbarState');
  const switchText = document.getElementById('mcpSwitchText');
  const activityList = document.getElementById('mcpActivityList');
  let busy = false;
  let activityBusy = false;
  let activityTimer;
  let lastSettings;
  let infoText = '';

  function showError(cause) {
    error.textContent = String(cause?.message ?? cause);
    error.hidden = false;
  }
  const folderStatus = document.getElementById('mcpFolderStatus');
  const folderChanged = () => developmentFolder.value.trim() !== (lastSettings?.development_folder ?? '');
  function updateFolderStatus() {
    folderStatus.textContent = folderChanged() ? window.wincmuxI18n.t('Save to apply the new folder.') : '';
  }
  developmentFolder.addEventListener('input', updateFolderStatus);
  developmentFolder.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.repeat) return;
    event.preventDefault();
    event.stopPropagation();
    if (folderChanged()) void saveDevelopmentFolder(developmentFolder.value.trim());
  });
  function render(settings, resetFolder = false) {
    const keepDraft = !resetFolder && folderChanged();
    lastSettings = settings;
    enabled.checked = settings.enabled === true;
    if (!keepDraft) developmentFolder.value = settings.development_folder ?? '';
    updateFolderStatus();
    stateText.textContent = enabled.checked ? '켜짐 · MCP 도구 요청을 받습니다.' : '꺼짐 · MCP 도구 요청이 차단됩니다.';
    toolbarState.textContent = switchText.textContent = enabled.checked ? 'ON' : 'OFF';
    button.dataset.enabled = String(enabled.checked);
    button.title = `MCP ${enabled.checked ? '켜짐' : '꺼짐'} · 설정과 도구 목록`;
    renderInstructions(settings);
    renderTools(settings);
  }
  window.addEventListener('wincmux:languagechange', () => {
    if (lastSettings) { updateFolderStatus(); renderInstructions(lastSettings); renderTools(lastSettings); }
  });
  function renderInstructions(settings) {
    const path = settings.server_path;
    const t = window.wincmuxI18n.t;
    command.textContent = path ? `codex mcp add wincmux -- node "${path}"` : t('설치된 WinCMux의 MCP 서버 경로를 확인할 수 없습니다.');
    infoText = path ? JSON.stringify({ name: 'wincmux', transport: 'stdio', command: 'node', args: [path], entry:'wincmux_mode', workflow:['groups','tools','describe','run','refresh'], tools: (settings.tools ?? []).filter(tool=>!settings.disabled?.some(id=>id===tool.group||id===tool.name)).map(tool => tool.name) }, null, 2) : '';
    prompt.textContent = path ? [
      'WinCMux 로컬 MCP 서버를 현재 사용하는 에이전트의 MCP 설정에 등록해 줘.',
      '기존 MCP 서버 설정은 유지하고, 등록 후 wincmux_status로 연결을 확인해 줘.',
      'wincmux_mode로 groups → tools → describe → run 순서로 사용하고 변경 후 refresh로 다시 확인해 줘.',
      '이 서버는 stdio로 실행되므로 고정 포트나 자동 배정 포트가 필요 없다.',
      '',
      'MCP 서버 정보:'
    ].map(line => t(line)).concat(infoText).join('\n') : t('설치된 MCP 서버 경로를 찾은 뒤 등록 프롬프트를 복사할 수 있습니다.');
    copy.disabled = infoCopy.disabled = promptCopy.disabled = !path;
  }
  const titles={system:'시스템',windows:'창',workspaces:'워크스페이스',code_search:'코드 검색',history:'기록 및 계정',skills:'스킬',terminals:'터미널',followups:'후속 입력',media:'이미지 및 캡처'};
  function renderTools(settings) {
    const open=new Set([...list.querySelectorAll('details[open]')].map(el=>el.dataset.group));
    const scroll=list.scrollTop;
    const disabled=new Set(settings.disabled);
    const grouped=new Map();
    for(const tool of settings.tools??[]){
      if(!grouped.has(tool.group))grouped.set(tool.group,[]);
      grouped.get(tool.group).push(tool);
    }
    function toggle(target,label,locked=false){
      const input=document.createElement('input');
      input.type='checkbox';
      input.dataset.target=target;
      input.checked=!disabled.has(target);
      input.disabled=locked;
      input.setAttribute('aria-label',label);
      input.addEventListener('change',async()=>{
        if(busy){input.checked=!input.checked;return;}
        busy=true;
        try {
          error.hidden=true;
          render(await rpc('mcp.settings.save',{target,active:input.checked}));
          list.querySelector('[data-target="'+target+'"]')?.focus({preventScroll:true});
        }catch(cause){input.checked=!input.checked;showError(cause);}
        finally{busy=false;}
      });
      return input;
    }
    list.replaceChildren();
    for(const [group,items] of grouped){
      const item=document.createElement('li');
      const details=document.createElement('details');
      details.dataset.group=group;
      details.open=open.has(group);
      const summary=document.createElement('summary');
      const count=disabled.has(group)?0:items.filter(t=>!disabled.has(t.name)).length;
      summary.textContent=(document.documentElement.lang==='en'?group:(titles[group]||group)+' · '+group)+'   '+count+'/'+items.length;
      details.append(summary);
      if(group!=='system') item.append(toggle(group,document.documentElement.lang==='en'?group.replaceAll('_',' '):titles[group]||group));
      for(const tool of items){
        const row=document.createElement('label');
        const name=document.createElement('code');
        name.textContent=tool.name;
        const description=document.createElement('span');
        description.textContent=tool.label+' · '+tool.description;
        if(group!=='system')row.append(toggle(tool.name,tool.name,disabled.has(group)));
        row.append(name,description);
        details.append(row);
      }
      item.append(details);
      list.append(item);
    }
    list.scrollTop=scroll;
  }
  async function refresh() {
    error.hidden = true;
    try { render(await rpc('mcp.settings.get'), true); }
    catch (cause) { showError(cause); }
  }
  let lastActivity;
  async function refreshActivity() {
    if (activityBusy) return;
    activityBusy = true;
    try {
      const { items = [] } = await rpc('mcp.activity.list');
      const snapshot = JSON.stringify(items);
      if (snapshot === lastActivity) return;
      lastActivity = snapshot;
      activityList.replaceChildren();
      if (!items.length) {
        const empty = document.createElement('li'); empty.textContent = '아직 MCP 도구 요청이 없습니다.';
        activityList.append(empty);
      }
      for (const entry of items) {
        const row = document.createElement('li');
        const at = document.createElement('time');
        at.textContent = new Date(entry.at * 1000).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
        const tool = document.createElement('code'); tool.textContent = entry.tool;
        const workspace = document.createElement('span');
        workspace.className = 'mcp-activity-workspace';
        workspace.textContent = entry.workspace_name ?? '전체';
        if (entry.workspace_id) workspace.title = entry.workspace_id;
        const outcome = document.createElement('strong'); outcome.dataset.outcome = entry.outcome;
        outcome.textContent = { success: '성공', blocked: '차단', failed: '실패' }[entry.outcome] ?? entry.outcome;
        row.append(at, workspace, tool, outcome);
        activityList.append(row);
      }
    } catch (cause) { showError(cause); }
    finally { activityBusy = false; }
  }
  button.addEventListener('click', () => {
    if (dialog.open) return;
    dialog.showModal();
    void refresh();
    void refreshActivity();
    activityTimer = setInterval(() => { if (dialog.open && !document.hidden) void refreshActivity(); }, 3000);
  });
  dialog.addEventListener('close', () => { clearInterval(activityTimer); activityTimer = null; });
  document.getElementById('mcpSettingsClose').addEventListener('click', () => dialog.close());
  document.getElementById('mcpActivityRefresh').addEventListener('click', () => void refreshActivity());
  enabled.addEventListener('change', async () => {
    if (busy) return;
    busy = true;
    enabled.disabled = true;
    error.hidden = true;
    try {
      await rpc('mcp.settings.save', { enabled: enabled.checked });
      render(await rpc('mcp.settings.get'));
    } catch (cause) {
      if (lastSettings) render(lastSettings);
      showError(cause);
    } finally {
      busy = false;
      enabled.disabled = false;
    }
  });
  document.getElementById('mcpDevelopmentBrowse').addEventListener('click', async () => {
    try {
      const selected = await window.wincmux.pickFolder();
      if (selected) { developmentFolder.value = selected; updateFolderStatus(); }
    } catch (cause) { showError(cause); }
  });
  async function saveDevelopmentFolder(value) {
    if (busy) return;
    busy = true;
    error.hidden = true;
    try {
      render(await rpc('mcp.settings.save', { development_folder: value }), true);
    } catch (cause) { showError(cause); }
    finally { busy = false; }
  }
  document.getElementById('mcpDevelopmentSave').addEventListener('click', () => void saveDevelopmentFolder(developmentFolder.value.trim()));
  document.getElementById('mcpDevelopmentReset').addEventListener('click', () => void saveDevelopmentFolder(''));
  async function copyText(value, button) {
    try { await window.wincmux.clipboardWrite(value); button.textContent = '복사됨'; }
    catch (cause) { showError(cause); }
  }
  copy.addEventListener('click', () => copyText(command.textContent, copy));
  infoCopy.addEventListener('click', () => copyText(infoText, infoCopy));
  promptCopy.addEventListener('click', () => copyText(prompt.textContent, promptCopy));
  window.wincmuxMcpSettings = { open: () => button.click(), refresh };
})();
