<div align="center">
  <img src="gchat-stickers/icons/icon-128.png" width="112" alt="Sticker Hero icon">
  <h1>Sticker Hero · ImageHero</h1>
  <p><a href="README.md">繁體中文</a> · <strong>English</strong> · <a href="README.ja.md">日本語</a></p>
  <p>Bring a little more personality to every Google Chat conversation.<br>Keep your favorite stickers organized and ready whenever you need them.</p>
  <p><strong>Chrome 123+ · Manifest V3 · 繁體中文 / English / 日本語</strong></p>
  <p><a href="https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb?utm_source=item-share-cb"><strong>✨ Get Sticker Hero on the Chrome Web Store</strong></a></p>
  <img src="docs/images/sticker-hero.jpg" width="720" alt="Sticker Hero feature overview (Traditional Chinese)">
</div>

## About Sticker Hero

Sticker Hero is a Chrome extension designed for the Google Chat website. Whether you're acknowledging a message at work or sharing a funny GIF with a friend, you can quickly find the perfect image in your local sticker library and insert it into the message composer.

Use your existing image folders, pin your favorites, or bring authorized Telegram sticker packs into Google Chat.

## Features

| Feature | Description |
| --- | --- |
| 📂 Organized library | Group stickers automatically by local folder and browse multiple categories. |
| 🔍 Quick search | Type `;keyword` in the chat composer to search sticker filenames and categories. |
| 📌 Favorites and recents | Pin your favorite stickers and find recently used images quickly. |
| 🖼️ Images and animation | Use common image formats and animated GIFs, with adjustable output sizes. |
| 📥 Easy imports | Drag and drop local images or import sticker packs via Telegram's official API. |
| 🎨 Personalization | Customize the floating button, icon, size, and light or dark theme. |
| 🏆 Hero quests | Complete daily quests, earn XP, level up and unlock achievement badges. |

![Sticker panel demonstration](docs/images/sticker-panel.png)

<sub>Demonstration using a test chat and a sample image library. The preview shows the Traditional Chinese interface.</sub>

## Getting started

### Install the extension

Visit the [Chrome Web Store](https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb?utm_source=item-share-cb) and select **Add to Chrome** to start making your conversations a little more expressive!

### Install from source (development and testing)

1. Use Chrome 123 or later.
2. Download the [ImageHero repository](https://github.com/ghostwolf90/ImageHero) using **Code → Download ZIP**, then extract it.
3. Open `chrome://extensions` in Chrome and enable **Developer mode**.
4. Select **Load unpacked** and choose the `gchat-stickers` folder in the extracted project.
5. Open [Google Chat](https://chat.google.com/), read and accept the terms, and you're ready to go. Refresh the chat page if it is already open.

### Use your own stickers

1. Open the sticker panel and select **+ Import → Local images**.
2. Choose one or more images you have permission to use. They are saved automatically in **My stickers**, without folder setup or automatic cloud uploads.
3. Click the chat composer, select a sticker to insert it, review the message and press Enter to send.

Try typing `;happy` in the chat composer to find matching stickers. Use the arrow keys to browse, Enter or Tab to insert, and Esc to close the search.

### Import Telegram sticker packs (optional)

Create your own bot with Telegram's official [@BotFather](https://t.me/BotFather) and obtain its Bot Token. In the sticker panel, choose **+ Import → Telegram sticker pack**. Enter the token and the pack link, select a local destination folder, and confirm you have permission to use the stickers before importing.

Static stickers are converted to PNG, while supported animated TGS and WebM stickers are converted to GIF for use in Google Chat. Add the same destination folder to your sticker panel and refresh to see the imported images.

For more settings, shortcuts and import instructions, see the [detailed user guide (Traditional Chinese)](gchat-stickers/README.md).

## Privacy and compatibility

- Sticker management, image conversion and resizing run locally. Preferences and Hero quest progress are stored in your Chrome profile.
- Telegram imports connect to its official API only when you initiate an import. Your Bot Token is kept for the current Chrome session by default, and you can choose to remember or clear it.
- Optional online packs use Cloudflare Workers, D1 and R2 only for explicitly authorized synchronization and online pack operations. No analytics or advertising software is included. Images inserted into the composer are handled by Google Chat.
- The extension currently supports the standalone Google Chat website. Chat embedded in Gmail is currently unsupported.

See the [privacy policy](gchat-stickers/privacy.html) bundled with the extension and the [user guide](gchat-stickers/README.md) for more information. Please respect the original creators' usage rights and your organization's policies.

## For developers

The project uses Chrome Manifest V3, JavaScript, HTML and CSS. Image processing is handled locally using the conversion components bundled with the extension.

| Directory | Contents |
| --- | --- |
| [`gchat-stickers/`](gchat-stickers/) | Chrome extension and localized interfaces |
| [`docs/images/`](docs/images/) | Public product and demonstration images |

Load the `gchat-stickers` directory directly for development and testing. See [Third-party notices](gchat-stickers/vendor/THIRD-PARTY-NOTICES.md) for bundled dependencies and their licenses.

## Let's connect

If you enjoy making work and everyday chats more fun with stickers, give ImageHero a try! We'd love to hear your feedback, feature ideas or bug reports in [GitHub Issues](https://github.com/ghostwolf90/ImageHero/issues).

If Sticker Hero brings a little joy to your day, consider giving the project a ⭐.

---

Sticker Hero is an independent, unofficial extension with no affiliation with or endorsement from Google or Telegram.

## Online sticker packs (optional)

Publish an authorized pack with background synchronization, deduplication and automatic retry. Recipients can preview and collect the entire cloud pack without downloading a local copy; stickers load on demand. Configure the service using the [Cloudflare deployment guide](cloudflare/README.md).
