# Hagemi Desktop（独立透明桌面桌宠）

完全自包含的 Windows 独立透明置顶桌宠程序（**无需安装任何前置第三方插件**），支持主屏/副屏跨屏拖动、覆盖在其他软件上方、空白区域像素级点击穿透，并可在打开 Antigravity 时自动连接同步 Agent 动作、子代理分身、小鱼干额度与 AI 吐槽。

## 核心特性

- **开箱即用、零前置插件**：全部引擎、渲染器与立绘素材已内置打包，下载 `.exe` 双击安装即可运行。
- **独立局部透明置顶小窗**：无白框、不抢截图工具焦点、任务栏看门狗防幽灵按钮；主进程纯算术兜底 + 像素级点击穿透，防 Windows 鼠标钩子失灵。
- **主屏 / 副屏自由拖动与一键瞬移**：原生窗口跨多显示器拖动（兼容 150% + 100% 混合 DPI），支持托盘一键切换到指定屏幕，拔掉副屏自动回到主屏右下角。
- **实用桌面交互**：
  - 全局快捷键：`Alt + Shift + H` 秒藏/显示、`Alt + Shift + C` 打开快捷聊天框（直接复用 Antigravity 账号和 Hagemi 聊天，无需额外 API Key）、`Alt + Shift + T` 呼唤说话；
  - **拖放文件交互**：直接把本地文件拖到 Hagemi 身上，自动识别文件名与文本摘要并填入聊天框，支持一键复制路径；
  - **自动桌面溜达 & 任务语音播报（TTS）**：托盘一键开启桌面漫步（鼠标靠近自动停步）与任务完成/报错/等待确认中文语音提醒；
  - 托盘直显连接状态与小鱼干剩余额度，支持**勿扰穿透模式**、**透明度调节（100% / 85% / 65% / 45%）**与**开机自启动**。
- **自动联动 Antigravity**：首次启动自动部署内置本地桥接插件，打开 Antigravity 后 1~2 秒内自动同步状态与额度，支持休眠唤醒秒级自愈重连。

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

---

## 致谢与许可

插件代码：MIT。

角色美术：来自 CrossPet，采用 CC BY-NC-SA 4.0。仅限非商业使用，衍生作品须使用相同许可。

灵感来自 CrossPet（作者 lokicorvus 及贡献者）。其代码采用 MIT，美术采用 CC BY-NC-SA 4.0。

非官方同人项目，与 Google 无关。

- [GitHub 上的 CrossPet](https://github.com/lokicorvus/crosspet)
- [查看 CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
- 完整第三方声明见 [NOTICE.md](NOTICE.md)。


