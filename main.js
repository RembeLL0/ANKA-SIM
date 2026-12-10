// ANKA-SIM masaüstü uygulaması: oyunu tam ekran pencerede açar (tanıtım günü sürümü)
const { app, BrowserWindow, Menu, globalShortcut } = require("electron");
const path = require("path");

function createWindow() {
  const win = new BrowserWindow({
    width: 1600, height: 900, show: false, backgroundColor: "#11151c",
    icon: path.join(__dirname, "build", "icon.png"), autoHideMenuBar: true, title: "ANKA-SIM",
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, "index.html"), { search: "oyun" });
  win.once("ready-to-show", () => { win.maximize(); win.setFullScreen(true); win.show(); });
  // F11: tam ekran aç/kapa · Ctrl+Q: çık
  win.webContents.on("before-input-event", (e, inp) => {
    if (inp.type !== "keyDown") return;
    if (inp.key === "F11") { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    if (inp.control && inp.key.toLowerCase() === "q") app.quit();
  });
}

app.whenReady().then(createWindow);
app.on("window-all-closed", () => app.quit());
