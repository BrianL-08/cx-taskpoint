// ==UserScript==
// @name         超星全自动挂机刷课
// @namespace    https://github.com/BrianL-08
// @version      3.7.0
// @description  跨帧直取视频 / 解除失焦暂停 / 自动续播 / 任务点一完成立即跳下一节（不等播完）/ 撞到测验页自动跳过继续刷视频 / 目录优先跳转 + 回执校验 / 拦截继续学习弹窗 / 卡死自愈。
// @author       BrianL-08
// @homepageURL  https://github.com/BrianL-08/cx-taskpoint
// @supportURL   https://github.com/BrianL-08/cx-taskpoint/issues
// @updateURL    https://raw.githubusercontent.com/BrianL-08/cx-taskpoint/main/cx-taskpoint.user.js
// @downloadURL  https://raw.githubusercontent.com/BrianL-08/cx-taskpoint/main/cx-taskpoint.user.js
// @match        *://*.chaoxing.com/*
// @match        *://chaoxing.com/*
// @match        *://*.chaoxing.cn/*
// @match        *://*.chaoxing.cn/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  var IS_TOP = (window.top === window.self);
  var VER = '3.7';

  var CFG = {
    speed: 1.0,          // 1x 是唯一被服务端稳定采信的速率；面板可切但不建议
    killPause: true,
    autoplay: true,
    mute: true,
    jumpOnDone: true,    // 任务点一完成立刻跳，不等播完
    skipQuizPage: true,  // 撞到测验页自动跳过，继续刷视频
    panel: true
  };

  var ST = {
    video: null,
    shimmed: null,
    hooked: [],
    logs: [],
    target: 1.0,
    doneFired: false,
    lastTime: 0,
    stallSince: 0,
    // 跳节状态
    jumpedChapter: '',
    jumpTry: 0,
    totalJumps: 0,
    lastJumpAt: 0,
    verifyTimer: 0,
    // 无视频页计时
    noVideoSince: 0,
    skippedPages: 0,
    verdict: '启动中',
    chapter: ''
  };

  // ============================================================
  // 1. 反暂停内核（可注入任意同源窗口）
  // ============================================================
  function baseHook(win) {
    try {
      var p = win.HTMLMediaElement.prototype;
      if (!p.__cxPause) {
        var _p = p.pause;
        p.pause = function () {
          if (this.tagName === 'VIDEO' && !this.ended) return;
          return _p.apply(this, arguments);
        };
        p.__cxPause = 1;
      }
      ['hidden', 'webkitHidden'].forEach(function (k) {
        Object.defineProperty(win.Document.prototype, k, { configurable: true, get: function () { return false; } });
      });
      ['visibilityState', 'webkitVisibilityState'].forEach(function (k) {
        Object.defineProperty(win.Document.prototype, k, { configurable: true, get: function () { return 'visible'; } });
      });
      win.Document.prototype.hasFocus = function () { return true; };

      if (!win.__cxEvtHooked) {
        win.__cxEvtHooked = 1;
        var _add = win.EventTarget.prototype.addEventListener;
        var BLOCK = { visibilitychange: 1, webkitvisibilitychange: 1, pagehide: 1, freeze: 1, blur: 1 };
        win.EventTarget.prototype.addEventListener = function (type, fn, opt) {
          try {
            if (typeof type === 'string' && BLOCK[type.toLowerCase()] &&
                (this === win.document || this === win || this instanceof win.Document)) {
              return _add.call(this, type, function () { }, opt);
            }
          } catch (e) { }
          return _add.call(this, type, fn, opt);
        };
      }
    } catch (e) { }
  }

  function hookWindow(win) {
    if (!win || ST.hooked.indexOf(win) >= 0) return;
    ST.hooked.push(win);
    try { win.eval('(' + baseHook.toString() + ')(window)'); }
    catch (e) { try { baseHook(win); } catch (e2) { } }
  }

  // ============================================================
  // 2. 跨帧定位 video
  // ============================================================
  function allDocs() {
    var out = [document];
    (function scan(doc, depth) {
      if (depth > 3) return;
      var fs = doc.querySelectorAll('iframe, frame');
      for (var i = 0; i < fs.length; i++) {
        var cd = null;
        try { cd = fs[i].contentDocument; } catch (e) { }
        if (cd && out.indexOf(cd) < 0) {
          out.push(cd);
          try { hookWindow(cd.defaultView); } catch (e) { }
          scan(cd, depth + 1);
        }
      }
    })(document, 0);
    return out;
  }

  function pickVideo() {
    var docs = allDocs(), best = null, bestDur = -1;
    for (var i = 0; i < docs.length; i++) {
      var vs = docs[i].querySelectorAll('video');
      for (var j = 0; j < vs.length; j++) {
        var d = vs[j].duration;
        if (!isFinite(d)) d = 0;
        if (d > bestDur) { bestDur = d; best = vs[j]; }
      }
    }
    return best;
  }

  // ============================================================
  // 3. playbackRate（遮蔽 + 按元素 realm 取描述符）
  // ============================================================
  function rateDesc(v) {
    try {
      var w = v.ownerDocument.defaultView;
      return Object.getOwnPropertyDescriptor(w.HTMLMediaElement.prototype, 'playbackRate');
    } catch (e) { return null; }
  }
  function readRate(v) {
    var d = rateDesc(v);
    try { return d ? d.get.call(v) : v.playbackRate; } catch (e) { return 1; }
  }
  function shimRate(v) {
    if (!v || ST.shimmed === v || !rateDesc(v)) return;
    try {
      Object.defineProperty(v, 'playbackRate', {
        configurable: true,
        get: function () { return 1; },
        set: function () { }
      });
      ST.shimmed = v;
    } catch (e) { }
  }
  function applyRate(v, r) {
    if (!v) return;
    var d = rateDesc(v);
    try { if (d) d.set.call(v, r); else v.playbackRate = r; } catch (e) { }
  }

  // ============================================================
  // 4. 心跳抓取（诊断用）
  // ============================================================
  function dec(s) {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  }
  function parseParams(s) {
    var out = {}, q = s.indexOf('?') >= 0 ? s.slice(s.indexOf('?') + 1) : s;
    q.split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) out[kv.slice(0, i)] = dec(kv.slice(i + 1));
    });
    return out;
  }
  function recordLog(url, body) {
    try {
      var p = parseParams(url || '');
      if (body) { try { p = Object.assign(p, parseParams(body)); } catch (e) { } }
      if (!('playingTime' in p) && !('isdrag' in p)) return;
      var pt = parseFloat(p.playingTime);
      ST.logs.push({ t: Date.now(), pt: isNaN(pt) ? null : pt, rt: parseFloat(p.rt), isdrag: p.isdrag });
      if (ST.logs.length > 40) ST.logs.shift();
    } catch (e) { }
  }
  function hookNet(win) {
    try {
      if (!win || win.__cxNet) return;
      win.__cxNet = 1;
      var X = win.XMLHttpRequest;
      if (X) {
        var _open = X.prototype.open, _send = X.prototype.send;
        X.prototype.open = function (m, u) { this.__cxU = u; return _open.apply(this, arguments); };
        X.prototype.send = function (b) {
          try {
            if (this.__cxU && /multimedia\/log|\/log\/a\//.test(this.__cxU)) {
              recordLog(this.__cxU, typeof b === 'string' ? b : null);
            }
          } catch (e) { }
          return _send.apply(this, arguments);
        };
      }
      var _f = win.fetch;
      if (typeof _f === 'function') {
        win.fetch = function (i, init) {
          try {
            var u = typeof i === 'string' ? i : (i && i.url);
            if (u && /multimedia\/log|\/log\/a\//.test(u)) {
              recordLog(u, init && typeof init.body === 'string' ? init.body : null);
            }
          } catch (e) { }
          return _f.apply(this, arguments);
        };
      }
    } catch (e) { }
  }

  // ============================================================
  // 5. 页面语义读取
  // ============================================================
  function chapterId() {
    var m = location.href.match(/chapterId=(\d+)/);
    return m ? m[1] : '';
  }

  // 跳节去重键：优先 chapterId，没有就用视频地址/标题兜底，
  // 否则 chapterId 为空时 ''==='' 会把「标记已完成」这条触发永久堵死。
  function chapterKey() {
    var cid = chapterId();
    if (cid) return cid;
    var src = '';
    try {
      var v = ST.video;
      src = (v && (v.currentSrc || v.src)) || '';
    } catch (e) { }
    if (src) return 'src:' + src.slice(-120);
    return 'url:' + location.href;
  }

  function chapterTitle() {
    var cands = document.querySelectorAll('[role="option"], .chapterText, .chapter_title');
    for (var i = 0; i < cands.length; i++) {
      var t = (cands[i].textContent || '').trim();
      if (t && t.length < 60) return t;
    }
    return '';
  }

  // 任务点标记在播放器 iframe 里，不在顶层文档！
  // 必须跨文档扫描，且 innerText 要抹掉空白（块级元素会插换行，"任务点\n已完成" 匹配不上）
  var taskCache = { at: 0, val: null };
  function scanTaskDone() {
    var docs = allDocs();
    var sawUndone = false;
    for (var d = 0; d < docs.length; d++) {
      var doc = docs[d];
      var els;
      try { els = doc.querySelectorAll('[aria-label*="任务点"]'); } catch (e) { continue; }
      for (var i = 0; i < els.length; i++) {
        var lab = els[i].getAttribute('aria-label') || '';
        if (lab.indexOf('已完成') >= 0 && lab.indexOf('未完成') < 0) return true;
        if (lab.indexOf('未完成') >= 0) sawUndone = true;
      }
      var t = '';
      try { t = (doc.body ? doc.body.innerText : '').replace(/\s+/g, ''); } catch (e) { }
      if (t.indexOf('任务点已完成') >= 0) return true;
    }
    if (sawUndone) return false;
    return null;
  }
  // innerText 会强制回流，paint 每 2 秒读一次太贵，加 900ms 缓存
  function taskDone() {
    var now = Date.now();
    if (now - taskCache.at < 900) return taskCache.val;
    taskCache.at = now;
    taskCache.val = scanTaskDone();
    return taskCache.val;
  }

  // 是否落在测验/作业页（无 video 且出现答题特征）
  function onQuizPage() {
    var body = document.body ? document.body.innerText : '';
    if (/章节测验|题量\s*[:：]/.test(body) && /提交|暂时保存|判断题|单选题|多选题/.test(body)) return true;
    return false;
  }

  // ============================================================
  // 6. 跳转：目录优先（实测唯一可靠），回执校验
  // ============================================================
  function catalogSpans() {
    var out = [];
    var spans = document.querySelectorAll('span[title]');
    for (var i = 0; i < spans.length; i++) {
      var t = spans[i].getAttribute('title') || '';
      var tx = (spans[i].textContent || '').trim();
      if (/^\d+(\.\d+)+/.test(t) || /^\d+(\.\d+)+/.test(tx)) out.push(spans[i]);
    }
    return out;
  }

  function nativeNextBtn() {
    var all = document.querySelectorAll('a, button, div, span, li');
    var loose = null;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (box && box.contains(el)) continue;
      var t = (el.textContent || '').trim();
      if (t !== '下一节' && t !== '下一章') continue;
      if (el.offsetParent === null) continue;
      if (el.children && el.children.length) { if (!loose) loose = el; continue; }
      return el;
    }
    return loose;
  }

  function clickCatalogNext() {
    var list = catalogSpans();
    if (!list.length) return false;
    var cur = ST.chapter || chapterTitle();
    var idx = -1, i, t;

    for (i = 0; i < list.length; i++) {
      t = (list[i].textContent || '').trim();
      if (cur && (t === cur || t.indexOf(cur) >= 0 || cur.indexOf(t) >= 0)) { idx = i; break; }
    }
    if (idx < 0) {
      for (i = 0; i < list.length; i++) {
        if (list[i].closest('[class*="active"], [class*="cur"]')) { idx = i; break; }
      }
    }
    if (idx < 0 || idx + 1 >= list.length) return false;

    var nxt = list[idx + 1];
    try {
      nxt.click();
      if (nxt.parentElement) nxt.parentElement.click();
    } catch (e) { }
    return true;
  }

  function jumpNext(reason) {
    if (!IS_TOP) return;
    if (ST.totalJumps > 120) { ST.verdict = '已达跳转上限，停止自动跳节'; paint(true); return; }
    var now = Date.now();
    if (now - ST.lastJumpAt < 3000) return;
    ST.lastJumpAt = now;
    ST.jumpTry++;
    ST.totalJumps++;
    ST.verdict = reason + ' → 跳节(第' + ST.jumpTry + '次)';
    var before = location.href;

    if (!clickCatalogNext()) {
      var b = nativeNextBtn();
      if (b) { try { b.click(); } catch (e) { } }
      else { ST.verdict = '找不到下一节，请手动'; paint(true); return; }
    }

    paint(true);
    clearTimeout(ST.verifyTimer);
    ST.verifyTimer = setTimeout(function () {
      if (location.href !== before) {
        ST.verdict = '✅ 已跳转';
        ST.jumpTry = 0;
        // 用跳转后的真实章节记账；SPA 不重载时也能挡住重复跳同一节
        ST.jumpedChapter = chapterKey();
        ST.noVideoSince = 0;
      } else {
        ST.verdict = '⚠️ 跳转未生效(' + ST.jumpTry + '/5)';
        if (ST.jumpTry >= 5) ST.verdict = '❌ 连跳5次无效，需人工';
        else { ST.lastJumpAt = 0; setTimeout(function () { jumpNext('重试'); }, 1500); }
      }
      paint(true);
    }, 2500);
  }

  // ============================================================
  // 7. 主循环
  // ============================================================
  function tick() {
    var v = pickVideo();

    if (!v) {
      // 无视频页：可能是测验页 → 自动跳过，继续刷视频
      if (!ST.noVideoSince) ST.noVideoSince = Date.now();
      if (CFG.skipQuizPage && Date.now() - ST.noVideoSince > 4000) {
        var quiz = onQuizPage();
        if (quiz && ST.skippedPages < 20) {
          ST.skippedPages++;
          ST.verdict = '撞到测验页，跳过继续刷视频（已跳 ' + ST.skippedPages + ' 次）';
          jumpNext('跳过测验页');
        } else if (!quiz && Date.now() - ST.noVideoSince > 12000) {
          ST.verdict = '长时间无视频，尝试下一节';
          jumpNext('无视频');
        }
      }
      if (IS_TOP) paint();
      return;
    }

    ST.noVideoSince = 0;

    if (ST.video !== v) {
      ST.video = v;
      ST.shimmed = null;
      ST.lastTime = 0;
      ST.stallSince = 0;
      ST.doneFired = false;   // 换视频必须复位，否则 SPA 换节后永远进不了收尾流程
      ST.jumpTry = 0;
      ST.jumpedChapter = '';
      ST.skippedPages = 0;
      taskCache.at = 0;
      try { hookNet(v.ownerDocument.defaultView); } catch (e) { }
    }
    shimRate(v);

    // 速率必须无条件对齐到 target：之前写成 `target !== 1` 才纠正，
    // 导致插件留下的 1.07x 永远拉不回 1.00x，计数按真实秒算就永远差一截。
    if (Math.abs(readRate(v) - ST.target) > 0.01) applyRate(v, ST.target);
    if (CFG.autoplay && v.paused && !v.ended) {
      var pr = v.play();
      if (pr && pr.catch) pr.catch(function () { });
    }
    if (CFG.mute && !v.muted) { try { v.muted = true; } catch (e) { } }

    // ★ 触发一：服务端已确认本章视频任务点完成 → 立刻走，不再重看
    // 只要求播过十几秒，避免刚进页面时元素还没渲染完就误判。
    var ck = chapterKey();
    if (v.currentTime > 10 && taskDone() === true && ST.jumpedChapter !== ck) {
      ST.jumpedChapter = ck;
      jumpNext('标记已完成');
      return;
    }

    // ★ 触发二：播到终点（99.5%）才进收尾流程
    // 绝不能用 90% 触发 —— 播放器实跑 1.07x，位置到 90% 时真实耗时只有 ~84%，
    // 服务端计数不足，任务点不会绿，跳了也是白跳。
    var pct = v.duration ? v.currentTime / v.duration : 0;
    if ((v.ended || pct >= 0.995) && !ST.doneFired) {
      ST.doneFired = true;
      afterEnd(v);
    }

    // 卡死自愈
    if (Math.abs(v.currentTime - ST.lastTime) < 0.05 && !v.paused && !v.ended) {
      if (!ST.stallSince) ST.stallSince = Date.now();
      if (Date.now() - ST.stallSince > 45000) { ST.stallSince = 0; location.reload(); }
    } else {
      ST.stallSince = 0;
      ST.lastTime = v.currentTime;
    }

    if (IS_TOP) paint();
  }

  // 视频结束后的收尾：等心跳 → 复查 → 必要时跳到下一节
  function afterEnd(v) {
    var tries = 0;
    function check() {
      tries++;
      if (taskDone() === true) {
        ST.verdict = '✅ 任务点完成，跳节';
        paint(true);
        jumpNext('结束跳节');
        return;
      }
      if (tries < 3) {
        ST.verdict = '等心跳入账…(' + tries + '/3)';
        paint(true);
        setTimeout(check, 12000);
        return;
      }
      // 已完整看过一遍。判定读不到标记 ≠ 没完成，
      // 用 15 分钟重看去赌一个可能早就入账的标记，代价太高 —— 直接跳。
      ST.verdict = '已看完但未读到标记，先跳';
      paint(true);
      jumpNext('看完先跳');
    }
    setTimeout(check, 12000);
  }

  function maybeDialog() {
    var ns = document.querySelectorAll('[class*="layer"], [class*="dialog"], [class*="popup"], .maskDiv');
    for (var i = 0; i < ns.length; i++) {
      var n = ns[i];
      if (!n.offsetParent) continue;
      if (box && box.contains(n)) continue;
      if (/是否继续学习|长时间未操作|是否继续观看/.test(n.innerText || '')) {
        var bs = n.querySelectorAll('a,button,span');
        for (var j = 0; j < bs.length; j++) {
          if (/继续/.test((bs[j].innerText || '').trim())) { bs[j].click(); return; }
        }
      }
    }
  }

  // ============================================================
  // 8. 面板
  // ============================================================
  var box, statusEl, diagEl;

  function showDiag(text) {
    ensurePanel();
    if (!box) return;
    if (!diagEl) {
      diagEl = document.createElement('pre');
      diagEl.style.cssText = 'margin:6px 0 0;padding:5px 6px;max-height:130px;overflow:auto;' +
        'background:#0d1018;border:1px solid #2a3348;border-radius:5px;' +
        'font:10px/1.45 Consolas,monospace;color:#9fd0ff;white-space:pre-wrap;word-break:break-all;' +
        'user-select:text';
      box.appendChild(diagEl);
    }
    diagEl.textContent = text;
  }

  function ensurePanel() {
    if (box || !CFG.panel || !IS_TOP || !document.body) return;
    box = document.createElement('div');
    box.id = 'cx-tp-panel';
    box.style.cssText = 'position:fixed;left:14px;bottom:14px;z-index:2147483647;width:262px;' +
      'background:rgba(16,18,24,.95);color:#e6e9ef;border:1px solid rgba(90,200,250,.4);' +
      'border-radius:10px;padding:9px 11px;font:12px/1.5 -apple-system,Segoe UI,Microsoft YaHei,sans-serif;' +
      'box-shadow:0 8px 28px rgba(0,0,0,.6);user-select:none';

    var h = document.createElement('div');
    h.innerHTML = '<b style="color:#5ac8fa">CX 全自动刷课 v' + VER + '</b>' +
      '<div style="font-size:10px;line-height:1.5;color:#7e879b;margin-top:2px">' +
      'github.com/BrianL-08 · 欢迎赞赏 ☕</div>';
    box.appendChild(h);

    statusEl = document.createElement('div');
    statusEl.style.cssText = 'font-size:11px;white-space:pre-wrap;margin-top:3px;min-height:70px';
    box.appendChild(statusEl);

    var row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:3px;margin-top:6px';
    [1, 1.5, 2].forEach(function (s) {
      var b = document.createElement('button');
      b.textContent = s + 'x';
      b.style.cssText = 'flex:1;padding:2px 0;border-radius:4px;border:1px solid #37415a;background:#1b2030;' +
        'color:#cfd6e4;cursor:pointer;font-size:10px';
      b.onclick = function () {
        ST.target = s;
        if (ST.video) { shimRate(ST.video); applyRate(ST.video, s); }
        ST.verdict = '手动设 ' + s + 'x';
        paint(true);
      };
      row.appendChild(b);
    });
    box.appendChild(row);

    var row2 = document.createElement('div');
    row2.style.cssText = 'display:flex;gap:3px;margin-top:3px';
    var b1 = document.createElement('button'), b2 = document.createElement('button');
    b1.textContent = '手动跳节'; b2.textContent = '导出心跳';
    [b1, b2].forEach(function (b) {
      b.style.cssText = 'flex:1;padding:2px 0;border-radius:4px;border:1px solid #37415a;background:#1b2030;' +
        'color:#cfd6e4;cursor:pointer;font-size:10px';
    });
    b1.onclick = function () { ST.lastJumpAt = 0; ST.jumpedChapter = ''; jumpNext('手动'); };
    b2.onclick = function () { showDiag(JSON.stringify(ST.logs, null, 1)); };
    row2.appendChild(b1); row2.appendChild(b2);
    box.appendChild(row2);

    document.body.appendChild(box);
  }

  var lastPaint = 0;
  function paint(force) {
    if (!IS_TOP) return;
    var now = Date.now();
    if (!force && now - lastPaint < 400) return;
    lastPaint = now;
    ensurePanel();
    if (!statusEl) return;

    var v = ST.video, out = [];
    if (v) {
      out.push('进度 ' + (v.duration ? (v.currentTime / v.duration * 100).toFixed(1) : '0') + '%  ' +
        fmt(v.currentTime) + '/' + fmt(v.duration) + (v.paused ? ' ⏸' : ' ▶') + '  ' + readRate(v).toFixed(2) + 'x');
      var td = taskDone();
      out.push('任务点 ' + (td === true ? '✅已完成' : (td === false ? '未完成' : '读取中')));
    } else {
      out.push('无视频（' + (onQuizPage() ? '测验页' : '其他页') + '）');
    }
    out.push('已跳 ' + ST.totalJumps + ' 次 · 跳过 ' + ST.skippedPages + ' 页');
    out.push('— ' + (ST.verdict || '').slice(0, 48));
    statusEl.textContent = out.join('\n');
  }

  function fmt(t) {
    t = Math.max(0, Math.floor(t || 0));
    return Math.floor(t / 60) + ':' + ('0' + (t % 60)).slice(-2);
  }

  function boot() {
    try { baseHook(window); } catch (e) { }
    try { hookNet(window); } catch (e) { }
    setInterval(tick, 1200);
    setInterval(function () { if (IS_TOP) paint(true); }, 2000);
    setInterval(maybeDialog, 4000);

    // 快捷键 n：自动跳节没触发时手动推一把（README 里承诺过，之前没实现）
    document.addEventListener('keydown', function (e) {
      if (!IS_TOP || !e || e.ctrlKey || e.metaKey || e.altKey) return;
      var t = e.target;
      if (t && t.tagName && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if (t && t.isContentEditable) return;
      if (e.key === 'n' || e.key === 'N' || e.keyCode === 78) {
        ST.lastJumpAt = 0;
        ST.jumpedChapter = '';
        jumpNext('快捷键 n');
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
