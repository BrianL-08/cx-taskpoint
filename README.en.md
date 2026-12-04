# Chaoxing auto-watch

Chinese students have been putting up with filler courses for years, and Chaoxing (超星学习通) is the worst of it. A chapter runs ten minutes and up; a course can hold thirty of them. You sit at the screen, eyes front, hands off the keyboard, and still worry it will stop.

It has four prohibitions. You may not pause: get up for water and it has already stopped. You may not speed up: change the rate and you can watch the whole thing and earn nothing. You may not shrink it to a small window: minimise and it halts. You may not leave it in the background: look elsewhere and the thread is cut. With all four in place you are a mannequin tied to a screen, counting the drip of a water clock until it empties. It calls this watching a lecture. It is standing guard.

I tried leaving it running overnight. I opened another window, I closed the lid, and came back to a frozen frame and a progress bar exactly where I left it. Whatever "leaving it running" is supposed to mean, it isn't this.

Then I worked out why. It doesn't stop on its own; it watches for the page turning hidden or the window losing focus, and calls `pause()` the moment either happens. And the time doesn't fail to count; it counts real seconds, so doubling the rate leaves the ledger untouched. Speeding up isn't a matter of being unable to go fast. You go fast and earn nothing.

So I removed the listeners, faked visibility, blocked the pause call, and the lecture plays itself. The moment the task point turns green it moves to the next chapter without waiting for the tail. That is where this script came from.

