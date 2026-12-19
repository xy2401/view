# View 原生媒体组件

本应用通过 Node-API 使用 [libmpv](https://github.com/mpv-player/mpv) 播放媒体，并通过
[FFmpeg](https://ffmpeg.org/) 的 libavformat、libavcodec、libavutil 和 libswscale 读取和缩放视频帧。
两者动态链接同一组 FFmpeg 库。原生模块使用 [Node-API headers](https://github.com/nodejs/node-api-headers)，
通过 [libarchive](https://www.libarchive.org/) 按需读取 RAR、CBR 和 7Z 的目录、封面和文件内容。

本目录的 manifest.json 列出随包文件及 SHA-256。第三方组件的版权和授权条款见 licenses 目录。
Linux 版随附 [Node.js](https://nodejs.org/dist/v24.22.3/) v24.22.3，用于独立运行媒体和图片编解码任务。
各构建对应的发行包源代码及构建配方可从下列项目获取。

- [MSYS2 MINGW packages](https://github.com/msys2/MINGW-packages)
- [Homebrew Core](https://github.com/Homebrew/homebrew-core)
- [Ubuntu mpv](https://launchpad.net/ubuntu/+source/mpv) 和 [Ubuntu FFmpeg](https://launchpad.net/ubuntu/+source/ffmpeg)
