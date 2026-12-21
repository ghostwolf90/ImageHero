# 貼圖英雄轉檔程式建置來源

此資料夾附有可閱讀的轉檔入口與 npm 版本鎖定檔，可重新建置擴充功能的 `convert.js`。

```sh
npm ci
npx esbuild convert-entry.js --bundle --minify --platform=browser --format=iife --legal-comments=eof --outfile=../../gchat-stickers/convert.js
```

Lottie 原始檔使用 `lottie-web@5.13.0` 的 `build/player/lottie_light_canvas.min.js`，與擴充功能的 `vendor/lottie-light-canvas.min.js` 已逐位元核對一致。實際發行版附有各元件授權全文。
