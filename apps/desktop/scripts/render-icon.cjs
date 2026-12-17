// Electron entry used only by build-icon.mjs: renders an SVG to a 1024×1024 PNG with a transparent
// background, then quits. Usage: electron render-icon.cjs <in.svg> <out.png>
const { app, BrowserWindow } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');

const [svgPath, outPath] = process.argv.slice(-2);
const SIZE = 1024;

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.dock?.hide();

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    useContentSize: true,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true, javascript: false },
  });
  const svg = readFileSync(svgPath).toString('base64');
  const html =
    '<html><body style="margin:0;background:transparent;overflow:hidden">' +
    `<img src="data:image/svg+xml;base64,${svg}" width="${SIZE}" height="${SIZE}" style="display:block"></body></html>`;

  let loaded = false;
  win.webContents.on('did-finish-load', () => (loaded = true));
  win.webContents.on('paint', (_e, _dirty, image) => {
    const { width, height } = image.getSize();
    if (!loaded || width !== SIZE || height !== SIZE) return;
    writeFileSync(outPath, image.toPNG());
    app.quit();
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error(`render-icon: load failed (${code} ${desc})`);
    app.exit(1);
  });
  void win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
  setTimeout(() => {
    console.error('render-icon: no frame after 20 s');
    app.exit(1);
  }, 20_000);
});
