# Hagemi Desktop（独立透明桌面桌宠）

完全自包含的 Windows 独立透明置顶桌宠程序（**无需安装任何前置第三方插件**），支持主屏/副屏跨屏拖动、覆盖在其他软件上方、空白区域像素级点击穿透，并可在打开 Antigravity 时自动连接同步 Agent 动作、子代理分身、小鱼干额度与 AI 吐槽。

## 核心特性

- **开箱即用、零前置插件**：全部引擎、渲染器与立绘素材已内置打包，下载 `.exe` 双击安装即可运行。
- **独立局部透明置顶小窗**：无白框、不遮挡全屏视频或工作窗口，空白区域像素级点击穿透。
- **主屏 / 副屏自由拖动**：原生窗口跨多显示器拖动（兼容 150% + 100% 混合 DPI），自动记忆位置；外接显示器断开后自动回退主屏右下角。
- **自动联动 Antigravity**：首次启动自动部署内置的本地桥接插件，打开 Antigravity 后 1~2 秒内自动同步状态与小鱼干额度（15s SSE 心跳保活防休眠假死）；未打开 Antigravity 时也可作为独立桌宠交互（摸头、戳她、拖拽、右键设置）。

---

## 一键安装（Windows）

### 方式一：直接下载 `.exe`
1. 前往本仓库右侧 **[Releases](https://github.com/pink-lxf/dsh-hagemi-desktop/releases)** 页面，下载 **`Hagemi-Desktop-Setup-1.0.0.exe`**。
2. 双击运行安装向导，完成安装后自动创建桌面快捷方式与开始菜单入口。
3. 直接打开 **Hagemi Desktop** 即可使用（若本机已安装 Antigravity 与 Node.js >= 22，将自动完成实时联动）。

### 方式二：PowerShell 一键下载安装
```powershell
$exe = "$env:TEMP\Hagemi-Desktop-Setup.exe"; Invoke-WebRequest "https://github.com/pink-lxf/dsh-hagemi-desktop/releases/latest/download/Hagemi-Desktop-Setup-1.0.0.exe" -OutFile $exe; Start-Process $exe
```

### 方式三：CMD（命令提示符）一键下载安装
```cmd
curl -fSL "https://github.com/pink-lxf/dsh-hagemi-desktop/releases/latest/download/Hagemi-Desktop-Setup-1.0.0.exe" -o "%TEMP%\Hagemi-Desktop-Setup.exe" && start "" "%TEMP%\Hagemi-Desktop-Setup.exe"
```

### 方式四：Antigravity CLI 插件安装
```bash
agy plugin install https://github.com/pink-lxf/dsh-hagemi-desktop
```

---

## 从源码运行与构建 `.exe`

**PowerShell：**
```powershell
git clone https://github.com/pink-lxf/dsh-hagemi-desktop.git
cd dsh-hagemi-desktop
npm install
npm start          # 开发运行
npm run build:win  # 打包 Windows NSIS 安装包 (dist/Hagemi-Desktop-Setup-*.exe)
```

**CMD（命令提示符）：**
```cmd
git clone https://github.com/pink-lxf/dsh-hagemi-desktop.git && cd dsh-hagemi-desktop && npm install && npm start
```

