# MK Downloader

Save a video or a sound from a web page to your own computer, as an MP4 or an MP3 file. For Windows and Mac, in English and Arabic.

<img src="docs/art/hero.webp" width="100%" alt="The window of MK Downloader. A saved film of northern lights over a lake plays in it, and its green light falls on the room around the window.">

**There is no ready installer yet.** You make the app yourself. On Windows that is Node.js and three lines, `npm ci`, `npm run tools` and `npm start`: [step by step](#build-it-and-start-it).

## From the page to the file

<img src="docs/art/journey.webp" width="100%" alt="The whole way in sixteen seconds: a film of a sunset plays on a page, the blue button appears, a click opens the list with 1080p, 720p, 480p and 360p, 1080p is chosen, the download counts up, Saved appears, and the film plays in the window of the app.">

**The button comes** when a page has a video, and shows how far the download is.

<img src="docs/art/button.webp" width="49%" alt="A lighthouse at night sends its beam over the sea. The round blue button sits at the right edge of the film."> <img src="docs/art/ring.webp" width="49%" alt="Close to the button while it saves: a white ring, half full, around the number 47, before the blurred lights of a city in the rain.">

**You choose** picture or sound, and the quality.

<img src="docs/art/list.webp" width="100%" alt="The small window over a film of cream in black coffee: MP4 or MP3, then 1080p, 720p, 480p and 360p, and the blue Download button.">

**Your files are yours,** in your own folder.

<img src="docs/art/finished.webp" width="100%" alt="The window of the app with four finished downloads: Golden Hour, Lighthouse, Night Coffee and Quiet City, each with its size and a Play button.">

**In Arabic too,** from right to left.

<img src="docs/art/arabic.webp" width="100%" alt="The same window in Arabic, laid out from right to left, with four finished downloads.">

You can also paste a link into the app. Everything happens on your computer: there is no account, no server of ours and no advertising, and nothing about you or your videos is collected.

## Build it and start it

There is no ready installer yet, so you make the app from this code. On Windows:

1. Install [Node.js](https://nodejs.org) 24.
2. On this page press **Code**, then **Download ZIP**, and unpack the file.
3. Open a terminal in the unpacked folder and type:

```sh
npm ci
npm run tools
npm start
```

The first line fetches the parts it is made of, the second the media tools (yt-dlp, FFmpeg, Deno), the third builds the app and opens it. To make an installer of your own, type `npm run package:win`; you find it in the folder `release`. It has no paid certificate, so Windows shows a blue warning: click **More info**, then **Run anyway**.

On a Mac it is much the same: see [docs/BUILD.md](docs/BUILD.md).

**The blue button** (Chrome, Edge or Brave): in the app, press **Add the bubble** and follow its three short steps. The [install guide](docs/install-guide/out/MK-Downloader-Install-Guide.pdf) shows every step with drawings, in English and in Arabic.

## Use

1. Press play on the video. Some players show their video only once it plays.
2. Press the blue button. Choose MP4 or MP3 and the quality.
3. The file lands in the folder MK Downloader inside your Downloads folder. A live stream records until you press Stop.

A download that was cut off goes on where it stopped.

## What it refuses

- **Copy protection (DRM).** Protected video and music shows a lock. The app never tries to open it, and changes that would are not accepted here. (A stream whose key the site hands openly to every player is not DRM and can be saved.)
- **Paywalls and sign-in walls.** It saves what your browser may already play for you, and nothing more. It never asks for a password, and where you are not signed in, it does not get in.
- **"Are you a robot" checks.** It does not solve them. If a site refuses the program with a plain "forbidden", it asks one more time the way a browser asks; if the site still says no, that is the answer.
- **Playlists and whole channels.** It saves the videos of the page in front of you.

## You may only save what you are allowed to save

Save your own videos, videos whose maker allows it (for example under a Creative Commons licence), or what the law of your country lets you copy for yourself. Many sites forbid saving in their terms. You are responsible for what you save and for what you do with it. Do not pass on other people's work without their permission.

This project is not connected with any video site or browser maker.

## Privacy

The app and the button talk to each other inside your computer only, with a key of their own; web pages that try to are refused. If a site needs the sign-in you already have in your browser, the button passes it to the app for that one download, and it is not kept.

Two things you should know:

- Once a day the app asks GitHub whether there is a newer yt-dlp, the part that reads video sites, and installs it. You can switch this off in the settings ("Update by itself").
- For links you paste into the app you can, if you want, choose a browser whose sign-in it may use, or import a cookies file. An imported file is kept encrypted on your computer until you remove it.

## Help and safety

- A mistake or an idea: open an issue. Please do not post private links.
- A security problem: see [SECURITY.md](SECURITY.md), not a public issue.
- How the button finds a video: [docs/VIDEO-DETECTION.md](docs/VIDEO-DETECTION.md).
- How the pictures on this page were made: [docs/art/README.md](docs/art/README.md).

## Licence

Copyright (C) 2026 Mohamed3042. Free software under the [GNU General Public License](LICENSE), version 3 or any later version (GPL-3.0-or-later). It comes with no warranty. The programs it uses (FFmpeg, yt-dlp, Deno, Electron and others) have licences of their own: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
