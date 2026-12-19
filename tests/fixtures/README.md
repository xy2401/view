# 预览测试样本

在仓库根目录运行 `pnpm fixtures`，然后用 View 打开本目录即可手动检查预览。网页版、桌面版和打包检查共用这些样本。测试把需要改名或修改的副本写入 `tests/.tmp/` 下各自的子目录，结束后清理。

| 文件 | 用途 |
| --- | --- |
| `sample.*` | Magika 的 7 个样本，可测试文档、图片、电子书和格式识别 |
| [notes.zip](notes.zip) | 内含 `note.txt`，用于检查压缩包预览 |
| [video.webm](video.webm) | 检查播放、拖动进度和缩略图 |
| [media/video.mov](media/video.mov) | H.264 和 AAC 的 MOV 样片 |
| [media/main.m3u8](media/main.m3u8) | 通过 [子列表](media/sub/video.m3u8) 引用 [TS 分片](media/sub/片段%201.ts)，用于检查相对路径、中文和空格 |

## Magika 样本来源

[相机和漫画封面测试](../cover-fixtures.mjs) 使用同一份 `sample.png` 派生的小样本，存放在 [native-fixtures](../native-fixtures/)。`preview.jpg` 为 288 × 162 的 JPEG，`camera.heic` 带 144 × 80 的内嵌缩略图，`photo.heic` 仅有主图。`pages.7z` 含中文子目录及不同尺寸的首页和封面。`cover-rar5.rar` 含同一张 JPEG，用于验证 RAR 5 的中文路径。`reading.7z` 把 `sample.png` 的四份副本放在一个固实压缩块中，用于验证 `1`、`2`、`3`、`10` 的自然顺序、瀑布流和双页阅读。测试按需构造 TIFF、CR3 预览结构和带稀疏大文件的 RAR 4 存储包，覆盖方向、偏移量、封面规则和损坏条目。

完整的 [Google Magika 测试集](https://github.com/google/magika/tree/90e8d6fe2488e3b32efaacd85a278846f5c89303/tests_data) 位于子模块的 `tests/magika/tests_data/`，其中 `basic/` 按格式分目录。子模块版本由 View 的 Git 索引锁定，许可证见 [Apache License 2.0](LICENSE.magika)。

`pnpm fixtures` 从 `basic/` 复制下列文件，统一命名为 `sample.*`。这些副本由脚本维护并已加入 Git 忽略列表，内容相同时保留原文件。要添加自己的样本，请使用其他文件名。

| 文件 | 上游原件 | SHA-256 |
| --- | --- | --- |
| `sample.pdf` | [PDF](https://github.com/google/magika/blob/90e8d6fe2488e3b32efaacd85a278846f5c89303/tests_data/basic/pdf/magika_test.pdf) | `6d12a41eb0a142fd78231da0e9cadf2380f3ced40ff18127c436c4077560f25c` |
| `sample.png` | [PNG](https://github.com/google/magika/blob/90e8d6fe2488e3b32efaacd85a278846f5c89303/tests_data/basic/png/magika_test.png) | `fb5747a309e08dfdebb2cc8b149d40afdaf3e85a2143245c21b3ad9a74b219b7` |
| `sample.docx` | [docx](https://github.com/google/magika/blob/90e8d6fe2488e3b32efaacd85a278846f5c89303/tests_data/basic/docx/magika_test.docx) | `8583aed714bff082dcb022de510cc609f700d261953ec76e751ced80b55c2ed0` |
| `sample.epub` | [epub](https://github.com/google/magika/blob/90e8d6fe2488e3b32efaacd85a278846f5c89303/tests_data/basic/epub/magika_test.epub) | `13529032f0b148bb238f906389ff9058dc626e79bb54e3cb009a708ea5b270cd` |
| `sample.pptx` | [pptx](https://github.com/google/magika/blob/90e8d6fe2488e3b32efaacd85a278846f5c89303/tests_data/basic/pptx/magika_test.pptx) | `4aa2e6e7c6e77b2a1eae7c2bd9f02db52a8d5d2ea8ffbca2212b529612f90374` |
| `sample.psd` | [psd](https://github.com/google/magika/blob/90e8d6fe2488e3b32efaacd85a278846f5c89303/tests_data/basic/psd/MagikaTest.psd) | `3d00456bc3372e848376395fac4b28f928d74cecefee0668df848b41c92761d1` |
| `sample.xlsx` | [xlsx](https://github.com/google/magika/blob/90e8d6fe2488e3b32efaacd85a278846f5c89303/tests_data/basic/xlsx/magika_test.xlsx) | `fc302b9b7352c4316b73f60c065fd77f41cb721339c1f3bac4e0b824b2f28c11` |
