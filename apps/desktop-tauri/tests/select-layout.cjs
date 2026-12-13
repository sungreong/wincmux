const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { connect, portNumber, until } = require('./benchmark.cjs');

async function run() {
  const port = await portNumber();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wincmux-select-'));
  const child = spawn(process.argv[2], ['--benchmark-hidden'], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env,
      WINCMUX_TAURI_PIPE: '\\\\.\\pipe\\select-' + randomUUID(),
      WINCMUX_TAURI_DATA_DIR: path.join(temp, 'data'), WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port
    }
  });
  let page, mainUrl;
  try {
    page = await connect(port, child);
    await until(() => page.eval('window.state?.bootstrapReady || typeof state !== "undefined" && state.bootstrapReady'), 'main window');
    mainUrl = await page.eval('location.href');
    async function capture(selector, name) {
      const clip = await page.eval(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return {x:r.x,y:r.y,width:r.width,height:r.height,scale:2};
      })()`);
      assert.ok(clip.width > 0 && clip.height > 0);
      const result = await page.request('Page.captureScreenshot', {format:'png',clip});
      fs.writeFileSync(path.join('artifacts', name + '.png'), Buffer.from(result.data, 'base64'));
    }
    await page.eval("document.getElementById('reminderBtn').click()");
    await until(() => page.eval("document.activeElement===document.querySelector('#reminderEditor [name=title]') && !!document.activeElement"), 'reminder editor');
    const dimensions = await page.eval(`(() => {
      const fields=document.querySelector('.reminder-fields');
      fields.style.width='235px';
      const workspace=fields.querySelector('[name=workspace]');
      workspace.add(new Option('SSH · sota21_remote · /home/srlee', 'layout', true, true));
      return [...fields.querySelectorAll('select')].map(select=>({
        height:select.offsetHeight, contentHeight:select.scrollHeight,
        available:select.clientHeight, contained:select.offsetWidth<=select.parentElement.clientWidth
      }));
    })()`);
    for (const field of dimensions) {
      assert.equal(field.height, 32);
      assert.ok(field.contained && field.contentHeight <= field.available);
    }
    await capture('.reminder-fields', 'select-layout-reminder');
    await page.eval("document.querySelector('#reminderDialog').close()");
    for (const mode of ['local','ssh','docker']) {
      if (mode !== 'local') {
        const url=await page.eval(`new URL('./ssh-workspace.html?mode=${mode}',location.href).href`);
        await page.request('Page.navigate',{url});
      }
      await until(() => page.eval("document.readyState==='complete' && !!document.querySelector('.ui-language-select')").catch(()=>false), mode);
      await page.eval("document.querySelector('#reminderBtn').click()");
      await until(() => page.eval("document.querySelector('#reminderDialog')?.open"), mode+' reminder');
      await page.eval("document.querySelector('.reminder-fields').style.removeProperty('width')");
      for (const width of [1280,640,390]) {
        await page.request('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
        const layout=await page.eval(`(() => {
          const rect=s=>document.querySelector(s).getBoundingClientRect();
          const dialog=document.querySelector('#reminderDialog');
          const list=rect('.reminder-list-panel'), editor=rect('.reminder-editor');
          const provider=rect('[name=provider]'), workspace=rect('[name=workspace]');
          return {width:dialog.offsetWidth,overflow:dialog.scrollWidth-dialog.clientWidth,
            stacked:editor.top>=list.bottom-1, workspaceWidth:workspace.width,
            fieldsStacked:workspace.top>=provider.bottom};
        })()`);
        assert.ok(layout.width>=Math.min(1050,width-32) && layout.width<=width,JSON.stringify(layout));
        assert.ok(layout.overflow<=1,mode+' horizontal overflow '+width);
        assert.equal(layout.stacked,width<730);
        assert.equal(layout.fieldsStacked,width<440);
        assert.ok(layout.workspaceWidth>200);
        if (width===1280 && mode==='ssh') await capture('#reminderDialog','reminder-layout-wide');
      }
      await page.request('Emulation.clearDeviceMetricsOverride');
      await page.eval("document.querySelector('#reminderDialog').close()");
      const audit = await page.eval(`(() => {
        const selects = [...document.querySelectorAll('select:not([multiple]):is(:not([size]),[size="1"])')];
        const failures = [];
        for (const source of selects) {
          const css = getComputedStyle(source);
          const probe = document.createElement('select');
          probe.add(new Option('SSH · 작업 워크스페이스 · /home/work/very-long-project'));
          for (const key of ['font','appearance','whiteSpace','lineHeight','height','padding','boxSizing','textOverflow','overflow','backgroundImage']) {
            probe.style[key] = css[key];
          }
          probe.style.width = '96px';
          document.body.append(probe);
          if (probe.scrollHeight > probe.clientHeight || parseFloat(css.paddingRight)<20 ||
              css.backgroundImage==='none' || css.textOverflow!=='ellipsis') {
            failures.push([source.id || source.name || source.className,css.paddingRight,css.height,css.textOverflow,css.backgroundImage.slice(0,16),probe.scrollHeight,probe.clientHeight]);
          }
          probe.remove();
        }
        return {count:selects.length, failures};
      })()`);
      assert.deepEqual(audit.failures, [], mode+' single-select layout '+JSON.stringify(audit.failures));
      console.log(mode, audit.count, 'selects checked');
      await page.eval("document.querySelector('#terminalRendererDialog').showModal()");
      for (const lang of ['ko','en']) {
        const fits=await page.eval(`(() => {
          const s=document.querySelector('.ui-language-select');
          s.value='${lang}';
          return s.clientHeight>0 && s.scrollHeight<=s.clientHeight;
        })()`);
        assert.ok(fits, mode+' '+lang);
        if (lang==='ko') await capture('.ui-language-setting','select-layout-'+mode);
      }
    }
    console.log('Reminder and local/SSH/Docker language layouts passed.');
  } finally {
    if (page && mainUrl) {
      await page.request('Page.navigate',{url:mainUrl}).catch(()=>{});
      await until(()=>page.eval('typeof rpc === "function"').catch(()=>false),'test runtime').catch(()=>{});
      await page.eval("rpc('runtime.shutdown_all',{confirmed:true})").catch(()=>{});
    }
    page?.close();
    child.kill();
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