By [@BrianL-08](https://github.com/BrianL-08). Repository [here](https://github.com/BrianL-08/cx-taskpoint). Chinese version [here](./README.md).

## Playback speed doesn't help

"Go fast and earn nothing" isn't a guess. I measured it.

I've installed the plugins that promise 16x. The video does fly, a lecture gone in under a minute. Then you refresh the course outline and nothing is ticked.

Chaoxing counts the seconds you actually spent, not how far the playhead moved. Drag to 90% when three minutes have passed and it records three minutes. Playhead at the end, time short, task point never turns green. You end up worse off than watching it straight.

The numbers: at 2x the playhead moved 44 seconds across 46 seconds of wall clock, an effective 0.96x. At 4x the stream stalled and the picture froze.

So this script doesn't touch playback speed.

## What it does

Of the four prohibitions I can only take apart one: the pause-on-blur rule. Pausing and backgrounding are the same mechanism underneath. One blocks `pause()`, the other blocks the visibility listeners. Block both and the video keeps playing.

The small-window (picture-in-picture) rule is untested. The speed rule can be dismantled but it buys nothing, for the reasons above.

Concretely:

- Switching tabs, switching windows, minimising: playback continues. It swaps `HTMLMediaElement.prototype.pause()` for an empty function, spoofs `document.hidden`, `visibilityState` and `hasFocus()`, and drops the `visibilitychange`, `blur` and `pagehide` listeners.
- If it gets paused anyway, say after a reload or an error, it calls `play()` again within 1.2 seconds.
- The moment the task point turns green it jumps to the next chapter, without waiting for the tail. Saves a minute or two per chapter.
- If the next stop is a chapter quiz, it steps over and keeps going with the videos.
- If the page stalls for 45 seconds, it reloads itself.
- A small panel sits in the bottom-left corner with position, task-point state and jump count.

## Installing

Install Tampermonkey first. It's in the Edge and Chrome extension stores.

With Tampermonkey already installed, this link installs the script directly:

<https://raw.githubusercontent.com/BrianL-08/cx-taskpoint/main/cx-taskpoint.user.js>

The full manual route follows.

Then turn on "Allow User Scripts". This is the step people miss, and it fails silently.

Recent Chrome and Edge versions added a global switch. Leave it off and the script installs fine but never runs. Nothing errors, nothing looks wrong, and you'll assume my code is broken. To find it:

1. Go to `edge://extensions` (`chrome://extensions` in Chrome)
2. Find Tampermonkey, click Details
3. Enable Allow User Scripts

Then drag `cx-taskpoint.user.js` into the browser window and click Install. Or use the Tampermonkey icon, create a new script, select all, delete, paste the file, and hit `Ctrl+S`.

Finally open a Chaoxing course page and press F5. A panel in the bottom-left means it's alive.

## Using it

```
┌─────────────────────────────────┐
│ CX 全自动刷课 v3.7              │
│ github.com/BrianL-08 · 欢迎赞赏  │
│ 进度 8.1%  0:59/12:21  ▶ 1.00x  │
│ 任务点 未完成                    │
│ 已跳 2 次 · 跳过 0 页            │
│ — ✅ 已跳转                      │
├─────────────────────────────────┤
│  1x    1.5x    2x                │
│  手动跳节    导出心跳             │
└─────────────────────────────────┘
```

Open any video chapter and leave it alone.

Line two shows position, duration and actual rate. Line three is this chapter's task-point state. Line four counts chapters jumped and quiz pages skipped in this page's lifetime. The last line is a receipt for the most recent action, things like "已跳转" for a successful jump or "点目录下一节点" for a catalog click.

Every jump navigates, which reloads the page and restarts the script, so those counters reset. Check whether the `chapterId` in the URL changed, not the counter.

The buttons underneath set the rate by hand (don't bother, see above), force a jump when automation misses, and dump the captured reporting requests into the panel.

Before leaving it overnight, confirm three things: the tab stays open, OS sleep is set to Never, and the panel is still showing.

## When something goes wrong

Nothing happens after installing. Almost always the "Allow User Scripts" switch. See step two.

The panel says 未找到 video. Either the player hasn't loaded yet, or this chapter isn't a video. Give it a few seconds, or click play once.

The page badge is green but the panel disagrees. That was an old bug, fixed in v3.5. The badge lives inside the player's iframe, invisible to the top-level `document`.

Video ended, no jump. The task point may genuinely not have been credited. The panel says "已看完但未读到标记，先跳" and moves on. If it's stuck, press `n` or click 手动跳节.

## Things that bit me

The player is inside an iframe. I spent a while querying for `<video>` in the main document and getting null before thinking to walk `contentDocument` recursively, three levels deep.

The task-point badge is in there too. This one took longer. The panel kept saying "not done" while the page clearly showed green, and I was reading the top document the whole time. Worse, there's a hidden stale "not done" node that `querySelector` hits first. It now scans every same-origin document and treats any "completed" as authoritative.

`chapterId` isn't sequential. I tried the obvious trick of incrementing it in the URL. Going from 1.2 to 2.1 skipped 30 ids. Clicking the catalog node is the only reliable way to move.

The "next chapter" button is dead. There really is an element whose text is 下一节, with a non-null `offsetParent`, that looks clickable and does nothing. It also blocks the fallback path, so the catalog click never runs. Catalog first, button second.

90% is not a valid trigger. I wanted to jump at 90% and save the tail. It jumped and the task point didn't credit. The player actually runs at 1.07x, so at 90% position only 84% of real time had elapsed. Now it only jumps at the end of the video, or when it reads the completed badge.

Never use `alert()`. I used it once for diagnostics. It blocks the renderer, all remote debugging timed out, and the tab had to be rescued by hand. Everything writes into a `<pre>` inside the panel now.

## Versions

v3.7 fixes state that never reset. `doneFired` was left true across a video swap, so after an in-page chapter change the end-of-video path never ran again. When `chapterId` was absent the dedupe key was `'' === ''`, which permanently blocked the "already credited" trigger; the key now falls back to the video URL and then to the page URL. Task-point reads are cached for 900ms so the panel stops forcing a full-page `innerText` reflow every two seconds. A bare `decodeURIComponent` in the heartbeat parser could throw on malformed input; it's wrapped now.

v3.6 adds the author line. v3.5 fixed cross-document task-point reading. v3.4 made positive signals win and let finished chapters skip after ten seconds. v3.3 moved the trigger to end-of-video and locked the rate at 1.00x unconditionally. Earlier versions took a few wrong turns; I'll spare you the list.

## Sponsor

If this saved you a few hours, you're welcome to buy me a coffee.

<img src="./assets/reward-qr.jpg" width="280" alt="Sponsor QR">

## Disclaimer

**1. Nature and affiliation.** This script is a browser userscript written by an individual out of technical interest. It has no affiliation, partnership, commission or authorisation of any kind with Chaoxing (超星学习通), Chaoxing Group, your university, or any teaching administration body. This repository is not an official project and is not endorsed by any of the above.

**2. Intended use.** The script exists for personal study of browser extension mechanics and front-end player behaviour. It is not a learning tool, it does not substitute for the course itself, and it provides no academic benefit of any kind.

**3. What the script does, and does not do.** Every action it takes is confined to your own browser process: it disables the page's own pause-on-blur logic, prevents the page from calling `pause()`, plays at normal 1x speed, and clicks the next chapter in the catalog when the page itself already reports the task point as complete. It does nothing else. It does not upload, modify or forge any packet sent to any server; it does not crack, decrypt or circumvent any authentication, encryption or risk-control mechanism; it does not read, store or transmit your account name, password, cookies, student ID, real name or any other personal information; it does not communicate with any system belonging to your institution.

**4. Compliance is your responsibility.** Every institution and platform has its own rules and terms of service governing online coursework, and those terms can change at any time. Before using this script, you must confirm for yourself whether your institution's regulations and the platform's terms permit automation tools of this kind. If they forbid it, stop using the script and delete it. Whether to use it, and how, is your judgement and your responsibility. The author offers no compliance advice and accepts no responsibility for your assessment.

**5. Risk and consequence.** Using this script may result in, but is not limited to: task points not being credited or being credited incorrectly, corrupted watch-time statistics, lost course progress, account restrictions or bans, invalidated grades, refusal of credit, or disciplinary action by your institution. You bear these risks. The author accepts no liability and cannot assist in resolving them.

**6. Academic integrity.** Watching a video is the minimum formal requirement of a course, not the learning itself. Whatever time this script frees up should go into the course material. Knowledge gaps or failed assessments resulting from its use are not the author's concern.

**7. No warranty.** The script is provided "as is", without warranty of any kind, express or implied, including but not limited to the warranties of merchantability, fitness for a particular purpose and non-infringement. The author does not warrant that the script is available, error-free or uninterrupted, nor that it works with any particular page structure, browser version or operating system. The script may stop working after a site redesign, and the author has no obligation to update it.

**8. Limitation of liability.** To the maximum extent permitted by applicable law, the author shall not be liable for any direct, indirect, incidental, special, punitive or consequential damages arising from the use of, or inability to use, this script. This includes, without limitation, loss of grades, loss of credit, loss of account, loss of data, damage to equipment, loss of time, reputational harm, and any third-party claim, whether or not the author was advised of the possibility of such damages.

**9. Acceptance by use.** Downloading, installing, running or otherwise using this script constitutes full acceptance of every clause in this disclaimer. If you do not agree with any part of it, stop using the script and delete it and any related files immediately.

**10. Modification and redistribution.** You may modify the script to suit your own environment. If you redistribute a modified version, keep this disclaimer and state clearly what you changed. Any problem caused by your changes is yours, not the original author's.

**11. Governing law.** This disclaimer is not legal advice. Use the script only where doing so complies with the laws and regulations that apply to you. If any clause is held invalid or unenforceable, the remaining clauses stay in force.
