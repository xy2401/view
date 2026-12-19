# 桌面原生媒体组件

发行包内的 `resources/media` 与应用一起分发。macOS 对应 `View.app/Contents/Resources/media`。用户不需要安装 FFmpeg、mpv、Node.js 或配置 PATH。保留 Electron 自带的 Chromium 媒体库供网页播放器使用。

## 构建

以下操作只在构建机执行。请在目标系统上使用同一架构的 Node.js、C++17 编译器、CMake 3.22 或更高版本和 Python 3。运行 `pnpm install --frozen-lockfile` 后，在仓库根目录构建。

| 发行目标 | 构建机需要准备的组件 |
| --- | --- |
| Windows x64 | MSYS2 UCRT64 的 gcc、ninja、mpv、ffmpeg 和 libarchive 包，将 UCRT64 的 bin 加入构建进程的 PATH。使用 Windows 版 Python 和 CMake。 |
| macOS arm64 和 x64 | Xcode 命令行工具与同架构 Homebrew，执行 `brew install mpv ffmpeg libarchive`。两个架构分别构建。 |
| Linux x64 | Ubuntu 24.04、g++、CMake、patchelf、libmpv-dev、libarchive-dev、libavformat-dev、libavcodec-dev、libavutil-dev 和 libswscale-dev。目标环境为使用 glibc 的桌面系统。 |

```sh
pnpm fixtures
pnpm build:media
pnpm test:media
pnpm package:desktop
```

只有 `python3` 命令时可直接执行 `python3 native/media/build.py`。具体安装命令和各平台的整包检查见 [desktop.yml](../../.github/workflows/desktop.yml)。日常启动用 `pnpm desktop`。更换原生依赖或修改 C++ 源码后重新构建媒体组件。

构建脚本校验下载的 Node-API 头文件和 Linux 图片进程所用的 Node.js 归档。离线环境可以指定 `VIEW_NODE_API_HEADERS` 指向含 `include/node_api.h` 的源码目录，并把对应的 Node.js 归档放到 `dist/native/linux-x64/build/`。实际库版本由构建机上的同一套发行包决定。

## 动态库与验证

- Windows 按 PE 导入表递归收集 UCRT64 动态库。应用通过 Node-API 访问原生模块。
- 加载任何 Windows 媒体库前，主线程先加载独立的 `view-media-init.node`，通过 `_putenv_s` 在 UCRT 中设置 `GGML_NO_BACKTRACE=1`。这样 GGML 在 DLL 初始化时会跳过全局终止处理器的注册。单独修改 JavaScript 的 `process.env` 无法可靠更新 UCRT 已缓存的环境。
- Windows 首次加载 `view-media.node` 时使用 `GetModuleHandleExW` 和 `GET_MODULE_HANDLE_EX_FLAG_PIN` 将模块及其依赖保留到进程退出，防止最后一个工作线程退出后反复卸载和初始化动态库。桌面包内的 `View_wer.dll` 与可执行文件同名，供本地崩溃报告使用。
- macOS 从 libmpv 的链接信息确定 FFmpeg 前缀，递归收集非系统动态库，将库引用改为 `@loader_path` 并做本地临时签名。正式发布时的 Developer ID 签名和公证另行处理。
- Linux 的播放和抽帧线程共用一个独立进程，按 `$ORIGIN` 查找动态库，避免与 Chromium 的同名函数冲突。主进程保持授权文件打开，解码线程重新打开时校验设备、文件编号、大小和修改时间。图片编解码使用另一个进程，避免 Electron 与 libvips 相互影响。两个进程共用随包的 `view-helper` 程序，按需启动，图片进程空闲 30 秒后退出。
- 在 `dist/native/<平台>-<架构>/media/` 中生成 `manifest.json`。构建检查核心动态库是否唯一，检查 libmpv 和抽帧模块的实际导入。打包后用 Electron 加载并校验哈希、已加载库的路径和数量。许可材料见 [NOTICE.md](NOTICE.md) 和随包的 `licenses`。
- 测试暂时清空 PATH，验证 ProRes MOV、FLAC、ZIP Store 随机读取、RAR 和 CBR 大包跳读、固实 7Z 顺序及反向翻页、播放进度和缓存复用。在有桌面环境的机器上，可执行 `node tests/packaged-preview.mjs <应用可执行文件路径>` 测试完整界面。

## 读取与呈现

播放和抽帧共用工作线程。关闭播放时先释放播放器，再回收线程并关闭文件句柄。最多保留 4 条空闲线程，空闲 30 秒后释放。打开失败或清理异常的线程直接销毁。Windows 的原生回归测试还会绕过线程池，多次销毁最后一条线程，确认模块始终驻留。

RAR、CBR 和 7Z 的目录枚举与成员读取共用 libarchive。主进程按文件版本缓存目录，工作线程通过只读回调定位内容，每次最多读取 64 KiB。连续向后读同一卷时可复用已有的解码位置，每次都需重新提供校验过的文件描述符。反向翻页、切换卷、失败或空闲 5 秒后会重建解码器。固实块内跳读可能需要先解码前面的文件。

主进程校验文件授权、文件身份和 ZIP Store 条目边界。播放器通过 libmpv 的只读流回调访问已打开的文件，抽帧通过自定义 AVIO 读取相同范围。两者在工作线程中执行。预览只请求可见区域需要的像素，并限制为每个方向最多 4096 像素。mpv 硬解使用 `hwdec=auto-copy`，软解使用 `hwdec=no`。原生模块监听 [hwdec-current](https://mpv.io/manual/stable/#command-interface-hwdec-current)，把实际解码方式传给播放栏。如果硬解回退到软解，且下一项正好是软解，就沿用当前会话。各平台都通过软件渲染到 Canvas。高分辨率、高帧率时需留意 CPU 和内存带宽占用。

视频缩略图用 FFmpeg 解码和缩放，再由 sharp 处理方向并编码为 AVIF 或 WebP，复用已有 SQLite 缓存。网络直链、M3U8 和静态网页继续使用浏览器的媒体路径。
