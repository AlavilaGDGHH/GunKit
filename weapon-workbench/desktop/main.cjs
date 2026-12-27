const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const projectFilename = 'gunkit-project.json';
const assetKey = /^[0-9a-f]{64}$/;
const mib = 1024 * 1024;
let window, currentProject, pendingSave, pendingOpen, gameDirectory, pendingExport;
let pendingManifest;
let projectLibrary;
const gameFiles = new Map();

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

async function assetsFolder(project, create) {
  const root = await fs.realpath(path.dirname(project));
  const assets = path.join(root, 'assets');
  if (create) await fs.mkdir(assets, { recursive: true });
  if ((await fs.realpath(assets)) !== assets) throw new Error('The project assets folder must be inside the project.');
  return assets;
}

async function atomicWrite(file, data) {
  const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, data, { flag: 'wx' });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function getProjectLibrary() {
  if (projectLibrary) return projectLibrary;
  try { projectLibrary=JSON.parse(await fs.readFile(path.join(app.getPath('userData'),'project-library.json'),'utf8')); }
  catch { projectLibrary={}; }
  if (!projectLibrary || !Array.isArray(projectLibrary.projects)) projectLibrary={...projectLibrary,projects:[]};
  return projectLibrary;
}

async function saveProjectLibrary() {
  await atomicWrite(path.join(app.getPath('userData'),'project-library.json'),JSON.stringify(projectLibrary)).catch(()=>{});
}

async function rememberProject(file,manifest) {
  const library=await getProjectLibrary();
  const folder=path.basename(path.dirname(file));
  const name=JSON.parse(manifest).name?.trim() || folder;
  library.projects=[{path:file,name,folder},...library.projects.filter(entry=>entry.path!==file)].slice(0,100);
  await saveProjectLibrary();
}

function handle(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Invalid GunKit request.');
    }
    return callback(...args);
  });
}

