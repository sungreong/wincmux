const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { until, portNumber, connect } = require('./benchmark.cjs');

const shell = '.workspace-skills-dialog';
const status = shell + ' [data-status]';
const rowSelector = group => '[' + group + '] ' + (group === 'data-installed' ? 'tr[data-skill-agent]' : 'article');
const article = (group, name) => `[...document.querySelectorAll(${JSON.stringify(shell + ' ' + rowSelector(group))})].find(row => row.querySelector(".workspace-skill-document-link, strong")?.textContent === ${JSON.stringify(name)})`;
const section = group => `document.querySelector(${JSON.stringify(shell + ' [' + group + ']')}).closest("section")`;
const centered = (page, selector) => page.eval(`(() => {
  const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
  return Math.abs(box.left + box.right - innerWidth) <= 2 && Math.abs(box.top + box.bottom - innerHeight) <= 2;
})()`);
const switchView = (page, group) => page.eval(`(() => {
  const view = document.querySelector(${JSON.stringify(shell + ' [data-skill-view="' + group.replace(/^data-/,'') + '"]')});
  view.click();
  const panel = document.getElementById(view.getAttribute("aria-controls"));
  return view.getAttribute("aria-pressed") === "true" && !panel.hidden &&
    panel.parentElement.querySelectorAll("[data-skill-panel]:not([hidden])").length === 1;
})()`).then(visible => assert.equal(visible, true));
const searchSkills = async (page, group, query) => {
  await switchView(page, group);
  await page.eval(`(() => {
  const input = ${section(group)}.querySelector("[data-skill-search]");
  input.value = ${JSON.stringify(query)};
  input.dispatchEvent(new Event("input", {bubbles:true}));
  })()`);
};

async function verifySkillPagination(page, group) {
  await switchView(page, group);
  const get = selector => `${section(group)}.querySelector(${JSON.stringify(selector)})`;
  const rows = () => page.eval(`${section(group)}.querySelectorAll(${JSON.stringify(rowSelector(group))}).length`);
  assert.equal(await rows(), 10);
  assert.equal(await page.eval(`${get("[data-skill-previous]")}.disabled`), true);
  await page.eval(`${get("[data-skill-next]")}.click()`);
  assert.match(await page.eval(`${get("output")}.textContent`), /^11–/);
  await page.eval(`(() => {
    const picker = ${get("[data-skill-page-picker]")};
    picker.value = "3";
    picker.dispatchEvent(new Event("change", {bubbles:true}));
  })()`);
  assert.match(await page.eval(`${get("output")}.textContent`), /^21–/);
  await searchSkills(page, group, 'PAGINATION FIXTURE-24');
  assert.equal(await rows(), 1);
  assert.equal(await page.eval(`Boolean(${article(group,'pagination-fixture-24')})`), true);
  await searchSkills(page, group, 'no-matching-pagination-fixture');
  assert.equal(await rows(), 0);
  assert.match(await page.eval(`${get('[' + group + ']')}.textContent`), /검색 조건|No matching skills/);
  await searchSkills(page, group, '');
  assert.equal(await rows(), 10);
  await page.eval(`(() => {
    const size = ${get("[data-skill-page-size]")};
    size.value = "20";
    size.dispatchEvent(new Event("change", {bubbles:true}));
  })()`);
  assert.equal(await rows(), 20);
  const sticky = await page.eval(`(() => {
    const controls = ${get(".workspace-skill-list-controls")};
    const viewport = controls.closest(".workspace-skills-content");
    viewport.scrollTop = viewport.scrollHeight;
    return {scroll:viewport.scrollTop, offset:controls.getBoundingClientRect().top - viewport.getBoundingClientRect().top};
  })()`);
  assert.ok(sticky.scroll > 0 && sticky.offset >= -1 && sticky.offset <= 17,
    'search and pagination stay visible while scrolling the list: ' + JSON.stringify(sticky));
  await page.eval(`${get("[data-skill-next]")}.click()`);
  assert.match(await page.eval(`${get("output")}.textContent`), /^21–/);
  assert.equal(await page.eval(`${get("[data-skill-next]")}.disabled`), true);
}

async function verifyLibraryControlLayout(page, mode) {
  await page.eval(`(() => {
    document.querySelector("[data-add-skill]").click();
    const target = document.querySelector("[data-library-target]");
    const option = target.selectedOptions[0];
    option.dataset.shortLabel = option.textContent;
    option.textContent += " · very long workspace path".repeat(18);
    target.dispatchEvent(new Event("change"));
  })()`);
  await until(() => page.eval('!!document.querySelector(".workspace-skill-picker[open]:not([aria-busy])")'), 'installed skill picker visible');
  try {
    for (const width of [1240, 640, 480, 320]) {
      await page.request('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
      const layout = await page.eval(`[...document.querySelectorAll(".workspace-skill-library-target")].map(row => {
        const rowBox = row.getBoundingClientRect();
        const field = row.querySelector("select");
        const select = field.getBoundingClientRect();
        const button = row.querySelector("button").getBoundingClientRect();
        return {
          contained: Math.min(select.left, button.left) >= rowBox.left - 1 && Math.max(select.right, button.right) <= rowBox.right + 1,
          sameLine: Math.abs(select.bottom - button.bottom) <= 1,
          separated: select.right + 2 <= button.left || select.bottom + 2 <= button.top,
          fullText: field.title === field.selectedOptions[0].textContent
        };
      })`);
      assert.ok(layout.every(row => row.contained && row.separated), mode + ' library controls overlap or overflow at ' + width + 'px: ' + JSON.stringify(layout));
      if (width === 1240) assert.ok(layout.every(row => row.sameLine), 'wide controls share a row');
      assert.ok(layout.every(row => row.fullText), 'the whole selected value is available on hover');
      assert.equal(await page.eval(`(() => {
        const picker = document.querySelector(".workspace-skill-picker");
        const form = picker.querySelector("form");
        return picker.getBoundingClientRect().width <= innerWidth &&
          form.scrollWidth <= form.clientWidth + 1;
      })()`),true,`${mode} picker fits at ${width}px`);
      assert.ok(await page.eval(`(() => {
        const control = document.querySelector("[data-add-skill]");
        const box = control.getBoundingClientRect();
        const row = control.parentElement.getBoundingClientRect();
        const peers = [...control.parentElement.children].filter(item => item !== control);
        return box.right <= row.right + 1 && peers.every(item => {
          const peer = item.getBoundingClientRect();
          return peer.right <= box.left + 1 || peer.bottom <= box.top + 1;
        });
      })()`), mode + ' Add skill button is fully visible at ' + width + 'px');
      if (width === 480 && process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
        const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
        fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`${mode}-library-long-values.png`),Buffer.from(shot.data,'base64'));
      }
    }
  } finally {
    await page.request('Emulation.clearDeviceMetricsOverride',{});
    await page.eval(`(() => {
      document.querySelector("[data-picker-close]").click();
      const target = document.querySelector("[data-library-target]");
      const option = target.selectedOptions[0];
      option.textContent = option.dataset.shortLabel;
      delete option.dataset.shortLabel;
    })()`);
  }
}

