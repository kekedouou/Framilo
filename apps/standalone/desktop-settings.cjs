'use strict';

const { execFile } = require('child_process');
const surfaceColor = theme => theme === 'light' ? '#f8f9fa' : '#17191c';

function setWindowSurface(win, theme) {
  const color = surfaceColor(theme);
  win.setBackgroundColor(color);
  // Electron reapplies its stored accent on focus and on Windows theme changes.
  win.setAccentColor(color);
}

function readDoubleClickMs(run = execFile, windowHandle) {
  return new Promise(resolve => {
    const declarations = 'using System;using System.Runtime.InteropServices;public static class FramiloWindowSettings {' +
      '[DllImport("user32.dll")] public static extern uint GetDoubleClickTime();' +
      '[DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd,int attribute,ref uint value,int size);}';
    const handle = windowHandle?.length === 8 ? windowHandle.readBigUInt64LE() : windowHandle?.length === 4 ? windowHandle.readUInt32LE() : 0;
    // Windows 11 draws a separate one-pixel rim outside the HTML surface.
    // COLOR_NONE removes only that rim, retaining native resize, snap and shadows.
    const hideBorder = handle ? `$border=[uint32]4294967294; [void][FramiloWindowSettings]::DwmSetWindowAttribute([IntPtr]::new([long]${handle}),34,[ref]$border,4);` : '';
    const command = `Add-Type -TypeDefinition '${declarations}'; ${hideBorder} [FramiloWindowSettings]::GetDoubleClickTime()`;
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, encoding: 'utf8', timeout: 5000, maxBuffer: 8192 }, (error, stdout) => {
        const value = Number(String(stdout || '').trim());
        resolve(!error && Number.isInteger(value) && value >= 1 && value <= 5000 ? value : 500);
      });
  });
}

module.exports = { readDoubleClickMs, surfaceColor, setWindowSurface };
