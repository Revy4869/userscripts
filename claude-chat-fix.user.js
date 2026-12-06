// ==UserScript==
// @name         Claude チャット欄ずれ防止
// @namespace    local
// @version      15.0
// @description  サイドバーを開閉してもチャット欄が横にも縦にもずれないようにする
// @match        https://claude.ai/*
// @run-at       document-idle
// @grant        none
// @updateURL    https://raw.githubusercontent.com/Revy4869/userscripts/main/claude-chat-fix.user.js
// @downloadURL  https://raw.githubusercontent.com/Revy4869/userscripts/main/claude-chat-fix.user.js
// ==/UserScript==

(() => {
  'use strict';
  const KEY = 'cfix-rail3';
  const LOCK_MS = 500;     // 開閉後にスクロール位置を固定しておく時間
  const rails = {};        // サイドバーを閉じたときの左端（測り方ごと）

  let area = null;         // サイドバーを除いたチャット全体の枠
  let scroller = null;     // 会話のスクロール枠
  let moveEls = [];        // 左へ戻す要素（会話の中身と入力欄）
  let pinEls = [];         // 動かさずに残す要素（右上のボタン）
  let lastScan = 0;
  let prevLeft = null;
  let savedTop = 0;
  let lockUntil = 0;

  const now = () => performance.now();

  // サイドバー：通常のチャットは <nav>、Code の画面は <aside>
  const getSide = () => document.querySelector('nav') ||
    [...document.querySelectorAll('aside')].find(x => x.getBoundingClientRect().left < 50) || null;

  // nav を含む親に当たる直前の要素まで上る
  const climbToArea = (el, nav) => {
    let a = null;
    while (el && el !== document.body && !el.contains(nav)) { a = el; el = el.parentElement; }
    return a;
  };

  const findArea = (nav) => {
    // 画面右側の中央にある要素から探す（入力欄の状態に左右されない）
    const probe = document.elementFromPoint(window.innerWidth - 40, window.innerHeight / 2);
    let a = probe && !nav.contains(probe) ? climbToArea(probe, nav) : null;
    if (a) return a;
    // 予備：見えている入力欄から探す
    let best = null, bw = 0;
    document.querySelectorAll('[contenteditable="true"], textarea').forEach(el => {
      const w = el.getBoundingClientRect().width;
      if (w > bw) { bw = w; best = el; }
    });
    return best ? climbToArea(best, nav) : null;
  };

  // 入力欄まわりの箱（スクロール枠の外にあるとき用）
  const findComposer = () => {
    const r = area.getBoundingClientRect();
    const tops = [];
    const probe = document.elementFromPoint(r.left + r.width / 2, window.innerHeight - 60);
    if (probe) tops.push(probe);
    document.querySelectorAll('[contenteditable="true"], textarea').forEach(el => {
      if (el.getBoundingClientRect().width > 0) tops.push(el);
    });
    const out = new Set();
    tops.forEach(el => {
      if (!area.contains(el) || (scroller && scroller.contains(el))) return;
      let c = el;
      while (c.parentElement && c.parentElement !== area && !c.parentElement.contains(scroller)) c = c.parentElement;
      if (c !== area && !(scroller && c.contains(scroller))) out.add(c);
    });
    return [...out];
  };

  // display: contents の箱は translate が効かないので、その中身に置き換える
  const flat = (els) => [...els].flatMap(el =>
    getComputedStyle(el).display === 'contents' ? flat(el.children) : [el]);

  // 上の帯（ヘッダー）っぽい箱：上端にあって背が低く、横いっぱい
  const isHeader = (el, parent) => {
    const r = el.getBoundingClientRect(), p = parent.getBoundingClientRect();
    return r.height > 0 && r.height < 90 && Math.abs(r.top - p.top) < 5 && r.width > p.width * 0.8;
  };
  // ヘッダー以外の子を返す。子が1つだけならその中へ降りる
  const pickMovers = (el, depth = 0) => {
    const kids = flat(el.children).filter(k => k.getBoundingClientRect().height > 0);
    if (kids.some(k => isHeader(k, el))) return kids.filter(k => !isHeader(k, el));
    if (kids.length === 1 && depth < 8) return pickMovers(kids[0], depth + 1);
    return kids;
  };

  const ro = new ResizeObserver(() => update());
  let lockHref = '';
  const locked = () => now() < lockUntil && location.href === lockHref;
  const startLock = (ms) => { lockUntil = Math.max(lockUntil, now() + ms); lockHref = location.href; };

  // 本来の scrollTop（ページ側の書き換えをブロックしても、自分では動かせるように）
  const TOP = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  const getTop = (el) => TOP.get.call(el);
  const setTop = (el, v) => TOP.set.call(el, v);

  // 開閉中は、ページ側のスクロール命令を無視する → 一瞬動いて戻るのを防ぐ
  const guard = (el) => {
    el.style.overflowAnchor = 'none';
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get() { return getTop(this); },
      set(v) { if (!locked()) setTop(this, v); }
    });
    ['scrollTo', 'scroll', 'scrollBy'].forEach(name => {
      const orig = Element.prototype[name];
      el[name] = function (...a) { if (!locked()) return orig.apply(this, a); };
    });
  };
  const unguard = (el) => {
    delete el.scrollTop; delete el.scrollTo; delete el.scroll; delete el.scrollBy;
    el.style.overflowAnchor = '';
  };

  const onScroll = () => {
    if (locked() && Math.abs(getTop(scroller) - savedTop) > 1) setTop(scroller, savedTop);
  };

  // サイドバー開閉ボタンを押した瞬間から固定を始める（画面が変わる前に）
  document.addEventListener('pointerdown', (e) => {
    const nav = getSide();
    const onToggle = (nav && nav.contains(e.target)) || (e.clientX < 120 && e.clientY < 90);
    if (onToggle && e.target.closest('button')) startLock(LOCK_MS);
  }, true);
  document.addEventListener('keydown', (e) => {
    // ショートカットでの開閉用（Ctrl + . / B）
    if ((e.ctrlKey || e.metaKey) && ['.', 'b', 'B'].includes(e.key)) startLock(LOCK_MS);
  }, true);

  const scan = () => {
    const nav = getSide();
    if (!nav) return;
    const newArea = findArea(nav);
    if (!newArea) return;

    moveEls.forEach(el => { el.style.translate = ''; });
    pinEls.forEach(el => { el.style.translate = ''; });
    moveEls = [];
    pinEls = [];
    if (area !== newArea) { if (area) ro.unobserve(area); ro.observe(newArea); }
    area = newArea;

    const oldScroller = scroller;
    // 画面中央の要素から上にたどって、最初に見つかる縦スクロール枠
    scroller = null;
    const r = area.getBoundingClientRect();
    let s = document.elementFromPoint(r.left + r.width / 2, window.innerHeight / 2);
    while (s && s !== area.parentElement) {
      const oy = getComputedStyle(s).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && s.clientHeight > 200) { scroller = s; break; }
      s = s.parentElement;
    }
    if (oldScroller !== scroller) {
      if (oldScroller) console.log('[チャット欄ずれ防止] スクロール枠が作り直されました');
      if (oldScroller) { oldScroller.removeEventListener('scroll', onScroll); unguard(oldScroller); }
      if (scroller) { scroller.addEventListener('scroll', onScroll, { passive: true }); guard(scroller); }
    }

    if (scroller) {
      moveEls.push(...flat(scroller.children));
      moveEls.push(...flat(findComposer()));
    } else {
      // 新規チャット画面など、会話のスクロール枠がないとき：上の帯以外をまとめて動かす
      moveEls.push(...flat(pickMovers(area)));
    }

    // 右上のボタン（おばけ等）が動かす箱の中にあったら、逆向きに動かしてその場に残す
    const ar = area.getBoundingClientRect();
    for (let x = ar.right - 15; x > ar.right - 400; x -= 15) {
      const hit = document.elementFromPoint(x, ar.top + 28);
      const b = hit && hit.closest('button, a');
      if (b && !pinEls.includes(b) && moveEls.some(m => m !== b && m.contains(b))) pinEls.push(b);
    }
    lastScan = now();
  };

  const update = () => {
    const t = now();
    const broken = !area || !area.isConnected || (scroller && !scroller.isConnected) ||
                   moveEls.some(e => !e.isConnected);
    if (broken || t - lastScan > 1000) scan();
    if (!area) return;

    // 動かす中身の「本来の中心位置」（自分で足したずらしを除いた位置）を測る。
    // サイドバーを閉じたときの中心を覚えておき、開いたときはそこへ戻す。
    // 画面幅の半分からの差で覚えるので、ウィンドウの大きさを変えても狂わない
    let ref = null, rw = 0;
    moveEls.forEach(e => { const w = e.getBoundingClientRect().width; if (w > rw) { rw = w; ref = e; } });
    if (!ref) return;
    const tx = parseFloat(ref.style.translate) || 0;
    const rr = ref.getBoundingClientRect();
    const off = rr.left + rr.width / 2 - tx - window.innerWidth / 2;
    const key = KEY + '-c' + (location.pathname.startsWith('/code') ? '-code' : '');
    if (!(key in rails)) rails[key] = localStorage.getItem(key) === null ? Infinity : Number(localStorage.getItem(key));
    if (off < rails[key]) { rails[key] = off; localStorage.setItem(key, String(off)); }

    // 開閉を検知したら、しばらくスクロール位置を固定
    if (prevLeft !== null && Math.abs(off - prevLeft) > 0.5) {
      startLock(LOCK_MS);
      if (t - lastScan > 50) scan(); // 開閉で中身が差し替わっていても拾い直す
    }
    prevLeft = off;

    const shift = Math.max(0, off - rails[key]);
    // transform ではなく translate を使う（Claude 側の transform を上書きしない）
    const v = shift > 0.5 ? `${-shift}px 0px` : '';
    const pv = shift > 0.5 ? `${shift}px 0px` : '';
    moveEls.forEach(e => { if (e.style.translate !== v) e.style.translate = v; });
    pinEls.forEach(e => { if (e.style.translate !== pv) e.style.translate = pv; });

    if (scroller) {
      if (locked()) {
        if (Math.abs(getTop(scroller) - savedTop) > 1) setTop(scroller, savedTop);
      } else {
        savedTop = getTop(scroller);
      }
    }
  };

  // 開閉でチャット欄が丸ごと作り直されたとき、画面に出る前（DOM が変わった直後）に直す
  new MutationObserver(() => {
    const replaced = !area || !area.isConnected || (scroller && !scroller.isConnected) ||
                     moveEls.some(e => !e.isConnected);
    if (replaced || locked()) update();
  }).observe(document.body, { childList: true, subtree: true });

  const loop = () => { update(); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
})();
