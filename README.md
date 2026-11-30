# 谷關工房 3D 模型

靜態 WebGL 2 展示頁，包含 SketchUp 的原有 11 個場景。透明模式會讓屋面、牆面、門窗與相關結構半透明，家具和室內設備保持清楚。可在電腦用滑鼠操作，也可在手機用拖曳和雙指控制。

## 放到 GitHub Pages

1. 解壓後，將 `guguan-3d` 裡面的內容上傳到儲存庫。使用 GitHub 網頁的 **Add file → Upload files** 時，把 `assets` 資料夾和根層的檔案一起拖入，保留原有路徑，並確認清單中有 `index.html` 和 `.nojekyll`。ZIP 只用於下載與解壓。模型已分段，每個上傳檔案都小於 25 MB。
2. 在儲存庫的 **Settings → Pages** 選擇 **Deploy from a branch**，再選取分支與對應的發布目錄。
3. 開啟 Pages 提供的網址。部署在儲存庫的子路徑也能載入模型。

## 在本機預覽

在資料夾內執行 `python -m http.server 8000`，開啟 `http://localhost:8000/`。網頁使用相對路徑從 HTTP 伺服器載入模型。

模型、貼圖及程式都在本資料夾內，無須 npm、建置或外部 CDN。瀏覽器需支援 WebGL 2 和 gzip 解壓縮。網頁使用 SketchUp 幾何、基本材質和貼圖，光影由瀏覽器即時計算。