async function verifyImportResultLayout(page, mode) {
  try {
    for (const width of [1240, 640, 480, 320]) {
      await page.request('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
      const rows = await page.eval(`[...document.querySelectorAll("[data-candidates] article")].map(row => {
        const bounds = row.getBoundingClientRect();
        const desc = row.querySelector("small").getBoundingClientRect();
        const actions = [...row.querySelectorAll(".workspace-skill-actions button")].map(button => button.getBoundingClientRect());
        return {
          fit:actions.every(button => button.left >= bounds.left - 1 && button.right <= bounds.right + 1),
          separated:actions.every(button => button.left >= desc.right - 1 || button.top >= desc.bottom - 1),
          singleLine:actions.every(button => Math.abs(button.top - actions[0].top) < 2)
        };
      })`);
      assert.ok(rows.length && rows.every(row => row.fit && row.separated), mode + ' import results overlap at ' + width + 'px: ' + JSON.stringify(rows));
      if (width === 1240) assert.ok(rows.every(row => row.singleLine), 'wide results keep actions on one row');
    }
  } finally {
    await page.request('Emulation.clearDeviceMetricsOverride',{});
  }
}

async function verifySkillImport(page, mode, io, withLibrary = true) {
  const click = async (group, name, buttonIndex = 0, provider = 'claude') => {
    await switchView(page, group);
    const buttons = group === 'data-candidates' ? 'button' : '.workspace-skill-actions button';
    await page.eval(`${article(group,name)}.querySelectorAll(${JSON.stringify(buttons)})[${buttonIndex}].click()`);
    if (group === 'data-library') await page.eval(`document.querySelector("[data-picker-provider]").value=${JSON.stringify(provider)}; document.querySelector("[data-picker-save]").click()`);
  };
  const waitRow = (group, name) => until(() => page.eval(`Boolean(${article(group,name)})`), group + ' ' + name);
  const rowExists = (group, name) => page.eval(`Boolean(${article(group,name)})`);
  const rowText = (group, name, selector) => page.eval(`${article(group,name)}.querySelector(${JSON.stringify(selector)})?.textContent`);
  const detailToggle = name => `${article('data-installed',name)}.querySelector("button[aria-expanded]")`;
  const detailPanel = name => `document.getElementById(${detailToggle(name)}.getAttribute("aria-controls"))`;
  const clickAction = async (expression, label) => {
    await switchView(page, await page.eval(`${expression}.closest("[data-skill-panel]").dataset.skillPanel`));
    await page.eval(`[...${expression}.querySelectorAll("button")].find(button => (${label}).test(button.getAttribute("aria-label") || button.textContent)).click()`);
  };
  const confirmMove = () => page.eval(`document.querySelector(${JSON.stringify(shell + ' [data-confirm-remove]')}).click()`);
  const statusText = '(document.querySelector("#workspaceSkillConnections[open] [data-connection-feedback]") || document.querySelector(' + JSON.stringify(status) + ')).textContent';
  const waitStatus = (pattern, label) => until(() => page.eval(`${pattern}.test(${statusText})`), label, 35000)
    .catch(async error => { throw Error(error.message + ' ' + await page.eval(statusText)); });
  const busy = () => until(() => page.eval(`!document.querySelector(${JSON.stringify(shell)}).hasAttribute("aria-busy")`), 'workspace skill dialog idle');
  const chooseDestination = value => page.eval(`(() => {
    const target = document.querySelector("[data-import-destination]");
    target.value = ${JSON.stringify(value)};
    target.dispatchEvent(new Event("change", {bubbles:true}));
  })()`);
  const refresh = async () => {
    await page.eval(`document.querySelector(${JSON.stringify(shell + ' [data-close]')}).click();document.getElementById("workspaceSkillsBtn").click()`);
    await busy();
  };
  const discover = async input => {
    await switchView(page, 'candidates');
    const scope = JSON.stringify(shell);
    await page.eval(`(() => {
      const dialog=document.querySelector(${scope});
      const source = dialog.querySelector("[data-source]");
      source.value=${JSON.stringify(input)};
      source.dispatchEvent(new Event("input",{bubbles:true}));
      dialog.querySelector(".workspace-skills-source").requestSubmit();
    })()`);
    await busy();
  };
  await page.request('Emulation.setFocusEmulationEnabled',{enabled:true});
  const triggerLayout = await page.eval(`(() => {
    const button = document.getElementById("workspaceSkillsBtn");
    const icon = button.querySelector("svg");
    const bounds = button.getBoundingClientRect();
    const language = window.wincmuxI18n.language;
    for (const [name, expected] of [["en","Workspace skills"], ["ko","워크스페이스 스킬"]]) {
      window.wincmuxI18n.setLanguage(name, false);
      if (button.title !== expected || button.getAttribute("aria-label") !== expected) {
        return { badTranslation:button.title, language:name };
      }
    }
    window.wincmuxI18n.setLanguage(language, false);
    button.focus();
    if (!icon) return { hasIcon:false };
    const glyph = icon.getBoundingClientRect();
    return { hasIcon:true, named:!!button.title && button.title === button.getAttribute("aria-label"),
      square:bounds.width === 32 && bounds.height === 32,
      painted:glyph.width === 18 && glyph.height === 18 && getComputedStyle(icon).stroke !== "none",
      centered:Math.abs((glyph.left + glyph.right) - (bounds.left + bounds.right)) < 2 &&
        Math.abs((glyph.top + glyph.bottom) - (bounds.top + bounds.bottom)) < 2,
      focused:document.activeElement === button,
      dialog:button.getAttribute("aria-controls") === "workspaceSkillsDialog" };
  })()`);
  assert.deepEqual(triggerLayout, {hasIcon:true,named:true,square:true,painted:true,centered:true,focused:true,dialog:true});
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    const clip = await page.eval(`(() => {
      const box = document.querySelector("#workspaceSkillsBtn").parentElement.getBoundingClientRect();
      return {x:Math.max(0,box.left),y:Math.max(0,box.top),width:Math.min(box.right,innerWidth)-Math.max(0,box.left),
        height:Math.min(box.bottom,innerHeight)-Math.max(0,box.top),scale:1};
    })()`);
    const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true,clip});
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`${mode}-skills-toolbar.png`),Buffer.from(shot.data,'base64'));
  }
  const openConnections = async () => {
    await page.eval('document.querySelector("[data-github-manage]").click()');
    await busy();
    assert.equal(await page.eval('document.querySelector("#workspaceSkillConnections").open'), true);
    assert.equal(await centered(page, '#workspaceSkillConnections'), true, 'connection manager is centered');
  };
  const closeConnections = () => page.eval('document.querySelector("[data-close-connections]").click()');
  if (mode === 'local') {
    await page.eval('document.getElementById("workspaceSkillsBtn").focus()');
    await page.request('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
    await page.request('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  } else {
    await page.eval('document.getElementById("workspaceSkillsBtn").click()');
  }
  await until(() => page.eval('document.getElementById("workspaceSkillsDialog").open'), 'workspace skills opens');
  await busy();
  if (process.argv.includes('--toolbar-only')) {
    if (mode === 'local') {
      await page.request('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await page.request('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    } else {
      await page.eval('document.querySelector("#workspaceSkillsDialog [data-close]").click()');
    }
    await until(() => page.eval('!document.getElementById("workspaceSkillsDialog").open && document.activeElement.id === "workspaceSkillsBtn"'),
      'closing the dialog restores focus');
    console.log(mode + ' toolbar icon, localized tooltip, opening, closing and focus verified.');
    return;
  }
  await switchView(page, 'candidates');
  assert.equal(await page.eval('document.querySelector("[data-import-destination]").value'), 'library');
  assert.equal(await page.eval('document.querySelector("[data-provider-field]").hidden'), true);
  await chooseDestination('both');
  const agentState = await page.eval(`(() => {
    const dialog = document.querySelector(${JSON.stringify(shell)});
    const source = dialog.querySelector("[data-source]");
    const agent = dialog.querySelector("[data-provider]");
    const hint = dialog.querySelector("[data-agent-hint]");
    agent.value = "codex";
    agent.dispatchEvent(new Event("change",{bubbles:true}));
    const paste = text => {
      source.value = text;
      source.dispatchEvent(new Event("input",{bubbles:true}));
      return [agent.value, agent.disabled, hint?.hidden ?? true];
    };
    return [
      paste("npx skills add anthropics/skills --agent claude-code"),
      paste("npx skills add vercel-labs/agent-skills --skill web-design-guidelines -a codex"),
      paste("npx skills add vercel-labs/agent-skills -a codex --agent 'claude-code'"),
      paste("https://github.com/vercel-labs/agent-skills")
    ];
  })()`);
  assert.deepEqual(agentState,[['claude',true,false],['codex',true,false],['both',true,false],['codex',false,true]]);
  assert.equal(await page.eval(`(() => {
    const guide = document.querySelector("[data-own-skill-guide]");
    return guide.textContent.includes("SKILL.md") && guide.querySelector("code").textContent.includes("YOUR-REPO");
  })()`),true);
  const examples = await page.eval(`[...document.querySelectorAll("[data-source-example]")].map(button => {
    button.click();
    const dialog = document.getElementById("workspaceSkillsDialog");
    const agent = dialog.querySelector("[data-provider]");
    return [dialog.querySelector("[data-source]").value, agent.value, agent.disabled];
  })`);
  assert.deepEqual(examples, [
    ["npx skills add vercel-labs/agent-skills --skill '*' -a codex", 'codex', true],
    ["npx skills add https://github.com/anthropics/skills/tree/main/skills --skill '*' -a claude-code", 'claude', true],
    ['npx skills add vercel-labs/agent-skills --skill web-design-guidelines -a codex', 'codex', true],
    ['npm:@arcjet/skills', 'codex', false]
  ]);
  if (mode === 'local' && process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    await page.eval(`(() => {
      const dialog = document.querySelector(${JSON.stringify(shell)});
      dialog.querySelectorAll("[data-source-example]")[2].click();
      dialog.querySelector("[data-install-help]").click();
      dialog.querySelector("[data-own-skill-guide]").open = true;
    })()`);
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, {recursive:true});
    const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'own-skill-guide.png'),Buffer.from(shot.data,'base64'));
    await page.eval('document.querySelector("[data-own-skill-guide]").open = false;document.querySelector("[data-close-install-help]").click()');
  }
  assert.equal(await page.eval('document.querySelector("[data-github-token]").getClientRects().length'), 0);
  await openConnections();
  if (mode === 'local' && process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'workspace-skill-connections.png'), Buffer.from(shot.data,'base64'));
  }
  if (mode === 'local') {
    await page.eval(`(() => {
      const field = document.querySelector("[data-github-token]");
      field.value = "invalid";
      field.form.requestSubmit();
    })()`);
    await waitStatus('/올바른 GitHub 액세스 토큰|Enter a valid GitHub access token/', 'invalid token rejected');
    assert.equal(await page.eval('document.querySelector("[data-github-token]").value'), '');
    assert.equal(await page.eval('document.querySelector("[data-github-remove]").hidden'), true);
    if (process.argv.includes('--github-auth-cli')) {
      const clickAuth = selector => page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
      try {
        await clickAuth('[data-github-cli]');
        await waitStatus('/GitHub 인증을 확인했습니다|GitHub authentication verified/', 'CLI authentication verified');
        assert.equal(await page.eval('document.querySelector("[data-github-remove]").hidden'), false);
        await closeConnections();
        await openConnections();
        assert.equal(await page.eval('document.querySelector("[data-github-remove]").hidden'), false);
      } finally {
        if (await page.eval('!document.querySelector("[data-github-remove]").hidden')) {
          await clickAuth('[data-github-remove]');
          await waitStatus('/인증 정보를 삭제했습니다|GitHub credential removed/', 'test credential disconnected');
        }
      }
    }
  }
  await closeConnections();
  assert.equal(await page.eval('document.querySelector("[data-github-token]").getClientRects().length'), 0);
  if (mode === 'local') {
    await discover('https://github.com/sungreong/agent-skills');
    assert.ok(await page.eval('document.querySelectorAll("[data-candidates] article").length > 0'), 'the reported public repository lists skills');
    await discover(examples[0][0]);
    assert.equal(await rowExists('data-candidates','web-design-guidelines'), true, 'Vercel wildcard example finds the design skill');
    await discover(examples[1][0]);
    await searchSkills(page,'data-candidates','skill-creator');
    assert.equal(await rowExists('data-candidates','skill-creator'), true, 'Anthropic group example lists Skill Creator');
    await discover("npx skills add sungreong/agent-skills --skill '*' -a codex");
    assert.equal(await rowExists('data-candidates','agent-skills-maintainer'), false);
    assert.equal(await rowExists('data-candidates','skill-manager'), true);
    await discover("npx skills add https://github.com/sungreong/agent-skills/tree/main/skills/documentation --skill '*' -a codex");
    assert.equal(await rowExists('data-candidates','skill-manager'), false);
    assert.equal(await rowExists('data-candidates','markdown-manager'), true);
    assert.equal(await page.eval(`document.querySelector(${JSON.stringify(shell + ' [data-provider]')}).value`), 'codex');
    await chooseDestination('library');
    await page.eval('document.querySelector("[data-apply-all]").click()');
    await waitStatus(/^(?:공용 보관함에 저장한 스킬 |Skills saved to the shared library: )2 \/ 2$/, 'documentation batch cached without installing');
    assert.equal(await io.exists('.agents/skills/markdown-manager/SKILL.md'), false);
    assert.ok(fs.existsSync(io.libraryFile('markdown-manager')));
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'library-only-import.png'),Buffer.from(shot.data,'base64'));
    }
    await chooseDestination('both');
    await page.eval('document.querySelector("[data-apply-all]").click()');
    await waitStatus(/(?:이 워크스페이스에 등록한 스킬 |Skills installed in this workspace: )2 \/ 2 · (?:공용 보관함에 저장한 스킬 |Skills saved to the shared library: )2 \/ 2/, 'documentation group installed and saved');
    assert.equal(await io.exists('.agents/skills/markdown-manager/SKILL.md'), true);
    assert.equal(await io.exists('.agents/skills/markdown-writer/SKILL.md'), true);
    assert.equal(await io.exists('.agents/skills/skill-manager/SKILL.md'), false);
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'github-examples.png'),Buffer.from(shot.data,'base64'));
    }
  }
  assert.equal(await page.eval(`[...document.querySelectorAll(${JSON.stringify(shell + ' pre')})].some(node => node.textContent.includes("npx --version"))`), true);
  await discover('npx skills add owner/repo; echo ignored');
  await waitStatus('/지원하지|Unsupported|GitHub 주소|GitHub address/', 'unsafe command is rejected');
  await discover("npx skills add vercel-labs/agent-skills --skill '*' -a codex -g");
  await waitStatus('/전역 스킬 설치|Global skill installation/', 'global commands explain the terminal alternative');
  if (mode === 'local') {
    await discover('npx skills add https://github.com/vercel-labs/agent-skills --skill web-design-guidelines');
    await waitRow('data-candidates','web-design-guidelines');
    assert.equal(await page.eval(`document.querySelectorAll(${JSON.stringify(shell + ' [data-candidates] article')}).length`),1);
    await chooseDestination('workspace');
    await page.eval(`document.querySelector(${JSON.stringify(shell + ' [data-provider]')}).value="codex"`);
    await click('data-candidates','web-design-guidelines');
    await waitStatus('/스킬을 등록했습니다|skill imported/', 'GitHub skill imported');
    assert.match(await io.read('.agents/skills/web-design-guidelines/SKILL.md'), /name: web-design-guidelines/);
    assert.equal(fs.existsSync(io.libraryFile('web-design-guidelines')),false);
    await click('data-installed','web-design-guidelines');
    await waitStatus('/최신 버전|up to date/', 'GitHub source checked');
    if (withLibrary) {
      await chooseDestination('library');
      await click('data-candidates','web-design-guidelines');
      await waitStatus('/보관함에 스킬을 저장|saved to the WinCMux library/', 'GitHub skill cached in the library');
      await click('data-library','web-design-guidelines',0);
      await waitStatus('/스킬을 등록했습니다|skill imported/', 'cached external skill published to the other agent');
      assert.equal(await io.read('.claude/skills/web-design-guidelines/SKILL.md'), await io.read('.agents/skills/web-design-guidelines/SKILL.md'));
    }
  }
  const source = 'npx skills add https://www.npmjs.com/package/@arcjet/skills';
  await discover(source);
  await waitRow('data-candidates','protect');
  assert.equal(await page.eval('document.querySelector("#workspaceSkillsImport .workspace-skill-pager").hidden'),true);
  assert.equal(await page.eval('document.querySelector("[data-own-skill-guide]").getClientRects().length'),0);
  await page.eval('document.querySelector("[data-install-help]").click()');
  assert.equal(await page.eval('document.querySelector("#workspaceSkillInstallHelp").open'),true);
  await page.eval('document.querySelector("[data-close-install-help]").click()');
  await verifyImportResultLayout(page, mode);
  await searchSkills(page,'data-candidates','no-matching-pagination-fixture');
  assert.equal(await rowExists('data-candidates','protect'), false);
  await searchSkills(page,'data-candidates','PROTECT');
  assert.equal(await rowExists('data-candidates','protect'), true);
  await searchSkills(page,'data-candidates','');
  await chooseDestination('library');
  await click('data-candidates','protect');
  await waitStatus('/보관함에 스킬을 저장|saved to the WinCMux library/', 'single skill saved without installing');
  assert.equal(await io.exists('.claude/skills/protect/SKILL.md'),false);
  await chooseDestination('both');
  await page.eval(`document.querySelector(${JSON.stringify(shell + ' [data-provider]')}).value="claude"`);
  await click('data-candidates','protect');
  await waitStatus('/스킬을 등록했습니다|skill imported/', 'npm skill imported');
  const imported = '.claude/skills/protect';
  const marker = imported + '/SKILL.md';
  const manifest = imported + '/.wincmux-skill.json';
  assert.match(await io.read(marker), /name: protect/);
  assert.equal(await io.exists('.claude/skills/guard/SKILL.md'),false,'unselected skill is absent');
  const original = JSON.parse(await io.read(manifest));
  const currentText = await io.read(marker);
  assert.ok(fs.existsSync(io.libraryFile('protect')), 'workspace import automatically saves the skill in the shared library');
  await switchView(page, 'library');
  await verifyLibraryControlLayout(page, mode);
  const iconActions = await page.eval(`[...${article('data-library','protect')}.querySelectorAll(".workspace-skill-actions button")].map(button => ({
    icon:!!button.querySelector("svg"), width:button.offsetWidth, title:button.title, label:button.getAttribute("aria-label")
  }))`);
  assert.equal(iconActions.length,3);
  assert.ok(iconActions.every(action => action.icon && action.width === 32 && action.title.startsWith(action.label) && action.label.endsWith(" · protect")));
  assert.equal(new Set(iconActions.map(action => action.label)).size,3);
  await clickAction(article('data-library','protect'), /보관함에서 삭제|Delete from library/);
  await confirmMove();
  await waitStatus('/복구 폴더로 옮겼습니다|moved to the recovery folder/', 'shared copy removed for legacy import test');
  await switchView(page, 'installed');
  await page.eval(`${detailToggle('protect')}.click()`);
  await page.eval(`[...${detailPanel('protect')}.querySelectorAll("button")].find(button => /보관함에 저장|Save to library/.test(button.textContent)).click()`);
  await waitStatus('/보관함에 스킬을 저장|saved to the WinCMux library/', 'already installed skill is saved from disk');
  await page.eval(`${detailToggle('protect')}.click()`);
  assert.ok(original.release.published && original.installed);
  assert.equal(original.source, source);
  await click('data-installed','protect');
  await waitStatus('/최신 버전|up to date/', 'up-to-date package recognized');
  const hash = content => createHash('sha256').update(content).digest('hex');
  const priorText = '# previous release fixture';
  const older = { ...original, first_installed:undefined, installed:'2020-01-02T03:00:00Z',
    release:{...original.release, revision:'fixture-older'},
    files:{...original.files, 'SKILL.md':hash(priorText), 'old-guide.md':hash('old release file')} };
  await io.write(manifest, JSON.stringify(older));
  await io.write(marker, priorText);
  await io.write(imported + '/old-guide.md','old release file');
  await refresh();
  await click('data-installed','protect');
  await waitStatus('/업데이트 가능|Update available/', 'update identified');
  assert.equal(await page.eval(`${detailPanel('protect')}.closest("tr").hidden`), true);
  assert.equal(await rowText('data-installed','protect','.workspace-skill-changes'), undefined);
  assert.equal(await page.eval(`${detailPanel('protect')}.closest("td").colSpan`), 8);
  await page.eval(`${detailToggle('protect')}.click()`);
  const preview = await page.eval(`${detailPanel('protect')}.querySelector(".workspace-skill-changes").textContent`);
  assert.match(preview, /(?:File modified|수정) · SKILL\.md/);
  assert.match(preview, /(?:File removed|삭제) · old-guide\.md/);
  await until(() => page.eval(`${detailPanel('protect')}.querySelector(".workspace-skill-inline-document h1")?.textContent === "previous release fixture"`), 'expanded row includes the installed document');
  assert.equal(await page.eval(`${detailToggle('protect')}.getAttribute("aria-expanded")`), 'true');
  await page.eval(`${detailToggle('protect')}.click()`);
  assert.equal(await io.read(marker), priorText, 'preview leaves installed content unchanged');
  const dialogMetrics = () => page.eval(`(() => {
    const dialog = document.querySelector(${JSON.stringify(shell)});
    const bounds = dialog.getBoundingClientRect();
    const content = dialog.querySelector(".workspace-skills-content");
    const footer = dialog.querySelector("footer");
    const buttons = [...${article('data-installed','protect')}.querySelectorAll("button")];
    const nav = dialog.querySelector("nav");
    const search = dialog.querySelector("[data-installed]").closest("section").querySelector("input");
    return {width:bounds.width, left:bounds.left, right:innerWidth - bounds.right,
      horizontalOverflow:content.scrollWidth - content.clientWidth,
      separateFeedback:content.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top,
      navDirection:getComputedStyle(nav).flexDirection,
      sharedFont:getComputedStyle(search).fontFamily === getComputedStyle(nav.querySelector("button")).fontFamily,
      searchHeight:search.getBoundingClientRect().height,
      buttonsInDialog:buttons.every(button => {
        const box = button.getBoundingClientRect();
        const panel = content.getBoundingClientRect();
        return box.left >= panel.left - 1 && box.right <= panel.right + 1 && button.scrollWidth <= button.clientWidth + 1;
      })};
  })()`);
  const capture = async size => {
    if (!process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) return;
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, {recursive:true});
    const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`${mode}-workspace-skills-${size}.png`),Buffer.from(shot.data,'base64'));
  };
  try {
    await page.request('Emulation.setDeviceMetricsOverride',{width:1240,height:900,deviceScaleFactor:1,mobile:false});
    const regular = await dialogMetrics();
    assert.equal(regular.width, 900, JSON.stringify(regular));
    assert.equal(regular.navDirection, 'column');
    assert.equal(regular.searchHeight, 32);
    assert.ok(regular.buttonsInDialog && regular.separateFeedback && regular.sharedFont);
    await capture('wide');
    await page.request('Emulation.setDeviceMetricsOverride',{width:480,height:700,deviceScaleFactor:1,mobile:false});
    const narrow = await dialogMetrics();
    assert.equal(narrow.width, 448, JSON.stringify(narrow));
    assert.equal(narrow.navDirection, 'row');
    assert.ok(narrow.left >= 15 && narrow.right >= 15 && narrow.buttonsInDialog && narrow.separateFeedback);
    assert.equal(narrow.horizontalOverflow, 0);
    assert.equal(await page.eval(`${detailPanel('protect')}.closest("td").colSpan`), 3);
    assert.ok(await page.eval(`${detailToggle('protect')}.getAttribute("aria-label").endsWith(" · protect")`));
    await capture('narrow');
  } finally {
    await page.request('Emulation.clearDeviceMetricsOverride', {});
  }
  await click('data-installed','protect');
  await waitStatus('/업데이트했습니다|skill updated/', 'update installed');
  assert.equal(await io.read(marker), currentText);
  assert.equal(await io.exists(imported + '/old-guide.md'), false);
  const updated = JSON.parse(await io.read(manifest));
  assert.equal(updated.release.revision,original.release.revision);
  assert.equal(updated.history[0].from,'fixture-older');
  assert.equal(updated.history[0].to,original.release.revision);
  assert.ok(!Number.isNaN(Date.parse(updated.history[0].applied)));
  assert.equal(updated.first_installed, older.installed);
  await refresh();
  await page.eval(`${detailToggle('protect')}.click()`);
  assert.match(await page.eval(`${detailPanel('protect')}.querySelector(".workspace-skill-history li").textContent`), /fixture-older → /);
  await until(() => page.eval(`Boolean(${detailPanel('protect')}.querySelector(".workspace-viewer-markdown"))`), 'updated skill document appears in expanded row');
  await capture('details');
  await page.eval(`${detailToggle('protect')}.click()`);
  const dates = await page.eval(`[...${article('data-installed','protect')}.querySelectorAll(".workspace-skill-date time")].map(time => time.dateTime)`);
  assert.deepEqual(dates, [updated.release.published, older.installed, updated.history[0].applied]);
  await io.write(manifest, JSON.stringify(older));
  await io.write(marker, '# fixture local edit');
  await refresh();
  await click('data-installed','protect');
  await waitStatus('/업데이트 가능|Update available/', 'update identified for modified skill');
  await click('data-installed','protect');
  await waitStatus('/로컬 수정|local changes/i', 'local changes protected');
  await busy();
  assert.equal(await io.read(marker), '# fixture local edit');

  if (withLibrary) {
    await discover(source);
    await chooseDestination('library');
    await click('data-candidates','protect');
    await waitStatus('/보관함에 스킬을 저장|saved to the WinCMux library/', 'npm skill saved to the library');
    await clickAction(article('data-library','protect'), /업데이트 확인|Check for update/);
    await waitStatus('/최신 버전|up to date/', 'library recognizes current upstream files');
    const libraryFile = io.libraryFile('protect');
    const cached = JSON.parse(fs.readFileSync(libraryFile, 'utf8'));
    cached.skill.release.revision = 'fixture-older';
    cached.origin_release.revision = 'fixture-older';
    cached.skill.files['old-guide.md'] = hash('old release file');
    fs.writeFileSync(libraryFile, JSON.stringify(cached));
    await refresh();
    await clickAction(article('data-library','protect'), /업데이트 확인|Check for update/);
    await waitStatus('/업데이트 가능|Update available/', 'library update available');
    assert.match(await rowText('data-library','protect','.workspace-skill-changes'), /old-guide\.md/);
    await clickAction(article('data-library','protect'), /업데이트 적용|Apply update/);
    await waitStatus('/보관함 스킬을 업데이트|Library skill updated/', 'upstream update saved to library');
    assert.equal(JSON.parse(fs.readFileSync(libraryFile, 'utf8')).skill.history[0].to, original.release.revision);
    await page.eval(`${article('data-library','protect')}.querySelector("[data-skill-source]").click()`);
    assert.match(await page.eval('document.querySelector("[data-document-info] .workspace-skill-history li").textContent'), /fixture-older → /);
    await page.eval('document.querySelector("[data-close-document]").click()');
    assert.equal(await io.read(marker), '# fixture local edit');

    const authored = 'workspace-qa-' + mode;
    await switchView(page, 'library');
    await chooseDestination('both');
    await page.eval('document.querySelector("[data-add-skill]").focus()');
    await page.request('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
    await page.request('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await until(() => page.eval('document.querySelector("#workspaceSkillAdd").open'),'Add skill opens from the keyboard');
    assert.equal(await page.eval('document.querySelector("[data-status]").textContent'), '');
    assert.equal(await page.eval('document.activeElement.matches("[data-library-target]")'), true);
    if (mode === 'local' && process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'add-skill-chooser.png'),Buffer.from(shot.data,'base64'));
    }
    await page.eval('document.querySelector("[data-add-import]").click()');
    assert.equal(await page.eval('document.querySelector("[data-skill-view=candidates]").getAttribute("aria-pressed")'), 'true');
    assert.equal(await page.eval('document.querySelector("[data-import-destination]").value'), 'library');
    assert.equal(await page.eval('document.activeElement.matches("[data-source]")'),true);
    await switchView(page, 'library');
    await page.eval(`(() => {
      const dialog=document.querySelector(${JSON.stringify(shell)});
      dialog.querySelector("[data-add-skill]").click();
      dialog.querySelector("[data-add-author]").click();
      if (!dialog.querySelector("[data-author]").open) throw Error("The author editor did not open as a modal.");
      const form=dialog.querySelector("[data-library-form]");
      form.elements.skillName.value=${JSON.stringify(authored)};
      form.elements.description.value="Fixture workflow";
      form.elements.instructions.value="Use the first fixture instruction.";
    })()`);
    if (mode === 'local' && process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'add-skill-editor.png'),Buffer.from(shot.data,'base64'));
    }
    await page.eval('document.querySelector("[data-library-form]").requestSubmit()');
    await waitStatus('/보관함에 스킬을 저장|saved to the WinCMux library/', 'custom skill saved');
    assert.equal(await io.exists('.claude/skills/' + authored + '/SKILL.md'),false);
    await click('data-library',authored,0);
    await waitStatus('/스킬을 등록했습니다|skill imported/', 'library skill installed for Claude Code');
    await click('data-library',authored,0,'both');
    await waitStatus('/스킬을 등록했습니다|skill imported/', 'common skill published to both agents with idempotent Claude retry');
    const claude = '.claude/skills/' + authored + '/SKILL.md';
    const codex = '.agents/skills/' + authored + '/SKILL.md';
    assert.match(await io.read(claude), /first fixture instruction/);
    assert.equal(await io.read(codex),await io.read(claude));
    await searchSkills(page,'data-installed',authored.toUpperCase());
    const visibleAgents = () => page.eval(`[...${section('data-installed')}.querySelectorAll("[data-installed] tr[data-skill-agent]")].map(row => row.dataset.skillAgent)`);
    assert.deepEqual(await visibleAgents(), ['claude','codex']);
    assert.deepEqual(await page.eval(`[...${section('data-installed')}.querySelectorAll(".workspace-skill-agent-heading")].map(heading => heading.textContent)`), ['Claude Code','Codex']);
    const filterAgent = agent => page.eval(`${section('data-installed')}.querySelector('[data-skill-agent-filter="' + ${JSON.stringify(agent)} + '"]').click()`);
    await filterAgent('codex');
    assert.deepEqual(await visibleAgents(), ['codex']);
    await filterAgent('claude');
    assert.deepEqual(await visibleAgents(), ['claude']);
    await filterAgent('all');
    assert.deepEqual(await visibleAgents(), ['claude','codex']);
    await capture('agents');
    await searchSkills(page,'data-installed','');
    await clickAction(article('data-library',authored), /보관함 스킬 편집|Edit library skill/);
    await busy();
    await page.eval(`(() => {
      const form=document.querySelector(${JSON.stringify(shell + ' [data-library-form]')});
      form.elements.instructions.value="Use the revised fixture instruction.";
      form.requestSubmit();
    })()`);
    await waitStatus('/보관함에 스킬을 저장|saved to the WinCMux library/', 'library revision saved');
    const codexRow = `[...document.querySelectorAll(${JSON.stringify(shell + ' ' + rowSelector('data-installed'))})].find(row=>row.querySelector(".workspace-skill-document-link")?.textContent===${JSON.stringify(authored)} && row.dataset.skillAgent==="codex")`;
    await switchView(page, 'installed');
    await page.eval(`${codexRow}.querySelector(".workspace-skill-actions button").click()`);
    await waitStatus('/업데이트 가능|Update available/', 'library revision offered to Codex');
    await page.eval(`${codexRow}.querySelector(".workspace-skill-actions button").click()`);
    await waitStatus('/업데이트했습니다|skill updated/', 'library revision applied to Codex');
    assert.match(await io.read(codex), /revised fixture instruction/);
    assert.match(await io.read(claude), /first fixture instruction/);
    await page.eval(`${codexRow}.querySelector(".workspace-skill-document-link").click()`);
    await until(() => page.eval('document.querySelector("[data-document-content]").textContent.includes("revised fixture instruction")'), 'Codex preview reads its updated copy');
    await page.eval('document.querySelector("[data-close-document]").click()');
    await page.eval(`${article('data-installed',authored)}.querySelector(".workspace-skill-document-link").click()`);
    await until(() => page.eval('document.querySelector("[data-document-content]").textContent.includes("first fixture instruction")'), 'Claude preview reads its original copy');
    await page.eval('document.querySelector("[data-close-document]").click()');
    await clickAction(article('data-library',authored), /보관함에서 삭제|Delete from library/);
    await confirmMove();
    await waitStatus('/복구 폴더로 옮겼습니다|moved to the recovery folder/', 'library copy moved');
    assert.equal(await rowExists('data-library',authored), false);
    assert.equal(fs.existsSync(io.libraryFile(authored)), false);
    const recovery = await page.eval(`document.querySelector(${JSON.stringify(status)}).textContent.match(/[A-Z]:[\\\\/].*\\.json$/i)?.[0]`);
    assert.equal(JSON.parse(fs.readFileSync(recovery,'utf8')).skill.name, authored);
    assert.match(await io.read(codex), /revised fixture instruction/);
    assert.match(await io.read(claude), /first fixture instruction/);
    if (mode !== 'local') {
      await clickAction(article('data-library','protect'), /보관함에서 삭제|Delete from library/);
      await confirmMove();
      await waitStatus('/복구 폴더로 옮겼습니다|moved to the recovery folder/', 'npm library copy moved');
      assert.equal(await rowExists('data-library','protect'), false);
    }
  }

  await clickAction(article('data-installed','protect'), /워크스페이스에서 제거|Remove from workspace/);
  const removal = shell + ' [data-confirm]';
  assert.equal(await page.eval(`document.querySelector(${JSON.stringify(removal)}).hidden`), false);
  assert.match(await page.eval(`document.querySelector(${JSON.stringify(removal + ' [data-confirm-prompt]')}).textContent`), /\.claude\/skills\/protect/);
  assert.ok(await page.eval('document.activeElement.hasAttribute("data-confirm-cancel")'));
  await page.eval(`document.querySelector(${JSON.stringify(removal + ' [data-confirm-cancel]')}).click()`);
  assert.equal(await page.eval(`document.querySelector(${JSON.stringify(removal)}).hidden`), true);
  assert.equal(await io.read(marker), '# fixture local edit');
  await clickAction(article('data-installed','protect'), /워크스페이스에서 제거|Remove from workspace/);
  if (mode === 'local' && process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR, {recursive:true});
    const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'workspace-skill-removal.png'),Buffer.from(shot.data,'base64'));
  }
  await confirmMove();
  await waitStatus('/복구 폴더로 옮겼습니다|moved to the recovery folder/', 'workspace copy moved');
  assert.equal(await rowExists('data-installed','protect'), false);
  assert.equal(await io.exists(marker), false);
  const moved = await page.eval(`document.querySelector(${JSON.stringify(status)}).textContent.split(" ").at(-1)`);
  assert.equal(await io.read(moved + '/SKILL.md'), '# fixture local edit');

  const manual = '.codex/skills/수동 fixture/SKILL.md';
  await io.mkdir(path.posix.dirname(manual));
  await io.write(manual, '# Manually installed skill\n\n**Fixture**\n\n<em data-test-html>literal</em>');
  await refresh();
  const manualRow = article('data-installed','수동 fixture');
  assert.equal(await page.eval(`${manualRow}.querySelectorAll(".workspace-skill-actions button").length`), 2);
  assert.equal(await page.eval(`Boolean(${manualRow}.cells[6].querySelector("time"))`), true, 'manual skill shows the file modification date');
  if (mode === 'local') {
    assert.equal(await page.eval(`Boolean(${manualRow}.cells[4].querySelector("time"))`), true, 'Windows file creation date is shown');
  }
  const manualLink = `${manualRow}.querySelector(".workspace-skill-document-link")`;
  await page.eval(`${manualLink}.focus()`);
  await page.request('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
  await page.request('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await until(() => page.eval('document.querySelector("[data-document-content] h1")?.textContent === "Manually installed skill"'), 'installed skill Markdown opens');
  assert.equal(await page.eval('document.querySelector("[data-document-content] strong").textContent'), 'Fixture');
  assert.equal(await page.eval('document.querySelector("[data-document-content] [data-test-html]") === null'), true);
  assert.equal(await centered(page, '[data-skill-document]'), true, 'skill document is centered');
  await capture('document');
  await page.request('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await page.request('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await until(() => page.eval(`document.querySelector("#workspaceSkillsDialog").open && document.activeElement === ${manualLink}`), 'Escape returns focus to installed skill row');
  if (mode === 'local') {
    await io.write(manual, 'x'.repeat(512 * 1024 + 1));
    await page.eval(`${manualLink}.click()`);
    await until(() => page.eval('/0[.]52/.test(document.querySelector("[data-document-content] .error")?.textContent ?? "")'), 'large SKILL.md is rejected');
    await page.eval('document.querySelector("[data-close-document]").click()');
  }
  await clickAction(manualRow, /워크스페이스에서 제거|Remove from workspace/);
  await confirmMove();
  await waitStatus('/복구 폴더로 옮겼습니다|moved to the recovery folder/', 'legacy directory moved');
  assert.equal(await io.exists(manual), false);
  if (mode === 'local' || io.seedSkills) {
    const cached = withLibrary && !io.seedSkills && JSON.parse(fs.readFileSync(io.libraryFile('protect'), 'utf8'));
    if (io.seedSkills) {
      await io.seedSkills();
    } else {
      for (let number = 1; number <= 24; number += 1) {
        const name = 'pagination-fixture-' + String(number).padStart(2,'0');
        const folder = '.agents/skills/' + name;
        await io.mkdir(folder);
        await io.write(folder + '/SKILL.md', '# fixture skill ' + name);
        if (cached) fs.writeFileSync(io.libraryFile(name), JSON.stringify({ ...cached, skill:{...cached.skill,name} }));
      }
    }
    await refresh();
    await verifySkillPagination(page,'data-installed');
    if (cached) await verifySkillPagination(page,'data-library');
    await capture('pagination');
  }
  await busy();
  console.log(mode + ' skill search, pagination, wide and narrow layout, updates, and removal verified.');
}

async function verifySkillMcp(serverPath, pipe, workspace, io) {
  process.env.WINCMUX_TAURI_PIPE = pipe;
  const { callTool } = require(serverPath);
  const query = { workspace_id:workspace };
  const initial = await callTool('wincmux_list_skills', query);
  assert.equal(initial.workspace_id, workspace);
  assert.equal(initial.items.some(item => item.skill.name === 'protect'), false);
  const source = 'npm:@arcjet/skills';
  const preview = await callTool('wincmux_preview_skills', { ...query, source });
  const { name, folder } = preview.items.find(skill => skill.name === 'protect');
  const revision = preview.release.revision;
  const spec = { ...query, source, name, folder, revision };
  const mismatch = { ...spec, source:"npx skills add npm:@arcjet/skills -a codex", provider:"claude" };
  await assert.rejects(callTool('wincmux_apply_skill', mismatch), /does not match -a/);
  await assert.rejects(callTool('wincmux_apply_all_skills', mismatch), /does not match -a/);
  const both = await callTool('wincmux_apply_skill', { ...spec, provider:'both' });
  assert.equal(both.ok, true);
  assert.equal(both.sharing.shared, true);
  assert.deepEqual(both.targets.map(item => item.provider), ['claude','codex']);
  assert.equal((await callTool('wincmux_share_installed_skill', { ...query, agent:'.claude', name, revision })).shared, true);
  const retry = await callTool('wincmux_apply_skill', { ...spec, provider:'both' });
  assert.deepEqual(retry.targets.map(item => item.changed), [false,false]);
  const marker = '.claude/skills/protect/SKILL.md';
  const manifest = '.claude/skills/protect/.wincmux-skill.json';
  assert.equal(await io.read(marker), await io.read('.agents/skills/protect/SKILL.md'));
  const old = JSON.parse(await io.read(manifest));
  old.release.revision = 'fixture-older';
  await io.write(manifest, JSON.stringify(old));
  const update = { ...spec, provider:'claude', previous:old.release.revision };
  assert.equal((await callTool('wincmux_check_skill_update', update)).release.revision, revision);
  await callTool('wincmux_apply_skill', update);
  assert.equal(JSON.parse(await io.read(manifest)).release.revision, revision);
  const inventory = await callTool('wincmux_list_skills', query);
  assert.deepEqual(inventory.items.filter(item => item.skill.name === name).map(item => item.agent).sort(), ['.agents','.claude']);
  const receipt = await callTool('wincmux_remove_skill', { ...query, agent:'.claude', name, previous:revision });
  assert.match(receipt.path, /\.wincmux-removed-skills/);
  assert.equal(await io.exists(marker), false);
  assert.equal(await io.exists('.agents/skills/protect/SKILL.md'), true);
  assert.ok(Array.isArray((await callTool('wincmux_list_skills', { ...query, inventory:'library' })).items));
  const batch = await callTool('wincmux_apply_all_skills', { ...query, source, revision, provider:'codex' });
  assert.ok(batch.items.length > 1);
  assert.equal(batch.ok, true);
  assert.equal(await io.exists('.agents/skills/guard/SKILL.md'), true);
  assert.ok(Array.isArray((await callTool('wincmux_list_skill_groups', query)).items));
  console.log('MCP skill preview, shared deployment, update, inventory and scoped removal verified.');
}

async function verifyGroupNavigation(page, center, mode, io, workspaceName, emptyName) {
  if (mode === 'local') {
    const layout = await page.eval(`(() => {
      const trigger = document.querySelector("#localAccountManager");
      const badge = trigger.querySelector(".account-renewal-badge");
      const saved = [badge.hidden,badge.textContent];
      try {
        return ["","3","24","99+"].map(value => {
          badge.hidden = !value; badge.textContent = value;
          const box = trigger.getBoundingClientRect(), icon = trigger.querySelector("svg").getBoundingClientRect();
          const count = badge.getBoundingClientRect();
          return icon.width === 18 && icon.left >= box.left && (value
            ? count.left >= icon.right + 2 && count.right <= box.right - 2
            : box.width === 32 && !count.width)
            && trigger.nextElementSibling.getBoundingClientRect().left >= box.right + 2;
        });
      } finally { [badge.hidden,badge.textContent] = saved; }
    })()`);
    assert.deepEqual(layout,[true,true,true,true],'profile badge and adjacent actions have independent hit areas');
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      const clip = await page.eval(`(() => {
        const trigger = document.querySelector("#localAccountManager");
        const sample = trigger.querySelector(".account-renewal-badge").cloneNode();
        sample.hidden=false; sample.textContent="3"; sample.id="example-profile-badge";
        trigger.append(sample);
        trigger.scrollIntoView({block:"nearest",inline:"center"});
        const box = trigger.closest(".toolbar-group").getBoundingClientRect();
        return {x:box.left,y:box.top,width:box.width,height:box.height,scale:2};
      })()`);
      const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true,clip});
      fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'profile-toolbar.png'),Buffer.from(shot.data,'base64'));
      await page.eval('document.querySelector("#example-profile-badge").remove()');
    }
  }
  const names = ['first','second'].map(name => mode + '-group-' + name);
  const groupName = 'QA group navigation ' + mode;
  for (const name of names) {
    await center({operation:'library-save',name,description:'Navigation fixture',instructions:'# Shared skill'});
  }
  const snapshotFile = io.libraryFile(names[0]);
  const snapshot = JSON.parse(fs.readFileSync(snapshotFile,'utf8'));
  snapshot.description = 'Imported from workspace';
  snapshot.instructions = null;
  snapshot.files['SKILL.md'] = Buffer.from('---\r\nname: '+names[0]+'\r\ndescription: >-\r\n  여러 줄로 저장한\r\n  스킬 설명\r\n---\r\n# Shared skill').toString('base64');
  snapshot.skill.files['SKILL.md'] = createHash('sha256').update(Buffer.from(snapshot.files['SKILL.md'],'base64')).digest('hex');
  snapshot.skill.release.revision = createHash('sha256').update(JSON.stringify(snapshot.skill.files)).digest('hex');
  fs.writeFileSync(snapshotFile,JSON.stringify(snapshot));
  const pathFor = name => '.claude/skills/' + name + '/SKILL.md';
  await io.mkdir('.claude/skills/' + names[0]);
  await io.write(pathFor(names[0]),'# Preserved workspace edit');
  await page.eval('document.getElementById("workspaceSkillsBtn").click()');
  const ready = () => page.eval(`document.querySelector(${JSON.stringify(shell)}).open && !document.querySelector(${JSON.stringify(shell)}).hasAttribute("aria-busy")`);
  await until(ready,'skill manager opened');
  await switchView(page,'groups');
  const description = '팀 공용 워크플로 · ' + mode;
  await page.eval(`(() => {
    document.querySelector("[data-group-new]").click();
    const form = document.querySelector("[data-group-form]");
    form.elements.name.value = ${JSON.stringify(groupName)};
    form.elements.description.value = ${JSON.stringify(description)};
    form.querySelector("[data-group-search]").value = ${JSON.stringify(mode + '-group-')};
    form.querySelector("[data-group-search]").dispatchEvent(new Event("input"));
    for (const name of ${JSON.stringify(names)}) [...form.querySelectorAll("[data-group-available] input")].find(input => input.value === name).click();
    form.querySelector("[data-group-skill-document]").click();
  })()`);
  const documentVisible = () => page.eval('document.querySelector("[data-skill-document]").open && document.querySelector("[data-document-content] h1")?.textContent === "Shared skill"');
  await until(documentVisible,'shared skill markdown rendered over editor');
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
    const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`skill-group-viewer-${mode}.png`),Buffer.from(shot.data,'base64'));
  }
  await page.eval('document.querySelector("[data-close-document]").click()');
  assert.equal(await page.eval('document.querySelectorAll("[data-group-available] :checked").length'),2);
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
    await page.request('Emulation.setDeviceMetricsOverride',{width:480,height:720,deviceScaleFactor:1,mobile:false});
    assert.equal(await page.eval('document.querySelector("[data-group-form]").scrollWidth <= document.querySelector("[data-group-form]").clientWidth + 1'),true);
    assert.equal(await page.eval('document.querySelector("[data-group-selected-only]").getBoundingClientRect().width === 14'),true);
    const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`skill-group-editor-${mode}-480.png`),Buffer.from(shot.data,'base64'));
    await page.request('Emulation.clearDeviceMetricsOverride');
  }
  await page.eval('document.querySelector("[data-group-form]").requestSubmit()');
  await until(ready,'group saved from the editor');
  assert.equal(await page.eval('document.querySelector("[data-group-description]").textContent'),description);
  const existing = (await center({operation:'group-list'})).items.find(group => group.name === groupName);
  await center({operation:'group-save',group_id:existing.id,group_revision:existing.revision,name:existing.name,skills:names});
  const saved = (await center({operation:'group-list'})).items.find(group => group.id === existing.id);
  assert.equal(saved.revision,existing.revision,'older callers retain an existing description');
  assert.equal(saved.description,description);
  const memberCells = () => page.eval('[...document.querySelectorAll("[data-group-members] tr")].map(row => [...row.cells].map(cell => cell.textContent))');
  assert.deepEqual(await memberCells(),[['1',names[0],'여러 줄로 저장한 스킬 설명'],['2',names[1],'Navigation fixture']]);
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    for (const width of [480,1240]) {
      await page.request('Emulation.setDeviceMetricsOverride',{width,height:720,deviceScaleFactor:1,mobile:false});
      assert.equal(await page.eval('document.querySelector("[data-group-panel=members]").scrollWidth <= document.querySelector("[data-group-panel=members]").clientWidth + 1'),true);
      const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`skill-group-members-${mode}-${width}.png`),Buffer.from(shot.data,'base64'));
    }
    await page.request('Emulation.clearDeviceMetricsOverride');
  }
  await page.eval('const memberInput = document.querySelector("[data-member-search]"); memberInput.value = "2"; memberInput.dispatchEvent(new Event("input"));');
  assert.deepEqual(await memberCells(),[['2',names[1],'Navigation fixture']]);
  await page.eval('document.querySelector("[data-member-search]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter"}))');
  await until(documentVisible,'group member opens the same Markdown viewer');
  await page.eval(`(() => {
    document.querySelector("[data-close-document]").click();
    const memberSearch = document.querySelector("[data-member-search]");
    memberSearch.value = "";
    memberSearch.dispatchEvent(new Event("input"));
    document.querySelector("[data-group-edit]").click();
    document.querySelector("[data-group-form]").elements.description.value = "Unsaved edit";
    document.querySelector("[data-group-selected-only]").click();
    document.querySelector("[data-group-available] input:checked").click();
    document.querySelector("[data-close-group-editor]").click();
  })()`);
  assert.equal(await page.eval('document.querySelector("[data-group-description]").textContent'),description);
  assert.equal(await page.eval('document.querySelectorAll("[data-group-members] button").length'),2);
  await page.eval('document.querySelector("[data-group-back]").click()');
  assert.equal(await page.eval('document.activeElement.textContent'),groupName);
  await page.eval(`(() => {
    const search = document.querySelector("[data-group-list-search]");
    search.value = ${JSON.stringify(description)};
    search.dispatchEvent(new Event("input"));
  })()`);
  assert.equal(await page.eval('document.querySelectorAll("[data-group-list] tr").length'),1);
  assert.equal(await page.eval('document.querySelector("[data-group-list] .workspace-skill-group-description-column").textContent'),description);
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    for (const width of [1240,480]) {
      await page.request('Emulation.setDeviceMetricsOverride',{width,height:720,deviceScaleFactor:1,mobile:false});
      assert.equal(await page.eval('Boolean(document.querySelector("[data-group-list] .workspace-skill-group-description-column").offsetWidth)'),width === 1240);
      const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`skill-group-table-${mode}-${width}.png`),Buffer.from(shot.data,'base64'));
    }
    await page.request('Emulation.clearDeviceMetricsOverride');
  }
  const shortcut = `[...document.querySelectorAll("[data-group-list] tr")].find(row => row.querySelector("button")?.textContent === ${JSON.stringify(groupName)})?.querySelector(".workspace-skill-placement-link")`;
  const row = name => `[...document.querySelectorAll("[data-group-placements] tr")].find(row => row.querySelector(".workspace-skill-placement-name")?.title === ${JSON.stringify(name)})`;
  const tally = name => `${row(name)}?.cells[2].querySelector(".workspace-skill-placement-count").textContent`;
  const install = `${row(workspaceName)}?.querySelector('[data-install-missing="claude"]')`;
  const placementState = name => `${row(name)}?.cells[2].querySelector('[data-placement-state]').dataset.placementState`;
  const differentCount = name => `${row(name)}?.cells[2].querySelector("[data-placement-different]")?.dataset.placementDifferent ?? "0"`;
  // The edited names[0] file counts as matching on older backends and as "different" once *_different is reported.
  const differs = ((await center({operation:'group-inventory'})).placements[existing.id] || []).some(item => 'claude_different' in item);
  await until(() => page.eval(`Boolean(${shortcut})`),'group installation shortcut ready');
  await page.eval(`${shortcut}.click()`);
  if (emptyName) assert.equal(await page.eval(tally(emptyName)),'0 / 2');
  assert.equal(await page.eval(tally(workspaceName)),differs ? '0 / 2' : '1 / 2');
  assert.equal(await page.eval(differentCount(workspaceName)),differs ? '1' : '0');
  assert.equal(await page.eval(placementState(workspaceName)),'partial');
  const tableTop = () => page.eval('document.querySelector(".workspace-skill-placement-table").getBoundingClientRect().top');
  const originalTop = await tableTop();
  if (io.removeEmpty) {
    const conflict = '.claude/skills/' + names[1];
    await io.mkdir(conflict);
    await page.eval(`${install}.focus();${install}.click()`);
    await until(() => page.eval(`Boolean(${row(workspaceName)}?.querySelector(".workspace-skill-placement-error"))`),'failure shown in workspace row');
    await until(ready,'failed installation finished');
    assert.match(await page.eval(`${install}.getAttribute("aria-label")`),/다시 시도|Retry/);
    const failure = await page.eval(`(() => {
      const box = ${row(workspaceName)}.querySelector(".workspace-skill-placement-error");
      const label = box.querySelector("summary")?.textContent ?? "";
      return {summary:box.querySelector("p").textContent, alert:box.querySelector("p").getAttribute("role"),
        expected:Number(/\\d+/.exec(label)?.[0] ?? 0), items:box.querySelectorAll("details li").length};
    })()`);
    assert.ok(failure.summary.trim(),'failure summary is visible');
    assert.equal(failure.alert,'alert');
    assert.equal(failure.items,failure.expected,'every failed skill is listed in the details');
    assert.equal(await page.eval('document.querySelector("[data-status]").textContent'),'');
    assert.equal(await tableTop(),originalTop);
    await io.removeEmpty(conflict);
  }
  await page.eval(`${install}.focus();${install}.click()`);
  await until(() => page.eval(differs ? `${placementState(workspaceName)} === "different"` : `${tally(workspaceName)} === "2 / 2"`),'missing skill shown as installed');
  await until(ready,'installation finished');
  if (differs) {
    assert.equal(await page.eval(tally(workspaceName)),'1 / 2');
    assert.equal(await page.eval(differentCount(workspaceName)),'1');
    assert.equal(await page.eval(`Boolean(${install})`),false,'no install action when every skill is present');
  }
  assert.equal(await io.read(pathFor(names[0])),'# Preserved workspace edit');
  assert.match(await io.read(pathFor(names[1])),/# Shared skill/);
  assert.equal(await io.exists('.agents/skills/' + names[1] + '/SKILL.md'),false);
  assert.equal(await page.eval('document.activeElement.matches("[data-group-tab=placements]")'),true);
  const feedback = await page.eval('document.querySelector(".workspace-skills-dialog .ui-toast:not([hidden])")?.textContent');
  assert.match(feedback,/1 \/ 1.*Claude Code/);
  assert.equal(await tableTop(),originalTop);
  assert.equal(await page.eval(`Boolean(${row(workspaceName)}.querySelector(".workspace-skill-placement-error"))`),false);
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
    for (const width of [1240,480]) {
      await page.request('Emulation.setDeviceMetricsOverride',{width,height:720,deviceScaleFactor:1,mobile:false});
      const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`skill-group-navigation-${mode}-${width}.png`),Buffer.from(shot.data,'base64'));
    }
    await page.request('Emulation.clearDeviceMetricsOverride');
  }
  const retry = scope => `document.querySelector("${scope} [data-inventory-retry]")`;
  assert.equal(await page.eval(`(() => {
    const core = window.__TAURI__.core, invoke = core.invoke;
    window.__wincmuxInventoryInvoke = invoke;
    core.invoke = (command, args) => command === "workspace_skill_center" && args?.params?.operation === "group-inventory"
      ? Promise.reject(new Error("Inventory fixture failure")) : invoke.call(core, command, args);
    return core.invoke !== invoke;
  })()`),true,'inventory request can be failed in the isolated window');
  try {
    await switchView(page,'library');
    await switchView(page,'groups');
    await until(() => page.eval(`Boolean(${retry("[data-group-panel=placements]")})`),'inventory failure shows a retry action');
    const notice = await page.eval(`(() => {
      const host = document.querySelector("[data-group-panel=placements] [data-inventory-error]");
      return {text:host.textContent, role:host.getAttribute("role"), stale:Boolean(host.querySelector(".workspace-skill-inventory-stale")),
        marked:document.querySelector("[data-group-panel=placements] .workspace-skill-group-table-scroll").hasAttribute("data-inventory-stale"),
        overview:Boolean(${retry("[data-group-overview]")}), rows:document.querySelectorAll("[data-group-placements] tr").length,
        name:${retry("[data-group-panel=placements]")}.getAttribute("aria-label")};
    })()`);
    assert.match(notice.text,/Inventory fixture failure/);
    assert.equal(notice.role,'alert');
    assert.equal(notice.stale && notice.marked,true,'previous status is kept only while marked stale');
    assert.equal(notice.overview,true,'overview shows the same load error');
    assert.ok(notice.rows > 0,'stale rows stay distinct from an empty result');
    assert.match(notice.name,/다시 시도|Retry/);
  } finally {
    await page.eval('window.__TAURI__.core.invoke = window.__wincmuxInventoryInvoke; delete window.__wincmuxInventoryInvoke;');
  }
  await page.eval(`${retry("[data-group-panel=placements]")}.focus(); ${retry("[data-group-panel=placements]")}.click()`);
  await until(() => page.eval(`!${retry("[data-group-panel=placements]")}`),'inventory retry recovers');
  assert.equal(await page.eval('document.querySelector("[data-group-panel=placements] .workspace-skill-group-table-scroll").hasAttribute("data-inventory-stale")'),false);
  assert.equal(await page.eval('document.activeElement.matches("[data-group-tab=placements]")'),true,'focus returns after the notice clears');
  await page.eval('document.querySelector("[data-group-tab=members]").click()');
  assert.equal(await page.eval('document.querySelector("[data-status]").textContent'),'');
  assert.equal(await page.eval('document.querySelector(".workspace-skills-dialog .ui-toast").hidden'),true);
  await page.eval('document.querySelector("[data-group-back]").click(); document.querySelector("[data-group-install-here]").click()');
  assert.equal(await page.eval('document.querySelector("[data-group-target]").disabled && !document.querySelector("[data-group-apply]").hidden'),true);
  await page.eval('document.querySelector("[data-group-provider]").value="both"; document.querySelector("[data-group-apply]").requestSubmit()');
  await until(ready,'group installed in the current workspace',60000);
  assert.equal(await io.read(pathFor(names[0])),'# Preserved workspace edit');
  for (const name of names) assert.match(await io.read('.agents/skills/'+name+'/SKILL.md'),/# Shared skill/);
  await page.eval('document.querySelector("[data-group-apply]").requestSubmit()');
  await until(ready,'repeat group installation finished',60000);
  assert.match(await page.eval('document.querySelector("[data-status]").textContent'),/이미 설치|already installed/);
  await switchView(page,'library');
  await page.eval('document.querySelector("[data-add-skill]").click()');
  assert.equal(await page.eval('document.activeElement.matches("[data-library-target]")'),true);
  assert.equal(await page.eval('document.querySelector("[data-status]").textContent'),'');
  console.log(`${mode}: groups → installation status → missing skill installed; existing skill preserved and feedback cleared.`);
}

