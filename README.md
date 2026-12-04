# 谷關工房 Three.js 展示版

這是從目前開啟的「谷關工房_1130_家具設備修正02」重新匯出的靜態 3D 網頁，沿用第一版 Three.js 展示的操作與渲染設定。這次的發布資料夾是 `guguan-three-dec04-v2`。

- 場景預設透視。按「投影」可切到平行投影。
- 按「透明模型」可淡化建築外殼。
- 滑鼠或觸控可旋轉、平移、縮放。按「重設視角」返回該場景的預設角度。

## 本機預覽

在資料夾內執行 `python -m http.server 8000`，再用支援 WebGL 2 的瀏覽器開啟 `http://localhost:8000/`。Three.js 已隨附，無須安裝套件或連到 CDN。

## 更新 GitHub Pages

把解壓後資料夾裡面的內容上傳到 GitHub Pages 的發布目錄。若要更新原網址，讓新版 `index.html` 放在原本 `index.html` 的位置。保留 `assets`、`vendor` 和 `.nojekyll`，並一併上傳模型與貼圖。

ZIP 只用於下載和解壓。每個解壓後的檔案都小於 25 MB。

Three.js r160.1 採 MIT 授權，授權檔在 `vendor/LICENSE.txt`。金屬、玻璃和牆面的參數為這套網頁試版的材質近似設定。





