(function () {
  'use strict';

  var AUTH_HINT_KEY = 'ws-auth-signed-in';
  var AUTH_LABEL_KEY = 'ws-auth-label';
  var AUTH_EMAIL_KEY = 'ws-auth-email';
  var AUTH_PHOTO_KEY = 'ws-auth-photo';
  var THEME_HINT_KEY = 'ws-theme';

  var container = document.querySelector('[data-navbar]');
  if (!container) return;

  var templatePath = container.getAttribute('data-navbar-template') || '/assets/partials/navbar.html';
  var menuOpen = false;
  var currentAuthUser = null;

  function ensureBrandTitleFont() {
    if (document.getElementById('nav-brand-title-font')) return;
    var preconnectGoogle = document.createElement('link');
    preconnectGoogle.rel = 'preconnect';
    preconnectGoogle.href = 'https://fonts.googleapis.com';
    document.head.appendChild(preconnectGoogle);

    var preconnectGstatic = document.createElement('link');
    preconnectGstatic.rel = 'preconnect';
    preconnectGstatic.href = 'https://fonts.gstatic.com';
    preconnectGstatic.crossOrigin = 'anonymous';
    document.head.appendChild(preconnectGstatic);

    var link = document.createElement('link');
    link.id = 'nav-brand-title-font';
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Noto+Serif+TC:wght@500;600&family=Zen+Old+Mincho:wght@500;600&display=swap';
    document.head.appendChild(link);
  }

  function ensureNavbarLayoutStyles() {
    if (document.getElementById('nav-layout-styles')) return;
    ensureBrandTitleFont();
    var style = document.createElement('style');
    style.id = 'nav-layout-styles';
    style.textContent = [
      '.main-header .navbar-title-block{',
      'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);',
      'display:flex;align-items:center;justify-content:center;gap:10px;min-width:0;',
      'margin-left:0!important;pointer-events:none;z-index:1;',
      '}',
      '.main-header .navbar-title-mark{',
      'display:block;width:12px;height:1px;flex-shrink:0;',
      'background:linear-gradient(90deg,transparent,#9a7b45,transparent);',
      'opacity:.85;',
      '}',
      '[data-theme="dark"] .main-header .navbar-title-mark{',
      'background:linear-gradient(90deg,transparent,#c4a46a,transparent);',
      '}',
      '.main-header .navbar-title-text,',
      '#customDrawer .custom-drawer-header .brand-text{',
      'pointer-events:auto;display:inline-flex;align-items:center;gap:0.3em;',
      /* 明朝體＋字間 gap（不用 letter-spacing，避免末字右側多空隙） */
      "font-family:'Zen Old Mincho','Noto Serif TC','Songti TC',serif;",
      'font-size:1.18rem;font-weight:500;letter-spacing:0;',
      'line-height:1;white-space:nowrap;color:#17191d;',
      'animation:navbarTitleIn .7s cubic-bezier(.16,1,.3,1) both;',
      '}',
      '.main-header .navbar-title-char,',
      '#customDrawer .custom-drawer-header .navbar-title-char{flex-shrink:0;}',
      '[data-theme="dark"] .main-header .navbar-title-text,',
      '[data-theme="dark"] #customDrawer .custom-drawer-header .brand-text{color:#efe6d4;}',
      '@keyframes navbarTitleIn{',
      'from{opacity:0;gap:.48em;transform:translateY(2px);}',
      'to{opacity:1;gap:.3em;transform:translateY(0);}',
      '}',
      '@media (prefers-reduced-motion:reduce){',
      '.main-header .navbar-title-text,',
      '#customDrawer .custom-drawer-header .brand-text{animation:none;}',
      '}',
      '@media (max-width:768px){',
      '.main-header .navbar-title-text,',
      '#customDrawer .custom-drawer-header .brand-text{font-size:1.05rem;gap:.22em;}',
      '.main-header .navbar-title-mark,',
      '#customDrawer .custom-drawer-header .navbar-title-mark{width:8px;}',
      '}',
      /* 抽屜表頭與導覽列共用高貴感字體語言 */
      '#customDrawer .custom-drawer-header .brand-link{',
      'display:flex;align-items:center;gap:10px;text-decoration:none;color:inherit;',
      '}',
      '#customDrawer .custom-drawer-header .navbar-title-mark{',
      'display:block;width:12px;height:1px;flex-shrink:0;',
      'background:linear-gradient(90deg,transparent,#9a7b45,transparent);opacity:.85;',
      '}',
      '[data-theme="dark"] #customDrawer .custom-drawer-header .navbar-title-mark{',
      'background:linear-gradient(90deg,transparent,#c4a46a,transparent);',
      '}',
      '#customDrawer .custom-drawer-header .brand-image,',
      '#customDrawer .custom-drawer-header img{display:none!important;}'
    ].join('');
    document.head.appendChild(style);
  }

  function ensureAuthMenuStyles() {
    if (document.getElementById('nav-auth-menu-styles')) return;
    var style = document.createElement('style');
    style.id = 'nav-auth-menu-styles';
    style.textContent = [
      '.nav-auth-menu{position:relative;}',
      '.nav-auth-avatar-btn{padding:0;}',
      '.nav-auth-account-btn{position:relative;overflow:visible;}',
      '.nav-auth-avatar-img{width:28px;height:28px;border-radius:50%;object-fit:cover;display:block;}',
      '.nav-auth-initial{font-size:0.85rem;font-weight:700;line-height:1;letter-spacing:0;}',
      '.nav-auth-guest-icon{display:inline-flex;align-items:center;justify-content:center;line-height:1;}',
      '.nav-auth-guest-icon i{font-size:1rem;}',
      '.nav-auth-unread-dot{',
      'position:absolute;top:2px;right:2px;width:8px;height:8px;',
      'border-radius:50%;background:#e11d48;border:1.5px solid #fff;',
      'z-index:2;pointer-events:none;box-sizing:border-box;',
      '}',
      '[data-theme="dark"] .nav-auth-unread-dot{border-color:#1a1206;}',
      '.nav-auth-unread-dot[hidden]{display:none!important;}',
      '.nav-auth-dropdown{',
      'position:absolute;top:calc(100% + 8px);right:0;min-width:220px;z-index:1100;',
      'padding:8px;border-radius:12px;border:1px solid rgba(10,10,10,.12);',
      'background:#fff;box-shadow:0 12px 28px rgba(0,0,0,.14);',
      '}',
      '[data-theme="dark"] .nav-auth-dropdown{',
      'background:#1a1a1a;border-color:rgba(255,255,255,.14);',
      'box-shadow:0 12px 28px rgba(0,0,0,.45);color:#f3f3f3;',
      '}',
      '.nav-auth-dropdown[hidden]{display:none!important;}',
      '.nav-auth-dropdown-head{',
      'padding:8px 10px 10px;margin-bottom:6px;',
      'border-bottom:1px solid rgba(10,10,10,.08);',
      '}',
      '.nav-auth-dropdown-head[hidden]{display:none!important;}',
      '[data-theme="dark"] .nav-auth-dropdown-head{border-bottom-color:rgba(255,255,255,.1);}',
      '.nav-auth-dropdown-name{font-size:0.92rem;font-weight:700;line-height:1.3;}',
      '.nav-auth-dropdown-email{font-size:0.78rem;opacity:0.7;margin-top:2px;word-break:break-all;}',
      '.nav-auth-dropdown-item{',
      'width:100%;display:flex;align-items:center;gap:10px;',
      'padding:10px 10px;border:0;border-radius:8px;background:transparent;',
      'color:inherit;font-size:0.9rem;text-align:left;cursor:pointer;',
      '}',
      '.nav-auth-dropdown-item[hidden]{display:none!important;}',
      '.nav-auth-dropdown-item:hover{background:rgba(10,10,10,.06);}',
      '[data-theme="dark"] .nav-auth-dropdown-item:hover{background:rgba(255,255,255,.08);}',
      '.nav-auth-dropdown-item i{width:1rem;text-align:center;opacity:0.85;}',
      '.nav-auth-dropdown-danger{color:#b42318;}',
      '[data-theme="dark"] .nav-auth-dropdown-danger{color:#f97066;}'
    ].join('');
    document.head.appendChild(style);
  }

  function loadFeedMessagesModule() {
    if (window.WsFeedMessages) return Promise.resolve(window.WsFeedMessages);
    return new Promise(function (resolve) {
      var existing = document.querySelector('script[data-ws-feed-messages]');
      if (existing) {
        existing.addEventListener('load', function () {
          resolve(window.WsFeedMessages || null);
        });
        existing.addEventListener('error', function () {
          resolve(null);
        });
        return;
      }
      var script = document.createElement('script');
      script.src = '/assets/js/ws-feed-messages.js';
      script.async = true;
      script.setAttribute('data-ws-feed-messages', '1');
      script.onload = function () {
        resolve(window.WsFeedMessages || null);
      };
      script.onerror = function () {
        resolve(null);
      };
      document.head.appendChild(script);
    });
  }

  function syncFeedAuthState(signedIn) {
    loadFeedMessagesModule().then(function (feed) {
      if (!feed) return;
      if (typeof feed.setSignedIn === 'function') feed.setSignedIn(!!signedIn);
      if (typeof feed.load === 'function') feed.load();
      else if (typeof feed.updateBadge === 'function') feed.updateBadge();
    });
  }

  function openFeedMessages() {
    setUserMenuOpen(false);
    loadFeedMessagesModule().then(function (feed) {
      if (!feed || typeof feed.openPanel !== 'function') {
        alert('動態消息暫時無法開啟');
        return;
      }
      var ready = typeof feed.load === 'function' ? feed.load() : Promise.resolve();
      Promise.resolve(ready).then(function () {
        feed.openPanel();
      });
    });
  }

  function applyTheme(theme, button, icon) {
    var dark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    icon.classList.toggle('fa-sun', dark);
    icon.classList.toggle('fa-moon', !dark);
    button.setAttribute('aria-pressed', dark ? 'true' : 'false');
    button.setAttribute('title', dark ? '切換為淺色模式' : '切換為深色模式');
    button.setAttribute('aria-label', dark ? '切換為淺色模式' : '切換為深色模式');
  }

  function resolveThemeHint() {
    var attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') return attr;
    try {
      var saved = localStorage.getItem(THEME_HINT_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (e) {
      // ignore
    }
    return 'light';
  }

  function writeThemeHint(theme) {
    try {
      localStorage.setItem(THEME_HINT_KEY, theme === 'dark' ? 'dark' : 'light');
    } catch (e) {
      // private mode 等略過
    }
  }

  function applyThemeHintToNavbarHtml(html, theme) {
    var dark = theme === 'dark';
    var out = String(html || '');
    out = out.replace(
      /id="navThemeToggleItem"([^>]*)style="display:\s*none;?"/i,
      'id="navThemeToggleItem"$1'
    );
    out = out.replace(
      /(<li[^>]*id="navThemeToggleItem"[^>]*style=")display:\s*none;?([^"]*")/i,
      '$1$2'
    );
    if (dark) {
      out = out.replace(
        /id="themeToggleIcon" class="fas fa-moon"/,
        'id="themeToggleIcon" class="fas fa-sun"'
      );
      out = out.replace(
        /id="themeToggleBtn"([\s\S]*?)title="切換為深色模式"/,
        'id="themeToggleBtn"$1title="切換為淺色模式"'
      );
      out = out.replace(
        /id="themeToggleBtn"([\s\S]*?)aria-label="切換為深色模式"/,
        'id="themeToggleBtn"$1aria-label="切換為淺色模式"'
      );
      out = out.replace(
        /id="themeToggleBtn"([\s\S]*?)aria-pressed="false"/,
        'id="themeToggleBtn"$1aria-pressed="true"'
      );
    }
    return out;
  }

  function dispatchAuthChanged(user) {
    try {
      document.dispatchEvent(new CustomEvent('ws-auth-changed', {
        detail: { user: user || null }
      }));
    } catch (e) {
      // ignore
    }
  }

  function readAuthHint() {
    try {
      if (localStorage.getItem(AUTH_HINT_KEY) !== '1') return null;
      return {
        displayName: localStorage.getItem(AUTH_LABEL_KEY) || '',
        email: localStorage.getItem(AUTH_EMAIL_KEY) || '',
        photoURL: localStorage.getItem(AUTH_PHOTO_KEY) || ''
      };
    } catch (e) {
      return null;
    }
  }

  function writeAuthHint(user) {
    try {
      if (user) {
        localStorage.setItem(AUTH_HINT_KEY, '1');
        localStorage.setItem(
          AUTH_LABEL_KEY,
          user.displayName || user.email || user.uid || ''
        );
        localStorage.setItem(AUTH_EMAIL_KEY, user.email || '');
        localStorage.setItem(AUTH_PHOTO_KEY, user.photoURL || '');
      } else {
        localStorage.removeItem(AUTH_HINT_KEY);
        localStorage.removeItem(AUTH_LABEL_KEY);
        localStorage.removeItem(AUTH_EMAIL_KEY);
        localStorage.removeItem(AUTH_PHOTO_KEY);
      }
    } catch (e) {
      // ignore
    }
  }

  function userInitial(user) {
    var raw = (user && (user.displayName || user.email || user.uid)) || '?';
    var ch = String(raw).trim().charAt(0);
    return ch ? ch.toUpperCase() : '?';
  }

  function setUserMenuOpen(open) {
    menuOpen = !!open;
    var btn = container.querySelector('#navAuthAccountBtn');
    var dropdown = container.querySelector('#navAuthUserDropdown');
    if (btn) btn.setAttribute('aria-expanded', menuOpen ? 'true' : 'false');
    if (dropdown) {
      if (menuOpen) dropdown.removeAttribute('hidden');
      else dropdown.setAttribute('hidden', '');
    }
  }

  function setElHidden(el, hidden) {
    if (!el) return;
    if (hidden) el.setAttribute('hidden', '');
    else el.removeAttribute('hidden');
  }

  function fillAccountMenu(user) {
    var signedIn = !!user;
    var nameEl = container.querySelector('#navAuthDropdownName');
    var emailEl = container.querySelector('#navAuthDropdownEmail');
    var headEl = container.querySelector('#navAuthDropdownHead');
    var avatar = container.querySelector('#navAuthUserAvatar');
    var initial = container.querySelector('#navAuthUserInitial');
    var guestIcon = container.querySelector('#navAuthUserIcon');
    var btn = container.querySelector('#navAuthAccountBtn');
    var btnIn = container.querySelector('#navAuthSignIn');
    var profileBtn = container.querySelector('#navAuthProfileBtn');
    var favoritesBtn = container.querySelector('#navAuthFavoritesBtn');
    var btnOut = container.querySelector('#navAuthSignOut');

    var name = (user && (user.displayName || user.email || user.uid)) || '';
    var email = (user && user.email) || '';
    var photo = (user && user.photoURL) || '';

    if (nameEl) nameEl.textContent = name || '已登入';
    if (emailEl) {
      emailEl.textContent = email;
      emailEl.style.display = email ? '' : 'none';
    }
    setElHidden(headEl, !signedIn);
    setElHidden(btnIn, signedIn);
    setElHidden(profileBtn, !signedIn);
    setElHidden(favoritesBtn, !signedIn);
    setElHidden(btnOut, !signedIn);

    if (btn) {
      if (signedIn) {
        btn.title = name ? ('帳戶選單（' + name + '）') : '帳戶選單';
      } else {
        btn.title = '帳戶選單';
      }
      btn.setAttribute('aria-label', btn.title);
    }

    if (!signedIn) {
      if (avatar) {
        avatar.hidden = true;
        avatar.removeAttribute('src');
      }
      setElHidden(initial, true);
      setElHidden(guestIcon, false);
      return;
    }

    setElHidden(guestIcon, true);
    if (avatar && initial) {
      if (photo) {
        avatar.hidden = false;
        avatar.src = photo;
        avatar.alt = '';
        setElHidden(initial, true);
        avatar.onerror = function () {
          avatar.hidden = true;
          setElHidden(initial, false);
          initial.textContent = userInitial(user);
        };
      } else {
        avatar.hidden = true;
        avatar.removeAttribute('src');
        setElHidden(initial, false);
        initial.textContent = userInitial(user);
      }
    }
  }

  /**
   * @param {object|null} user
   * @param {{ persist?: boolean }} [options]
   */
  function updateAuthUi(user, options) {
    var opts = options || {};
    var persist = opts.persist !== false;
    var signedIn = !!user;
    currentAuthUser = user || null;

    var accountItem = container.querySelector('#navAuthAccountItem');
    if (accountItem) accountItem.style.display = '';

    fillAccountMenu(user);
    if (!signedIn) setUserMenuOpen(false);

    syncFeedAuthState(signedIn);
    if (persist) writeAuthHint(user);
  }

  function applyOptimisticAuthUi() {
    var hint = readAuthHint();
    if (hint) updateAuthUi(hint, { persist: false });
  }

  function openProfile() {
    setUserMenuOpen(false);
    try {
      document.dispatchEvent(new CustomEvent('ws-auth-profile', {
        detail: { user: currentAuthUser || null }
      }));
    } catch (e) {
      // ignore
    }
    window.location.href = '/account.html';
  }

  function openFavorites() {
    setUserMenuOpen(false);
    window.location.href = '/favorites.html';
  }

  function initializeAuth() {
    ensureAuthMenuStyles();

    var btnIn = container.querySelector('#navAuthSignIn');
    var menuBtn = container.querySelector('#navAuthAccountBtn');
    var feedBtn = container.querySelector('#navAuthFeedBtn');
    var profileBtn = container.querySelector('#navAuthProfileBtn');
    var favoritesBtn = container.querySelector('#navAuthFavoritesBtn');
    var btnOut = container.querySelector('#navAuthSignOut');
    var fb = window.WsFirebase;

    if (!menuBtn) return;

    applyOptimisticAuthUi();
    syncFeedAuthState(!!currentAuthUser || !!readAuthHint());

    if (btnIn) {
      btnIn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        setUserMenuOpen(false);
        if (!fb || !fb.ready) {
          alert((fb && fb.reason) || '請先載入 Firebase 設定（assets/js/firebase-config.js）');
          return;
        }
        btnIn.disabled = true;
        fb.signInWithGoogle()
          .catch(function (err) {
            console.error(err);
            alert('登入失敗：' + (err && err.message ? err.message : err));
          })
          .then(function () {
            btnIn.disabled = false;
          });
      });
    }

    if (menuBtn) {
      menuBtn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        setUserMenuOpen(!menuOpen);
      });
    }

    if (feedBtn) {
      feedBtn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        openFeedMessages();
      });
    }

    if (profileBtn) {
      profileBtn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        openProfile();
      });
    }

    if (favoritesBtn) {
      favoritesBtn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        openFavorites();
      });
    }

    if (btnOut) {
      btnOut.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        setUserMenuOpen(false);
        if (!fb || !fb.ready) return;
        fb.signOut().catch(function (err) {
          console.error(err);
          alert('登出失敗：' + (err && err.message ? err.message : err));
        });
      });
    }

    document.addEventListener('click', function (e) {
      if (!menuOpen) return;
      var menuItem = container.querySelector('#navAuthAccountItem');
      if (menuItem && menuItem.contains(e.target)) return;
      setUserMenuOpen(false);
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') setUserMenuOpen(false);
    });

    if (fb && fb.ready && typeof fb.onAuth === 'function') {
      fb.onAuth(function (user) {
        updateAuthUi(user);
        dispatchAuthChanged(user);
      });
    } else if (!readAuthHint()) {
      updateAuthUi(null, { persist: false });
    }
  }

  function initializeNavbar() {
    var button = container.querySelector('#themeToggleBtn');
    var icon = container.querySelector('#themeToggleIcon');
    var themeItem = container.querySelector('#navThemeToggleItem') || (button && button.parentElement);
    if (!button || !icon) return;

    var currentTheme = resolveThemeHint();
    applyTheme(currentTheme, button, icon);
    if (themeItem) themeItem.style.removeProperty('display');

    button.addEventListener('click', function () {
      currentTheme = currentTheme === 'dark' ? 'light' : 'dark';
      applyTheme(currentTheme, button, icon);
      writeThemeHint(currentTheme);
    });
  }

  // 側邊選單的各遊戲查價入口由共用清單產生。
  if (!window.WsGames && !document.querySelector('script[src*="assets/js/ws-games.js"]')) {
    var gamesScript = document.createElement('script');
    gamesScript.src = '/assets/js/ws-games.js';
    gamesScript.async = false;
    document.head.appendChild(gamesScript);
  }

  fetch(templatePath)
    .then(function (response) {
      if (!response.ok) throw new Error('Navbar template request failed: ' + response.status);
      return response.text();
    })
    .then(function (html) {
      var theme = resolveThemeHint();
      ensureNavbarLayoutStyles();
      container.innerHTML = applyThemeHintToNavbarHtml(html, theme);
      initializeNavbar();
      initializeAuth();
    })
    .catch(function (error) {
      console.error(error);
      container.setAttribute('data-navbar-error', 'true');
    });
})();
