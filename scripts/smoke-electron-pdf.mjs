import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const htmlReport = path.join(root, 'tests', 'fixtures', 'reports', 'single_report_demo.html');
const pdfOutput = path.join(root, 'tests', 'fixtures', 'reports', 'single_report_demo.pdf');

app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  try {
    // 1. Verify renderer HTML loads cleanly in BrowserWindow with preload + zero page errors
    const uiWin = new BrowserWindow({
      show: false,
      width: 1400,
      height: 900,
      webPreferences: {
        preload: path.join(root, 'out', 'preload', 'index.js'),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    const pageErrors = [];
    uiWin.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 3) pageErrors.push(msg);
    });
    uiWin.webContents.on('render-process-gone', (_e, details) => {
      pageErrors.push(`render-process-gone: ${details.reason}`);
    });

    await uiWin.loadFile(path.join(root, 'out', 'renderer', 'index.html'));
    const hasRootContent = await uiWin.webContents.executeJavaScript(
      `Boolean(document.getElementById('root') && document.getElementById('root').innerHTML.length > 50 && typeof window.api === 'object' && typeof window.api.runAlignment === 'function')`
    );
    const hasWebGL2 = await uiWin.webContents.executeJavaScript(
      `Boolean(document.createElement('canvas').getContext('webgl2'))`
    );
    console.log('[Electron Smoke] Renderer mounted + window.api exposed:', hasRootContent);
    console.log('[Electron Smoke] WebGL2 context available:', hasWebGL2);
    console.log('[Electron Smoke] Console errors:', pageErrors);
    uiWin.destroy();

    if (!hasRootContent || !hasWebGL2 || pageErrors.length > 0) {
      throw new Error(
        `UI smoke failed: mounted=${hasRootContent}, webgl2=${hasWebGL2}, errors=${pageErrors.join('; ')}`
      );
    }

    // 2. Verify real A4 PDF export via Electron webContents.printToPDF()
    if (fs.existsSync(htmlReport)) {
      const pdfWin = new BrowserWindow({
        show: false,
        width: 1024,
        height: 1400,
        webPreferences: { contextIsolation: true },
      });
      await pdfWin.loadFile(htmlReport);
      const pdfBuf = await pdfWin.webContents.printToPDF({
        pageSize: 'A4',
        printBackground: true,
        margins: { top: 0.35, bottom: 0.35, left: 0.35, right: 0.35 },
      });
      fs.writeFileSync(pdfOutput, pdfBuf);
      pdfWin.destroy();

      const header = pdfBuf.subarray(0, 5).toString('ascii');
      console.log(
        `[Electron Smoke] A4 PDF exported OK: ${pdfOutput} (${(pdfBuf.length / 1024).toFixed(1)} KB, header="${header}")`
      );
      if (header !== '%PDF-' || pdfBuf.length < 10_000) {
        throw new Error(`Invalid PDF generated: header=${header}, size=${pdfBuf.length}`);
      }
    }

    console.log('[Electron Smoke] ALL CHECKS PASSED!');
    app.exit(0);
  } catch (err) {
    console.error('[Electron Smoke] FAILED:', err);
    app.exit(1);
  }
});