handle('project:begin', async name => {
  if (!currentProject) {
    const picked = await dialog.showOpenDialog(window, {
      title: 'Choose where to create the GunKit project folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled) return false;
    const stem = typeof name === 'string' && /^[a-z0-9-]{3,40}$/.test(name)
      && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name) ? name : 'gunkit-project';
    let folder = path.join(picked.filePaths[0], stem);
    try { await fs.mkdir(folder); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      folder = await fs.mkdtemp(folder + '-');
    }
    pendingSave = path.join(folder, projectFilename);
  } else pendingSave = currentProject;
  return true;
});

handle('project:asset', async bytes => {
  if (!pendingSave || !(bytes instanceof ArrayBuffer) || bytes.byteLength > 128 * mib) {
    throw new Error('A project asset must be at most 128 MiB.');
  }
  const buffer = Buffer.from(bytes);
  const key = createHash('sha256').update(buffer).digest('hex');
  const folder = await assetsFolder(pendingSave, true);
  const destination = path.join(folder, key);
  try {
    const existing = await fs.lstat(destination);
    if (!existing.isFile() || existing.size !== buffer.length
      || !buffer.equals(await fs.readFile(destination))) throw new Error('A saved project asset was modified.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await atomicWrite(destination, buffer);
  }
  return key;
});

handle('project:finish', async project => {
  if (!pendingSave || typeof project !== 'string' || Buffer.byteLength(project) > 8 * mib) {
    throw new Error('The GunKit project manifest exceeds 8 MiB.');
  }
  await atomicWrite(pendingSave, project);
  currentProject = pendingSave;
  pendingSave = null;
  await rememberProject(currentProject,project).catch(()=>{});
  return currentProject;
});

async function readProject(filename) {
  const file=await fs.realpath(filename);
  const stat=await fs.stat(file);
  if (!stat.isFile() || stat.size>8*mib) throw new Error('Invalid GunKit project manifest.');
  const contents=await fs.readFile(file,'utf8');
  pendingOpen=file;
  pendingManifest=contents;
  return contents;
}

handle('project:open', async () => {
  const picked = await dialog.showOpenDialog(window, {
    title: 'Open GunKit project',
    filters: [{ name: 'GunKit project', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (picked.canceled) return null;
  return readProject(picked.filePaths[0]);
});

handle('project:library',getProjectLibrary);
handle('project:open-saved',async file=>{
  if (!(await getProjectLibrary()).projects.some(entry=>entry.path===file)) throw new Error('That file is not in Saved Projects.');
  return readProject(file);
});
handle('project:reset',()=>{ currentProject=pendingSave=pendingOpen=pendingManifest=null; });
handle('game:remember',async source=>{
  if (!localPath(source?.master) || path.basename(source.master).toLowerCase()!=='falloutnv.esm') return;
  const library=await getProjectLibrary();
  library.game={master:source.master,folder:!!source.folder};
  await saveProjectLibrary();
});

handle('project:read', async key => {
  if (!pendingOpen || typeof key !== 'string' || !assetKey.test(key)) throw new Error('Invalid project asset.');
  const filename = path.join(await assetsFolder(pendingOpen, false), key);
  const stat = await fs.lstat(filename);
  if (!stat.isFile() || stat.size > 128 * mib) throw new Error('Invalid project asset file.');
  const bytes = await fs.readFile(filename);
  if (createHash('sha256').update(bytes).digest('hex') !== key) throw new Error('A project asset is damaged.');
  return Uint8Array.from(bytes).buffer;
});

handle('project:accept', async useSelectedFile => {
  if (!pendingOpen) throw new Error('No GunKit project was selected.');
  currentProject = useSelectedFile === true ? pendingOpen : null;
  await rememberProject(pendingOpen,pendingManifest).catch(()=>{});
  pendingOpen = pendingManifest = null;
});

handle('export:begin', async (name, size) => {
  if (pendingExport || typeof name !== 'string' || name.length>150
    || !/^[^\/\\:*?"<>|\u0000-\u001f]+\.(zip|nif)$/i.test(name)
    || !Number.isSafeInteger(size) || size<1 || size>264*mib) throw new Error('Invalid GunKit export.');
  const extension=path.extname(name).slice(1);
  const result=await dialog.showSaveDialog(window,{
    title:'Save GunKit export', defaultPath:name,
    filters:[{name:extension.toUpperCase(),extensions:[extension]}],
  });
  if (result.canceled) return false;
  const destination=result.filePath;
  const temp=path.join(path.dirname(destination),`.${randomUUID()}.tmp`);
  const writer=await fs.open(temp,'wx');
  pendingExport={destination,temp,writer,size,written:0};
  return true;
});

handle('export:write', async bytes => {
  const exportFile=pendingExport;
  if (!exportFile || !(bytes instanceof ArrayBuffer) || bytes.byteLength>16*mib
    || exportFile.written+bytes.byteLength>exportFile.size) throw new Error('Invalid GunKit export data.');
  const data=Buffer.from(bytes);
  await exportFile.writer.writeFile(data);
  exportFile.written+=data.length;
});

handle('export:finish', async success => {
  const exportFile=pendingExport;
  if (!exportFile) return null;
  pendingExport=null;
  try {
    await exportFile.writer.close();
    if (!success) return null;
    if (exportFile.written!==exportFile.size) throw new Error('The export file is incomplete.');
    await fs.rename(exportFile.temp,exportFile.destination);
    return exportFile.destination;
  } finally {
    await fs.rm(exportFile.temp,{force:true});
  }
});

function localPath(file) {
  return typeof file === 'string' && path.isAbsolute(file) && !/^[\\/]{2}/.test(file)
    && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(file));
}

async function registerGameFile(root, candidate) {
  const real = await fs.realpath(candidate);
  if (!inside(root, real)) return null;
  const stat = await fs.stat(real);
  if (!stat.isFile()) return null;
  const key = randomUUID();
  gameFiles.set(key, real);
  return { key, size: stat.size, name: path.basename(real) };
}

handle('game:restore', async source => {
  if (!localPath(source?.master) || path.basename(source.master).toLowerCase() !== 'falloutnv.esm') return null;
  try {
    const root = await fs.realpath(path.dirname(source.master));
    if (!localPath(root)) return null;
    const master = await registerGameFile(root, source.master);
    if (!master || master.size > 512 * mib) return null;
    if (!source.folder) return { master };
    const archives = {};
    for (const entry of await fs.readdir(root)) {
      const name = entry.toLowerCase();
      if (name === 'update.bsa' || name === 'fallout - meshes.bsa') archives[name] = await registerGameFile(root, path.join(root, entry));
    }
    gameDirectory = root;
    return { master, archives };
  } catch { return null; }
});

handle('game:loose', async key => {
  if (!gameDirectory || typeof key !== 'string' || !key.startsWith('meshes/') || !key.endsWith('.nif')) return null;
  const parts = key.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\:<>|?*]/.test(part))) return null;
  try {
    let file = gameDirectory;
    for (const part of parts) {
      const entry = (await fs.readdir(file)).find(name => name.toLowerCase() === part);
      if (!entry) return null;
      file = await fs.realpath(path.join(file, entry));
      if (!inside(gameDirectory, file)) return null;
    }
    return await registerGameFile(gameDirectory, file);
  } catch { return null; }
});

handle('game:read', async (key, start, end) => {
  const file = gameFiles.get(key);
  if (!file || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end - start > 512 * mib) {
    throw new Error('Invalid game file range.');
  }
  const reader = await fs.open(file, 'r');
  try {
    const bytes = new Uint8Array(end - start);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await reader.read(bytes, offset, bytes.length - offset, start + offset);
      if (!bytesRead) throw new Error('A referenced game file changed. Select the game Data folder again.');
      offset += bytesRead;
    }
    return bytes.buffer;
  } finally { await reader.close(); }
});

app.whenReady().then(() => {
  window = new BrowserWindow({
    width: 1280, height: 900, minWidth: 720, minHeight: 550, autoHideMenuBar: true,
    backgroundColor: '#121411',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, done) => done({ cancel: true }));
  window.loadFile(path.join(__dirname, 'GunKit.html'));
});
app.on('window-all-closed', () => app.quit());
