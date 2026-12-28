MIT License

Copyright (c) 2026 Rayan Selmi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

本组件目录下的 `vendor/{UploadTrayEngine.js,UploadTrayEngine.d.ts,motion-runtime.ts}` 来自
dissolve-ui@0.0.6 的 UploadTile / UploadTray（LeiBox 收录的 MIT 组件 `upload-tile`），保留上游版权声明。
maharness 的改动：移除上游演示页面与内嵌预览资源，只保留托盘/瓦片与 Canvas 2D 粒子引擎，
并把上游文件统一置于 `vendor/`；根目录 `UploadTray.tsx` 为受控 React 适配层，上传回调接到真实附件接口。