async function verifyBatchPicker(page, io, workspace, mode) {
  const names = Array.from({length:12}, (_, index) => `${mode}-batch-${String(index + 1).padStart(2,'0')}`);
  if (io.seedBatch) await io.seedBatch(names);
  else for (const name of names) {
    await io.mkdir('.claude/skills/' + name);
    await io.write('.claude/skills/' + name + '/SKILL.md', '# ' + name);
  }
  await io.mkdir('.agents/skills/' + names[0]);
  await io.write('.agents/skills/' + names[0] + '/SKILL.md', '# Codex version');
  await page.eval('document.querySelector(".workspace-skill-picker[open] [data-picker-close]")?.click()');
  await switchView(page, 'library');
  await page.eval(`(() => {
    document.querySelector("[data-add-skill]").click();
    const target = document.querySelector("[data-library-target]");
    if (target.value !== ${JSON.stringify(workspace)}) throw Error("Wrong default workspace");
  })()`);
  await until(() => page.eval('!!document.querySelector(".workspace-skill-picker[open]:not([aria-busy])")'), 'batch picker open',60000);
  const search = query => page.eval(`(() => {
    const field = document.querySelector("[data-picker-search]");
    field.value = ${JSON.stringify(query)};
    field.dispatchEvent(new Event("input"));
  })()`);
  await search(mode + '-batch');
  assert.equal(await page.eval('document.querySelector("[data-picker-total]").textContent'), '1 / 2');
  await page.eval(`[...document.querySelectorAll("[data-picker-items] label")].filter(row => row.querySelector("span").textContent === ${JSON.stringify(names[0])}).forEach(row => row.querySelector("input").click())`);
  assert.equal(await page.eval('document.querySelectorAll("[data-picker-items] input:checked").length'), 1);
  assert.match(await page.eval('document.querySelector("[data-picker-count]").textContent'), /1$/);
  await page.eval('document.querySelector("[data-picker-next]").click(); document.querySelector("[data-picker-page-select]").click()');
  assert.match(await page.eval('document.querySelector("[data-picker-count]").textContent'), /4$/);
  await search(names[0]);
  assert.equal(await page.eval('document.querySelectorAll("[data-picker-items] input:checked").length'), 1);
  const picked = await page.eval('document.querySelector("[data-picker-items] input:checked").closest("label").querySelector("small").textContent');
  assert.match(await page.eval('document.querySelector("[data-picker-count]").textContent'), /4$/);
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
    await search(mode + '-batch');
    await page.request('Emulation.setDeviceMetricsOverride',{width:480,height:720,deviceScaleFactor:1,mobile:false});
    const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`skill-picker-${mode}-480.png`),Buffer.from(shot.data,'base64'));
    await page.request('Emulation.clearDeviceMetricsOverride');
  }
  await page.eval('document.querySelector("[data-picker-save]").click()');
  await until(() => page.eval('!document.querySelector(".workspace-skill-picker").open'), 'selected skills saved',60000);
  assert.match(await page.eval('document.querySelector("[data-status]").textContent'), /4 \/ 4/);
  const first = JSON.parse(fs.readFileSync(io.libraryFile(names[0]),'utf8'));
  assert.equal(Buffer.from(first.files['SKILL.md'],'base64').toString().trim(), picked.startsWith('Codex') ? '# Codex version' : '# ' + names[0]);
  assert.ok(names.slice(-3).every(name => fs.existsSync(io.libraryFile(name))));
  assert.equal(fs.existsSync(io.libraryFile(names[1])),false);
  await searchSkills(page,'data-library',names[11]);
  await page.eval(`${article('data-library',names[11])}.querySelector("[data-library-install]").click()`);
  assert.equal(await page.eval('document.querySelector("[data-library-target]").value'),workspace);
  assert.equal(await page.eval('document.querySelector("[data-other-sources]").checkVisibility()'),false);
  await page.eval('document.querySelector("[data-picker-provider]").value="codex"');
  if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
    const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,`skill-install-${mode}.png`),Buffer.from(shot.data,'base64'));
  }
  await page.eval('document.querySelector("[data-picker-save]").click()');
  await until(()=>page.eval('!document.querySelector("#workspaceSkillsDialog").hasAttribute("aria-busy")'),'Codex install',60000);
  assert.equal(await page.eval('document.querySelector(".workspace-skill-picker").open'),false,await page.eval('document.querySelector("[data-picker-feedback]").innerText'));
  assert.equal((await io.read('.agents/skills/'+names[11]+'/SKILL.md')).trim(),'# '+names[11]);
  await searchSkills(page,'data-library','');
  console.log(`${mode}: selected across pages, resolved duplicate source selection, and added exactly four skills.`);
}

