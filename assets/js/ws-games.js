/**
 * 支援的卡牌遊戲清單。
 * 首頁標籤、側邊選單與查價頁的遊戲切換都讀這份設定。
 *
 * 新增遊戲：在 GAMES 加一筆。
 * - id：網址參數 ?game= 使用的代號
 * - code / name：選單短名與完整名稱
 * - enabled：是否開放
 * - page：查價頁。與其他遊戲共用同一頁時，該頁會顯示遊戲切換
 * - cardPattern：用來辨識卡號屬於哪個遊戲，依清單順序比對
 * - productPattern：用來辨識產品代號屬於哪個遊戲
 * - seriesGroups：查價頁「作品系列」中屬於這個遊戲的 optgroup id
 * - defaultCard：切換到這個遊戲時先顯示的卡
 * - placeholder：搜尋框提示文字
 */
(function () {
    'use strict';

    var UNIFIED_PAGE = 'line_test_v102.html';

    var GAMES = [
        {
            id: 'ws',
            code: 'WS',
            name: 'Weiss Schwarz',
            enabled: true,
            page: UNIFIED_PAGE,
            cardPattern: /^[A-Za-z0-9]+\s*\/(?![Rr]\d)[A-Za-z0-9]+-[A-Za-z0-9]+$/,
            productPattern: /^[A-Za-z0-9]+\s*\/(?![Rr]\d)[A-Za-z0-9]+$/,
            seriesGroups: ['Weiss', 'Schwarz'],
            defaultCard: 'BD/W54-070SSP',
            placeholder: '作品名稱、作品代碼或卡號（例：PRD/W01-001）'
        },
        {
            id: 'wsr',
            code: 'WSR',
            name: 'Weiss Schwarz Rose',
            enabled: true,
            page: UNIFIED_PAGE,
            cardPattern: /^[A-Za-z0-9]+\s*\/[Rr]\d+-[A-Za-z0-9]+$/,
            productPattern: /^[A-Za-z0-9]+\s*\/[Rr]\d+$/,
            seriesGroups: ['Rose'],
            defaultCard: 'OS01/R01-076SP',
            placeholder: '作品名稱、作品代碼或卡號（例：OS01/R01-076SP）'
        }
    ];

    var script = document.currentScript;
    var root = script && script.src ? script.src.replace(/assets\/js\/ws-games\.js.*$/, '') : new URL('./', location.href).href;

    function enabled() {
        return GAMES.filter(function (game) { return game.enabled; });
    }

    function get(id) {
        var key = String(id || '').toLowerCase();
        var list = enabled();
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === key) return list[i];
        }
        return null;
    }

    function url(game, params) {
        var target = new URL(game.page, root);
        target.searchParams.set('game', game.id);
        Object.keys(params || {}).forEach(function (key) {
            target.searchParams.set(key, params[key]);
        });
        // Keep links on this origin so the site works from any host.
        return target.pathname + target.search;
    }

    function normalizeCard(value) {
        return String(value || '').normalize('NFKC').trim().replace(/\s*([\/-])\s*/g, '$1');
    }

    function forCard(value) {
        var card = normalizeCard(value);
        var list = enabled();
        for (var i = 0; i < list.length; i++) {
            if (list[i].cardPattern && list[i].cardPattern.test(card)) return list[i];
        }
        return null;
    }

    function forProduct(code) {
        var product = String(code || '').split('-')[0].trim();
        var list = enabled();
        for (var i = 0; i < list.length; i++) {
            if (list[i].productPattern && list[i].productPattern.test(product)) return list[i];
        }
        return null;
    }

    function onPage(page) {
        var path = new URL(page, root).pathname;
        return enabled().filter(function (game) {
            return new URL(game.page, root).pathname === path;
        });
    }

    function names() {
        return enabled().map(function (game) { return game.name; }).join('、');
    }

    // Menu entries are rebuilt from the existing 各卡號漲幅趨勢(WS) / (WSR) items.
    var MENU_RE = /^各卡號漲幅趨勢\s*\(.*\)$/;

    function menuLabel(link) {
        var label = link.querySelector('span, p');
        return label && MENU_RE.test(label.textContent.trim()) ? label : null;
    }

    function renderMenu() {
        var links = Array.prototype.filter.call(document.querySelectorAll('a[href]'), menuLabel);
        if (!links.length || links[0].hasAttribute('data-game')) return;

        var first = links[0].closest('li');
        if (!first) return;
        var holder = first.parentNode;
        var alone = holder.children.length === 1 && holder.tagName === 'UL' && holder.classList.contains('nav-treeview');
        var unit = alone ? holder : first;
        var template = unit.cloneNode(true);
        var parent = unit.parentNode;

        var activeGame = null;
        var params = new URLSearchParams(location.search);
        links.forEach(function (link) {
            if (!link.classList.contains('active')) return;
            var code = menuLabel(link).textContent.trim().replace(/^.*\((.*)\)$/, '$1');
            activeGame = code;
        });
        var requested = get(params.get('game'));
        if (activeGame && requested) activeGame = requested.code;

        enabled().forEach(function (game) {
            var item = template.cloneNode(true);
            var link = item.querySelector('a[href]');
            var label = menuLabel(link);
            link.setAttribute('href', url(game));
            link.setAttribute('data-game', game.id);
            link.title = game.name;
            link.classList.toggle('active', activeGame === game.code);
            label.textContent = label.textContent.trim().replace(/\(.*\)$/, '(' + game.code + ')');
            parent.insertBefore(item, unit);
        });

        links.forEach(function (link) {
            var li = link.closest('li');
            var box = alone && li.parentNode.children.length === 1 ? li.parentNode : li;
            box.parentNode.removeChild(box);
        });
    }

    function setActiveMenu(id) {
        document.querySelectorAll('a[data-game].menu-link, a[data-game].nav-link, a[data-game].menuLink').forEach(function (link) {
            link.classList.toggle('active', link.getAttribute('data-game') === id);
        });
    }

    window.WsGames = {
        all: GAMES,
        enabled: enabled,
        get: get,
        url: url,
        normalizeCard: normalizeCard,
        forCard: forCard,
        forProduct: forProduct,
        onPage: onPage,
        names: names,
        renderMenu: renderMenu,
        setActiveMenu: setActiveMenu
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', renderMenu);
    } else {
        renderMenu();
    }
})();
