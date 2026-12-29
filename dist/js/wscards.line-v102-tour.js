/**
 * line_test_v102 初次使用教學
 * 第一次進入時依序說明：卡片資訊總覽、快速搜尋、今日售價、價格走勢時間範圍、下載價格統計圖。
 */
(function () {
    var STORAGE_KEY = 'ws-v102-first-tour-v2-seen';
    var STEPS = [
        {
            id: 'sample',
            title: '卡片資訊總覽',
            text: '這裡會顯示目前查詢卡片的基本資訊，包含卡圖、卡片名稱、稀有度與卡號，右側則呈現最新售價及價格變動幅度，讓你快速掌握這張卡的市場行情。',
            target: function () { return document.getElementById('resultIdentityStrip'); }
        },
        {
            id: 'search',
            title: '快速搜尋卡片',
            text: '輸入作品名稱、作品代碼或卡號，即可快速搜尋目標卡片。例如：PRD/W84-001。\n\n如果不確定卡號，也可以透過下方的作品系列、產品及卡號篩選條件，逐步找到想查詢的卡片。',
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
            title: '調整價格走勢',
            subtitle: '切換價格查詢期間',
            text: '點擊「近一年」可切換價格查詢期間，查看不同時間範圍的價格變化。將游標移至折線上的資料點，即可查看該時段的詳細價格。',
            target: function () {
                return document.querySelector('.price-trend-header')
                    || document.querySelector('label[for="priceTimeRange"]')
                    || document.getElementById('priceTimeRange');
            }
        },
        {
            id: 'download',
            title: '下載價格統計圖',
            text: '右下角這個按鈕可以把這張卡的價格統計圖下載成圖片，方便分享。',
            target: function () {
                var btn = document.getElementById('downloadStatsBtn');
                if (btn) return btn;
                return document.getElementById('download-card-tag');
            }
        }
    ];

    var active = false;
    var index = 0;
    var root = null;
    var hole = null;
    var card = null;
    var titleEl = null;
    var subtitleEl = null;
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
                '<p class="line-tour-subtitle" id="lineTourSubtitle" hidden></p>' +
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
        subtitleEl = root.querySelector('#lineTourSubtitle');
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

    function revealDownloadButton() {
        var tag = document.getElementById('download-card-tag');
        var btn = document.getElementById('downloadStatsBtn');
        if (tag) tag.style.display = 'block';
        if (btn) btn.classList.add('visible');
    }

    function restoreDownloadButton() {
        window.dispatchEvent(new Event('scroll'));
    }

    function visibleTarget(step) {
        var el = step && typeof step.target === 'function' ? step.target() : null;
        if (!el) return null;
        var rect = el.getBoundingClientRect();
        if (rect.width < 2 && rect.height < 2) return null;
        return el;
    }

    function viewportBox() {
        var vv = window.visualViewport;
        if (!vv) {
            return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
        }
        return { left: vv.offsetLeft, top: vv.offsetTop, width: vv.width, height: vv.height };
    }

    function placeCard(targetRect) {
        var margin = 12;
        var gap = 12;
        var cardRect = card.getBoundingClientRect();
        var view = viewportBox();
        var w = cardRect.width;
        var h = cardRect.height;
        var holeW = targetRect.right - targetRect.left;
        var below = targetRect.bottom + gap;
        var above = targetRect.top - gap - h;
        var top = below + h <= view.height - margin ? below : above;
        var left = (view.width - w) / 2;

        // 手機維持畫面置中；較寬的畫面讓說明卡貼著標示區
        if (view.width > 640) {
            var targetCenter = targetRect.left + holeW / 2;
            if (holeW >= view.width * 0.7) {
                left = targetCenter - w / 2;
            } else if (holeW >= w) {
                // 標示區內容多半靠左，說明卡對齊其左緣
                left = targetRect.left;
            } else if (targetCenter > view.width / 2) {
                left = targetRect.right - w;
            } else {
                left = targetRect.left;
            }
            // 上下都放不下時，改放在標示區側邊
            if (top < margin) {
                var sideLeft = targetRect.left - gap - w;
                var sideRight = targetRect.right + gap;
                if (targetCenter > view.width / 2 ? sideLeft >= margin : sideRight + w <= view.width - margin) {
                    left = targetCenter > view.width / 2 ? sideLeft : sideRight;
                    top = Math.min(Math.max(margin, targetRect.top), view.height - margin - h);
                }
            }
        }
        left = Math.max(margin, Math.min(left, view.width - margin - w));
        top = Math.max(margin, Math.min(top, view.height - margin - h));
        card.style.top = Math.round(top) + 'px';
        card.style.left = Math.round(left) + 'px';
    }

    function layout() {
        if (!active) return;
        var step = STEPS[index];
        if (step && step.id === 'download') revealDownloadButton();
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
        var view = viewportBox();
        var pad = 8;
        // 固定層對齊可視區域；iPhone 上網址列伸縮時，要扣掉 visualViewport 偏移
        var top = Math.max(8, rect.top - view.top - pad);
        var left = Math.max(8, rect.left - view.left - pad);
        var width = Math.min(view.width - left - 8, rect.width + pad * 2);
        var height = Math.min(view.height - top - 8, rect.height + pad * 2);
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

    function navbarClearance() {
        var header = document.querySelector('.main-header');
        if (!header) return 12;
        var rect = header.getBoundingClientRect();
        return Math.max(12, Math.round(rect.bottom + 8));
    }

    function scrollTargetForTour(target) {
        if (!target) return;
        var rect = target.getBoundingClientRect();
        var cardHeight = card ? card.offsetHeight : 220;
        var viewH = viewportBox().height;
        var topClear = navbarClearance();
        // 目標放在導覽列下方，並盡量留出下方空間給教學卡
        var desiredTop = topClear;
        var roomBelow = viewH - desiredTop - rect.height - cardHeight - 24;
        if (roomBelow < 0) {
            desiredTop = Math.max(8, viewH - cardHeight - rect.height - 20);
        }
        var delta = rect.top - desiredTop;
        if (Math.abs(delta) > 2) {
            window.scrollBy(0, delta);
        }
    }

    function scrollPriceStepIntoView(priceEl) {
        var strip = document.getElementById('resultIdentityStrip') || priceEl;
        if (!strip) return;
        // 第 3 步停在整張卡片資訊：卡圖、卡名與售價一起出現，售價仍是標示目標
        var delta = strip.getBoundingClientRect().top - navbarClearance();
        if (Math.abs(delta) > 2) {
            window.scrollBy(0, delta);
        }
    }

    function settleStepScroll(stepIndex) {
        if (!active || index !== stepIndex) return;
        var step = STEPS[index];
        var target = visibleTarget(step);
        var scrollEl = target;
        if (step && step.id === 'price') {
            scrollEl = document.getElementById('resultIdentityStrip') || target;
        }
        var targetPosition = scrollEl ? window.getComputedStyle(scrollEl).position : '';
        var parentPosition = scrollEl && scrollEl.parentElement ? window.getComputedStyle(scrollEl.parentElement).position : '';
        if (scrollEl && targetPosition !== 'fixed' && parentPosition !== 'fixed') {
            if (step && step.id === 'price') scrollPriceStepIntoView(target);
            else scrollTargetForTour(target);
        }
        layout();
    }

    function showStep(nextIndex) {
        index = nextIndex;
        var step = STEPS[index];
        stepEl.textContent = (index + 1) + ' / ' + STEPS.length;
        titleEl.textContent = step.title;
        if (step.subtitle) {
            subtitleEl.hidden = false;
            subtitleEl.textContent = step.subtitle;
        } else {
            subtitleEl.hidden = true;
            subtitleEl.textContent = '';
        }
        textEl.textContent = step.text;
        nextBtn.textContent = index >= STEPS.length - 1 ? '完成' : '下一步';

        if (step.id === 'download') revealDownloadButton();
        else restoreDownloadButton();

        settleStepScroll(index);
        // 手機捲動時預覽會展開，頁面高度改變後要再對一次位置
        [90, 240, 480].forEach(function (delay) {
            window.setTimeout(function () { settleStepScroll(index); }, delay);
        });
        window.requestAnimationFrame(function () {
            settleStepScroll(index);
            try {
                nextBtn.focus({ preventScroll: true });
            } catch (e) {
                nextBtn.focus();
            }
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
        restoreDownloadButton();
        // 第五步完成後回到頁面頂端，方便接著查自己的卡
        if (index >= STEPS.length - 1) {
            try { window.scrollTo(0, 0); } catch (e) { window.scrollTo(0, 0); }
        }
        if (lastFocus && typeof lastFocus.focus === 'function') {
            try { lastFocus.focus({ preventScroll: true }); } catch (e) {
                try { lastFocus.focus(); } catch (e2) { /* ignore */ }
            }
        }
        // 教學已說明下載按鈕時，不再另外跳出舊的下載提示
        if (markSeen && index >= STEPS.length - 1 && typeof window.dismissDownloadCoachMark === 'function') {
            window.dismissDownloadCoachMark(true);
        } else if (typeof window.maybeShowDownloadCoachMark === 'function') {
            window.maybeShowDownloadCoachMark();
        }
    }

    // 從首頁帶入搜尋字詞時先顯示搜尋結果，教學留到下次進站。
    var arrivedWithSearch = /[?&]q=[^&]+/.test(window.location.search);

    function maybeAutoStart() {
        if (hasSeenTour() || active || arrivedWithSearch) return;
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
        isBlockingCoach: isBlockingCoach,
        isActive: function () { return active; }
    };

    function keepDownloadButtonVisible() {
        if (!active || !STEPS[index] || STEPS[index].id !== 'download') return;
        // 頁面本身會在捲回頂部時藏起下載按鈕；教學第 5 步要等那個處理跑完再強制顯示
        window.setTimeout(function () {
            if (!active || !STEPS[index] || STEPS[index].id !== 'download') return;
            revealDownloadButton();
            layout();
        }, 0);
    }

    window.addEventListener('resize', layout);
    window.addEventListener('scroll', function () {
        layout();
        keepDownloadButtonVisible();
    }, true);
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', layout);
        window.visualViewport.addEventListener('scroll', layout);
    }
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