module.exports = { verifySkillImport, verifySkillMcp, verifyGroupNavigation, verifyBatchPicker };

async function verifyLibraryDetails(page, io) {
  const center = params => page.eval(`window.__TAURI__.core.invoke('workspace_skill_center',${JSON.stringify({params})})`);
  const github = 'https://github.com/cursor/plugins/tree/main/pstack/skills';
  const fixtures = [
    ['architect',github,github],
    ['local-guide',null],
    ['notes','workspace:demo/.agents/skills/notes'],
    ['protect','npx skills add npm:@arcjet/skills --skill protect -a codex','https://www.npmjs.com/package/@arcjet/skills'],
    ['readme','owner/repository','https://github.com/owner/repository'],
    ['bad-source','javascript:alert(1)'],
    ['missing-document',null],
    ['a-very-long-skill-name-for-a-narrow-window-with-a-long-source',github,github],
  ];
  for (const [name,origin] of fixtures) {
    await center({operation:'library-save',name,description:'Short summary',instructions:'# '+name+' guide\n\nInstructions'});
    const file=io.libraryFile(name);
    const entry=JSON.parse(fs.readFileSync(file,'utf8'));
    if (origin) {
      entry.skill.source=origin;
      entry.instructions=null;
      entry.description='';
      if (!origin.startsWith('workspace:')) entry.origin=origin;
    }
    if (name==='missing-document') delete entry.files['SKILL.md'];
    fs.writeFileSync(file,JSON.stringify(entry));
  }
  await center({operation:'group-save',name:'pstack',skills:['architect','readme']});
  await center({operation:'group-save',name:'ux-writing',skills:['architect']});
  await page.eval('document.getElementById("workspaceSkillsBtn").click()');
  await until(()=>page.eval('!!document.querySelector("#workspaceSkillsDialog[open]:not([aria-busy])")'),'library ready',60000);
  await switchView(page,'library');
  await page.eval('document.querySelector("[data-add-skill]").click(); document.querySelector("[data-add-author]").click()');
  assert.equal(await page.eval('document.querySelector("[data-author]").open'),true);
  await page.eval('document.querySelector("[data-cancel-author]").click(); document.querySelector("[data-add-skill]").click(); document.querySelector("[data-add-import]").click()');
  assert.equal(await page.eval('document.querySelector("[data-import-destination]").value'),'library');
  assert.equal(await page.eval('document.activeElement.matches("[data-source]")'),true);
  await switchView(page,'library');
  const row = name => article('data-library',name);
  const close = () => page.eval('document.querySelector("[data-close-document]").click()');
  const capture = async name => {
    if (!process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) return;
    fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
    const shot=await page.request('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,name+'.png'),Buffer.from(shot.data,'base64'));
  };
  assert.doesNotMatch(await page.eval('document.querySelector("[data-library]").innerText'),/https:|javascript:|npx skills|workspace:|\\.agents/);
  try {
    assert.equal(await page.eval('document.querySelector("[data-library-target]").checkVisibility()'),false);
    assert.equal(await page.eval(`${row('architect')}.querySelector(".workspace-skill-memberships span + span").textContent`),'+1');
    await searchSkills(page,'data-library','ux-writing');
    assert.equal(await page.eval('document.querySelectorAll("[data-library] article").length'),1);
    await searchSkills(page,'data-library','');
    for (const width of [1100,480,360,320]) {
      await page.request("Emulation.setDeviceMetricsOverride",{width,height:740,deviceScaleFactor:1,mobile:false});
      assert.ok(await page.eval('[...document.querySelectorAll("[data-library] article")].every(el=>el.scrollWidth<=el.clientWidth+1)'),"rows fit at "+width);
      assert.ok(await page.eval(`[...document.querySelectorAll("[data-library] article")].every(el=>{
        const cells=[...el.querySelectorAll(".workspace-skill-library-title, .workspace-skill-memberships, .workspace-skill-actions button")];
        const centers=cells.map(cell=>cell.getBoundingClientRect().top+cell.offsetHeight/2);
        return Math.max(...centers)-Math.min(...centers)<2 && el.offsetHeight<=44;
      })`),"title, memberships and actions share one line at "+width);
      await capture("library-"+width);
      await page.eval(`${row('architect')}.querySelector('[data-skill-source]').click()`);
      await until(()=>page.eval('document.querySelector("[data-document-content] h1")?.textContent==="architect guide"'),'source opens document');
      assert.equal(await page.eval('document.querySelector("[data-document-info] details").open'),true);
      assert.ok(await page.eval('document.querySelector("[data-document-scroll]").scrollWidth<=document.querySelector("[data-document-scroll]").clientWidth+1'));
      await capture("library-source-"+width);
      await close();
    }
  } finally { await page.request('Emulation.clearDeviceMetricsOverride'); }
  for (const [name,origin,url] of fixtures) {
    await page.eval(`${row(name)}.querySelector('.workspace-skill-document-link').click()`);
    assert.equal(await page.eval('document.querySelector("#workspaceSkillDocumentTitle").textContent'),name);
    assert.equal(await page.eval('document.querySelector("[data-document-info] details").open'),false);
    if (name==='missing-document') {
      await until(()=>page.eval('!!document.querySelector("[data-document-content] .error")'),'missing SKILL.md notice');
    } else {
      await until(()=>page.eval(`document.querySelector("[data-document-content] h1")?.textContent===${JSON.stringify(name+' guide')}`),'document for '+name);
    }
    assert.equal(await page.eval('document.querySelector("[data-open-skill-source]")?.title || ""'),url||"");
    await close();
    assert.equal(await page.eval(`!!${row(name)}.querySelector("[data-skill-source]")`),!!origin&&!origin.startsWith('workspace:'));
  }
  await searchSkills(page,'data-library','cursor/plugins');
  assert.equal(await page.eval('document.querySelectorAll("[data-library] article").length'),2);
  const index = await page.eval(`${row('architect')}.querySelector(".workspace-skill-number").textContent`);
  await searchSkills(page,'data-library',index);
  await page.eval('document.querySelector("[data-skill-panel=library] [data-skill-search]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter"}))');
  await until(()=>page.eval('document.querySelector("[data-document-content] h1")?.textContent==="architect guide"'),'numeric keyboard selection');
  console.log('Shared details verified for GitHub, npx, workspace, authored, missing and invalid records, source search, keyboard and 4 widths.');
}

async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'wincmux-skill-import-'));
  const root = path.join(temp,'project'), other = path.join(temp,'other');
  fs.mkdirSync(root); fs.mkdirSync(other);
  const port = await portNumber();
  const exe = process.env.WINCMUX_VIEWER_TEST_EXE || path.join(__dirname,'../src-tauri/target/release/wincmux-tauri.exe');
  const pipe = '\\\\.\\pipe\\wincmux-skill-import-'+randomUUID();
  const child = spawn(exe,
    ['--benchmark-hidden'], {windowsHide:true,stdio:'ignore',env:{...process.env,
      WINCMUX_TAURI_DATA_DIR:path.join(temp,'data'),WINCMUX_TAURI_PIPE:pipe,
      CLAUDE_CONFIG_DIR:path.join(temp,'default-claude'),CODEX_HOME:path.join(temp,'default-codex'),
      WEBVIEW2_USER_DATA_FOLDER:path.join(temp,'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+port}});
  let page;
  try {
    page = await connect(port,child);
    await until(() => page.eval('typeof state!=="undefined" && state.bootstrapReady'),'app ready');
    async function createWorkspace(folder) {
      const params = JSON.stringify({name:path.basename(folder),path:folder,backend:'custom'});
      const created = await page.eval('rpc("workspace.create",'+params+').catch(error=>({failure:String(error?.message || error)}))');
      if (created.workspace) return created.workspace.id;
      assert.match(created.failure,/core request timed out/);
      // A timed out write may already have committed. Only retry the read.
      return until(async () => {
        const result = await page.eval('rpc("workspace.list",{}).catch(()=>null)');
        return result?.workspaces.find(item=>item.path===folder)?.id;
      },'locate created workspace after timeout',60000);
    }
    async function switchTo(folder) {
      const id=await createWorkspace(folder);
      await page.eval('loadWorkspaces().then(()=>switchWorkspace('+JSON.stringify(id)+'))');
      return id;
    }
    const workspace = process.argv.some(arg => ['--large-group','--library-details','--group-source-filter'].includes(arg)) ? null : await switchTo(root);
    const io = {
      read:name=>fs.readFileSync(path.join(root,name),'utf8'),
      write:(name,text)=>fs.writeFileSync(path.join(root,name),text),
      exists:name=>fs.existsSync(path.join(root,name)),
      mkdir:name=>fs.mkdirSync(path.join(root,name), {recursive:true}),
      removeEmpty:name=>fs.rmdirSync(path.join(root,name)),
      libraryFile:name=>path.join(temp,'data','skill-library',name+'.json')
    };
    if (process.argv.includes('--library-details')) {
      await verifyLibraryDetails(page, io);
      return;
    }
    if (process.argv.includes('--group-source-filter')) {
      const center = params => page.eval(`window.__TAURI__.core.invoke("workspace_skill_center",${JSON.stringify({params})})`);
      const source = 'npx skills add npm:@arcjet/skills --skill protect -a codex';
      for (const name of ['alpha','bravo','charlie']) {
        await center({operation:'library-save',name,description:'Fixture skill',instructions:'# Test'});
      }
      const file = io.libraryFile('alpha');
      const record = JSON.parse(fs.readFileSync(file,'utf8'));
      record.origin = source;
      record.skill.source = source;
      fs.writeFileSync(file, JSON.stringify(record));
      await center({operation:'group-save',name:'Alpha group',skills:['alpha']});
      await center({operation:'group-save',name:'Second group',skills:['alpha','bravo']});
      await page.eval('document.getElementById("workspaceSkillsBtn").click()');
      const ready = () => page.eval('!!document.querySelector("#workspaceSkillsDialog[open]:not([aria-busy])")');
      await until(ready,'open skills');
      await switchView(page,'library');
      const filter = 'document.querySelector("[data-library-group-filter]")';
      const choose = name => page.eval(`(() => {
        const select = ${filter};
        select.value = [...select.options].find(item=>item.value===${JSON.stringify(name)} || item.textContent.startsWith(${JSON.stringify(name)})).value;
        select.dispatchEvent(new Event('change'));
      })()`);
      const row = name => article('data-library',name);
      const listed = () => page.eval('[...document.querySelectorAll("[data-library] .workspace-skill-number")].map(el=>el.textContent)');
      assert.deepEqual(await listed(),['1','2','3']);
      await choose('Alpha group');
      assert.deepEqual(await listed(),['1']);
      const dimensions = await page.eval(`(() => {
        const icon = ${row('alpha')}.querySelector('.pane-icon-sync');
        return [icon.getBoundingClientRect().width,icon.closest('button').getBoundingClientRect().width];
      })()`);
      assert.ok(dimensions[0]>=18 && dimensions[1]>=30,JSON.stringify(dimensions));
      await choose('Second group');
      assert.deepEqual(await listed(),['1','2']);
      await searchSkills(page,'data-library','2');
      assert.deepEqual(await listed(),['2']);
      await searchSkills(page,'data-library','');
      if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
        await require('./check-hidden-window.cjs')(page, child);
        const shot = await page.request('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'skill-library-group-filter.png'),Buffer.from(shot.data,'base64'));
      }
      await choose('ungrouped');
      assert.deepEqual(await listed(),['3']);
      await switchView(page,'groups');
      await page.eval('[...document.querySelectorAll("[data-group-list] button")].find(btn=>btn.textContent==="Alpha group").click(); document.querySelector("[data-group-source-action]").click()');
      assert.equal(await page.eval('document.activeElement.name'), 'source');
      await page.eval('document.querySelector("[data-group-source-suggestion]").click()');
      assert.equal(await page.eval('document.querySelector("[data-group-form]").elements.source.value'),source);
      await page.eval('document.querySelector("[data-group-form]").requestSubmit()');
      await until(()=>page.eval('!document.querySelector("[data-group-form]").closest("dialog").open'),'save group source');
      const group = async () => (await center({operation:'group-list'})).items.find(item=>item.name==='Alpha group');
      assert.equal((await group()).source,source);
      assert.deepEqual((await group()).skills,['alpha']);
      await page.eval('document.querySelector("[data-group-source-action]").click()');
      assert.equal(await page.eval('document.querySelector(".workspace-skills-source [data-source]").value'),source);
      await until(ready,'source preview complete',60000);
      await page.eval('document.querySelector("[data-save-source-group]").click()');
      await page.eval(`(() => {
        const form = document.querySelector('[data-close-group]').closest('dialog').querySelector('form');
        form.elements.name.value = 'Captured source';
        form.requestSubmit();
      })()`);
      await until(async () => (await center({operation:'group-list'})).items.some(item=>item.name==='Captured source' && item.source===source),'captured group source',60000);
      const more = Array.from({length:12},(_,index)=>`extra-${String(index+1).padStart(2,'0')}`);
      for (const name of more) await center({operation:'library-save',name,description:'More fixtures',instructions:'# Test'});
      await center({operation:'group-save',name:'Paged group',skills:['alpha',...more]});
      await page.eval('document.querySelector("#workspaceSkillsDialog [data-close]").click();document.getElementById("workspaceSkillsBtn").click()');
      await until(ready,'reload paging fixture');
      await switchView(page,'library');
      await choose('Paged group');
      await page.eval('document.querySelector("[data-skill-panel=library] [data-skill-next]").click()');
      assert.deepEqual(await listed(),['13','14','15']);
      await choose('Alpha group');
      assert.deepEqual(await listed(),['1']);
      console.log('Group filter, original numbering, larger refresh target, source suggestion and exact round-trip import verified.');
      return;
    }
    if (process.argv.includes('--large-group')) {
      const source = 'https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/tree/d638695a5f42a9ccf347025b6703872183d86f1d/.claude/skills';
      const center = params => page.eval(`window.__TAURI__.core.invoke("workspace_skill_center",${JSON.stringify({params})})`);
      const ready = () => page.eval('document.querySelector("#workspaceSkillsDialog[open]:not([aria-busy])") !== null');
      await page.eval('document.getElementById("workspaceSkillsBtn").click()');
      await until(ready,'open skills');
      await switchView(page,'candidates');
      await page.eval(`document.querySelector(".workspace-skills-source [data-source]").value=${JSON.stringify(source)};document.querySelector(".workspace-skills-source").requestSubmit()`);
      await until(ready,'preview complete',60000);
      assert.equal(await page.eval('document.querySelector("[data-apply-all]")?.dataset.applyAll'),'7',await page.eval('document.querySelector(".workspace-skills-dialog")?.innerText.slice(0,600)'));
      await page.eval('document.querySelector("[data-save-source-group]").click()');
      const submit = () => page.eval(`(() => {
        const form = document.querySelector("[data-close-group]").closest("dialog").querySelector("form");
        form.elements.name.value="import-test";
        form.requestSubmit();
      })()`);
      const opened = () => page.eval('document.querySelector("[data-size-dialog]").open');
      await submit();
      await until(opened,'large skill confirmation');
      const sourceRows = await page.eval('[...document.querySelectorAll("[data-candidates] article")].map(el=>[el.querySelector(".workspace-skill-number").textContent,el.querySelector("strong").textContent])');
      assert.deepEqual(await page.eval('[...document.querySelectorAll("[data-size-items] tr")].map(row=>[row.cells[0].textContent,row.cells[1].textContent])'),sourceRows);
      assert.equal(await page.eval('document.querySelectorAll("[data-size-items] tr.large").length'),2);
      assert.deepEqual(await page.eval('[...document.querySelectorAll("[data-size-items] tr")].map(row=>row.cells[0].textContent)'),["1","2","3","4","5","6","7"]);
      assert.deepEqual(await page.eval('[...document.querySelectorAll("[data-size-items] td.over")].map(cell=>[cell.parentElement.cells[1].textContent,cell.textContent])'),[["ui-styling","5.77 MB"],["ui-ux-pro-max","0.82 MB"]]);
      assert.match(await page.eval('document.querySelector("[data-size-total]").textContent'),/10\.26 MB/);
      if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
        fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
        const shot = await page.request('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'large-group.png'),Buffer.from(shot.data,'base64'));
      }
      for (const width of [480, 360]) {
        await page.request("Emulation.setDeviceMetricsOverride",{width,height:560,deviceScaleFactor:1,mobile:false});
        assert.ok(await page.eval(`(() => {
          const modal=document.querySelector("[data-size-dialog]");
          return [...modal.querySelectorAll(".workspace-skill-subdialog-body, form, th, td")].every(el=>el.scrollWidth<=el.clientWidth+1)
            && modal.getBoundingClientRect().bottom<=innerHeight;
        })()`),"size review fits at "+width);
        if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
          const shot=await page.request("Page.captureScreenshot",{format:"png"});
          fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,"large-group-"+width+".png"),Buffer.from(shot.data,"base64"));
        }
      }
      await page.request("Emulation.clearDeviceMetricsOverride");
      await page.eval('document.querySelector("[data-size-dialog] [value=cancel]").click()');
      await until(ready,'cancel');
      for (const operation of ['group-list','library-list']) assert.equal((await center({operation})).items.length,0);
      await submit();
      await until(opened,'confirm again');
      await page.eval('document.querySelector("[data-size-dialog] [value=approve]").click()');
      await until(ready,'save group',60000);
      const groups = (await center({operation:'group-list'})).items;
      assert.equal(groups.length,1,await page.eval('document.querySelector("[data-group-feedback]").textContent'));
      assert.equal(groups[0].skills.length,7);
      let count=0, bytes=0;
      for (const name of groups[0].skills) {
        const record=JSON.parse(fs.readFileSync(io.libraryFile(name),'utf8'));
        for (const [file,encoded] of Object.entries(record.files)) {
          const data=Buffer.from(encoded,'base64');
          assert.equal(createHash('sha256').update(data).digest('hex'),record.skill.files[file]);
          count++;
          bytes+=data.length;
        }
      }
      assert.equal(count,286);
      assert.equal(bytes,10259231);
      await page.eval('document.querySelector("[data-group-back]").click()');
      assert.equal(await page.eval('document.querySelector("[data-group-list] .workspace-skill-number").textContent'),'1');
      for (let i=1;i<=5;i++) {
        await center({operation:'library-save',name:'qa-skill-'+i,description:'test fixture',instructions:'Fixture '+i});
      }
      await page.eval('document.querySelector("#workspaceSkillsDialog [data-close]").click(); document.getElementById("workspaceSkillsBtn").click()');
      await until(ready,'reopen skills',60000);
      await switchView(page,'library');
      const numbers=()=>page.eval('[...document.querySelectorAll("[data-library] article > .workspace-skill-number")].map(n=>n.textContent)');
      assert.deepEqual(await numbers(),Array.from({length:10},(_,i)=>String(i+1)));
      await page.eval('document.querySelector("[data-skill-panel=library] [data-skill-next]").click()');
      assert.deepEqual(await numbers(),['11','12']);
      await searchSkills(page,'data-library','11');
      assert.deepEqual(await numbers(),['11']);
      console.log('Cancelled without writes, then saved 7 skills with 286 files, 10.26 MB. Verified numbering across pages and numeric search.');
      return;
    }
    if (process.argv.includes('--group-navigation')) {
      const otherId = await createWorkspace(other);
      const center = params => page.eval(`window.__TAURI__.core.invoke("workspace_skill_center",${JSON.stringify({params})})`);
      await verifyGroupNavigation(page,center,'local',io,'project','other');
      await verifyBatchPicker(page,io,workspace,'local');
      await verifyLibraryControlLayout(page,'local');
      await page.eval('document.querySelector("[data-add-skill]").click()');
      const ready = () => page.eval('!!document.querySelector(".workspace-skill-picker[open]:not([aria-busy])")');
      await until(ready,'load current project automatically');
      assert.equal(await page.eval('document.querySelector("[data-library-target]").value'), workspace);
      const switchTarget = () => page.eval(`document.querySelector("[data-library-target]").value=${JSON.stringify(otherId)};
        document.querySelector("[data-library-target]").dispatchEvent(new Event("change"));`);
      await page.eval('document.querySelector("[data-picker-items] input").click()');
      await switchTarget();
      await until(ready,'switch project');
      assert.equal(await page.eval('document.querySelector("[data-picker-save]").disabled'),true);
      assert.match(await page.eval('document.querySelector("[data-picker-count]").textContent'),/ 0$/);
      await page.eval('document.querySelector("[data-picker-close]").click()');
      await searchSkills(page,'data-library','local-batch');
      await page.eval(`${article('data-library','local-batch-01')}.querySelector("[data-library-install]").click()`);
      await switchTarget();
      await page.eval(`document.querySelector("[data-picker-provider]").value="both";
        [...document.querySelectorAll("[data-picker-items] label")].find(row => row.querySelector("span").textContent==="local-batch-12").querySelector("input").click();`);
      assert.match(await page.eval('document.querySelector("[data-picker-count]").textContent'),/ 2$/);
      await page.eval('document.querySelector("[data-picker-save]").click()');
      await until(()=>page.eval('!document.querySelector("#workspaceSkillsDialog").hasAttribute("aria-busy")'),'batch install');
      assert.equal(await page.eval('document.querySelector(".workspace-skill-picker").open'),false,await page.eval('document.querySelector("[data-picker-feedback]").innerText'));
      for (const agent of ['.claude','.agents']) {
        const skills = path.join(other,agent,'skills');
        assert.deepEqual(fs.readdirSync(skills).filter(name=>name.startsWith('local-batch-')).sort(),['local-batch-01','local-batch-12']);
        for (const name of ['local-batch-01','local-batch-12']) {
          const skill = JSON.parse(fs.readFileSync(io.libraryFile(name),'utf8'));
          assert.deepEqual(fs.readFileSync(path.join(skills,name,'SKILL.md')),Buffer.from(skill.files['SKILL.md'],'base64'));
        }
      }
      console.log('Verified source reset and batch installation into both agents of another workspace.');
      return;
    }
    if (process.argv.includes('--mcp-only')) {
      await verifySkillMcp(path.join(path.dirname(exe),'mcp','server.cjs'),pipe,workspace,io);
      return;
    }
    await verifySkillImport(page,'local',io,!process.argv.includes('--external-only'));
    if (process.argv.includes('--toolbar-only')) return;
    if (process.argv.includes('--skill-mcp')) await verifySkillMcp(path.join(path.dirname(exe),'mcp','server.cjs'),pipe,workspace,io);
    if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,{recursive:true});
      const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
      fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'workspace-skills.png'),Buffer.from(shot.data,'base64'));
    }
    await page.eval(`document.querySelector(${JSON.stringify(shell+' [data-close]')}).click()`);
    await switchTo(other);
    await page.eval('document.getElementById("workspaceSkillsBtn").click()');
    await until(()=>page.eval(`!document.querySelector(${JSON.stringify(shell)}).hasAttribute("aria-busy")`),'second workspace inventory loaded');
    assert.equal(await page.eval(`document.querySelectorAll(${JSON.stringify(shell + ' ' + rowSelector('data-installed'))}).length`),0);
    if (!process.argv.includes('--external-only')) {
      await page.eval('document.querySelector(".workspace-skill-library-shortcut").click()');
      assert.equal(await page.eval('document.querySelector("[data-skill-view=library]").getAttribute("aria-pressed")'), 'true');
      await searchSkills(page,'data-library','workspace-qa-local');
      assert.equal(await page.eval(`Boolean(${article('data-library','workspace-qa-local')})`), false);
      await searchSkills(page,'data-library','protect');
      assert.equal(await page.eval(`Boolean(${article('data-library','protect')})`), true);
      if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
        const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
        fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'shared-library-second-workspace.png'),Buffer.from(shot.data,'base64'));
      }
      await page.eval(`${article('data-library','protect')}.querySelector(".workspace-skill-actions button").click()`);
      await page.eval('document.querySelector("[data-picker-save]").click()');
      await until(() => fs.existsSync(path.join(other,'.claude/skills/protect/SKILL.md')), 'apply shared skill to a second local workspace');
      await until(() => page.eval(`!document.querySelector(${JSON.stringify(shell)}).hasAttribute("aria-busy")`), 'shared installation idle');
      const name = 'central-manual-skill';
      const marker = directory => path.join(directory,'.agents','skills',name,'SKILL.md');
      for (const [folder, text] of [[root,'# first workspace'],[other,'# second workspace']]) {
        fs.mkdirSync(path.dirname(marker(folder)), {recursive:true});
        fs.writeFileSync(marker(folder), text);
      }
      const loadSource = async id => {
        await page.eval(`(() => {
          document.querySelector("[data-add-skill]").click();
          const target = document.querySelector("[data-library-target]");
          target.value = ${JSON.stringify(id)};
          target.dispatchEvent(new Event("change"));
        })()`);
        await until(() => page.eval('!!document.querySelector(".workspace-skill-picker[open]:not([aria-busy])")'), 'central source inventory loaded');
        await page.eval(`(() => {
          const search = document.querySelector("[data-picker-search]");
          search.value = ${JSON.stringify(name)};
          search.dispatchEvent(new Event("input"));
          document.querySelector("[data-picker-items] input").click();
          document.querySelector("[data-picker-save]").click();
        })()`);
        await until(() => page.eval(`!document.querySelector(${JSON.stringify(shell)}).hasAttribute("aria-busy")`), 'installed skill copied or compared');
      };
      await loadSource(workspace);
      const saved = path.join(temp,'data','skill-library',name+'.json');
      const readSaved = () => Buffer.from(JSON.parse(fs.readFileSync(saved,'utf8')).files['SKILL.md'],'base64').toString();
      assert.equal(readSaved(), '# first workspace');
      await loadSource(await page.eval('selectedWorkspace().id'));
      assert.match(await page.eval('document.querySelector("[data-picker-conflicts]").textContent'), /SKILL\.md/);
      assert.equal(readSaved(), '# first workspace', 'comparison leaves the central copy intact');
      if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
        const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
        fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'shared-library-comparison.png'),Buffer.from(shot.data,'base64'));
      }
      await page.eval('document.querySelector("[data-picker-conflicts] details").open=true;document.querySelector("[data-picker-conflicts] button").click()');
      await until(() => readSaved() === '# second workspace', 'confirmed update replaces shared content');
      assert.equal(fs.readFileSync(marker(root),'utf8'), '# first workspace', 'central update preserves workspace copies');
      await until(() => page.eval(`!document.querySelector(${JSON.stringify(shell)}).hasAttribute("aria-busy")`), 'central comparison idle');
      await switchView(page, 'candidates');
      await page.eval(`(() => {
        const source = document.querySelector("[data-source]");
        source.value = "npm:@arcjet/skills";
        source.dispatchEvent(new Event("input", {bubbles:true}));
        source.form.requestSubmit();
      })()`);
      const ready = () => page.eval(`!document.querySelector(${JSON.stringify(shell)}).hasAttribute("aria-busy")`);
      await until(ready, 'group source was found');
      await page.eval(`(() => {
        document.querySelector("[data-save-source-group]").click();
        const form = document.querySelector("[data-group-feedback]").closest("form");
        form.elements.name.value = "Imported QA group";
        form.elements.description.value = "Imported from npm";
        form.requestSubmit();
      })()`);
      await until(ready, 'group source was saved');
      assert.equal(await page.eval('document.querySelector("[data-skill-view=groups]").getAttribute("aria-pressed")'), 'true');
      assert.equal(await page.eval('document.querySelector("[data-group-description]").textContent'), 'Imported from npm');
      assert.ok(await page.eval('document.querySelectorAll("[data-group-members] button").length > 1'));
      await page.eval(`(() => {
        document.querySelector("[data-group-back]").click();
        document.querySelector("[data-group-new]").click();
        const form = document.querySelector("[data-group-form]");
        form.elements.name.value = "QA overlap";
        form.elements.description.value = "Initial summary";
        for (const name of ["protect","guard"]) {
          const search = form.querySelector("[data-group-search]");
          search.value = name;
          search.dispatchEvent(new Event("input"));
          [...form.querySelectorAll("[data-group-available] input")].find(item => item.value === name).click();
        }
        form.requestSubmit();
      })()`);
      await until(ready, 'second group was saved');
      assert.equal(await page.eval('document.querySelectorAll("[data-group-members] button").length'), 2);
      await page.eval(`(() => {
        document.querySelector("[data-group-edit]").click();
        const form = document.querySelector("[data-group-form]");
        form.elements.description.value = "Edited summary";
        form.querySelector("[data-group-selected-only]").click();
        form.querySelector('[data-group-available] input[value="guard"]').click();
        form.requestSubmit();
      })()`);
      await until(ready, 'skill removed from group');
      assert.equal(await page.eval('document.querySelector("[data-group-members] td:nth-child(2)").textContent'), 'protect');
      assert.equal(await page.eval('document.querySelector("[data-group-description]").textContent'), 'Edited summary');
      await searchSkills(page,'data-library','protect');
      const groupLabels = await page.eval(`${article('data-library','protect')}.querySelector(".workspace-skill-memberships").textContent`);
      assert.match(groupLabels,/Imported QA group/);
      assert.match(groupLabels,/QA overlap/);
      await switchView(page, 'groups');
      await page.eval(`(() => {
        document.querySelector("[data-group-tab=install]").click();
        const form = document.querySelector("[data-group-apply]");
        form.querySelector("[data-group-provider]").value = "codex";
        form.requestSubmit();
      })()`);
      await until(ready, 'overlap group applied to selected workspace');
      assert.equal(fs.existsSync(path.join(other,'.agents/skills/protect/SKILL.md')),true);
      await page.eval('document.querySelector("[data-group-back]").click()');
      const overlap = '[...document.querySelectorAll("[data-group-list] tr")].find(row => row.querySelector("button")?.textContent === "QA overlap")';
      await until(() => page.eval(`Number(${overlap}?.cells[5].textContent)>0`), 'group summary counts installed workspaces');
      assert.equal(await page.eval(`${overlap}.cells[3].textContent`), '1');
      assert.equal(await page.eval(`Boolean(${overlap}.cells[4].querySelector("time"))`), true);
      assert.equal(await page.eval('[...document.querySelectorAll("[data-group-overview] th")].every(cell => cell.scrollWidth <= cell.clientWidth + 1)'),true,'group heading text fits its column');
      if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
        const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
        fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'skill-group-overview.png'),Buffer.from(shot.data,'base64'));
      }
      await page.eval(`${overlap}.querySelector(".workspace-skill-placement-link").click()`);
      await until(() => page.eval(`[...document.querySelectorAll("[data-group-placements] tr")].some(row => row.querySelector(".workspace-skill-placement-name")?.textContent === 'other' && row.cells[3]?.querySelector(".workspace-skill-placement-count")?.textContent === '1 / 1')`), 'group installation details show the applied Codex workspace');
      assert.equal(await page.eval('document.querySelector("[data-status]").textContent'), '');
      if (process.env.WINCMUX_VIEWER_SCREENSHOT_DIR) {
        const shot = await page.request('Page.captureScreenshot',{format:'png',fromSurface:true});
        fs.writeFileSync(path.join(process.env.WINCMUX_VIEWER_SCREENSHOT_DIR,'shared-skill-groups.png'),Buffer.from(shot.data,'base64'));
      }
      await page.eval('document.querySelector("[data-group-tab=members]").click()');
      await page.eval('document.querySelector("[data-group-remove]").click()');
      assert.equal(await page.eval('document.querySelector("[data-group-removal-name]").textContent'), 'QA overlap');
      await page.eval('document.querySelector("[data-group-removal-cancel]").click();document.querySelector("[data-group-remove]").click();document.querySelector("[data-group-removal-confirm]").click()');
      await until(ready, 'group membership was removed');
      assert.equal(fs.existsSync(path.join(other,'.agents/skills/protect/SKILL.md')),true);
      await searchSkills(page,'data-library','protect');
      const remainingGroup = await page.eval(`${article('data-library','protect')}.querySelector(".workspace-skill-memberships").textContent`);
      assert.match(remainingGroup,/Imported QA group/);
      assert.doesNotMatch(remainingGroup,/QA overlap/);
      const center = params => page.eval(`window.__TAURI__.core.invoke("workspace_skill_center",${JSON.stringify({params})})`);
      const many = Array.from({length:12}, (_, index) => 'qa-catalog-' + String(index + 1).padStart(2,'0'));
      for (const name of many) {
        await center({operation:'library-save',name,description:'Pagination fixture '+name.slice(-2),instructions:'# Fixture'});
        await center({operation:'group-save',name,skills:[]});
      }
      await center({operation:'group-save',name:'QA many group',skills:many});
      await page.eval('document.querySelector("[data-close]").click();document.getElementById("workspaceSkillsBtn").click()');
      await until(ready, 'large group catalog loaded');
      await switchView(page, 'groups');
      assert.equal(await page.eval('document.querySelectorAll("[data-group-list] tr").length'),10);
      await page.eval('document.querySelector("[data-group-list-pages] button:last-child").click()');
      assert.equal(await page.eval('document.querySelectorAll("[data-group-list] tr").length'),4);
      await page.eval(`(() => {
        const search = document.querySelector("[data-group-list-search]");
        search.value = "QA many group";
        search.dispatchEvent(new Event("input"));
        document.querySelector("[data-group-list] button").click();
      })()`);
      assert.equal(await page.eval('document.querySelectorAll("[data-group-members] tr").length'),10);
      await page.eval('document.querySelector("[data-member-pages] button:last-child").click()');
      assert.equal(await page.eval('document.querySelectorAll("[data-group-members] tr").length'),2);
      assert.equal(await page.eval('document.querySelector("[data-group-members] td").textContent'),'11');
      await page.eval(`(() => {
        const search = document.querySelector("[data-member-search]");
        search.value = "Fixture 02";
        search.dispatchEvent(new Event("input"));
      })()`);
      assert.deepEqual(await page.eval('[...document.querySelector("[data-group-members] tr").cells].map(cell => cell.textContent)'),
        ['2','qa-catalog-02','Pagination fixture 02']);
    }
  } finally {
    await page?.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{});
    page?.close();
    child.kill();
  }
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
