# How the blue button finds the video

Some well-known sites have a rule of their own. Every other page is judged by three witnesses, watched together:

1. **The network.** The browser's own word on each request: a list or a film by its type, name or size (`extension/background.js`, `lib/detect.js`). While a page has just started a worker, that one tab's requests are seen for 20 seconds whatever their address says.
2. **The page's own player.** `extension/ear.js` stands in the page before its scripts run and hears what they read: a list is known by its first letters and a film by its first bytes, whatever its address or type says. It also hears which address fills which player, players that are not in the page, and lists the page writes itself.
3. **The player on the page.** Size, place, sound, length, playing or not, in every frame and shadow root (`content.js`). This decides which film comes first.

When the button is pressed, the app checks everything again (`electron/page-lists.ts`, `engine.ts`): a list whose address runs out is saved from the words the player got, a picture and a sound under two addresses become one film, a film with adverts put into it (HLS or DASH) is saved piece by piece and joined, and a file shorter than its stream, or one whose sound ends long before its picture, is not kept. A length that only the page claims refuses nothing, and neither does a list whose parts all have one round length: that is a packager's guess, so there half the length is enough, given that every part came. What was read for a film that is no longer on the page is kept for a while as "unsure": it is offered only when it is as long as what the player now shows, to a third of a second. If nothing fits, the button says that there is nothing to save rather than offer the film before. Two addresses are the same film when only values differ whose *name* says pass or time stamp (`token`, `expires`); a value that merely looks made up may be the number of the film.

Many big sites are read by yt-dlp, a program of its own. For some of them, YouTube for example, yt-dlp has to run the small program (JavaScript) that the site gives to every visitor's player; it does so in Deno, which keeps such a program away from your files. Copy protection (DRM) is something else, and is left alone.

## What the page can and cannot do

Everything from the page is only the page's word. The ear knows nothing of the app or its key, and the page never hears an answer. The app takes a list apart and writes it anew from the few parts a film needs: only addresses on the public web, nothing it does not know. Lists that would cost the app or yt-dlp much time or memory are refused before anything reads them.

Every stream and every player carries the frame it belongs to. One address has one speaker: the page itself before any frame, a frame whose own request the browser saw before one that only says so. A list says something about another stream only when both come from one frame or the page itself speaks. So the list, the length, the lock or the giant player of an advert's frame says nothing about the page's film; the worst an advert can do that knows the film's address and asks for it first is to make the check fail, not to put another film in its place. The pairing key, the Origin check and the 403 for every other caller come on top of that.

The page's session (cookies, and the pass a page adds to its own requests) stays in the browser until the app says that this one download needs it. It then goes to the app for that check or download only. Cookies of another site come along only for an address the browser itself asked for, and only those it sends there from this page. The pass never reaches a tool, and the cookies reach ffmpeg on no command line: a relay on this PC (`electron/session-relay.ts`), open for one run under a name nobody can guess, adds it to each request, only for the site the page gave it to, and weighs that again at every redirect. It answers no browser. Its name goes to yt-dlp in a file only this user can read; ffprobe and ffmpeg take no such file, so another user of the same PC could see the name during a check, and for as long as a recording behind a sign-in runs, and fetch that one film. One address of it opens one address of the film, and it hands out no page or letter of the site. Neither pass nor cookie stands in a command line, log or history. (One old exception, in yt-dlp itself: a recording of a site it knows by name hands that site's cookies to ffmpeg as arguments.)

An address is asked for with the referer the browser itself was seen to send, also when that was none. Where nobody saw it, the browser's own rule holds: the whole page address only to the page's own server, no more than the server's name to another, nothing from https to http or for a page that asks not to be named. A download, and each new try of it, says what its check said, for that one worked.

What the app has checked it remembers for the last sixty films. A download that names a check it no longer knows is answered with `check-again`, and nothing is fetched. The panel then reads the page again and downloads the same film, or asks which one when it cannot tell. The same happens when Download is pressed before the check has ended on a page whose picture and sound are two files.

## The manifest

**No new permission.** Two things changed in `content_scripts`:

- `ear.js` runs with `"world": "MAIN"`. Reason: the browser gives a content script no sight of what the page's player reads, and a list under an odd address, a blob or a one-time link shows nowhere else.
- `"match_origin_as_fallback": true`. Reason: players in frames the page writes itself (`about:blank`, `srcdoc`, `blob:`) have no address of their own, so the scripts did not run there. The browser then goes by the address of the page that made the frame, which the extension may already read.

## Measure it

```
node --import tsx bench/run.mjs                  # the project's own pages, one for each kind (needs ffmpeg on the PATH)
node --import tsx bench/run.mjs --root <folder>  # the same pages with another version
node bench/idle.mjs <extension folder> ...       # what it costs at rest
```

Each page is opened in Chromium with the real extension, bridge, engine, yt-dlp and ffmpeg. It counts as good only when the button is there, the right film is on top with all its qualities, and the saved file plays through with its picture, sound and full length.

## What it cannot find

- A film sent through a WebSocket or WebRTC: there is no address to fetch.
- Copy-protected film: it shows the lock.
- On a page with more than about twelve films, only the watched one and the first others are listed.
- A short clip that plays while the page has already read a film three times as long in the same player: the long one is on top, as it would be over an advert.
- A page that looks for changed browser functions can see that the ear stands in the page.
- A list that a worker reads under an address that works once and only once.
- Two films of the same length, picture and sound apart, that a page feeds to two players: both are offered, each with its own sound, but which of them is on top is a guess.
- A film whose key or parts need a pass on a host of another site than the one the page was seen giving it to.

## Known gaps in the guard

- The app refuses addresses of the home network by number and by name. yt-dlp and ffmpeg then look names up, follow redirects and read lists on their own: a public name that points to a home address, or a page read by yt-dlp itself that names `router.lan`, is asked for with a plain GET, as the browser would do for that page.
- A list that yt-dlp reads from a server by its address is not weighed for its cost first.
- A page can find out that something of ours lies on it, and how large it is, by asking which element is at a point.
