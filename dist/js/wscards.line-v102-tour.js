/**
 * line_test_v102 初次使用教學
 * 第一次進入時依序說明：範例卡、快速搜尋、今日售價、價格走勢時間範圍。
 */
(function () {
    var STORAGE_KEY = 'ws-v102-first-tour-seen';
    var STEPS = [
        {
            id: 'sample',
            title: '這是範例卡',
            text: '這頁用來查遊遊亭的卡價與庫存走勢。第一次打開時，畫面上這張是範例卡，還不是你查到的結果。',
            target: function () { return document.getElementById('resultIdentityStrip'); }
        },
        {
            id: 'search',
            title: '用快速搜尋找卡',
            text: '在這裡輸入作品名稱、作品代碼或卡號，例如 PRD/W01-001。不知道卡號時，也可以用下面的作品系列、產品、卡號依序挑選。',
            target: function () { return document.getElementById('market-search-group') || document.getElementById('xxxx'); }
        },
        {
            id: 'price',
            title: '先看今日售價',
            text: '查到卡片後，這裡會顯示今日售價。旁邊的百分比是近 7 日漲跌。',
            target: function () {
                var strip = document.getElementById('resultIdentityStrip');
                return (strip && strip.querySelector('.result-identity-price')) || strip;
            }
        },
        {
            id: 'range',
            title: '調整價格走勢範圍',
            text: '價格走勢預設看近一年，可改成近一個月。滑過折線可看當日價格；12 月 22 日起，同一天可能有 10:00 與 17:00 兩筆。',
            target: function () {
                return document.querySelector('.price-trend-header')
                    || document.querySelector('label[for="priceTimeRange"]')
                    || document.getElementById('priceTimeRange');
            }
        }
    ];

    var active = false;
    var index = 0;
    var root = null;
    var hole = null;
    var card = null;
    var titleEl = null;
    var textEl = null;
    var stepEl = null;
    var nextBtn = null;
    var skipBtn = null;
    var lastFocus = null;
    var startTimer = null;
    var waitStartedAt = 0;

    function hasSeenTour() {
        try {
            return localStorage.getItem(STORAGE_KEY) === 'true';
        } catch (e) {
            return false;
        }
    }

    function markTourSeen() {
        try {
            localStorage.setItem(STORAGE_KEY, 'true');
        } catch (e) { /* ignore */ }
    }

    function isBlockingCoach() {
        return active || (!hasSeenTour() && document.body && document.body.classList.contains('line-price-page'));
    }

    function pageIsReady() {
        return document.documentElement.classList.contains('page-ready');
    }

    function samplePriceReady() {
        var price = document.getElementById('identityCurrentPrice');
        var text = price ? String(price.textContent || '').trim() : '';
        return text !== '' && text !== '--';
    }

    function ensureDom() {
        if (root) return;
        root = document.createElement('div');
        root.className = 'line-tour';
        root.hidden = true;
        root.innerHTML =
            '<div class="line-tour-shade" data-tour-shade></div>' +
            '<div class="line-tour-hole" data-tour-hole hidden></div>' +
            '<div class="line-tour-card" role="dialog" aria-modal="true" aria-labelledby="lineTourTitle" aria-describedby="lineTourText">' +
                '<p class="line-tour-step" id="lineTourStep"></p>' +
                '<h2 class="line-tour-title" id="lineTourTitle"></h2>' +
                '<p class="line-tour-text" id="lineTourText"></p>' +
                '<div class="line-tour-actions">' +
                    '<button type="button" class="line-tour-skip">略過</button>' +
                    '<button type="button" class="line-tour-next">下一步</button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(root);
        hole = root.querySelector('[data-tour-hole]');
        card = root.querySelector('.line-tour-card');
        titleEl = root.querySelector('#lineTourTitle');
        textEl = root.querySelector('#lineTourText');
        stepEl = root.querySelector('#lineTourStep');
        nextBtn = root.querySelector('.line-tour-next');
        skipBtn = root.querySelector('.line-tour-skip');

        nextBtn.addEventListener('click', function () {
            if (index >= STEPS.length - 1) finish(true);
            else showStep(index + 1);
        });
        skipBtn.addEventListener('click', function () { finish(true); });
        root.querySelector('[data-tour-shade]').addEventListener('click', function () {
            // 點遮罩不關閉，避免誤觸；用略過或 Esc
        });
    }

    function visibleTarget(step) {
        var el = step && typeof step.target === 'function' ? step.target() : null;
        if (!el) return null;
        var rect = el.getBoundingClientRect();
        if (rect.width < 2 && rect.height < 2) return null;
        return el;
    }

    function placeCard(targetRect) {
        var margin = 12;
        var gap = 12;
        var cardRect = card.getBoundingClientRect();
        var vw = window.innerWidth;
        var vh = window.innerHeight;
        var top = targetRect.bottom + gap;
        if (top + cardRect.height > vh - margin) {
            top = targetRect.top - gap - cardRect.height;
        }
        if (top < margin) top = margin;
        var left = targetRect.left;
        if (left + cardRect.width > vw - margin) left = vw - margin - cardRect.width;
        if (left < margin) left = margin;
        card.style.top = Math.round(top) + 'px';
        card.style.left = Math.round(left) + 'px';
    }

    function layout() {
        if (!active) return;
        var step = STEPS[index];
        var target = visibleTarget(step);
        if (!target) {
            hole.hidden = true;
            root.classList.add('is-dim-all');
            card.style.top = '18%';
            card.style.left = '50%';
            card.style.transform = 'translateX(-50%)';
            return;
        }
        root.classList.remove('is-dim-all');
        card.style.transform = '';
        var rect = target.getBoundingClientRect();
        var pad = 8;
        var top = Math.max(8, rect.top - pad);
        var left = Math.max(8, rect.left - pad);
        var width = Math.min(window.innerWidth - left - 8, rect.width + pad * 2);
        var height = Math.min(window.innerHeight - top - 8, rect.height + pad * 2);
        hole.hidden = false;
        hole.style.top = Math.round(top) + 'px';
        hole.style.left = Math.round(left) + 'px';
        hole.style.width = Math.round(Math.max(24, width)) + 'px';
        hole.style.height = Math.round(Math.max(24, height)) + 'px';
        placeCard({
            top: top,
            left: left,
            bottom: top + height,
            right: left + width
        });
    }

    function showStep(nextIndex) {
        index = nextIndex;
        var step = STEPS[index];
        stepEl.textContent = (index + 1) + ' / ' + STEPS.length;
        titleEl.textContent = step.title;
        textEl.textContent = step.text;
        nextBtn.textContent = index >= STEPS.length - 1 ? '完成' : '下一步';

        var target = visibleTarget(step);
        if (target && typeof target.scrollIntoView === 'function') {
            target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
        }
        window.requestAnimationFrame(function () {
            layout();
            nextBtn.focus();
        });
    }

    function onKeydown(e) {
        if (!active) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            finish(true);
            return;
        }
        if (e.key !== 'Tab' || !card) return;
        var focusable = [skipBtn, nextBtn];
        var current = focusable.indexOf(document.activeElement);
        if (e.shiftKey) {
            if (current <= 0) {
                e.preventDefault();
                nextBtn.focus();
            }
        } else if (current === focusable.length - 1 || current === -1) {
            e.preventDefault();
            skipBtn.focus();
        }
    }

    function start() {
        if (!document.body.classList.contains('line-price-page')) return;
        ensureDom();
        if (active) {
            showStep(0);
            return;
        }
        active = true;
        lastFocus = document.activeElement;
        if (typeof window.dismissDownloadCoachMark === 'function') {
            window.dismissDownloadCoachMark(false);
        }
        root.hidden = false;
        document.documentElement.classList.add('line-tour-open');
        showStep(0);
    }

    function finish(markSeen) {
        if (!active && root) {
            root.hidden = true;
        }
        active = false;
        if (root) root.hidden = true;
        document.documentElement.classList.remove('line-tour-open');
        if (markSeen) markTourSeen();
        if (lastFocus && typeof lastFocus.focus === 'function') {
            try { lastFocus.focus(); } catch (e) { /* ignore */ }
        }
        if (typeof window.maybeShowDownloadCoachMark === 'function') {
            window.maybeShowDownloadCoachMark();
        }
    }

    function maybeAutoStart() {
        if (hasSeenTour() || active) return;
        if (!pageIsReady()) {
            startTimer = window.setTimeout(maybeAutoStart, 200);
            return;
        }
        if (!waitStartedAt) waitStartedAt = Date.now();
        if (!samplePriceReady() && Date.now() - waitStartedAt < 8000) {
            startTimer = window.setTimeout(maybeAutoStart, 200);
            return;
        }
        startTimer = window.setTimeout(function () { start(); }, 360);
    }

    function bindReplay() {
        var btn = document.getElementById('lineTourReplayBtn');
        if (!btn || btn.dataset.bound === '1') return;
        btn.dataset.bound = '1';
        btn.addEventListener('click', function () {
            if (startTimer) {
                clearTimeout(startTimer);
                startTimer = null;
            }
            start();
        });
    }

    window.LineFirstTour = {
        start: start,
        isBlockingCoach: isBlockingCoach
    };

    window.addEventListener('resize', layout);
    window.addEventListener('scroll', layout, true);
    document.addEventListener('keydown', onKeydown);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
            bindReplay();
            maybeAutoStart();
        });
    } else {
        bindReplay();
        maybeAutoStart();
    }
})();
