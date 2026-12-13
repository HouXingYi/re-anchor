# Electron 自研扩展可行性实验

在 Windows 本机用隐藏的 BrowserWindow 加载两个最小 Manifest V3 扩展，验证跨源子页面采集和宿主通信。仅使用随机端口上的 `127.0.0.1` 合成页面，无需登录或下载依赖。

## 如何复现

在本目录打开 PowerShell，将本机已有的独立 Electron 运行时路径传给脚本。可使用下列命令输入路径，或直接给 `-ElectronPath` 传入本地 `electron.exe` 文件路径。

```powershell
$electron = Read-Host 'Electron executable path'
.\run.ps1 -ElectronPath $electron
```

默认依次运行两项实验，可加 `-Probe frames` 或 `-Probe relay` 单独执行。每次运行都在临时目录新建独立配置目录，并为每个实验创建持久会话。脚本打印报告根目录，内含各实验的 `result.json`、日志和临时配置。返回码 0 表示全部选定实验通过，断言失败、加载失败、缺少报告或超时返回非零。实验自身超时为 15 秒，启动脚本最多等待每个进程 30 秒。

## 实测结果

2026-12-13，Windows，Electron 27.3.10，Chromium 118.0.5993.159。两项实验均通过，**此版本未提供读取 Closed Shadow 的扩展接口**。这是本次测量使用的运行时版本，生产版本需另行验证。

| 实验 | 检查方法 | 实测 |
| --- | --- | --- |
| [frames](frames/main.cjs) | 顶层页嵌套两层 iframe，三者端口各异。各层内容脚本检查注入时机、模拟普通点击与点选，分别用单次消息和 Port 请求扩展服务工作线程回传来源。 | 3/3 文档初始状态为 `loading`。普通按钮回调触发，点选按钮回调被阻止。两种通信方式都返回正确网址、相同标签页和三个不同的 frame ID。 |
| [Shadow 探测](frames/extension/observe.js) | 每层页面创建 Open 和 Closed 两种 Shadow Root，读取内部按钮并检查高亮样式。 | 3/3 可读取 Open 内部按钮，计算轮廓宽度 3px。Closed 的原生 `shadowRoot` 为空，`chrome.dom?.openOrClosedShadowRoot` 类型为 `undefined`，直接调用抛出 TypeError。 |
| [relay](relay/main.cjs) | 先打开两个业务窗口，每个带一个跨源子页面，再打开扩展自己的隐藏中继页。主进程通过 IPC 和中继页的沙箱 preload 发出随机请求标识，扩展服务工作线程按 Port 发送者的标签页与 frame ID 转发给内容脚本。 | 两个业务窗口均未挂 preload。四条路由各自返回正确的请求标识、网址、标签页和 frame ID，4/4 往返通过。 |

`frames/result.json` 的 `closedShadowReadable` 单独报告 Closed Shadow 能力，该值为 `false` 时仍可通过基础实验。读取内部按钮需要进入对应 frame 和 Shadow Root，单条顶层 CSS 不能跨越这些边界。

## 适用边界

- 这里的跨源来自同一主机的不同端口。尚未验证真实跨站点进程、动态替换 frame、真实指针序列及绘制后的视觉效果。点击来自 `HTMLElement.click()`，高亮只检查计算样式。
- 通信实验只验证单次启动中的路由。没有验证导航后重绑、服务工作线程休眠重连或 WebContentsView。不得假设扩展 tab ID 与 Electron webContents ID 始终相等。
- 更换 Electron 版本或宿主容器后应重新实测。同一网址下可能存在多个 frame，路由校验依赖发送者信息和逐次请求标识。
