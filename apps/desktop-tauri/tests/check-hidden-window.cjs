const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
module.exports = async function checkHiddenWindow(cdp, child, resize = null) {
  const native = execFileSync('python', ['-c', `
import ctypes as c, sys
from ctypes import wintypes as w
u=c.windll.user32
u.SetProcessDPIAware()
@c.WINFUNCTYPE(w.BOOL,w.HWND,w.LPARAM)
def visit(hwnd,_):
    pid=w.DWORD()
    u.GetWindowThreadProcessId(hwnd,c.byref(pid))
    if pid.value==int(sys.argv[1]):
        rect=w.RECT()
        u.GetClientRect(hwnd,c.byref(rect))
        if rect.right>300 and rect.bottom>200:
            if int(sys.argv[2]) and not u.IsWindowVisible(hwnd):
                outer=w.RECT()
                u.GetWindowRect(hwnd,c.byref(outer))
                u.SetWindowPos(hwnd,None,0,0,int(sys.argv[2])+outer.right-outer.left-rect.right,int(sys.argv[3])+outer.bottom-outer.top-rect.bottom,0x16)
                u.GetClientRect(hwnd,c.byref(rect))
            print(rect.right,rect.bottom,u.IsWindowVisible(hwnd))
    return True
u.EnumWindows(visit,0)
`, String(child.pid), ...(resize || [0,0]).map(String)], {windowsHide:true, encoding:'utf8'});
  if (resize) await new Promise(resolve=>setTimeout(resolve,250));
  const [width,height] = await cdp.eval("[innerWidth*devicePixelRatio,innerHeight*devicePixelRatio]");
  const windows=native.trim().split(/\r?\n/).map(line=>line.split(" ").map(Number));
  assert(windows.some(([w,h,visible])=>!visible && Math.abs(w-width)<=1 && Math.abs(h-height)<=1),
    JSON.stringify({windows,width,height}));
  return [Math.round(width),Math.round(height)];
};
