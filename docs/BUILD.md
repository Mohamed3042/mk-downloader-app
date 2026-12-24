# Build it yourself

You need [Node.js](https://nodejs.org) 24 with npm.

```sh
npm ci              # the parts it is made of
npm test            # the tests
npm run build       # types, window and app
```

To start the app or to make an installer, get the media tools first (yt-dlp, FFmpeg, Deno). They are fixed to one version each in `tools-lock.json` and checked against their checksum:

```sh
npm run tools       # on Windows or on a Mac
npm start
npm run package:win # the Windows installer, on Windows
```

**Mac:** `npm run tools:mac`, then `npm run package:mac`, on a Mac with macOS 12 or newer. Keep the result for yourself: the FFmpeg program for Apple chips that `tools-lock.json` names was built with parts that may not be passed on (see [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md)). Whoever wants to give a Mac installer to others must put another build in its place first.

**The browser button** is the folder `extension/`. Keep the `key` in its `manifest.json`: the app answers only the extension with that key.

**Test pages:** `node --import tsx bench/run.mjs` opens the project's own pages, one for each kind of player, in a real browser and saves the video from each. With `--pages list.json` it opens pages of your own. It needs FFmpeg on the PATH and, on Linux, downloads yt-dlp by itself.
