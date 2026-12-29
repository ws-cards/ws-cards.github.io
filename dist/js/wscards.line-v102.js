/**
 * 頁面載入完成後執行
 * - 滾動到頂部
 * - 初始化基本設定
 */
window.onload=function(){
    setTimeout(function(){
        window.scrollTo(0, 1);
    }, 100);
    if (window.WsPageLoader) WsPageLoader.mark('boot', '初始化…');
    setFun();  
}

/** 推進全頁載入進度（無 WsPageLoader 時為 no-op） */
function markPageLoad(id, label) {
    if (window.WsPageLoader) WsPageLoader.mark(id, label);
}

// Typeahead 輸入框和下拉選單元素
var $input = $(".typeahead");
var $dropdown = $(".dropdown-menu");


// 全域圖表變數 - 用於正確的圖表銷毀管理
var myChart = null;
var myStockChart = null;

// 圖表線條顏色：深色模式使用淺色系線條以提高可讀性，淺色模式維持原本深藍色
var CHART_LINE_COLOR_LIGHT = '#1e2d5a';
var CHART_LINE_COLOR_DARK = '#8ab4f8';

function isDarkTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
}

function getChartLineColor() {
    return isDarkTheme() ? CHART_LINE_COLOR_DARK : CHART_LINE_COLOR_LIGHT;
}

// 同步原生 UI 的 color-scheme（依賴 <head> 內聯腳本已先設好 data-theme）
function syncDocumentColorScheme() {
    document.documentElement.style.colorScheme = isDarkTheme() ? 'dark' : 'light';
}

// 主題切換時，即時更新畫面上圖表的線條顏色
function refreshChartThemeColors() {
    var color = getChartLineColor();
    [myChart, myStockChart].forEach(function(chart) {
        if (!chart || !chart.data || !chart.data.datasets) return;
        chart.data.datasets.forEach(function(ds) {
            // 只更新折線資料集（bar 類型維持原色）
            if (ds.type && ds.type !== 'line') return;
            ds.borderColor = color;
            ds.backgroundColor = color;
            ds.pointBackgroundColor = color;
            ds.pointBorderColor = color;
        });
        chart.update();
    });
}

syncDocumentColorScheme();

// 監看 <html data-theme> 變化，切換深/淺色模式時重新上色
if (typeof MutationObserver !== 'undefined') {
    (function() {
        var observer = new MutationObserver(function(mutations) {
            for (var i = 0; i < mutations.length; i++) {
                if (mutations[i].attributeName === 'data-theme') {
                    syncDocumentColorScheme();
                    refreshChartThemeColors();
                    break;
                }
            }
        });
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    })();
}

// ====================================================
// 搜尋防抖與鎖定機制
// - _searchDebounceTimer: 名稱搜尋的 debounce timer
// - _isSearching: 搜尋進行中的鎖定旗標
// - _lastSearchedValue: 上次成功觸發搜尋的卡號值（防重複）
// ====================================================
var _searchDebounceTimer = null;
var _cardAutoSearchTimer = null;
var _cardAutoSearchDelayMs = 30000;
var _isSearching = false;
var _searchBusyShowTimer = null;
var _searchBusyShowDelayMs = 200;
var _lastSearchedValue = '';
var _cardDictionary = null; // 暫存卡片字典的陣列
var _dictNameIndex = null; // 卡名 → [卡號…]（由字典建立）
var _currentSetNameIndex = null; // 目前產品卡表：卡名 → [卡號…]
var _currentCardSetPrefix = ''; // 例如 BD/W54，用來優先挑同系列印刷
var _cardtextNamePopoverBound = false;
// cardStandard 下拉選單原生就帶預留 option，options.length 判斷不出載入狀態，需另外追蹤
var _standardWLoaded = false;
var _standardSLoaded = false;
var _standardRLoaded = false;
// 程式化級聯設選器時：略過 changeTitle 自動選第一張／重複打 cardTitle.json
var _programmaticCascade = false;
var _cardTitleDataCache = null;
var _cardTitleFetchPromise = null;

/**
 * 搜尋框旁局部「搜尋中」狀態（非全頁 overlay）
 * true：約 200ms 後才顯示，避免極快路徑閃爍
 * false：立刻隱藏並清掉延遲 timer
 */
function setSearchBusy(isBusy) {
    _isSearching = !!isBusy;

    var group = document.getElementById('market-search-group');
    var busyEl = document.getElementById('market-search-busy');
    var inputEl = document.getElementById('xxxx');

    if (_searchBusyShowTimer) {
        clearTimeout(_searchBusyShowTimer);
        _searchBusyShowTimer = null;
    }

    function applyVisible(visible) {
        if (group) {
            group.classList.toggle('is-busy', visible);
            group.setAttribute('aria-busy', visible ? 'true' : 'false');
        }
        if (inputEl) {
            inputEl.setAttribute('aria-busy', visible ? 'true' : 'false');
        }
        if (busyEl) {
            if (visible) {
                busyEl.hidden = false;
                busyEl.removeAttribute('hidden');
            } else {
                busyEl.hidden = true;
                busyEl.setAttribute('hidden', '');
            }
        }
    }

    if (!_isSearching) {
        applyVisible(false);
        return;
    }

    _searchBusyShowTimer = setTimeout(function() {
        _searchBusyShowTimer = null;
        if (_isSearching) {
            applyVisible(true);
        }
    }, _searchBusyShowDelayMs);
}

// ====================================================
// 統一下拉容器的資料快取
// - _typeaheadSuggestions: 作品/系列建議（來自 typeahead）
// - _cardNameSuggestions:  卡片名稱搜尋結果（來自 cardDictionary）
// ====================================================
var _typeaheadSuggestions = [];
var _cardNameSuggestions = [];
var _typeaheadMatches = [];
var _cardNameMatches = [];
var _typeaheadVisibleCount = 20;
var _cardNameVisibleCount = 30;
var _typeaheadBatchSize = 20;
var _cardNameBatchSize = 30;
// 選取建議後作廢進行中的建議搜尋；不要用「略過下一次 input」旗標，
// 否則選系列後若沒有程式觸發 input，使用者第一個模糊字會被吃掉。
var _suggestionSearchSeq = 0;

function suppressSuggestionsAfterSelect() {
    _suggestionSearchSeq += 1;
    if (_searchDebounceTimer) {
        clearTimeout(_searchDebounceTimer);
        _searchDebounceTimer = null;
    }
}

function refreshSuggestionsForCurrentInput() {
    var value = ($input.val() || '').trim();
    if (!value) return;
    var ta = $input.data('typeahead');
    if (ta && typeof ta.lookup === 'function') ta.lookup();
    searchByCardName(value);
}

// ====================================================
// 圖表時間篩選 - 儲存原始圖表資料
// ====================================================
var _rawPriceLabels = [];
var _rawPriceData = [];
var _rawStockLabels = [];
var _rawStockData = [];
var _statsCardExtra = { pack: '', firstRelease: '' };

function _clearCardAutoSearchTimer() {
    if (_cardAutoSearchTimer) {
        clearTimeout(_cardAutoSearchTimer);
        _cardAutoSearchTimer = null;
    }
}

function _scheduleCardAutoSearch(inputValue) {
    _clearCardAutoSearchTimer();
    _cardAutoSearchTimer = setTimeout(function() {
        _cardAutoSearchTimer = null;
        var currentValue = $input.val().trim();
        if (currentValue === inputValue && !_isSearching && isCardNumberFormat(currentValue) && currentValue !== _lastSearchedValue) {
            console.log('30 秒未手動搜尋，自動搜尋卡號:', currentValue);
            searchByCardNumber(currentValue);
        }
    }, _cardAutoSearchDelayMs);
}

function _handleSearchInputState(inputValue) {
    var value = (inputValue || '').trim();
    var isCardFormat = value && value.length >= 8 && isCardNumberFormat(value);

    if (isCardFormat) {
        _scheduleCardAutoSearch(value);
    } else {
        _clearCardAutoSearchTimer();
    }
}

// 支援外部連結 ?card=BD/W54-070SSP 或 ?cardno=BD_W54-070SSP（底線代表斜線）。
var _hasProcessedUrlCardNumber = false;

function searchCardNumberFromUrl() {
    if (_hasProcessedUrlCardNumber || typeof URLSearchParams === 'undefined') return;
    _hasProcessedUrlCardNumber = true;

    var params = new URLSearchParams(window.location.search);
    var cardNumber = params.get('card') || params.get('cardno');
    if (!cardNumber) return;

    cardNumber = cardNumber.trim().replace(/_/g, '/');
    if (!isCardNumberFormat(cardNumber)) return;

    var inputElement = document.getElementById('xxxx');
    if (inputElement) inputElement.value = cardNumber;
    _handleSearchInputState(cardNumber);
    searchByCardNumber(cardNumber);
}

// ====================================================
// 遊戲切換：清單來自 assets/js/ws-games.js
// ====================================================
var _pageGames = window.WsGames ? WsGames.onPage('line_test_v102.html') : [];
var _activeGame = null;
var _holdScrollForGameSwitch = false;
var _gameSwitchCascade = false;

function pageGame(game) {
    return game && _pageGames.indexOf(game) !== -1 ? game : null;
}

function gameForStandardOption(option) {
    var group = option && option.parentNode;
    if (!group || group.tagName !== 'OPTGROUP' || isCascadePlaceholderValue(option.value)) return null;
    for (var i = 0; i < _pageGames.length; i++) {
        if ((_pageGames[i].seriesGroups || []).indexOf(group.id) !== -1) return _pageGames[i];
    }
    return null;
}

function setActiveGame(game) {
    if (!game || game === _activeGame) return;
    var switched = !!_activeGame;
    _activeGame = game;

    if (switched && window.history && history.replaceState) {
        var here = new URL(location.href);
        var linked = here.searchParams.get('card') || here.searchParams.get('cardno');
        if (linked && WsGames.forProduct(linked.replace(/_/g, '/')) !== game) {
            here.searchParams.delete('card');
            here.searchParams.delete('cardno');
        }
        here.searchParams.set('game', game.id);
        history.replaceState(history.state, '', here.pathname + here.search + here.hash);
    }

    var select = document.getElementById('cardStandard');
    if (select) {
        _pageGames.forEach(function(item) {
            (item.seriesGroups || []).forEach(function(id) {
                var group = document.getElementById(id);
                if (group) group.hidden = item !== game;
            });
        });
        // 換掉遊戲後，前一個遊戲的作品系列不能留在選單上。
        var current = gameForStandardOption(select.options[select.selectedIndex]);
        if (current && current !== game) {
            var placeholder = document.getElementById('notuse');
            if (placeholder) placeholder.selected = true;
        }
        refreshFancySelect(select);
    }

    document.querySelectorAll('#lineGameSwitch [data-game]').forEach(function(link) {
        var on = link.getAttribute('data-game') === game.id;
        link.classList.toggle('is-active', on);
        if (on) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
    });

    var input = document.getElementById('xxxx');
    if (input && game.placeholder) input.placeholder = game.placeholder;
    document.title = '各卡號漲幅趨勢（' + game.code + '）｜WS-Cards 卡片雲';
    WsGames.renderMenu();
    WsGames.setActiveMenu(game.id);
}

function switchGame(game) {
    if (!game || game === _activeGame) return;
    setActiveGame(game);
    if (window.history && history.replaceState) {
        history.replaceState(history.state, '', WsGames.url(game));
    }
    closeMobileSearchOverlay();
    suppressSuggestionsAfterSelect();
    _clearCardAutoSearchTimer();
    $input.val('');
    _lastSearchedValue = '';
    if (game.defaultCard) {
        _holdScrollForGameSwitch = true;
        searchByCardNumber(game.defaultCard);
        _holdScrollForGameSwitch = false;
    } else {
        resetCardNumberWaiting();
        fetchCardTitleData().then(function(data) {
            if (data) populateCardTitleOptions(data, null);
        });
    }
}

function initGameSwitch() {
    var host = document.getElementById('lineGameSwitch');
    if (!host || !_pageGames.length) return;

    var games = WsGames.enabled();
    games.forEach(function(game) {
        var link = document.createElement('a');
        link.className = 'line-game-switch-item';
        link.href = WsGames.url(game);
        link.setAttribute('data-game', game.id);
        link.textContent = game.name;
        if (pageGame(game)) {
            link.addEventListener('click', function(event) {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                if (_isSearching) return;
                switchGame(game);
            });
        }
        host.appendChild(link);
    });
    host.hidden = games.length < 2;

    var params = new URLSearchParams(window.location.search);
    var card = (params.get('card') || params.get('cardno') || '').replace(/_/g, '/');
    setActiveGame(pageGame(card && WsGames.forProduct(card.trim())) || pageGame(WsGames.get(params.get('game'))) || _pageGames[0]);
}

// 作品系列被其他路徑改到別的遊戲時，讓切換鈕跟著同步。
document.getElementById('cardStandard').addEventListener('change', function() {
    var game = gameForStandardOption(this.options[this.selectedIndex]);
    if (game) setActiveGame(game);
});

initGameSwitch();

function openSearchFromUrl(query) {
    var input = document.getElementById('xxxx');
    if (!input || !query) return;
    input.value = query;
    var started = false;
    function reveal() {
        if (started || !document.documentElement.classList.contains('page-ready')) return;
        started = true;
        observer.disconnect();
        setTimeout(function() {
            window.scrollTo(0, 0);
            input.focus({ preventScroll: true });
        }, 400);
    }
    var observer = new MutationObserver(reveal);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    reveal();
}

function showWsAlert(options) {
    var config = options || {};
    var customClass = Object.assign({}, config.customClass || {});
    customClass.popup = 'ws-swal-popup' + (config.toast ? ' ws-swal-toast' : '');
    customClass.confirmButton = 'ws-swal-confirm';
    customClass.cancelButton = 'ws-swal-cancel';
    customClass.denyButton = 'ws-swal-deny';
    config.customClass = customClass;
    return Swal.fire(config);
}

/**
 * 將日期標籤字串解析為 Date 物件
 * 支援格式: YYYYMMDD / YYYY-MM-DD / YYYY/MM/DD
 */
function parseLabelToDate(label) {
    if (typeof label !== 'string') return null;
    if (label.length === 8 && !label.includes('-') && !label.includes('/')) {
        return new Date(label.substring(0, 4), parseInt(label.substring(4, 6), 10) - 1, parseInt(label.substring(6, 8), 10));
    } else if (label.includes('-')) {
        var p = label.split('-');
        if (p.length === 3) return new Date(p[0], parseInt(p[1], 10) - 1, parseInt(p[2], 10));
    } else if (label.includes('/')) {
        var p = label.split('/');
        if (p.length === 3) return new Date(p[0], parseInt(p[1], 10) - 1, parseInt(p[2], 10));
    }
    return null;
}

// 一天兩次更新從這天開始：第一筆 10:00、第二筆 17:00。
// 之前的點仍一天一筆，提示只顯示日期。
var TWICE_DAILY_START_KEY = '20261222';
var TWICE_DAILY_TIMES = ['10:00', '17:00'];

/**
 * 把日期標籤收成 YYYYMMDD，方便比對同一天的多筆資料
 * @param {string} label
 * @returns {string}
 */
function chartDateKey(label) {
    var d = parseLabelToDate(label);
    if (!d || isNaN(d.getTime())) return typeof label === 'string' ? label : '';
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return String(d.getFullYear()) + (m < 10 ? '0' : '') + m + (day < 10 ? '0' : '') + day;
}

/**
 * 提示用完整日期：2026年12月22日
 * @param {string} label
 * @returns {string}
 */
function formatChartFullDate(label) {
    if (typeof label !== 'string') return label || '';
    if (label.length === 8 && label.indexOf('-') < 0 && label.indexOf('/') < 0) {
        return label.substring(0, 4) + '年' + parseInt(label.substring(4, 6), 10) + '月' + parseInt(label.substring(6, 8), 10) + '日';
    }
    if (label.indexOf('-') >= 0) {
        var dashParts = label.split('-');
        if (dashParts.length === 3) {
            return dashParts[0] + '年' + parseInt(dashParts[1], 10) + '月' + parseInt(dashParts[2], 10) + '日';
        }
    }
    if (label.indexOf('/') >= 0) {
        var slashParts = label.split('/');
        if (slashParts.length === 3) {
            return slashParts[0] + '年' + parseInt(slashParts[1], 10) + '月' + parseInt(slashParts[2], 10) + '日';
        }
    }
    return label;
}

/**
 * X 軸用短日期：12/22
 * @param {string} label
 * @returns {string}
 */
function formatChartAxisDate(label) {
    if (typeof label !== 'string') return label;
    if (label.length === 8 && label.indexOf('-') < 0 && label.indexOf('/') < 0) {
        return label.substring(4, 6) + '/' + label.substring(6, 8);
    }
    if (label.indexOf('-') >= 0) {
        var dashParts = label.split('-');
        if (dashParts.length === 3) return dashParts[1] + '/' + dashParts[2];
    }
    if (label.indexOf('/') >= 0) {
        var slashParts = label.split('/');
        if (slashParts.length === 3) return slashParts[1] + '/' + slashParts[2];
    }
    return label;
}

/**
 * 12/22 起，同一天第 1 筆對 10:00、第 2 筆對 17:00。
 * 更早的日期回傳空字串，提示維持只顯示日期。
 * @param {Array} labels
 * @param {number} index
 * @returns {string}
 */
function getTwiceDailyTime(labels, index) {
    if (!labels || index < 0 || index >= labels.length) return '';
    var key = chartDateKey(labels[index]);
    if (!key || key < TWICE_DAILY_START_KEY) return '';
    var occurrence = 0;
    for (var i = 0; i <= index; i++) {
        if (chartDateKey(labels[i]) === key) occurrence++;
    }
    return TWICE_DAILY_TIMES[occurrence - 1] || '';
}

/**
 * 折線圖提示標題。12/22 起加上 10:00 / 17:00。
 * @param {Array} labels
 * @param {number} index
 * @returns {string}
 */
function formatChartTooltipTitle(labels, index) {
    var label = labels && labels[index];
    var dateText = formatChartFullDate(label);
    var timeText = getTwiceDailyTime(labels, index);
    return timeText ? (dateText + ' ' + timeText) : dateText;
}

/**
 * X 軸刻度：同一天只在最後一筆標日期，避免 12/22 連寫兩次。
 * Chart.js 2 的 category tick index 可能是資料索引或已顯示刻度索引，
 * 所以用 labels 對回真正位置。
 * @param {string} value
 * @param {number} index
 * @param {Array} values
 * @param {object} scale
 * @returns {string}
 */
function formatChartAxisTick(value, index, values, scale) {
    var labels = (scale && scale.chart && scale.chart.data && scale.chart.data.labels) || null;
    var dataIndex = -1;
    if (labels && labels.length) {
        // Chart.js 2 category 軸的 index 通常就是資料索引
        if (labels[index] === value || chartDateKey(labels[index]) === chartDateKey(value)) {
            dataIndex = index;
        } else if (values && values.length && values.length !== labels.length) {
            // autoSkip 之後，values 可能只剩畫出來的刻度；用出現次序對回資料索引
            var seen = 0;
            for (var i = 0; i < labels.length; i++) {
                if (labels[i] !== value && chartDateKey(labels[i]) !== chartDateKey(value)) continue;
                if (seen === index) {
                    dataIndex = i;
                    break;
                }
                seen++;
            }
        }
    }
    if (dataIndex < 0) dataIndex = index;
    var key = chartDateKey(value);
    var nextLabel = labels ? labels[dataIndex + 1] : (values ? values[index + 1] : null);
    if (nextLabel != null && chartDateKey(nextLabel) === key) return '';
    return formatChartAxisDate(value);
}

/**
 * 取目前值，以及前一個不同日期的最後一筆有效值。
 * 同日兩更時，「較昨日」才不會比到今天 10:00。
 * @param {Array} labels
 * @param {Array} values
 * @param {function} acceptValue
 * @returns {{current: number, previous: number}|null}
 */
function previousDateComparison(labels, values, acceptValue) {
    if (!labels || !values || labels.length !== values.length || typeof acceptValue !== 'function') {
        return null;
    }
    var lastIndex = -1;
    for (var i = values.length - 1; i >= 0; i--) {
        if (acceptValue(values[i])) {
            lastIndex = i;
            break;
        }
    }
    if (lastIndex < 0) return null;
    var lastKey = chartDateKey(labels[lastIndex]);
    for (var j = lastIndex - 1; j >= 0; j--) {
        if (!acceptValue(values[j])) continue;
        if (chartDateKey(labels[j]) !== lastKey) {
            return {
                current: Number(values[lastIndex]),
                previous: Number(values[j])
            };
        }
    }
    return null;
}

/**
 * 依月數過濾 labels / data，回傳近 N 個月的資料
 * @param {Array} labels
 * @param {Array} data
 * @param {number} months  0 = 全部
 * @returns {{labels: Array, data: Array}}
 */
function filterDataByMonths(labels, data, months) {
    if (!months || months <= 0 || !labels || labels.length === 0) {
        return { labels: labels.slice(), data: data.slice() };
    }
    var cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - months);
    var filteredLabels = [];
    var filteredData = [];
    for (var i = 0; i < labels.length; i++) {
        var d = parseLabelToDate(labels[i]);
        if (d && d >= cutoff) {
            filteredLabels.push(labels[i]);
            filteredData.push(data[i]);
        }
    }
    // 若過濾後無資料（資料較舊），回傳全部
    if (filteredLabels.length === 0) {
        return { labels: labels.slice(), data: data.slice() };
    }
    return { labels: filteredLabels, data: filteredData };
}

/**
 * 更新價格圖表的時間範圍
 * @param {string|number} months
 */
function applyPriceTimeFilter(months) {
    months = parseInt(months, 10);
    if (!myChart) return;
    var filtered = filterDataByMonths(_rawPriceLabels, _rawPriceData, months);
    myChart.data.labels = filtered.labels;
    myChart.data.datasets[0].data = filtered.data;
    myChart.update();
    // 更新 chart-period 文字
    var periodEl = document.getElementById('priceChartPeriod');
    if (periodEl) periodEl.textContent = _periodText(months);
}

/**
 * 更新庫存圖表的時間範圍
 * @param {string|number} months
 */
function applyStockTimeFilter(months) {
    months = parseInt(months, 10);
    if (!myStockChart) return;
    var filtered = filterDataByMonths(_rawStockLabels, _rawStockData, months);
    myStockChart.data.labels = filtered.labels;
    myStockChart.data.datasets[0].data = filtered.data;
    myStockChart.update();
    // 更新 chart-period 文字
    var periodEl = document.getElementById('stockChartPeriod');
    if (periodEl) periodEl.textContent = _periodText(months);
}

function _periodText(months) {
    // 與時間範圍下拉選單用同一組字，避免同一件事有兩種說法
    if (months === 1) return '近一個月';
    if (months === 3) return '近三個月';
    if (months === 6) return '近半年';
    return '近一年';
}

/**
* 初始化 Typeahead 自動完成功能
* - 設定資料來源（作品列表）
* - 配置搜尋行為和顯示選項
*/
$(".typeahead").typeahead({ 
source: [],
minLength:1,          // 最少輸入字數
showHintOnFocus:true, // 焦點時顯示提示
scrollHeight:0,       // 滾動高度
items:'all',          // 顯示所有項目
    matcher: function (item) {
        var it = this.displayText(item);
        var cname=item.cname+"";
        if(cname.indexOf(this.query)>=0){
            return item.name;
        }else if(cname.toLowerCase().indexOf(this.query)>=0){
            return item.name;
        }else if(cname.toLowerCase().indexOf(this.query.toLowerCase())>=0){
            return item.name;
        }
        return ~it.toLowerCase().indexOf(this.query.toLowerCase());
    },
//  displayText: function(item) {
//	return item.name
//  },
fitToElement:true,     // 適應元素寬度
selectOnBlur:false     // 失去焦點時不自動選擇
});

// 作品建議清單以背景方式載入：頁面與卡號搜尋不必等它完成。
var _typeaheadSourceUrl = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/json/wsSeriesSuggestions.json';
function loadTypeaheadSuggestions() {
    fetch(_typeaheadSourceUrl)
        .then(function(response) {
            if (!response.ok) throw new Error('HTTP ' + response.status);
            return response.json();
        })
        .then(function(items) {
            if (!Array.isArray(items)) throw new Error('作品建議資料格式不正確');
            var ta = $input.data('typeahead');
            if (!ta) return;
            ta.source = items;
            ta.options.source = items;
            if ($input.val().trim()) ta.lookup();
        })
        .catch(function(error) {
            console.error('作品建議清單載入失敗:', error);
        });
}
loadTypeaheadSuggestions();
// ====================================================
// 覆寫 typeahead 實例，將原生 .dropdown-menu 導向
// 統一的 cardNameSearchContainer，避免兩個下拉並存
// ====================================================
(function() {
    var ta = $input.data('typeahead');
    if (!ta) return;

    // 覆寫 render：收集匹配結果並交由統一容器渲染
    ta.render = function(items) {
        _typeaheadMatches = Array.isArray(items) ? items : [];
        _typeaheadVisibleCount = _typeaheadBatchSize;
        _typeaheadSuggestions = _typeaheadMatches.slice(0, _typeaheadVisibleCount);
        renderUnifiedSearchContainer();
        // 清空原生 menu，防止空白 ul 顯示
        this.$menu.html('');
        return this;
    };

    // 覆寫 show：不顯示原生 menu，但維持 shown 旗標
    ta.show = function() {
        this.shown = true;
        return this;
    };

    // 覆寫 hide：清除 typeahead 建議並更新統一容器
    // 延遲重繪，避免點「載入更多」時 blur→hide 先銷毀按鈕導致 click 遺失
    ta.hide = function() {
        this.shown = false;
        _typeaheadSuggestions = [];
        _typeaheadMatches = [];
        _typeaheadVisibleCount = _typeaheadBatchSize;
        var self = this;
        setTimeout(function() {
            if (!self.shown) renderUnifiedSearchContainer();
        }, 0);
        return this;
    };
})();

/**
* 處理 Typeahead 選擇和卡號直接輸入
* - 檢測是從下拉選單選擇還是直接輸入卡號
* - 根據不同情況執行對應的搜尋邏輯
*/
function handleInputChange() {
var current = $input.typeahead("getActive");
var inputValue = $input.val().trim();

console.log('Input change detected(inputValue):', inputValue);
console.log('current:',current);
_handleSearchInputState(inputValue);

// 清除任何待執行的 debounce timer（change 事件優先處理）
if (_searchDebounceTimer) {
clearTimeout(_searchDebounceTimer);
_searchDebounceTimer = null;
}

// 如果正在搜尋中，跳過
if (_isSearching) {
console.log('搜尋進行中，跳過 change 事件');
return;
}

if (current) {
// Some item from your model is active!
if (current.name == inputValue) {
  console.log('Typeahead item selected:', current.name);
  changeStandardForSuggest(current.name);
  scrollToFilters();
  //when you chose item
} else {
        console.log('Partial match detected->keep waiting for search click or 30s auto search');
}
} else {
// Nothing is active so it is a new value (or maybe empty value)
// 卡號搜尋交由「搜尋按鈕」或「30 秒後自動搜尋」處理
}
}


// 監聽 change 事件 (失去焦點時觸發)
$input.change(handleInputChange);

/**
* 監聽 input 事件 (即時輸入時觸發)
* - 名稱搜尋維持 debounce 機制
* - 卡號不再 1.2 秒立即搜尋，改為等待手動點擊搜尋
* - 若 30 秒未點擊搜尋，才自動搜尋一次
*/
$input.on('input', function() {
// 每次輸入都清除上一次的 debounce timer
if (_searchDebounceTimer) {
clearTimeout(_searchDebounceTimer);
_searchDebounceTimer = null;
}

var inputValue = $input.val().trim();

_handleSearchInputState(inputValue);

if (inputValue && inputValue.length > 0) {
// 名稱、作品關鍵字、完整卡號都走字典建議（完整卡號需出現精確結果）
_searchDebounceTimer = setTimeout(function() {
    _searchDebounceTimer = null;
    var currentValue = $input.val().trim();
    if (currentValue === inputValue) {
        searchByCardName(inputValue);
    }
}, 500); // 模糊搜尋的反應時間可以設短一點
} else {
    // 空白時隱藏名稱搜尋結果
    hideCardNameSearchResults();
}
});

// ========= 卡片名稱搜尋與浮動視窗模組 =========
function fetchCardDictionary(callback) {
    if (_cardDictionary) {
        if(callback) callback();
        return;
    }
    console.log("正在載入卡片字典...");
    // 呼叫包含卡名與卡號對應的 JSON（GCS）
    // 格式為 [["BD/W54-070", "卡名A"], ...]
    fetch('https://storage.googleapis.com/divine-vehicle-292507.appspot.com/cardDataInfo/cardDictionary/cardDictionary.json')
        .then(response => response.json())
        .then(data => {
            _cardDictionary = data;
            console.log("卡片字典載入成功！共 " + data.length + " 筆");
            if(callback) callback();
        })
        .catch(err => {
            console.error("載入卡片字典失敗", err);
        });
}

// ── 手機搜尋全螢幕 sheet（≤768px）：輸入框 + 建議列放大，可關閉 ──
var _mobileSearchActive = false;
var _ignoreDocClickUntil = 0;
var _MOBILE_SEARCH_MQ = '(max-width: 768px)';

function isMobileSearchViewport() {
    return window.matchMedia && window.matchMedia(_MOBILE_SEARCH_MQ).matches;
}

function ensureMobileSearchOverlay() {
    var overlay = document.getElementById('mobileSearchOverlay');
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'mobileSearchOverlay';
    overlay.className = 'mobile-search-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML =
        '<div class="mobile-search-sheet" role="dialog" aria-modal="true" aria-label="搜尋作品或卡號">' +
        '  <div class="mobile-search-sheet-bar">' +
        '    <button type="button" class="mobile-search-close" aria-label="關閉搜尋">' +
        '      <i class="fas fa-times" aria-hidden="true"></i>' +
        '      <span class="mobile-search-close-label">關閉</span>' +
        '    </button>' +
        '    <div class="mobile-search-sheet-input-slot" id="mobileSearchInputSlot"></div>' +
        '  </div>' +
        '  <div class="mobile-search-sheet-body" id="mobileSearchBodySlot">' +
        '    <p class="mobile-search-hint">輸入作品名稱、系列代碼或卡號</p>' +
        '  </div>' +
        '</div>';
    document.body.appendChild(overlay);
    overlay.querySelector('.mobile-search-close').addEventListener('click', function(e) {
        e.preventDefault();
        e.stopPropagation();
        closeMobileSearchOverlay();
    });
    return overlay;
}

function syncMobileSearchHint() {
    if (!_mobileSearchActive) return;
    var bodySlot = document.getElementById('mobileSearchBodySlot');
    if (!bodySlot) return;
    var searchDiv = document.getElementById('cardNameSearchContainer');
    var showing = searchDiv && searchDiv.style.display !== 'none' && searchDiv.innerHTML.trim();
    var hint = bodySlot.querySelector('.mobile-search-hint');
    if (!hint) {
        hint = document.createElement('p');
        hint.className = 'mobile-search-hint';
        hint.textContent = '輸入作品名稱、系列代碼或卡號';
        bodySlot.insertBefore(hint, bodySlot.firstChild);
    }
    hint.hidden = !!showing;
}

function openMobileSearchOverlay() {
    if (!isMobileSearchViewport() || _mobileSearchActive) return;
    var inputEl = document.getElementById('xxxx');
    if (!inputEl) return;
    var inputGroup = inputEl.closest('.market-search-group') || inputEl.closest('.input-group');
    if (!inputGroup || !inputGroup.parentNode) return;

    var overlay = ensureMobileSearchOverlay();
    var slot = document.getElementById('mobileSearchInputSlot');
    var bodySlot = document.getElementById('mobileSearchBodySlot');
    if (!slot || !bodySlot) return;

    var placeholder = document.createElement('div');
    placeholder.id = 'mobileSearchInputPlaceholder';
    placeholder.className = 'mobile-search-input-placeholder';
    placeholder.setAttribute('aria-hidden', 'true');
    inputGroup.parentNode.insertBefore(placeholder, inputGroup);
    slot.appendChild(inputGroup);

    var searchDiv = document.getElementById('cardNameSearchContainer');
    if (searchDiv) {
        bodySlot.appendChild(searchDiv);
        searchDiv.classList.add('is-mobile-sheet');
        searchDiv.style.top = '';
        searchDiv.style.left = '';
        searchDiv.style.width = '';
        searchDiv.style.maxHeight = '';
        searchDiv.style.position = '';
    }

    overlay.classList.add('is-open');
    overlay.setAttribute('aria-hidden', 'false');
    document.documentElement.classList.add('mobile-search-open');
    document.body.classList.add('mobile-search-open');
    _mobileSearchActive = true;
    // 搬移 input 後同一次 tap 的 click 可能落在 placeholder 上；加長忽略並在開啟後重跑建議
    _ignoreDocClickUntil = Date.now() + 900;
    syncMobileSearchHint();
    // 等 DOM 搬移完成再 focus，避免鍵盤閃爍
    setTimeout(function() {
        if (!_mobileSearchActive) return;
        if (inputEl) inputEl.focus();
        refreshSuggestionsForCurrentInput();
    }, 0);
}

function closeMobileSearchOverlay() {
    if (!_mobileSearchActive) {
        hideCardNameSearchResults();
        return;
    }
    var overlay = document.getElementById('mobileSearchOverlay');
    var placeholder = document.getElementById('mobileSearchInputPlaceholder');
    var slot = document.getElementById('mobileSearchInputSlot');
    var inputGroup = slot && (slot.querySelector('.market-search-group') || slot.querySelector('.input-group'));

    if (placeholder && inputGroup && placeholder.parentNode) {
        placeholder.parentNode.insertBefore(inputGroup, placeholder);
        placeholder.parentNode.removeChild(placeholder);
    } else if (placeholder && placeholder.parentNode) {
        placeholder.parentNode.removeChild(placeholder);
    }

    var searchDiv = document.getElementById('cardNameSearchContainer');
    if (searchDiv) {
        searchDiv.classList.remove('is-mobile-sheet');
        searchDiv.style.position = 'fixed';
        searchDiv.style.zIndex = '99999';
        if (!searchDiv.parentNode || searchDiv.parentNode.id === 'mobileSearchBodySlot') {
            document.body.appendChild(searchDiv);
        }
    }

    if (overlay) {
        overlay.classList.remove('is-open');
        overlay.setAttribute('aria-hidden', 'true');
    }
    document.documentElement.classList.remove('mobile-search-open');
    document.body.classList.remove('mobile-search-open');
    _mobileSearchActive = false;
    hideCardNameSearchResults();
    var restoredInput = document.getElementById('xxxx');
    if (restoredInput) restoredInput.blur();
}

$input.on('focus', function() {
    if (isMobileSearchViewport()) {
        openMobileSearchOverlay(); // 內部會在搬移後 refresh
        return;
    }
    refreshSuggestionsForCurrentInput();
});

// 已 focus 時再點一次不會重觸 focus；用 click 補跑建議
$input.on('click', function() {
    if (isMobileSearchViewport() && !_mobileSearchActive) {
        openMobileSearchOverlay();
        return;
    }
    refreshSuggestionsForCurrentInput();
});

document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && _mobileSearchActive) {
        e.preventDefault();
        closeMobileSearchOverlay();
    }
});

// 點擊建議框外時關閉（手機 sheet 僅點遮罩外／關閉鈕／選取後才關）
document.addEventListener('click', function(e) {
    if (Date.now() < _ignoreDocClickUntil) return;
    if (_mobileSearchActive) {
        var overlay = document.getElementById('mobileSearchOverlay');
        if (overlay && overlay.contains(e.target)) return;
        // 開啟 sheet 時 input 被搬走，同一次點擊可能落在佔位元素上
        if (e.target && (e.target.id === 'mobileSearchInputPlaceholder' ||
            (e.target.closest && e.target.closest('#mobileSearchInputPlaceholder')))) {
            return;
        }
        if (e.target && e.target.closest && e.target.closest('.market-search-group')) return;
        closeMobileSearchOverlay();
        return;
    }
    var searchDiv = document.getElementById('cardNameSearchContainer');
    if (searchDiv && e.target.id !== 'xxxx' && !searchDiv.contains(e.target)) {
        if (e.target.closest && e.target.closest('.market-search-group')) return;
        hideCardNameSearchResults();
    }
});

// scroll / resize 時同步更新浮動面板位置
function _updateCardNameSearchPos() {
    var searchDiv = document.getElementById('cardNameSearchContainer');
    if (!searchDiv || searchDiv.style.display === 'none') return;
    if (_mobileSearchActive) return;
    var inputEl = document.getElementById('xxxx');
    if (!inputEl) return;
    var rect = inputEl.getBoundingClientRect();
    searchDiv.style.top  = (rect.bottom + 2) + 'px';
    searchDiv.style.left = rect.left + 'px';
    searchDiv.style.width = rect.width + 'px';
}
window.addEventListener('scroll', _updateCardNameSearchPos, true);
window.addEventListener('resize', function() {
    if (_mobileSearchActive && !isMobileSearchViewport()) {
        closeMobileSearchOverlay();
        return;
    }
    _updateCardNameSearchPos();
});

function hideCardNameSearchResults() {
    _typeaheadSuggestions = [];
    _cardNameSuggestions = [];
    _typeaheadMatches = [];
    _cardNameMatches = [];
    _typeaheadVisibleCount = _typeaheadBatchSize;
    _cardNameVisibleCount = _cardNameBatchSize;
    var searchDiv = document.getElementById('cardNameSearchContainer');
    if (searchDiv) {
        searchDiv.style.display = 'none';
    }
    syncMobileSearchHint();
}

function searchByCardName(keyword) {
    if (!keyword) {
        _cardNameSuggestions = [];
        _cardNameMatches = [];
        _cardNameVisibleCount = _cardNameBatchSize;
        renderUnifiedSearchContainer();
        return;
    }

    var searchSeq = _suggestionSearchSeq;
    fetchCardDictionary(function() {
        if (!_cardDictionary) return;
        // 選取建議／新輸入已讓這次回調失效
        if (searchSeq !== _suggestionSearchSeq) return;
        
        var lowerKeyword = keyword.toLowerCase();
        // 保留完整比對結果，讓下拉選單能揭露總數並逐批載入。
        _cardNameMatches = _cardDictionary.filter(function(item) {
            return (item[1] && item[1].toLowerCase().includes(lowerKeyword)) || 
                   (item[0] && item[0].toLowerCase().includes(lowerKeyword));
        });
        // 完整／前綴卡號、完全符合卡名排最前，避免精準卡號被模糊結果淹沒
        _cardNameMatches.sort(function(a, b) {
            function rank(item) {
                var no = String(item[0] || '').toLowerCase();
                var name = String(item[1] || '').toLowerCase();
                if (no === lowerKeyword || name === lowerKeyword) return 0;
                if (no.indexOf(lowerKeyword) === 0) return 1;
                if (name.indexOf(lowerKeyword) === 0) return 2;
                return 3;
            }
            var ra = rank(a);
            var rb = rank(b);
            if (ra !== rb) return ra - rb;
            return String(a[0] || '').localeCompare(String(b[0] || ''));
        });
        _cardNameVisibleCount = _cardNameBatchSize;
        _cardNameSuggestions = _cardNameMatches.slice(0, _cardNameVisibleCount);

        // 字典載入可能晚於使用者下一次輸入，不要把舊關鍵字的結果塞回來。
        if ($input.val().trim() === keyword) renderUnifiedSearchContainer();
    });
}

/**
 * 統一下拉容器渲染函式
 * - 上半部：作品/系列建議（_typeaheadSuggestions）
 * - 下半部：卡片名稱搜尋結果（_cardNameSuggestions）
 * 兩者共用同一個 #cardNameSearchContainer，不再出現第二個下拉元素
 */
function renderUnifiedSearchContainer() {
    var inputEl = document.getElementById('xxxx');
    if (!inputEl) return;

    _typeaheadSuggestions = _typeaheadMatches.slice(0, _typeaheadVisibleCount);
    _cardNameSuggestions = _cardNameMatches.slice(0, _cardNameVisibleCount);

    var hasTypeahead = _typeaheadSuggestions.length > 0;
    var hasCards     = _cardNameSuggestions.length > 0;

    if (!hasTypeahead && !hasCards) {
        hideCardNameSearchResults();
        return;
    }

    if (isMobileSearchViewport() && !_mobileSearchActive) {
        openMobileSearchOverlay();
    }

    var searchDiv = document.getElementById('cardNameSearchContainer');
    if (!searchDiv) {
        searchDiv = document.createElement('div');
        searchDiv.id = 'cardNameSearchContainer';
        searchDiv.style.position = 'fixed';
        searchDiv.style.zIndex = '99999';
        searchDiv.style.background = '#fff';
        searchDiv.style.border = '1px solid #ccc';
        searchDiv.style.borderRadius = '0 0 6px 6px';
        searchDiv.style.boxShadow = '0 4px 12px rgba(0,0,0,0.15)';
        searchDiv.style.maxHeight = '360px';
        searchDiv.style.overflowY = 'auto';
        searchDiv.style.display = 'none';
        var bodySlot = document.getElementById('mobileSearchBodySlot');
        if (_mobileSearchActive && bodySlot) {
            bodySlot.appendChild(searchDiv);
            searchDiv.classList.add('is-mobile-sheet');
            searchDiv.style.position = '';
            searchDiv.style.maxHeight = '';
        } else {
            document.body.appendChild(searchDiv);
        }
    } else if (_mobileSearchActive) {
        var bodySlotExisting = document.getElementById('mobileSearchBodySlot');
        if (bodySlotExisting && searchDiv.parentNode !== bodySlotExisting) {
            bodySlotExisting.appendChild(searchDiv);
        }
        searchDiv.classList.add('is-mobile-sheet');
        searchDiv.style.top = '';
        searchDiv.style.left = '';
        searchDiv.style.width = '';
        searchDiv.style.maxHeight = '';
        searchDiv.style.position = '';
    }

    if (!_mobileSearchActive) {
        var rect = inputEl.getBoundingClientRect();
        searchDiv.style.top   = (rect.bottom + 2) + 'px';
        searchDiv.style.left  = rect.left + 'px';
        searchDiv.style.width = rect.width + 'px';
    }

    var html = '';

    // ── 作品/系列區塊（封面列，與卡名直立縮圖區隔） ──
    if (hasTypeahead) {
        html += '<div class="unified-search-section-label unified-search-section-series" role="status" aria-live="polite">作品 / 系列　顯示 ' + _typeaheadSuggestions.length + ' / 共 ' + _typeaheadMatches.length + ' 筆</div>';
        _typeaheadSuggestions.forEach(function(item) {
            var rawName = item.name || '';
            var rawCname = item.cname || '';
            var coverUrls = (typeof resolveSeriesCoverUrls === 'function')
                ? resolveSeriesCoverUrls(item)
                : { primary: '', fallback: '' };
            var safeName = rawName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            var safeCname = rawCname.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            var safeArg = rawName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            // 作品碼徽章：cname 最後一段（如 PRD / AB,KW）
            var codeBadge = '';
            var cnameParts = rawCname.split('|');
            if (cnameParts.length) {
                var lastPart = cnameParts[cnameParts.length - 1].trim();
                if (/^[A-Za-z0-9]{1,6}(\s*,\s*[A-Za-z0-9]{1,6})*$/.test(lastPart)) {
                    codeBadge = lastPart.split(',')[0].trim().toUpperCase();
                }
            }
            var safeBadge = codeBadge.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

            html += '<div class="unified-search-item typeahead-suggest-item series-suggest-item"'
                  + ' onclick="handleTypeaheadItemClick(\'' + safeArg + '\')">';
            html += '<div class="series-suggest-cover" aria-hidden="true">';
            var safePrimary = (coverUrls.primary || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
            var safeFallback = (coverUrls.fallback || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            if (safePrimary) {
                html += '<img class="series-suggest-cover-img" src="' + safePrimary + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"'
                      + ' onerror="if(this.dataset.fb!==\'1\'){this.dataset.fb=\'1\';this.src=\'' + safeFallback + '\';}else{this.classList.add(\'is-broken\');}">';
            }
            if (safeBadge) {
                html += '<span class="series-suggest-badge">' + safeBadge + '</span>';
            }
            html += '</div>';
            html += '<div class="series-suggest-meta">';
            html += '<span class="series-suggest-name" title="' + safeName + '">' + safeName + '</span>';
            if (safeCname) {
                html += '<span class="series-suggest-cname" title="' + safeCname + '">' + safeCname + '</span>';
            }
            html += '</div>';
            html += '</div>';
        });
        if (_typeaheadSuggestions.length < _typeaheadMatches.length) {
            var typeaheadRemaining = _typeaheadMatches.length - _typeaheadSuggestions.length;
            var typeaheadNextBatch = Math.min(_typeaheadBatchSize, typeaheadRemaining);
            html += '<button type="button" class="unified-search-load-more" data-search-source="typeahead" aria-label="載入另外 ' + typeaheadNextBatch + ' 筆作品或系列建議，尚餘 ' + typeaheadRemaining + ' 筆">載入更多作品 / 系列（尚餘 ' + typeaheadRemaining + ' 筆）</button>';
        }
    }

    // ── 卡片名稱區塊 ──
    if (hasCards) {
        html += '<div class="unified-search-section-label unified-search-section-cardname" role="status" aria-live="polite">卡片名稱　顯示 ' + _cardNameSuggestions.length + ' / 共 ' + _cardNameMatches.length + ' 筆</div>';
        _cardNameSuggestions.forEach(function(item) {
            var cardNo   = item[0] || '';
            var cardName = item[1] || '';
            var safeName = cardName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            var safeNo   = cardNo.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            var safeArg  = cardNo.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            var thumbs = (typeof buildCardImageUrls === 'function')
                ? buildCardImageUrls(cardNo)
                : { primary: '', fallback: '' };
            var safePrimary = (thumbs.primary || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
            var safeFallback = (thumbs.fallback || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");

            html += '<div class="unified-search-item card-name-search-item"'
                  + ' onclick="handleCardNameResultClick(\'' + safeArg + '\')">';
            html += '<div class="card-name-search-thumb" aria-hidden="true">';
            if (safePrimary) {
                html += '<img class="card-name-search-thumb-img" src="' + safePrimary + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"'
                      + ' onerror="if(this.dataset.fb!==\'1\'){this.dataset.fb=\'1\';this.src=\'' + safeFallback + '\';}else{this.classList.add(\'is-broken\');}">';
            }
            html += '</div>';
            html += '<div class="card-name-search-meta">';
            html += '<span class="card-name-search-name" title="' + safeName + '">' + safeName + '</span>';
            html += '<span class="card-name-search-no">' + safeNo + '</span>';
            html += '</div>';
            html += '</div>';
        });
        if (_cardNameSuggestions.length < _cardNameMatches.length) {
            var cardNameRemaining = _cardNameMatches.length - _cardNameSuggestions.length;
            var cardNameNextBatch = Math.min(_cardNameBatchSize, cardNameRemaining);
            html += '<button type="button" class="unified-search-load-more" data-search-source="card-name" aria-label="載入另外 ' + cardNameNextBatch + ' 筆卡片名稱結果，尚餘 ' + cardNameRemaining + ' 筆">載入更多卡片名稱（尚餘 ' + cardNameRemaining + ' 筆）</button>';
        }
    }

    searchDiv.innerHTML = html;
    searchDiv.style.display = 'block';
    syncMobileSearchHint();

    searchDiv.querySelectorAll('.unified-search-load-more').forEach(function(button) {
        // 桌面：阻止 mousedown 搶走 input focus，避免 typeahead hide 與 click 競態
        button.addEventListener('mousedown', function(e) { e.preventDefault(); });
        button.addEventListener('click', function(e) {
            e.preventDefault();
            e.stopPropagation();
            var prevScroll = searchDiv.scrollTop;
            var source = this.getAttribute('data-search-source');
            if (source === 'typeahead') {
                _typeaheadVisibleCount += _typeaheadBatchSize;
            } else {
                _cardNameVisibleCount += _cardNameBatchSize;
            }
            renderUnifiedSearchContainer();
            // 維持下拉內捲動位置；勿 scrollIntoView，避免整份清單被拉到最底
            var fresh = document.getElementById('cardNameSearchContainer');
            if (fresh) {
                fresh.scrollTop = prevScroll;
            }
        });
    });
}

// 相容舊呼叫 renderCardNameSearchResults（保留供外部使用）
function renderCardNameSearchResults(results) {
    _cardNameMatches = results || [];
    _cardNameVisibleCount = _cardNameBatchSize;
    _cardNameSuggestions = _cardNameMatches.slice(0, _cardNameVisibleCount);
    renderUnifiedSearchContainer();
}

window.handleTypeaheadItemClick = function(itemName) {
    console.log('選擇作品/系列:', itemName);
    suppressSuggestionsAfterSelect();
    if (_mobileSearchActive) closeMobileSearchOverlay();
    else hideCardNameSearchResults();
    var inputEl = document.getElementById('xxxx');
    if (inputEl) inputEl.value = itemName;
    if (typeof changeStandardForSuggest === 'function') changeStandardForSuggest(itemName);
    if (typeof scrollToFilters === 'function') scrollToFilters();
};

window.handleCardNameResultClick = function(cardNumber) {
    console.log("選擇卡片:", cardNumber);
    suppressSuggestionsAfterSelect();
    if (_mobileSearchActive) closeMobileSearchOverlay();
    else hideCardNameSearchResults();
    var inputEl = document.getElementById('xxxx');
    if (inputEl) {
        inputEl.value = cardNumber;
        // 直接更新自動搜尋計時，避免 dispatch input 又把建議重開
        _handleSearchInputState(cardNumber);
    }
    if (typeof searchByCardNumber === 'function') {
        searchByCardNumber(cardNumber);
    }
};
// ===============================================

/**
* 檢查輸入是否符合卡號格式
* @param {string} input - 輸入的字串
* @returns {boolean} - 是否為卡號格式
*/
function isCardNumberFormat(input) {
// 卡號格式通常為: XXX/XXX-XXX 或類似的組合
// 例如: PRD/W01-001, BD/W54-070SSP, SAO/S26-001, MRd/S111-033
var cardNumberPattern = /^[A-Za-z0-9]+(?:\/[A-Za-z0-9]+)?-[A-Za-z0-9]+[A-Za-z]*$/i;
var result = cardNumberPattern.test(input);
console.log('卡號格式檢查:', input, '結果:', result);
return result;
}

/**
* 根據卡號直接搜尋並設置選擇器
* @param {string} cardNumber - 完整的卡號
*/
function searchByCardNumber(cardNumber) {
try {
// 防止重複搜尋：正在搜尋中 或 與上次搜尋值相同
if (_isSearching) {
  console.log('搜尋進行中，忽略重複請求:', cardNumber);
  return;
}
if (cardNumber === _lastSearchedValue) {
  console.log('與上次搜尋值相同，忽略重複請求:', cardNumber);
  return;
}

console.log('開始解析卡號:', cardNumber);

// 鎖定搜尋狀態（輸入框旁局部 busy）
setSearchBusy(true);
_lastSearchedValue = cardNumber;

// 查詢進度改由畫面 loading 狀態呈現，不再彈右上角 toast

// 拆解卡號
var cardParts = parseCardNumber(cardNumber);
if (!cardParts) {
  console.warn('無法解析卡號格式:', cardNumber);
  showSearchNotification('卡號格式看起來不對，正確格式像 PRD/W01-001。', 'error');
  setSearchBusy(false);
  return;
}

console.log('卡號解析結果:', cardParts);

if (window.WsGames && cardParts.prefix !== cardParts.series) {
  setActiveGame(pageGame(WsGames.forProduct(cardParts.series)));
}

// 根據解析結果設置選擇器
setSelectorsFromCardParts(cardParts);

} catch (error) {
console.error('搜尋卡號時發生錯誤:', error);
showSearchNotification('查詢時發生問題，請再試一次。', 'error');
setSearchBusy(false);
}
}

/**
* 顯示搜尋通知
*
* 只有兩種情況該打斷讀者：查詢進行中、以及查詢失敗。
* 查詢成功不發通知 —— 畫面本身就是答案，且成功後會自動捲到結果。
*
* @param {string} message - 通知訊息
* @param {string} type - 通知類型 ('info', 'error'; 'success' 會被靜音)
*/
function showSearchNotification(message, type = 'info') {
console.log('[搜尋通知]', message);

if (typeof Swal === 'undefined') return;

// 成功不再彈窗，避免一次查詢連續蓋出多個提示
if (type === 'success') {
  Swal.close();
  return;
}

// 查詢中不再顯示右上角 toast，避免打斷搜尋體驗
if (type === 'info') {
  return;
}

showWsAlert({
  icon: type === 'error' ? 'error' : 'info',
  title: type === 'error' ? '查不到這張卡' : '查詢中',
  text: message,
  timer: type === 'error' ? 4000 : 2000,
  showConfirmButton: false,
  toast: true,
  position: 'top-end'
});
}

/**
* 解析卡號各部分
* @param {string} cardNumber - 完整卡號 (例如: PRD/W01-001)
* @returns {object|null} - 解析結果
*/
function parseCardNumber(cardNumber) {
// 卡號格式: PREFIX/SET-NUMBER or SET-NUMBER
// 例如: PRD/W01-001, W103-002 (由於W103一定沒在系列裡面所以會跟原本寫法拋出的結果一樣)
var parts = cardNumber.match(/^([A-Z0-9]+)(?:\/([A-Z0-9]+))?-([A-Z0-9]+[A-Z]*)$/i);

if (!parts) {
return null;
}else{
const hasSlash = !!parts[2];
return {
    prefix: parts[1],           // 例如: PRD or W103
    series: hasSlash ? parts[1] + '/' + parts[2] : parts[1], //例如:PRD/W01  or  W103
    suffix: (parts[2] || parts[1]) + '-' + parts[3], //例如:W01-001 or W103-001
    fullNumber: cardNumber      //例如: PRD/W01-001 or W103-001
};
}
}

/**
* 根據卡號部分設置各個選擇器
* @param {object} cardParts - 解析後的卡號部分
*/
async function setSelectorsFromCardParts(cardParts) {
var holdScroll = _holdScrollForGameSwitch;
_gameSwitchCascade = holdScroll;
_holdScrollForGameSwitch = false;
var revealResults = function() {
  if (!holdScroll) { scrollToResults(); return; }
  window.scrollTo(0, 0);
};
try {
// 每個查不到的環節對讀者來說都是同一件事：這張卡查不到。
// 所以不再播報內部步驟，只在真的失敗時說明原因與下一步。
var notFound = function(target) {
    // 不再跳右上角通知；改在價格／庫存區塊以 overlay 提示（同卡片資料遮罩）
    console.warn('查無遊遊亭價格／庫存資料:', target);
    showChartUnavailable('overlay-2', '無法抓到價格資料');
    showChartUnavailable('overlay-3', '無法抓到庫存資料');
    if (typeof updatePriceSummary === 'function') {
        updatePriceSummary(null);
    }
    setSearchBusy(false);
    setTimeout(function() {
        revealResults();
    }, 200);
};

// 程式化級聯：略過 changeTitle 自動選第一張，避免先載錯卡再載目標卡
_programmaticCascade = true;

var standardSelect = document.getElementById('cardStandard');
var prevStandardValue = standardSelect ? standardSelect.value : '';

// 1. 首先找到並設置 cardStandard
var standardFound = await findAndSetCardStandard(cardParts.prefix);
if (!standardFound) {
  if(cardParts.prefix !== cardParts.series){
    //W103-001 這類的就不會進來
    console.warn('找不到對應的作品標準:', cardParts.prefix);
    notFound(cardParts.fullNumber);
    return;
  }
  // 找不到作品標準時才載入完整 title 清單（後綴搜尋路徑）
  // 有標準時 changeStandard 已負責篩選，勿再呼叫 reGenTitle 搶同一個 XHR
  reGenTitle();
} else {
  var nowStandardValue = standardSelect ? standardSelect.value : '';
  var standardChanged = nowStandardValue !== prevStandardValue;
  // 同系列且未觸發 changeStandard、title 又是空的才補載；已變系列時 change 已跑過，勿再呼叫
  if (!standardChanged) {
    var titleSel = document.getElementById('cardTitle');
    if (!titleSel || titleSel.options.length <= 1) {
      changeStandard();
    }
  }
}
// 等待 cardTitle 選項載入完成
await waitForTitleOptionsLoaded();


// 2. 設置 cardTitle
var titleFound = await findAndSetCardTitle(cardParts.series);
if (!titleFound) {
    if(cardParts.prefix !== cardParts.series){
        console.warn('找不到對應的主題:', cardParts.series);
        notFound(cardParts.fullNumber);
        return;
    }
}

if(titleFound){
    // 等待 cardNumber 選項載入完成
    await waitForNumberOptionsLoaded();

    // 3. 設置 cardNumber
    var numberFound = await findAndSetCardNumber(cardParts.fullNumber);
    if (!numberFound) {
    console.warn('找不到對應的卡號:', cardParts.fullNumber);
    notFound(cardParts.fullNumber);
    return;
    }
}else{
    // 2.5 設置 cardSuffix (主要工作將卡號清單找出並展出)
    var suffixFound = await findAndSetCardSuffix(cardParts.prefix,cardParts.suffix);
    if (!suffixFound) {
        console.warn('後綴找不到對應的卡號:', cardParts.suffix);
        notFound(cardParts.fullNumber);
        return;
    }

    // 3. 根據設置 cardNumber (這邊的fullNumber應該是等同於suffix)
    var numberFound = await findAndSetCardNumberBySuffix(cardParts.fullNumber);
    if (!numberFound) {
        console.warn('找不到對應的卡號:', cardParts.fullNumber);
        notFound(cardParts.fullNumber);
        return;
    }
}

console.log('✓ 卡號搜尋完成:', cardParts.fullNumber);
// 成功時關掉進度提示即可，結果本身就是回饋
showSearchNotification('', 'success');

// 搜尋完成，釋放鎖定
setSearchBusy(false);

// 搜尋成功後平滑滾動到結果區域
setTimeout(() => {
    revealResults();
}, 200); // 延遲一秒讓圖表載入完成	

} catch (error) {
console.error('設置選擇器時發生錯誤:', error);
showSearchNotification('查詢時發生問題，請再試一次。', 'error');
setSearchBusy(false);
} finally {
_programmaticCascade = false;
_gameSwitchCascade = false;
}
}

// API 端點 URL 設定
var requestURLCardPrice = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/json/cardData/BD_W54.json';
var requestURLCardStock = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/cardDataInfo/stockJson/BD_W54.json';
var requestMappingURL = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/json/cardDisplayMapping.json'
var requestURLCardPricebyPreCode = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/json/cardData/';
var requestURLCardStockbyPreCode = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/cardDataInfo/stockJson/';
var requestURLCardTitle = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/json/cardTitle.json';
var standardWURL = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/json/cardStandard_W.json';
var standardSURL = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/json/cardStandard_S.json';
var standardRURL = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/json/cardStandard_R.json';

// XMLHttpRequest 物件
var requestStandardW = new XMLHttpRequest();
var requestStandardS = new XMLHttpRequest();
var requestStandardR = new XMLHttpRequest();
var requestPrice = new XMLHttpRequest();	
var requestStock = new XMLHttpRequest();
var requestTitle = new XMLHttpRequest();	
var requestMapping = new XMLHttpRequest();
var mappingRep;

/**
* 載入卡號顯示對應表
* - 用於處理特殊格式的卡號顯示
*/
requestMapping.open('GET',requestMappingURL);
requestMapping.responseType = 'json';
requestMapping.send();	
requestMapping.onload = function() {
mappingRep = requestMapping.response;		
}			  


/**
 * 級聯篩選：產品／卡號在尚無資料時保持可見但禁用，避免空白洞。
 */
var CASCADE_PLACEHOLDER = {
    titleReady: '選擇產品',
    numberWaiting: '請先選擇產品'
};

function isCascadePlaceholderValue(value) {
    var v = String(value == null ? '' : value).trim();
    return !v || v === '000/000-000' || v === '0';
}

function isCascadePlaceholderText(text) {
    var t = String(text == null ? '' : text).trim();
    return !t
        || t === '選擇主題'
        || t === '選擇產品'
        || t === '選擇卡號'
        || t === CASCADE_PLACEHOLDER.titleReady
        || t === CASCADE_PLACEHOLDER.numberWaiting
        || t === '請先選擇作品系列';
}

function syncCascadeSelectEnabled(selectEl) {
    if (!selectEl) return;
    var hasReal = false;
    for (var i = 0; i < selectEl.options.length; i++) {
        if (!isCascadePlaceholderValue(selectEl.options[i].value)) {
            hasReal = true;
            break;
        }
    }
    selectEl.disabled = !hasReal;
    selectEl.classList.toggle('is-cascade-pending', !hasReal);
    selectEl.setAttribute('aria-disabled', hasReal ? 'false' : 'true');
    // 不再用 visibility 隱藏：禁用態保留版面，避免「空一塊」
    selectEl.style.visibility = 'visible';
    refreshFancySelect(selectEl);
}

/**
 * 程式設定 option.selected 不會觸發 change，FancySelect 外觀不會更新。
 * 統一用此函式選取並派送 change（連動 onchange + FancySelect.refresh）。
 * 若已是該選項則不派送 change，避免跨系列搜尋時重複級聯重載。
 */
function setNativeSelectOption(selectEl, optionEl) {
    if (!selectEl || !optionEl) return false;
    var alreadySelected = selectEl.selectedIndex >= 0 &&
        selectEl.options[selectEl.selectedIndex] === optionEl;
    if (alreadySelected) {
        refreshFancySelect(selectEl);
        return true;
    }
    optionEl.selected = true;
    try {
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (e) {
        var ev = document.createEvent('HTMLEvents');
        ev.initEvent('change', true, false);
        selectEl.dispatchEvent(ev);
    }
    // 雙保險：即使 listener 尚未綁定也強制同步外觀
    refreshFancySelect(selectEl);
    return true;
}

function refreshFancySelect(selectOrId) {
    if (typeof FancySelectModule !== 'undefined' &&
        FancySelectModule &&
        typeof FancySelectModule.refresh === 'function') {
        FancySelectModule.refresh(selectOrId);
    }
}

function suspendFancySelectRefresh(suspended) {
    if (typeof FancySelectModule !== 'undefined' &&
        FancySelectModule &&
        typeof FancySelectModule.suspendRefresh === 'function') {
        FancySelectModule.suspendRefresh(suspended);
    }
}

/**
 * 取得 cardTitle.json（記憶體快取，避免每次換系列都重抓）
 */
function fetchCardTitleData() {
    if (_cardTitleDataCache) {
        return Promise.resolve(_cardTitleDataCache);
    }
    if (_cardTitleFetchPromise) {
        return _cardTitleFetchPromise;
    }
    _cardTitleFetchPromise = new Promise(function(resolve, reject) {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', requestURLCardTitle);
        xhr.responseType = 'json';
        xhr.onload = function() {
            _cardTitleDataCache = xhr.response;
            _cardTitleFetchPromise = null;
            resolve(_cardTitleDataCache);
        };
        xhr.onerror = function() {
            _cardTitleFetchPromise = null;
            reject(new Error('cardTitle.json 載入失敗'));
        };
        xhr.send();
    });
    return _cardTitleFetchPromise;
}

/**
 * 批次填入 cardTitle 選項（DocumentFragment + 暫停 FancySelect 重繪）
 * @param {object} cardsTitle - cardTitle.json
 * @param {string[]|null} filterPrefixes - 僅保留此前綴；null 表示全部
 */
function populateCardTitleOptions(cardsTitle, filterPrefixes, allGames) {
    var selectTitle = document.getElementById('cardTitle');
    if (!selectTitle) return;

    suspendFancySelectRefresh(true);
    try {
        resetCardTitleReady();
        var frag = document.createDocumentFragment();
        for (var key in cardsTitle) {
            if (!Object.prototype.hasOwnProperty.call(cardsTitle, key)) continue;
            var slash = key.indexOf('/');
            var keyStr = slash >= 0 ? key.substr(0, slash) : key;
            if (filterPrefixes && filterPrefixes.length) {
                if (filterPrefixes.indexOf(keyStr) === -1) continue;
            } else if (_activeGame && !allGames) {
                var productGame = WsGames.forProduct(key);
                if (productGame && productGame !== _activeGame) continue;
            }
            var option = document.createElement('option');
            option.setAttribute('value', key);
            option.appendChild(document.createTextNode(cardsTitle[key]));
            frag.appendChild(option);
        }
        selectTitle.appendChild(frag);
        syncCascadeSelectEnabled(selectTitle);
    } finally {
        suspendFancySelectRefresh(false);
        refreshFancySelect(selectTitle);
    }
}

function setCascadePlaceholder(selectEl, value, text) {
    if (!selectEl) return;
    while (selectEl.firstChild) {
        selectEl.removeChild(selectEl.firstChild);
    }
    var option = document.createElement('option');
    option.setAttribute('value', value);
    option.appendChild(document.createTextNode(text));
    selectEl.appendChild(option);
    selectEl.selectedIndex = 0;
    syncCascadeSelectEnabled(selectEl);
}

function resetCardTitleReady() {
    setCascadePlaceholder(
        document.getElementById('cardTitle'),
        '000/000-000',
        CASCADE_PLACEHOLDER.titleReady
    );
}

function resetCardNumberWaiting() {
    setCascadePlaceholder(
        document.getElementById('cardNumber'),
        '000/000-000',
        CASCADE_PLACEHOLDER.numberWaiting
    );
}

/**
* 初始化設定函數
* - 載入作品標準資料 (Weiss、Schwarz、Rose)
* - 載入主題資料
* - 載入預設卡片資料
* - 設置選擇器初始狀態
*/
function setFun(){
//select 設定
var selectStandard = document.getElementById("cardStandard");
selectStandard.length = 1;
selectStandard.options[0].selected = true;	

// 產品可直接選（進站載入全部產品）；卡號等產品有資料再啟用
var selectTitle = document.getElementById("cardTitle");
resetCardTitleReady();
resetCardNumberWaiting();
          
// 載入 Weiss 作品標準
requestStandardW.open('GET', standardWURL);
requestStandardW.responseType = 'json';
requestStandardW.send();

// 載入 Schwarz 作品標準		  
requestStandardS.open('GET', standardSURL);
requestStandardS.responseType = 'json';
requestStandardS.send();

// 載入 Rose 作品標準
requestStandardR.open('GET', standardRURL);
requestStandardR.responseType = 'json';
requestStandardR.send();

/**
 * Weiss 作品標準載入完成後
 * - 填充 Weiss 選項群組
 */			  
requestStandardW.onload = function(){
    var optgroupW = document.getElementById("Weiss");
    var cardsW = requestStandardW.response;
    for(var key in cardsW){	 
        var option = document.createElement("option");
        option.setAttribute("value",cardsW[key]);
        option.setAttribute("id",key);
        option.appendChild(document.createTextNode(key)); 
        optgroupW.appendChild(option);				
    }	
    _standardWLoaded = true;
    markPageLoad('standardW', '作品標準（Weiss）');
}
requestStandardW.onerror = function(){
    _standardWLoaded = true;
    markPageLoad('standardW', '作品標準（Weiss）');
}

/**
 * Schwarz 作品標準載入完成後
 * - 填充 Schwarz 選項群組
 */	
requestStandardS.onload = function(){
    var optgroupS = document.getElementById("Schwarz");				  
    var cardsS = requestStandardS.response;		
    for(var key in cardsS){	 
        var option = document.createElement("option");
        option.setAttribute("value",cardsS[key]);
        option.setAttribute("id",key);	
        option.appendChild(document.createTextNode(key)); 
        optgroupS.appendChild(option);				
    }					
    _standardSLoaded = true;
    markPageLoad('standardS', '作品標準（Schwarz）');
}
requestStandardS.onerror = function(){
    _standardSLoaded = true;
    markPageLoad('standardS', '作品標準（Schwarz）');
}

/**
 * Rose 作品標準載入完成後
 * - 填充 Rose 選項群組
 */
requestStandardR.onload = function(){
    var optgroupR = document.getElementById("Rose");
    var cardsR = requestStandardR.response;
    if (optgroupR && cardsR) {
        for (var key in cardsR) {
            var option = document.createElement("option");
            option.setAttribute("value", cardsR[key]);
            option.setAttribute("id", key);
            option.appendChild(document.createTextNode(key));
            optgroupR.appendChild(option);
        }
    }
    _standardRLoaded = true;
    markPageLoad('standardR', '作品標準（Rose）');
}
requestStandardR.onerror = function(){
    _standardRLoaded = true;
    markPageLoad('standardR', '作品標準（Rose）');
}

// 載入預設價格資料			  
requestPrice.open('GET', requestURLCardPrice);
requestPrice.responseType = 'json';
requestPrice.send();	

requestStock.open('GET', requestURLCardStock);
requestStock.responseType = 'json';
requestStock.send();
          
fetchCardTitleData().then(function(cardsTitle) {
    if (cardsTitle) populateCardTitleOptions(cardsTitle, null);
    markPageLoad('cardTitle', '產品清單就緒');
}).catch(function(err) {
    console.error('初始載入 cardTitle 失敗', err);
    markPageLoad('cardTitle', '產品清單就緒');
});

/**
 * 主題資料載入完成後
 * - 填充主題選擇器（可不先選作品系列）
 * （改走 fetchCardTitleData 快取，見上方）
 */

/**
 * 預設價格資料載入完成後
 * - 顯示預設卡片 (BD/W54-070SSP)
 */	
requestPrice.onload = function(){
    var cards = requestPrice.response;
    getCardData(cards,'BD/W54-070SSP','BD/W54-070SSP');			
    //loadCardData 預設
    loadCardData('BD/W54-070SSP');
    searchCardNumberFromUrl();
    var urlParams = new URLSearchParams(window.location.search);
    var urlQuery = (urlParams.get('q') || '').trim();
    var hasUrlCard = !!(urlParams.get('card') || urlParams.get('cardno'));
    if (!hasUrlCard && _activeGame && _activeGame.defaultCard && _activeGame.defaultCard !== 'BD/W54-070SSP') {
        _holdScrollForGameSwitch = true;
        searchByCardNumber(_activeGame.defaultCard);
        _holdScrollForGameSwitch = false;
    }
    if (!hasUrlCard && urlQuery) {
        if (_isSearching) {
            var waitQuery = setInterval(function() {
                if (_isSearching) return;
                clearInterval(waitQuery);
                openSearchFromUrl(urlQuery);
            }, 100);
        } else {
            openSearchFromUrl(urlQuery);
        }
    }
    markPageLoad('price', '價格資料就緒');
}
requestPrice.onerror = function(){
    markPageLoad('price', '價格資料就緒');
}

/**
 * 預設庫存資料載入完成後
 * - 顯示預設卡片庫存
 */		  
requestStock.onload = function(){
    var cards = requestStock.response;
    getCardStockData(cards,'BD/W54-070SSP','BD/W54-070SSP');
    markPageLoad('stock', '庫存資料就緒');
}
requestStock.onerror = function(){
    markPageLoad('stock', '庫存資料就緒');
}


/**
 * 等待卡片圖片載入完成
 * - 載入完成後隱藏 overlay
 * - 空 src 的 img.complete 常為 true，必須等有 src 再算完成
 */			  
var cardImgTimer = setInterval(function(){
    var img = document.getElementById('cardImg');
    var src = img && (img.getAttribute('src') || img.currentSrc || '');
    if (img && src && img.complete){
        clearInterval(cardImgTimer);
        clearTimeout(cardImgSafety);
        document.getElementById('overlay-1').style.display='none';
        markPageLoad('cardImg', '卡面就緒');
    }
}, 10);
// 卡面逾時保底，避免 src 遲遲未設時卡住全頁 overlay
var cardImgSafety = setTimeout(function(){
    clearInterval(cardImgTimer);
    markPageLoad('cardImg', '卡面就緒');
}, 6000);

if (typeof syncAdvancedFilterButton === 'function') {
    syncAdvancedFilterButton();
}
}

/**
* 作品標準變更處理函數
* - 根據選擇的作品標準篩選可用的主題
* - 重新載入主題選項
*/			
function changeStandard(){
var cardStandard=document.getElementById('cardStandard').value;

// 清空主題選擇器，保留「選擇產品」；卡號先禁用等待
resetCardTitleReady();
resetCardNumberWaiting();

var cardStandardArray = String(cardStandard || '').split(',').map(function(s) {
    return String(s || '').trim();
}).filter(Boolean);

fetchCardTitleData().then(function(cardsTitle) {
    if (!cardsTitle) return;
    // 依作品標準篩選主題（快取命中時幾乎同步完成）
    populateCardTitleOptions(cardsTitle, cardStandardArray);
}).catch(function(err) {
    console.error('載入 cardTitle 失敗', err);
});

changeStandardAfterChangeNumber();			  
}

/**
* 根據建議的作品名稱變更作品標準
* @param {string} productName - 作品名稱
* 
* 用於 Typeahead 選擇後自動設置
*/
function changeStandardForSuggest(productName){
    var opt = document.getElementById(productName);
    var select = document.getElementById('cardStandard');
    if (!opt || !select) {
        console.warn('找不到作品選項，無法同步 FancySelect:', productName);
        return;
    }
    // 派送 change → onchange=changeStandard + FancySelect 外觀同步
    setNativeSelectOption(select, opt);
}	

/**
* 移除標題提示
* - 隱藏 "notuse" 元素
*/
function removeTitle(){			
document.getElementById('notuse').style.display='none';
}				

/**
* 作品標準變更後更新卡號選擇器
* - 清空卡號選擇器
* - 顯示卡號選擇器
* - 添加預設選項
*/
function changeStandardAfterChangeNumber(){
// 換作品系列後卡號尚無資料：保持可見但禁用
resetCardNumberWaiting();

removeTitle();
if (typeof syncAdvancedFilterButton === 'function') {
    clearAdvancedProductCache();
    syncAdvancedFilterButton();
}
}


// ===== 進階選項篩選 =====
var _advProductCache = { titleCode: '', cards: null };
var _advFiltersBound = false;

var ADV_KIND_LABELS = {
    '0': '角色',
    '1': '事件',
    '2': '名場面'
};

function getAdvKindLabel(kind) {
    var key = String(kind);
    return ADV_KIND_LABELS[key] || key;
}

function isProductSelected() {
    var select = document.getElementById('cardTitle');
    if (!select || select.selectedIndex < 0) return false;
    var value = String(select.value || '').trim();
    var text = (select.options[select.selectedIndex] && select.options[select.selectedIndex].text || '').trim();
    if (isCascadePlaceholderValue(value)) return false;
    if (isCascadePlaceholderText(text)) return false;
    return true;
}

function clearAdvancedProductCache() {
    _advProductCache = { titleCode: '', cards: null };
}

function syncAdvancedFilterButton() {
    var btn = document.getElementById('advancedFilterBtn');
    if (!btn) return;
    btn.style.display = isProductSelected() ? '' : 'none';
}

function getSelectedProductTitleCode() {
    var select = document.getElementById('cardTitle');
    if (!select) return '';
    return String(select.value || '').replace('/', '_');
}

function getSelectedProductDisplayName() {
    var select = document.getElementById('cardTitle');
    if (!select || select.selectedIndex < 0) return '';
    return (select.options[select.selectedIndex] && select.options[select.selectedIndex].text) || '';
}

function buildCardImageUrls(cardId) {
    var card_Num = cardId;
    var card_first = card_Num.substr(0, 1);
    var card_second = card_Num.substr(0, card_Num.indexOf('-'));
    card_second = card_second.replace('/', '_');
    var card_third = card_Num.replace('/', '_').replace('-', '_');
    return {
        primary: 'https://imgs.devilfox.net/ws/' + card_second.toLowerCase() + '/' + card_third.toLowerCase() + '.png',
        fallback: 'https://ws-tcg.com/wordpress/wp-content/images/cardlist/' + card_first.toLowerCase() + '/' + card_second.toLowerCase() + '/' + card_third.toLowerCase() + '.png'
    };
}

/** 作品封面：coverImage（站內路徑）或 coverUrl 優先；失敗時 onerror 改走 coverCard 卡圖 */
function resolveSeriesCoverUrls(item) {
    if (!item) return { primary: '', fallback: '' };
    var custom = String(item.coverImage || item.coverUrl || '').trim();
    var fromCard = { primary: '', fallback: '' };
    var coverCard = item.coverCard || '';
    if (coverCard && typeof buildCardImageUrls === 'function') {
        fromCard = buildCardImageUrls(coverCard);
    }
    if (custom) {
        return {
            primary: custom,
            fallback: fromCard.primary || fromCard.fallback || ''
        };
    }
    return fromCard;
}

function fillSelectOptions(selectEl, values, valueMapper) {
    if (!selectEl) return;
    var current = selectEl.value || 'all';
    selectEl.innerHTML = '';
    var allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = '全部';
    selectEl.appendChild(allOpt);
    values.forEach(function(v) {
        var opt = document.createElement('option');
        var mapped = valueMapper ? valueMapper(v) : { value: String(v), label: String(v) };
        opt.value = mapped.value;
        opt.textContent = mapped.label;
        selectEl.appendChild(opt);
    });
    var hasCurrent = Array.prototype.some.call(selectEl.options, function(o) { return o.value === current; });
    selectEl.value = hasCurrent ? current : 'all';
}

function uniqueSorted(values, sorter) {
    var set = {};
    values.forEach(function(v) {
        if (v === undefined || v === null || v === '') return;
        set[String(v)] = v;
    });
    var arr = Object.keys(set).map(function(k) { return set[k]; });
    if (sorter) {
        arr.sort(sorter);
    } else {
        arr.sort(function(a, b) {
            return String(a).localeCompare(String(b), 'zh-Hant', { numeric: true });
        });
    }
    return arr;
}

function populateAdvancedFilterOptions(cards) {
    var raritySelect = document.getElementById('advRarity');
    var colorSelect = document.getElementById('advColor');
    var levelSelect = document.getElementById('advLevel');
    var kindSelect = document.getElementById('advKind');

    fillSelectOptions(raritySelect, uniqueSorted(cards.map(function(c) { return c.rarity || c.cardrare; })));
    fillSelectOptions(colorSelect, uniqueSorted(cards.map(function(c) { return c.color || c.cardcolor; })));
    fillSelectOptions(levelSelect, uniqueSorted(cards.map(function(c) {
        return c.level !== undefined ? c.level : c.cardlevel;
    }), function(a, b) {
        return Number(a) - Number(b);
    }));
    fillSelectOptions(kindSelect, uniqueSorted(cards.map(function(c) {
        return c.kind !== undefined ? c.kind : c.cardkind;
    }), function(a, b) {
        return Number(a) - Number(b);
    }), function(v) {
        return { value: String(v), label: getAdvKindLabel(v) };
    });
}

function applyAdvancedFilters() {
    var strip = document.getElementById('advResultStrip');
    var countEl = document.getElementById('advResultCount');
    var cards = (_advProductCache && _advProductCache.cards) ? _advProductCache.cards : [];

    var rarity = (document.getElementById('advRarity') || {}).value || 'all';
    var color = (document.getElementById('advColor') || {}).value || 'all';
    var level = (document.getElementById('advLevel') || {}).value || 'all';
    var kind = (document.getElementById('advKind') || {}).value || 'all';

    var filtered = cards.filter(function(c) {
        var cRarity = String(c.rarity || c.cardrare || '');
        var cColor = String(c.color || c.cardcolor || '');
        var cLevel = String(c.level !== undefined ? c.level : (c.cardlevel !== undefined ? c.cardlevel : ''));
        var cKind = String(c.kind !== undefined ? c.kind : (c.cardkind !== undefined ? c.cardkind : ''));
        if (rarity !== 'all' && cRarity !== rarity) return false;
        if (color !== 'all' && cColor !== color) return false;
        if (level !== 'all' && cLevel !== level) return false;
        if (kind !== 'all' && cKind !== kind) return false;
        return true;
    });

    if (countEl) {
        countEl.textContent = '結果：' + filtered.length + ' 張';
    }
    if (!strip) return;

    if (!filtered.length) {
        strip.innerHTML = '<div class="adv-result-empty">沒有符合條件的卡片，請放寬上方篩選條件</div>';
        return;
    }

    strip.innerHTML = '';
    filtered.forEach(function(c) {
        var id = c.id || c.cardno || '';
        if (!id) return;
        var urls = buildCardImageUrls(id);
        var rare = c.rarity || c.cardrare || '-';
        var name = c.name || c.cardname || '';

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'adv-result-item';
        btn.setAttribute('data-card-id', id);
        btn.title = name || id;

        var img = document.createElement('img');
        img.alt = id;
        img.loading = 'lazy';
        img.src = urls.primary;
        img.onerror = function() {
            if (urls.fallback && img.src !== urls.fallback) {
                img.src = urls.fallback;
            } else {
                img.onerror = null;
            }
        };

        var meta = document.createElement('div');
        meta.className = 'adv-result-meta';
        meta.innerHTML = '<span class="adv-rare"></span><span class="adv-id"></span>';
        meta.querySelector('.adv-rare').textContent = rare;
        meta.querySelector('.adv-id').textContent = id;

        btn.appendChild(img);
        btn.appendChild(meta);
        btn.addEventListener('click', function() {
            selectAdvancedCard(id);
        });
        strip.appendChild(btn);
    });

    if (!strip.children.length) {
        strip.innerHTML = '<div class="adv-result-empty">沒有符合條件的卡片，請放寬上方篩選條件</div>';
    }
}

function loadProductContentCards(titleCode) {
    if (_advProductCache.titleCode === titleCode && Array.isArray(_advProductCache.cards)) {
        return Promise.resolve(_advProductCache.cards);
    }
    var jsonUrl = 'https://storage.googleapis.com/divine-vehicle-292507.appspot.com/cardDataInfo/content/ws/' + titleCode + '.json';
    return fetch(jsonUrl)
        .then(function(response) {
            if (!response.ok) throw new Error('JSON載入失敗');
            return response.json();
        })
        .then(function(data) {
            var cards = [];
            if (data && data.cards && Array.isArray(data.cards)) {
                cards = data.cards;
            } else if (data && typeof data === 'object') {
                cards = Object.keys(data).filter(function(k) {
                    return k !== 'metadata';
                }).map(function(k) {
                    var item = data[k] || {};
                    if (!item.id) item.id = k;
                    return item;
                });
            }
            _advProductCache = { titleCode: titleCode, cards: cards };
            return cards;
        });
}

function bindAdvancedFilterEvents() {
    if (_advFiltersBound) return;
    _advFiltersBound = true;
    ['advRarity', 'advColor', 'advLevel', 'advKind'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', applyAdvancedFilters);
        }
    });
}

function openAdvancedFilterModal() {
    if (!isProductSelected()) {
        syncAdvancedFilterButton();
        return;
    }

    bindAdvancedFilterEvents();

    var titleCode = getSelectedProductTitleCode();
    var productName = getSelectedProductDisplayName();
    var nameEl = document.getElementById('advProductName');
    if (nameEl) nameEl.textContent = productName;

    var strip = document.getElementById('advResultStrip');
    var countEl = document.getElementById('advResultCount');
    if (strip) strip.innerHTML = '<div class="adv-result-empty">載入卡片資料中…</div>';
    if (countEl) countEl.textContent = '結果：…';

    if (typeof $ !== 'undefined' && $('#advancedFilterModal').modal) {
        $('#advancedFilterModal').modal('show');
    }

    loadProductContentCards(titleCode)
        .then(function(cards) {
            populateAdvancedFilterOptions(cards);
            applyAdvancedFilters();
        })
        .catch(function(err) {
            console.error('載入進階篩選資料失敗:', err);
            clearAdvancedProductCache();
            if (strip) strip.innerHTML = '<div class="adv-result-empty">無法載入此產品的卡片資料，請關閉後重試</div>';
            if (countEl) countEl.textContent = '結果：0 張';
        });
}

function selectAdvancedCard(cardId) {
    if (!cardId) return;

    if (typeof $ !== 'undefined' && $('#advancedFilterModal').modal) {
        $('#advancedFilterModal').modal('hide');
    }

    var inputEl = document.getElementById('xxxx');
    if (inputEl) {
        inputEl.value = cardId;
    }

    // 允許重新搜尋與目前相同的卡號
    _lastSearchedValue = '';
    setSearchBusy(false);

    if (typeof searchByCardNumber === 'function') {
        searchByCardNumber(cardId);
    }
}


/**
* 檢查主題中是否包含指定後綴的卡號
* @param {string} suffix - 卡號後綴 (例如: W01-001)
* @returns {Promise<boolean>} - 是否找到匹配的卡號
* 
* 用於判斷是否需要使用後綴方式搜尋
*/
async function checkTitleOfCardNumberList(suffix){	
 console.log("checkTitleOfCardNumberList");

return new Promise((resolve) => {
    var cardTitle = document.getElementById('cardTitle').value;
    var cardTilteReplaceSpare = cardTitle.replace('/','_');
    console.log(cardTitle+'->'+cardTilteReplaceSpare);
                
    requestPrice.open('GET', requestURLCardPricebyPreCode + cardTilteReplaceSpare +'.json');
    requestPrice.responseType = 'json';
    requestPrice.send();				  
                
    requestPrice.onload = function() {
    var cards = requestPrice.response;
    var found = false;
                
    for(var key in cards){
        //console.log("checkTitleOfCardNumberList - key:"+key);
                    
        if(key.indexOf('/')<0 && key.indexOf('S')==0){
            var cardNumberDisplay = mappingRep[key];
            if(cardNumberDisplay && cardNumberDisplay.includes(suffix)){
                found = true;
                break;
            }
        } else {
            if(key.toLowerCase().includes(suffix.toLowerCase())){
                found = true;
                break;
            }
        }					
    }
                
    console.log("checkTitleOfCardNumberList result:", found);
    resolve(found);
    };
                
    requestPrice.onerror = function() {
    console.error("checkTitleOfCardNumberList request failed");
    resolve(false);
    };
});
}

/**
* 主題變更處理函數
* - 銷毀現有圖表
* - 載入新主題的卡號列表
* - 排序卡號選項
* - 顯示第一個卡號的資料
*/
function changeTitle(){	
window._hasUserModified = true;			
// 先銷毀現有圖表
destroyAllCharts();
        
sortOption();

if (typeof syncAdvancedFilterButton === 'function') {
    clearAdvancedProductCache();
    syncAdvancedFilterButton();
}

// 尚未選到真實產品時，卡號維持禁用佔位
if (!isProductSelected()) {
    resetCardNumberWaiting();
    return;
}

// 設定卡號選擇器：載入前先禁用佔位，避免空洞
var selectPrice = document.getElementById("cardNumber"); 
resetCardNumberWaiting();
          
var cardTitle = document.getElementById('cardTitle').value;	  	
var cardTilteReplaceSpare = cardTitle.replace('/','_');
console.log(cardTitle+'->'+cardTilteReplaceSpare);

// 用獨立 XHR，避免與 changeNumber 搶全域 requestPrice
var titleListReq = new XMLHttpRequest();
titleListReq.open('GET', requestURLCardPricebyPreCode + cardTilteReplaceSpare +'.json');
titleListReq.responseType = 'json';
titleListReq.send();

/**
 * 價格資料載入完成後
 * - 填充卡號選項
 * - 處理特殊格式卡號的顯示
 */
titleListReq.onload = function() {
    var cards = titleListReq.response;
    if (!cards) return;

    suspendFancySelectRefresh(true);
    try {
        while (selectPrice.firstChild) {
            selectPrice.removeChild(selectPrice.firstChild);
        }

        var frag = document.createDocumentFragment();
        for (var key in cards) {
            if (!Object.prototype.hasOwnProperty.call(cards, key)) continue;
            var option = document.createElement('option');
            option.setAttribute('value', key);
            if (key.indexOf('/') < 0 && key.indexOf('S') === 0) {
                // 特殊格式卡號，使用對應表顯示
                option.appendChild(document.createTextNode((mappingRep && mappingRep[key]) || key));
            } else {
                option.appendChild(document.createTextNode(key));
            }
            frag.appendChild(option);
        }
        selectPrice.appendChild(frag);

        //重新排列option
        sortOption();
        syncCascadeSelectEnabled(selectPrice);
    } finally {
        suspendFancySelectRefresh(false);
        refreshFancySelect(selectPrice);
    }

    if (selectPrice.options.length > 0) {
        // 程式化級聯（點搜尋結果／歷史）時不自動選第一張、不預載圖表；
        // 由 findAndSetCardNumber 選目標卡後再 changeNumber，避免雙重請求。
        if (_programmaticCascade) {
            selectPrice.selectedIndex = -1;
            refreshFancySelect(selectPrice);
        } else {
            selectPrice.options[0].selected = true;
            changeNumber();
        }
    }
    if (typeof syncAdvancedFilterButton === 'function') {
        syncAdvancedFilterButton();
    }
};
titleListReq.onerror = function() {
    console.error('載入卡號清單失敗:', cardTilteReplaceSpare);
};
}
                
/**
* 卡號變更處理函數
* - 銷毀現有圖表
* - 顯示載入動畫
* - 載入新卡號的價格和庫存資料
* - 更新卡片資訊
* - 等待圖片載入完成
*/			
function changeNumber(){	
var cardTitle = document.getElementById('cardTitle').value;
var cardTilteReplaceSpare = cardTitle.replace('/','_');
console.log(cardTitle+'->'+cardTilteReplaceSpare);
            
// 先銷毀現有圖表
destroyAllCharts();

// 顯示載入動畫（價格／庫存若先前是「無法抓到」狀態，一併還原 spinner）
document.getElementById('overlay-1').style.display='block';
showChartLoading('overlay-2', '載入價格走勢…');
showChartLoading('overlay-3', '載入庫存走勢…');

var downloadCardTag = document.getElementById('download-card-tag');
if (downloadCardTag) {
    downloadCardTag.style.display = 'none';
}

// 載入價格資料
requestPrice.open('GET', requestURLCardPricebyPreCode + cardTilteReplaceSpare +'.json');
requestPrice.responseType = 'json';
requestPrice.send();

/**
 * 價格資料載入完成後
 * - 繪製價格圖表
 */	
requestPrice.onload = function() {
    var cards = requestPrice.response;
    var cardNumberSelect=document.getElementById('cardNumber');
    var selectedIndex=cardNumberSelect.selectedIndex;
    if (selectedIndex < 0 || !cardNumberSelect.options[selectedIndex]) {
        showChartUnavailable('overlay-2', '無法抓到價格資料');
        return;
    }
    var cardNumberDisplay=cardNumberSelect.options[selectedIndex].text;				  
    var internalCardNumber=cardNumberSelect.options[selectedIndex].value;
    if (!cards || requestPrice.status >= 400) {
        console.warn('價格 JSON 無法取得:', cardTilteReplaceSpare, requestPrice.status);
        showChartUnavailable('overlay-2', '無法抓到價格資料');
        if (typeof updatePriceSummary === 'function') updatePriceSummary(null);
        return;
    }
    getCardData(cards,internalCardNumber,cardNumberDisplay);
}
requestPrice.onerror = function() {
    console.error('價格資料請求失敗:', cardTilteReplaceSpare);
    showChartUnavailable('overlay-2', '無法抓到價格資料');
    if (typeof updatePriceSummary === 'function') updatePriceSummary(null);
};

// 載入庫存資料
requestStock.open('GET', requestURLCardStockbyPreCode + cardTilteReplaceSpare +'.json');
requestStock.responseType = 'json';
requestStock.send();

/**
 * 庫存資料載入完成後
 * - 繪製庫存圖表
 */

requestStock.onload = function() {
  var cards = requestStock.response;
  var cardNumberSelect=document.getElementById('cardNumber');
  var selectedIndex=cardNumberSelect.selectedIndex;
  if (selectedIndex < 0 || !cardNumberSelect.options[selectedIndex]) {
      showChartUnavailable('overlay-3', '無法抓到庫存資料');
      return;
  }
  var cardNumberDisplay=cardNumberSelect.options[selectedIndex].text;				  
  var internalCardNumber=cardNumberSelect.options[selectedIndex].value;
  if (!cards || requestStock.status >= 400) {
      console.warn('庫存 JSON 無法取得:', cardTilteReplaceSpare, requestStock.status);
      showChartUnavailable('overlay-3', '無法抓到庫存資料');
      return;
  }
  getCardStockData(cards,internalCardNumber,cardNumberDisplay);
}
requestStock.onerror = function() {
    console.error('庫存資料請求失敗:', cardTilteReplaceSpare);
    showChartUnavailable('overlay-3', '無法抓到庫存資料');
};				

/**
 * update 卡片資訊
*/
var cardNumberSelect_info = document.getElementById('cardNumber');
var cardNumberValue = cardNumberSelect_info.value;
var cardNumberDisplayText = cardNumberValue;
if (cardNumberSelect_info.selectedIndex >= 0) {
    cardNumberDisplayText = cardNumberSelect_info.options[cardNumberSelect_info.selectedIndex].text || cardNumberValue;
}

if (cardNumberValue && cardNumberValue !== '000/000-000') {
    loadCardData(cardNumberValue);
}


// 卡名還沒載入，先以卡號建立連結；卡名進來後由 loadCardData 再更新一次
if (typeof window.updateExternalSearchLinks === 'function') {
    window.updateExternalSearchLinks(cardNumberValue, '');
}

/**
 * 等待卡片圖片載入完成
 * - 載入完成後隱藏 overlay
 */
var timer = setInterval(function(){
    if (document.getElementById('cardImg').complete){
        clearInterval(timer);
        console.log(document.getElementById('cardImg').complete)
        document.getElementById('overlay-1').style.display='none';	
    }
}, 10);			
}
        

/**
* 繪製價格走勢圖
* @param {object} jsonObj - 包含所有卡片資料的 JSON 物件
* @param {string} internalCardNumber - 內部卡號 (用於索引)
* @param {string} cardNum - 顯示用卡號
* 
* 使用 Chart.js 繪製折線圖
*/			
function getCardData(jsonObj,internalCardNumber,cardNum) {
console.log("進入繪圖區:"+cardNum);
            
            // 1. 先銷毀現有的價格圖表
            if (myChart) {
                console.log('銷毀現有的價格圖表');
                try {
                    myChart.destroy();
                } catch (error) {
                    console.error('銷毀價格圖表時發生錯誤:', error);
                }
                myChart = null;
            }
            
            addPhoto(cardNum);
            var cardInfo = jsonObj && jsonObj[internalCardNumber];
            if (!cardInfo) {
                console.warn('查無此卡價格資料:', internalCardNumber);
                _rawPriceLabels = [];
                _rawPriceData = [];
                if (typeof updatePriceSummary === 'function') updatePriceSummary(null);
                showChartUnavailable('overlay-2', '無法抓到價格資料');
                return;
            }
            var cardPriceUpDate=cardInfo['upddate'];
            var cardData=cardInfo['cardPrice'];

            // 儲存原始資料供時間篩選使用
            _rawPriceLabels = cardPriceUpDate ? cardPriceUpDate.slice() : [];
            _rawPriceData = cardData ? cardData.slice() : [];

            // 重設價格圖表時間選單為預設值（一年內）
            var priceTimeSelect = document.getElementById('priceTimeRange');
            if (priceTimeSelect) priceTimeSelect.value = '12';
            
            // 2. 清理並重新獲取 canvas 元素
            const canvas = document.getElementById('myChart');
            if (canvas) {
                // 清理 canvas 的事件監聽器和上下文
                const newCanvas = canvas.cloneNode(true);
                canvas.parentNode.replaceChild(newCanvas, canvas);
            }
            
            // 3. 重新獲取清理後的 canvas
            const cleanCanvas = document.getElementById('myChart');
            const ctx = cleanCanvas.getContext('2d');
            
            // 4. 創建新的圖表實例
            myChart = new Chart(ctx, {
                responsive: true,
                // The type of chart we want to create
                type: 'line',

                // The data for our dataset
                data: {
                    labels: cardPriceUpDate,
                    datasets: [{
                        label: '日圓',
                        fill: false,
                        borderColor: getChartLineColor(),
                        backgroundColor: getChartLineColor(),
                        pointBackgroundColor: getChartLineColor(),
                        pointBorderColor: getChartLineColor(),
                        pointRadius: 3,
                        pointHoverRadius: 6,
                        borderWidth: 2,
                        data: cardData,
                        tension: 0.3
                    }],
                },
                // Configuration options go here
                options: {
                legend: {
                    display: true,
                    align: 'start',
                    labels: {
                        fontColor: '#555',
                        fontSize: 12,
                        usePointStyle: true,
                        boxWidth: 8
                    }
                },
                tooltips: {
                    mode: 'index',
                    intersect: false,
                    backgroundColor: 'rgba(255,255,255,0.95)',
                    titleFontColor: '#333',
                    bodyFontColor: '#333',
                    borderColor: '#e0e0e0',
                    borderWidth: 1,
                    callbacks: {
                        title: function(tooltipItem, data) {
                            return formatChartTooltipTitle(data.labels, tooltipItem[0].index);
                        },
                        label: function(tooltipItem, data) {
                            var value = Number(tooltipItem.yLabel);
                            if (isNaN(value)) return '¥' + tooltipItem.yLabel;
                            return '¥' + value.toLocaleString('en-US', { maximumFractionDigits: 0 });
                        }
                    }
                },
                hover: {
                    mode: 'nearest',
                    intersect: true
                },
                    scales:{
                        xAxes: [{
                            display: true,
                            gridLines: {
                                display: false
                            },
                            scaleLabel: {
                                display: false
                            },
                            ticks: {
                                fontColor: '#999',
                                fontSize: 11,
                                autoSkip: true,
                                maxTicksLimit: 7,
                                callback: function(value, index, values) {
                                    return formatChartAxisTick(value, index, values, this);
                                }
                            }
                        }],
                        yAxes: [{
                            display: true,
                            gridLines: {
                                color: 'rgba(0,0,0,0.05)',
                                drawBorder: false
                            },
                            scaleLabel: {
                                display: false
                            },
                            ticks: {
                                fontColor: '#999',
                                fontSize: 11,
                                callback: function(value) {
                                    // 原本門檻是 1000，而 .toFixed(0) 會把 1300 / 1400 / 900
                                    // 全部印成「1k」、把 1500 印成「2k」——大多數 WS 卡的價格
                                    // 剛好落在這一段，所以價格軸長期讀起來是 1k,1k,1k,2k。
                                    // 一條被 wipe 畫上去的線，落在會說謊的刻度上比不畫更糟。
                                    if (value >= 10000) return (value / 1000).toFixed(0) + 'k';
                                    return value.toLocaleString('en-US', { maximumFractionDigits: 0 });
                                }
                            }
                        }]
                    }

                }
            });

            console.log('價格圖表創建完成');
            hideOverlay('overlay-2');

            // 5. 更新價格摘要統計卡片
            updatePriceSummary(cardData);

            // 5.5 快取產品價格包，供「此卡其他稀有度」顯示現價（不另打 API）
            if (typeof RarityVariantsModule !== 'undefined') {
                RarityVariantsModule.cacheProductPrices(jsonObj);
            }

            // 6. 記錄到搜尋歷史 (有變動才寫入)
            if (window._hasUserModified && typeof SearchHistory !== 'undefined' && cardNum && cardNum !== '000/000-000') {
                // 稀有度來源統一使用 cardData.cardrare
                var historyRare = (cardData && cardData.cardrare) ? String(cardData.cardrare).trim() : '';
                
                var cardTitleSelect = document.getElementById('cardTitle');
                var titleText = (cardTitleSelect && cardTitleSelect.selectedIndex >= 0) 
                    ? cardTitleSelect.options[cardTitleSelect.selectedIndex].text 
                    : '';

                // 嘗試獲取目前畫面上的卡名 (如果已經載入的話)
                var cardNameEl = document.getElementById('cardname');
                var currentName = (cardNameEl && cardNameEl.textContent !== '-') ? cardNameEl.textContent : '';

                SearchHistory.addItem({
                    cardNumber: cardNum,
                    cardName: currentName,
                    cardRare: historyRare,
                    cardTitle: titleText
                });
                
                var downloadCardTag = document.getElementById('download-card-tag');
                if (downloadCardTag) {
                    downloadCardTag.style.display = 'block';
                }
                if (typeof notifyDownloadStatsReady === 'function') {
                    notifyDownloadStatsReady();
                }
            }
}

/**
* 依卡圖實際長寬調整 #identityArt 外框比例。
* 名場面等橫向卡不再卡在直向 63:88，避免 object-fit:contain 上下留黑。
*/
function applyIdentityArtOrientation(img) {
    var art = document.getElementById('identityArt');
    if (!art) return;

    var w = img && img.naturalWidth ? img.naturalWidth : 0;
    var h = img && img.naturalHeight ? img.naturalHeight : 0;
    if (w > 0 && h > 0) {
        art.classList.toggle('is-landscape', w > h);
        art.style.aspectRatio = w + ' / ' + h;
        return;
    }

    art.classList.remove('is-landscape');
    art.style.aspectRatio = '';
}

/**
* 刷新結果識別帶：把卡圖、卡號／卡名、今日價鏡射到搜尋下方的摘要區，
* 讓查到後第一眼就能對上「哪張卡、今天多少錢」。
* 資料來源是畫面上既有欄位，避免重算造成識別帶與摘要不一致。
*/
function refreshResultIdentity() {
    var strip = document.getElementById('resultIdentityStrip');
    if (!strip) return;

    var noEl = document.getElementById('cardno');
    var nameEl = document.getElementById('cardname');
    var rareEl = document.getElementById('cardrare');
    var priceEl = document.getElementById('summaryCurrentPrice');
    var changeEl = document.getElementById('summaryChangePercent');
    var imgEl = document.getElementById('cardImg');

    var idNo = document.getElementById('identityCardNo');
    var idName = document.getElementById('identityCardName');
    var idRare = document.getElementById('identityCardRare');
    var idPrice = document.getElementById('identityCurrentPrice');
    var idChange = document.getElementById('identityChangePercent');
    var idAsOf = document.getElementById('identityAsOf');
    var idImg = document.getElementById('identityCardImg');
    var idPlaceholder = document.getElementById('identityArtPlaceholder');

    var cardNo = noEl ? String(noEl.textContent || '').trim() : '';
    var hasCard = cardNo && cardNo !== '-' && cardNo !== '000/000-000';

    if (idNo) idNo.textContent = hasCard ? cardNo : '--';
    if (idName) {
        var nameText = nameEl ? String(nameEl.textContent || '').trim() : '';
        idName.textContent = (nameText && nameText !== '-') ? nameText : '—';
    }
    if (idRare) {
        var rareText = rareEl ? String(rareEl.textContent || '').trim() : '';
        idRare.textContent = (rareText && rareText !== '-') ? rareText : '—';
    }

    if (idPrice) {
        idPrice.textContent = summaryPriceText(priceEl);
    }
    if (idChange) {
        var changeText = changeEl ? (changeEl.textContent || '--') : '--';
        idChange.textContent = changeText;
        var changeClass = 'result-identity-change price-flat';
        if (changeEl && changeEl.classList.contains('price-up')) changeClass = 'result-identity-change price-up';
        else if (changeEl && changeEl.classList.contains('price-down')) changeClass = 'result-identity-change price-down';
        idChange.className = changeClass;
    }
    // 價格摘要下方的資料日期／範例說明已移除，識別帶也不再顯示同段文案
    if (idAsOf) idAsOf.textContent = '';

    if (idImg) {
        var src = (imgEl && imgEl.getAttribute('src')) ? imgEl.getAttribute('src') : '';
        var altName = idName ? idName.textContent : cardNo;
        idImg.alt = altName && altName !== '—' ? (altName + ' 卡圖') : '卡片圖';
        if (src) {
            var srcChanged = idImg.getAttribute('src') !== src;
            if (srcChanged) {
                idImg.setAttribute('src', src);
                // 換圖先回到預設直向，載入完成後再依實際長寬調整
                applyIdentityArtOrientation(null);
            }
            // 主圖已就緒，或識別帶自己已載入完成，就揭開縮圖
            var ready = (imgEl && imgEl.naturalWidth > 0 && imgEl.style.display !== 'none')
                || (idImg.complete && idImg.naturalWidth > 0);
            if (ready) {
                idImg.hidden = false;
                if (idPlaceholder) idPlaceholder.hidden = true;
                // 優先用已量到 natural size 的那張圖調外框
                applyIdentityArtOrientation(
                    (imgEl && imgEl.naturalWidth > 0) ? imgEl : idImg
                );
            } else if (!idImg._identityLoadBound) {
                idImg._identityLoadBound = true;
                idImg.addEventListener('load', function onIdentityImgLoad() {
                    idImg.hidden = false;
                    if (idPlaceholder) idPlaceholder.hidden = true;
                    applyIdentityArtOrientation(idImg);
                });
            }
        } else {
            idImg.removeAttribute('src');
            idImg.hidden = true;
            if (idPlaceholder) idPlaceholder.hidden = false;
            applyIdentityArtOrientation(null);
        }
    }

    if (hasCard) {
        strip.hidden = false;
        strip.removeAttribute('aria-hidden');
    }
}

/**
* 寫入價格摘要的最終值，並取消還在跑的數字滾動。
* 滾動期間 textContent 是動畫中途的數字，其他地方要讀的是這裡記下的最終值。
*/
function setSummaryPrice(el, text) {
    if (!el) return;
    el.__wsRollToken = (el.__wsRollToken || 0) + 1;
    el._summaryFinalText = text;
    el.textContent = text;
}

function summaryPriceText(el) {
    if (!el) return '--';
    return el._summaryFinalText || el.textContent || '--';
}

/**
* 更新價格摘要統計卡片
* @param {Array} priceData - 價格資料陣列
* 
* 計算並顯示：目前價格、最高價、最低價、漲跌幅%
*/
function updatePriceSummary(priceData) {
var summaryCard = document.getElementById('priceSummaryCard');
if (!summaryCard) return;

var elCurrent = document.getElementById('summaryCurrentPrice');
var elHigh = document.getElementById('summaryHighPrice');
var elLow = document.getElementById('summaryLowPrice');
var elChange = document.getElementById('summaryChangePercent');
var changeItem = summaryCard.querySelector('.price-summary-item.change');

// 重置為預設狀態（無資料）
function forceDefault() {
    summaryCard.style.display = 'block'; // 確保佔位存在，避免佈局抖動
    setSummaryPrice(elCurrent, '--');
    setSummaryPrice(elHigh, '--');
    setSummaryPrice(elLow, '--');
    if (elChange) {
        elChange.textContent = '--';
        elChange.className = 'price-summary-value price-flat';
    }
    if (changeItem) {
        changeItem.classList.remove('is-up', 'is-down');
        var changeIcon = changeItem.querySelector('.price-summary-icon i');
        if (changeIcon) changeIcon.className = 'fas fa-minus';
    }
    if (typeof refreshResultIdentity === 'function') {
        refreshResultIdentity();
    }
}

if (!priceData || priceData.length === 0) {
    forceDefault();
    return;
}

// 過濾有效數值（排除 null、undefined、0）
var validPrices = priceData.filter(function(p) {
    return p !== null && p !== undefined && p !== 0 && !isNaN(p);
});

if (validPrices.length === 0) {
    forceDefault();
    return;
}

// 計算統計數據
var currentPrice = validPrices[validPrices.length - 1];

// 依「實際日期」而非「資料筆數」取區間。
// 標籤寫「近 30 日 / 近 7 日」，計算就必須真的是日期區間，
// 否則資料有缺漏時（遊遊亭並非每日都有紀錄）標籤會說謊。
function _pricesWithinDays(days) {
    var labels = _rawPriceLabels || [];
    // 沒有可對應的日期標籤時，退回原本的「近 N 筆」近似值
    if (labels.length !== priceData.length) {
        return validPrices.slice(-days);
    }
    var cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    var picked = [];
    for (var i = 0; i < priceData.length; i++) {
        var p = priceData[i];
        if (p === null || p === undefined || p === 0 || isNaN(p)) continue;
        var d = parseLabelToDate(labels[i]);
        if (d && d >= cutoff) picked.push(p);
    }
    return picked;
}

var recent30 = _pricesWithinDays(30);
var highPrice = recent30.length ? Math.max.apply(null, recent30) : null;
var lowPrice = recent30.length ? Math.min.apply(null, recent30) : null;

// 漲跌幅：真的用 7 日區間的第一筆當基準；
// 區間內不足兩筆就沒有「漲跌」可言，寧可顯示 -- 也不給一個假的 0%
var recent7 = _pricesWithinDays(7);
var changePercent = null;
if (recent7.length >= 2 && recent7[0] !== 0) {
    changePercent = ((currentPrice - recent7[0]) / recent7[0] * 100).toFixed(1);
}

// 更新 DOM
var elCurrent = document.getElementById('summaryCurrentPrice');
var elHigh = document.getElementById('summaryHighPrice');
var elLow = document.getElementById('summaryLowPrice');
var elChange = document.getElementById('summaryChangePercent');

// 重設數值的 class（漲/跌/平會換色，所以每次都要整串重寫，不能只加不減）
//
// 原本這裡叫 triggerAnimate，會加上 .animate 觸發 @keyframes countUp
// （from { opacity: 0 }）。那個動畫已經移除：價格是這一頁的答案，
// 任何讓它半透明的一格都是可讀性風險，而且它的名字在說謊——沒有任何數字
// 在跳動。真正的數字滾動改由檔尾的「答案抵達」模組負責，它只改 textContent，
// 完全不碰 opacity，所以量到的對比就是真的對比。
function setValueClass(el, baseClass) {
    if (!el) return;
    el.className = baseClass;
}

if (elCurrent) {
    setSummaryPrice(elCurrent, '¥' + currentPrice.toLocaleString());
    setValueClass(elCurrent, 'price-summary-value');
}
if (elHigh) {
    setSummaryPrice(elHigh, highPrice === null ? '--' : '¥' + highPrice.toLocaleString());
    setValueClass(elHigh, 'price-summary-value');
}
if (elLow) {
    setSummaryPrice(elLow, lowPrice === null ? '--' : '¥' + lowPrice.toLocaleString());
    setValueClass(elLow, 'price-summary-value');
}
if (elChange) {
    if (changePercent === null) {
        elChange.textContent = '--';
        setValueClass(elChange, 'price-summary-value price-flat');
    } else {
        var sign = changePercent > 0 ? '+' : '';
        elChange.textContent = sign + changePercent + '%';
        // 漲跌顏色
        var colorClass = 'price-flat';
        if (changePercent > 0) colorClass = 'price-up';
        else if (changePercent < 0) colorClass = 'price-down';

        setValueClass(elChange, 'price-summary-value ' + colorClass);
    }
}

// 更新漲跌圖標方向
if (changeItem) {
    changeItem.classList.remove('is-up', 'is-down');
    var changeIcon = changeItem.querySelector('.price-summary-icon i');
    if (changePercent > 0) {
        changeItem.classList.add('is-up');
        if (changeIcon) changeIcon.className = 'fas fa-arrow-up';
    } else if (changePercent < 0) {
        changeItem.classList.add('is-down');
        if (changeIcon) changeIcon.className = 'fas fa-arrow-down';
    } else {
        if (changeIcon) changeIcon.className = 'fas fa-minus';
    }
}

// 顯示卡片
summaryCard.style.display = 'block';

// 同步結果識別帶（今日價）
if (typeof refreshResultIdentity === 'function') {
    refreshResultIdentity();
}
}

/**
* 繪製庫存走勢圖
* @param {object} jsonObj - 包含所有卡片資料的 JSON 物件
* @param {string} internalCardNumber - 內部卡號 (用於索引)
* @param {string} cardNum - 顯示用卡號
* 
* 使用 Chart.js 繪製折線圖
*/
function getCardStockData(jsonObj,internalCardNumber,cardNum) {
            console.log("進入庫存繪圖區:"+cardNum);
            
            // 1. 先銷毀現有的庫存圖表
            if (myStockChart) {
                console.log('銷毀現有的庫存圖表');
                try {
                    myStockChart.destroy();
                } catch (error) {
                    console.error('銷毀庫存圖表時發生錯誤:', error);
                }
                myStockChart = null;
            }
            
            var cardInfo = jsonObj && jsonObj[internalCardNumber];
            if (!cardInfo) {
                console.warn('查無此卡庫存資料:', internalCardNumber);
                _rawStockLabels = [];
                _rawStockData = [];
                showChartUnavailable('overlay-3', '無法抓到庫存資料');
                return;
            }
            var cardPriceUpDate=cardInfo['upddate'];
            var cardData=cardInfo['cardPrice'];

            // 儲存原始資料供時間篩選使用
            _rawStockLabels = cardPriceUpDate ? cardPriceUpDate.slice() : [];
            _rawStockData = cardData ? cardData.slice() : [];

            // 重設庫存圖表時間選單為預設值（一年內）
            var stockTimeSelect = document.getElementById('stockTimeRange');
            if (stockTimeSelect) stockTimeSelect.value = '12';
            
            // 2. 清理並重新獲取 canvas 元素
            const canvas = document.getElementById('myStockChart');
            if (canvas) {
                // 清理 canvas 的事件監聽器和上下文
                const newCanvas = canvas.cloneNode(true);
                canvas.parentNode.replaceChild(newCanvas, canvas);
            }
            
            // 3. 重新獲取清理後的 canvas
            const cleanCanvas = document.getElementById('myStockChart');
            const ctx = cleanCanvas.getContext('2d');
            
            // 4. 創建新的圖表實例
            myStockChart = new Chart(ctx, {
                responsive: true,
                // The type of chart we want to create
                type: 'line',

                // The data for our dataset
                data: {
                    labels: cardPriceUpDate,
                    datasets: [{
                        label: '數量',
                        fill: false,
                        borderColor: getChartLineColor(),
                        backgroundColor: getChartLineColor(),
                        pointBackgroundColor: getChartLineColor(),
                        pointBorderColor: getChartLineColor(),
                        pointRadius: 3,
                        pointHoverRadius: 6,
                        borderWidth: 2,
                        data: cardData,
                        tension: 0.3
                    }],
                },
                // Configuration options go here
                options: {
                legend: {
                    display: true,
                    align: 'start',
                    labels: {
                        fontColor: '#555',
                        fontSize: 12,
                        usePointStyle: true,
                        boxWidth: 8
                    }
                },
                tooltips: {
                    mode: 'index',
                    intersect: false,
                    backgroundColor: 'rgba(255,255,255,0.95)',
                    titleFontColor: '#333',
                    bodyFontColor: '#333',
                    borderColor: '#e0e0e0',
                    borderWidth: 1,
                    callbacks: {
                        title: function(tooltipItem, data) {
                            return formatChartTooltipTitle(data.labels, tooltipItem[0].index);
                        },
                        label: function(tooltipItem, data) {
                            var datasetLabel = data.datasets[tooltipItem.datasetIndex].label || '';
                            if (datasetLabel) datasetLabel += ': ';
                            var value = Number(tooltipItem.yLabel);
                            if (isNaN(value)) return datasetLabel + tooltipItem.yLabel;
                            return datasetLabel + value.toLocaleString('en-US', { maximumFractionDigits: 0 });
                        }
                    }
                },
                hover: {
                    mode: 'nearest',
                    intersect: true
                },
                    scales:{
                        xAxes: [{
                            display: true,
                            gridLines: {
                                display: false
                            },
                            scaleLabel: {
                                display: false
                            },
                            ticks: {
                                fontColor: '#999',
                                fontSize: 11,
                                autoSkip: true,
                                maxTicksLimit: 7,
                                callback: function(value, index, values) {
                                    return formatChartAxisTick(value, index, values, this);
                                }
                            }
                        }],
                        yAxes: [{
                            display: true,
                            gridLines: {
                                color: 'rgba(0,0,0,0.05)',
                                drawBorder: false
                            },
                            scaleLabel: {
                                display: false
                            },
                            ticks: {
                                fontColor: '#999',
                                fontSize: 11,
                                callback: function(value) {
                                    return value.toLocaleString('en-US', { maximumFractionDigits: 0 });
                                }
                            }
                        }]
                    }

                }
            });		

            console.log('庫存圖表創建完成');
            hideOverlay('overlay-3');
}

/**
* 添加卡片圖片
* @param {string} cardNumberDisplay - 顯示用卡號
* 
* 根據卡號構建圖片 URL 並顯示
* 優先讀取: https://imgs.devilfox.net/ws/{folder}/{file}.png
* 失敗則改用: https://ws-tcg.com/wordpress/wp-content/images/cardlist/{first}/{second}/{third}.png
*/
function addPhoto(cardNumberDisplay){
            var card_Num;
            if(cardNumberDisplay.indexOf(' ')>=0){
                card_Num=cardNumberDisplay.substr(0,cardNumberDisplay.indexOf(' '));
            }else{
                card_Num=cardNumberDisplay;				
            }

            var card_first=card_Num.substr(0,1);
            var card_second=card_Num.substr(0,card_Num.indexOf('-'));
                card_second=card_second.replace('/','_')
            var card_third=card_Num.replace('/','_');
                card_third=card_third.replace('-','_');	
            const cardImg = document.getElementById('cardImg');

            // 主要來源 (devilfox)：folder = card_second，file = card_third，皆轉小寫
            // 例如 5HY/W83-002 -> https://imgs.devilfox.net/ws/5hy_w83/5hy_w83_002.png
            var urlPrimary="https://imgs.devilfox.net/ws/"+card_second.toLowerCase()+"/"+card_third.toLowerCase()+".png";
            // 備援來源 (ws-tcg)
            var urlFallback="https://ws-tcg.com/wordpress/wp-content/images/cardlist/"+card_first.toLowerCase()+"/"+card_second.toLowerCase()+"/"+card_third.toLowerCase()+".png";
            console.log("url card (primary):"+urlPrimary);
            console.log("url card (fallback):"+urlFallback);
            if (typeof CardFavorites !== 'undefined') {
                CardFavorites.hideButton();
            }
            // 只交給 showCardImage 設定 src，避免先 setAttribute 導致快取命中時
            // onload 已錯過、收藏星永遠不出現。
            showCardImage(urlPrimary, urlFallback);
}
        
/**
* 顯示卡片圖片（現代化效果）
* @param {string} src - 圖片 URL
* @param {string} [fallbackSrc] - 主要圖片載入失敗時的備援 URL
* 
* 提供淡入效果和載入狀態管理
*/
function showCardImage(src, fallbackSrc) {
            const img = document.getElementById('cardImg');
            const placeholder = document.querySelector('.image-placeholder');
            const wrap = document.getElementById('cardImageWrap');
            
            if (src) {
                if (wrap) wrap.hidden = false;
                // 淡入效果
                img.style.opacity = '0';
                img.style.display = 'block';

                function onCardImageReady() {
                    if (placeholder) placeholder.style.display = 'none';
                    img.style.transition = 'opacity 0.5s ease';
                    img.style.opacity = '1';
                    if (typeof CardFavorites !== 'undefined') {
                        CardFavorites.syncButton();
                    }
                    if (typeof refreshResultIdentity === 'function') {
                        refreshResultIdentity();
                    }
                }

                img.onload = onCardImageReady;

                // 主要來源載入失敗時改用備援來源
                img.onerror = function() {
                    if (fallbackSrc && img.src !== fallbackSrc) {
                        console.log("主要圖片載入失敗，改用備援來源:"+fallbackSrc);
                        img.src = fallbackSrc;
                    } else {
                        img.onerror = null;
                        if (typeof CardFavorites !== 'undefined') {
                            CardFavorites.hideButton();
                        }
                    }
                };

                img.src = src;
                // 快取命中時 onload 可能不會再觸發
                if (img.complete && img.naturalWidth > 0) {
                    onCardImageReady();
                }
            } else {
                img.style.display = 'none';
                if (wrap) wrap.hidden = true;
                if (placeholder) placeholder.style.display = 'block';
                if (typeof CardFavorites !== 'undefined') {
                    CardFavorites.hideButton();
                }
                if (typeof refreshResultIdentity === 'function') {
                    refreshResultIdentity();
                }
            }
}    
                    
/**
* 添加選項到 select 元素
* @param {HTMLSelectElement} object - select 元素
* @param {Array} object2 - 選項陣列
*/
function addOption(object, object2) { 
        each(object2, function(o, index) { 
            object.options[index] = o; 
        }) 
}

/**
* 排序選項列表
* @param {string} sortName - select 元素的 ID
* @param {boolean} isDesc - 是否降序排列
* 
* 按照選項文字進行排序
*/
function sortlist(sortName,isDesc) { 
        var what = document.getElementById(sortName); 
        this._options = map(what.options, function(o) { 
            return o; 
        }); 
        this._options.sort( function(a, b) { 
            if (a.text > b.text) { 
                return isDesc == true ? 1 : -1; 
            } else { 
                return isDesc == true ? -1 : 1; 
            } 
        }); 
        what.options.length = 0;// clear current options 
        addOption(what, this._options); 
} 
/**
* 映射函數
* @param {object} object - 要映射的物件或陣列
* @param {function} callback - 回調函數
* @param {object} thisp - this 指向
* @returns {Array} - 映射後的陣列
*/
function map(object, callback, thisp) { 
        var ret = []; 
        each.call(thisp, object, function() { 
            ret.push(callback.apply(thisp, arguments)); 
        }); 
        return ret; 
} 

/**
* 遍歷函數
* @param {object} object - 要遍歷的物件或陣列
* @param {function} callback - 回調函數
* 
* 支援物件和陣列的遍歷
*/
function each(object, callback) { 
        if (undefined === object.length) { 
            for ( var name in object) { 
                if (false === callback(object[name], name, object)) 
                    break; 
            } 
        } else { 
            for ( var i = 0, len = object.length; i < len; i++) { 
                if (i in object) { 
                    if (false === callback(object[i], i, object)) 
                        break; 
                } 
            } 
        } 
} 
// 排序順序標記
var sOrder = true; 
/**
* 切換排序順序並排序
* 
* 用於卡號選項的排序
*/
function sortOption(){         
        if(sOrder){ 
            sOrder    = false; 
        }else{ 
            sOrder    = true; 
        } 
        sortlist("cardNumber",sOrder); 
} 	

/**
* 銷毀所有圖表
* 
* 在變更卡號或主題時調用，避免圖表重疊
*/
function destroyAllCharts() {
        console.log('開始銷毀所有圖表...');
        
        if (myChart) {
            try {
                myChart.destroy();
                console.log('價格圖表已銷毀');
            } catch (error) {
                console.error('銷毀價格圖表時發生錯誤:', error);
            }
            myChart = null;
        }
        
        if (myStockChart) {
            try {
                myStockChart.destroy();
                console.log('庫存圖表已銷毀');
            } catch (error) {
                console.error('銷毀庫存圖表時發生錯誤:', error);
            }
            myStockChart = null;
        }
}

/**
* 根據前綴找到並設置 cardStandard
* @param {string} prefix - 卡號前綴 (例如: PRD)
* @returns {Promise<boolean>} - 是否找到並設置成功
*/
function standardValueMatchesPrefix(value, prefix) {
    var target = String(prefix || '').trim().toLowerCase();
    if (!target) return false;
    return String(value || '').split(',').some(function(part) {
        return part.trim().toLowerCase() === target;
    });
}

async function findAndSetCardStandard(prefix) {
return new Promise((resolve) => {
// 等待標準資料載入完成
var checkInterval = setInterval(() => {
  var cardStandardSelect = document.getElementById('cardStandard');
  // options.length 初始就有預留 option，判斷不出三支 XHR 是否都跑完，改認旗標
  if (!cardStandardSelect || !_standardWLoaded || !_standardSLoaded || !_standardRLoaded) {
    return; // 還沒載入完成
  }
  
  clearInterval(checkInterval);
  
  // 遍歷所有選項找到匹配的（逗號分隔 token 精確比對，避免 FS 誤中 Fsh）
  for (var i = 0; i < cardStandardSelect.options.length; i++) {
    var option = cardStandardSelect.options[i];
    var value = option.value;
    if (standardValueMatchesPrefix(value, prefix)) {
      console.log('找到匹配的作品標準:', option.text, 'value:', value);
      removeTitle();
      setNativeSelectOption(cardStandardSelect, option);
      
      resolve(true);
      return;
    }
  }
  
  resolve(false);
}, 100);

// 超時處理
setTimeout(() => {
  clearInterval(checkInterval);
  resolve(false);
}, 5000);
});
}

/**
* 根據系列找到並設置 cardTitle
* @param {string} series - 卡號系列 (例如: PRD/W01)
* @returns {Promise<boolean>} - 是否找到並設置成功
*/
async function findAndSetCardTitle(series) {
return new Promise((resolve) => {
var checkInterval = setInterval(() => {
  var cardTitleSelect = document.getElementById('cardTitle');
  if (!cardTitleSelect || cardTitleSelect.options.length <= 1) {
    return; // 還沒載入完成
  }
  
  clearInterval(checkInterval);
  
  // 遍歷所有選項找到匹配的
  for (var i = 0; i < cardTitleSelect.options.length; i++) {
    var option = cardTitleSelect.options[i];
    var value = option.value;
    var searchTarget = series.toLowerCase();

    if (value && value.toLowerCase() === searchTarget) {
      console.log('找到匹配的主題:', option.text, 'value:', value);
      setNativeSelectOption(cardTitleSelect, option);
      
      resolve(true);
      return;
    }
  }
  
  resolve(false);
}, 100);

// 超時處理
setTimeout(() => {
  clearInterval(checkInterval);
  resolve(false);
}, 5000);
});
}

/**
* 根據系列找到並設置 cardTitle
* @param {string} suffix - 卡號系列 (例如: W01-001)
* @returns {Promise<boolean>} - 是否找到並設置成功
*/
async function findAndSetCardSuffix(prefix,suffix) {
return new Promise((resolve) => {
var checkInterval = setInterval(async () => {
  var cardTitleSelect = document.getElementById('cardTitle');
 //if (!cardTitleSelect || cardTitleSelect.options.length <= 1) {
 //   return; // 還沒載入完成
 // }
  
  clearInterval(checkInterval);
  
  // 遍歷所有選項找到匹配的
  for (var i = 0; i < cardTitleSelect.options.length; i++) {
    var option = cardTitleSelect.options[i];
    var value = option.value;
    var searchTarget = prefix.toLowerCase();
    //console.log('findAndSetCardSuffix searchTarget:'+searchTarget+' value:'+value);

    if (value && value.toLowerCase().includes("/"+searchTarget)) {
      console.log('找到匹配的主題:', option.text, 'value:', value);
      option.selected = true;
      

      // 等待 checkTitleOfCardNumberList 完成
      try {
        var hasMatchingNumber = await checkTitleOfCardNumberList(suffix);
        if (hasMatchingNumber) {
          console.log('檢測到匹配的卡號，變更主題...'+suffix.toLowerCase());
          setNativeSelectOption(cardTitleSelect, option);
          resolve(true);
          return;
        }
      } catch (error) {
        console.error('checkTitleOfCardNumberList 執行錯誤:', error);
      }

      //resolve(true);
      // return;
    }
  }
  //先註解
//   console.log('findAndSetCardSuffix 第二階段...');
//   var cardStandardSelect = document.getElementById('cardStandard');
//   if (!cardStandardSelect || cardStandardSelect.options.length <= 1) {
//     return; // 還沒載入完成
//   }
  
//   clearInterval(checkInterval);
  
//   // 遍歷所有選項找到匹配的
//   //重找Standard
//   for (var i = 0; i < cardStandardSelect.options.length; i++) {
//     var option = cardStandardSelect.options[i];
//     var value = option.value;
//     var searchTarget = suffix.toLowerCase();
//     // 檢查值是否包含我們的前綴
//     if (value && value.toLowerCase().includes(searchTarget)) {
//       console.log('找到匹配的作品標準:', option.text, 'value:', value);
//       option.selected = true;
      
//       // 觸發變更事件
//       changeStandard();
      
//       resolve(true);
//       return;
//     }
//   }

      
//   resolve(false);
}, 100);

// 超時處理
setTimeout(() => {
  clearInterval(checkInterval);
  resolve(false);
}, 5000);
});
}


/**
* 根據完整卡號找到並設置 cardNumber
* @param {string} fullNumber - 完整卡號 (例如: PRD/W01-001)
* @returns {Promise<boolean>} - 是否找到並設置成功
*/
async function findAndSetCardNumber(fullNumber) {
return new Promise((resolve) => {
var checkInterval = setInterval(() => {
  var cardNumberSelect = document.getElementById('cardNumber');
  if (!cardNumberSelect || cardNumberSelect.options.length <= 1) {
    return; // 還沒載入完成
  }
  
  clearInterval(checkInterval);
  
  // 遍歷所有選項找到匹配的
  for (var i = 0; i < cardNumberSelect.options.length; i++) {
    var option = cardNumberSelect.options[i];
    var value = option.value;
    var searchTarget = fullNumber.toLowerCase();

    if (value && value.toLowerCase() === searchTarget) {
      console.log('找到匹配的卡號:', option.text, 'value:', value);
      window._hasUserModified = true;

      // 先銷毀現有圖表再觸發變更事件
      destroyAllCharts();
      setNativeSelectOption(cardNumberSelect, option);
      
      resolve(true);
      return;
    }
  }
  
  resolve(false);
}, 100);

// 超時處理
setTimeout(() => {
  clearInterval(checkInterval);
  resolve(false);
}, 5000);
});
}

/**
* 根據後綴卡號找到並設置 cardNumber
* @param {string} fullNumber - 後綴卡號 (例如: W01-001)
* @returns {Promise<boolean>} - 是否找到並設置成功
*/
async function findAndSetCardNumberBySuffix(fullNumber) {
return new Promise((resolve) => {
var checkInterval = setInterval(() => {
  var cardNumberSelect = document.getElementById('cardNumber');
  if (!cardNumberSelect || cardNumberSelect.options.length <= 1) {
    return; // 還沒載入完成
  }
  
  clearInterval(checkInterval);
  
  // 遍歷所有選項找到匹配的
  for (var i = 0; i < cardNumberSelect.options.length; i++) {
    var option = cardNumberSelect.options[i];
    var value = option.value+"/";
    var searchTarget = fullNumber.toLowerCase()+"/";
    // console.log('findAndSetCardNumberBySuffix searchTarget:'+searchTarget);
    // console.log('findAndSetCardNumberBySuffix value.toLowerCase():'+value.toLowerCase());  
    if (value && value.toLowerCase().includes(searchTarget)) {
      console.log('找到匹配的卡號:', option.text, 'value:', value);
      window._hasUserModified = true;

      // 先銷毀現有圖表再觸發變更事件
      destroyAllCharts();
      setNativeSelectOption(cardNumberSelect, option);
      
      resolve(true);
      return;
    }
  }
  
  resolve(false);
}, 100);

// 超時處理
setTimeout(() => {
  clearInterval(checkInterval);
  resolve(false);
}, 5000);
});
}

/**
* 等待 cardTitle 選項載入完成
* @returns {Promise<void>}
*/
async function waitForTitleOptionsLoaded() {
return new Promise((resolve) => {
function isReady() {
  var cardTitleSelect = document.getElementById('cardTitle');
  return !!(cardTitleSelect && cardTitleSelect.options.length > 1);
}
if (isReady()) {
  resolve();
  return;
}
var checkInterval = setInterval(() => {
  if (isReady()) {
    clearInterval(checkInterval);
    clearTimeout(timeoutId);
    resolve();
  }
}, 50);

// 超時處理
var timeoutId = setTimeout(() => {
  clearInterval(checkInterval);
  resolve();
}, 5000);
});
}

/**
* 等待 cardNumber 選項載入完成
* @returns {Promise<void>}
*/
async function waitForNumberOptionsLoaded() {
return new Promise((resolve) => {
function isReady() {
  var cardNumberSelect = document.getElementById('cardNumber');
  return !!(cardNumberSelect && cardNumberSelect.options.length > 1);
}
if (isReady()) {
  resolve();
  return;
}
var checkInterval = setInterval(() => {
  if (isReady()) {
    clearInterval(checkInterval);
    clearTimeout(timeoutId);
    resolve();
  }
}, 50);

// 超時處理
var timeoutId = setTimeout(() => {
  clearInterval(checkInterval);
  resolve();
}, 5000);
});
}



/**
* 平滑滾動到指定錨點
* @param {string} anchorId - 錨點元素的 ID (不包含 #)
* @param {string} behavior - 滾動行為 ('smooth' 或 'auto')
* @param {string} block - 垂直對齊方式 ('start', 'center', 'end', 'nearest')
*/
function smoothScrollToAnchor(anchorId, behavior = 'smooth', block = 'start') {
const targetElement = document.getElementById(anchorId);

if (targetElement) {
    targetElement.scrollIntoView({
        behavior: behavior,
        block: block,
        inline: 'nearest'
    });
    
    console.log(`平滑滾動到錨點: ${anchorId}`);
} else {
    console.warn(`找不到錨點元素: ${anchorId}`);
}
}

/**
* 點選卡號／搜尋後跳轉：
* - 識別帶對齊畫面最上方
* - 卡面預覽保持收合（約兩格滾輪後再由視差展開並落地）
*/
function scrollToResults() {
var identity = document.getElementById('resultIdentityStrip');
var preview = document.getElementById('preview-card-tag');

// 每次換卡都重置視差／預覽開合，避免沿用上一張的手動展開狀態
if (typeof window.resetCardHandoffForCardJump === 'function') {
    window.resetCardHandoffForCardJump();
} else if (preview) {
    preview.classList.add('is-preview-scrollfold');
    preview.classList.remove('is-preview-open', 'is-preview-expanding');
}

if (identity) {
    identity.hidden = false;
    identity.style.display = '';
    if (typeof refreshResultIdentity === 'function') {
        refreshResultIdentity();
    }
    smoothScrollToAnchor('resultIdentityStrip', 'smooth', 'start');
    // 捲動定位後再刷一次交接狀態（預覽收合、飛行層待命）
    window.setTimeout(function () {
        if (typeof window.updateCardHandoffParallax === 'function') {
            window.updateCardHandoffParallax();
        }
    }, 320);
    return;
}
smoothScrollToAnchor('preview-card-tag', 'smooth', 'start');
}

/**
* 搜尋完成後滾動到結果區域:篩選條件區域
*/
function scrollToFilters() {
// 滾動到篩選條件區域
smoothScrollToAnchor('filter-card-tag', 'smooth', 'center');
}

/**
* 滾動到圖表區域 (no USED)
*/
function scrollToCharts() {
// 滾動到圖表區域
smoothScrollToAnchor('myChart', 'smooth', 'start');
}

/**
* 重組title（完整清單，供找不到作品標準的後綴路徑）
*/
function reGenTitle(){
    resetCardTitleReady();
    fetchCardTitleData().then(function(cardsTitle) {
        if (!cardsTitle) return;
        populateCardTitleOptions(cardsTitle, null, true);
    }).catch(function(err) {
        console.error('reGenTitle 載入失敗', err);
    });
}
var elementCardNumber = document.getElementById('cardNumber');
if (elementCardNumber) {
elementCardNumber.addEventListener('change', function() {
     window._hasUserModified = true;
     if (_gameSwitchCascade) return;
     // 搜尋成功後平滑滾動到結果區域
    setTimeout(() => {
        scrollToResults();
    }, 200); // 延遲一秒讓圖表載入完成	
});
}

/**
* 將效果文字轉成可閱讀 HTML：跳脫 XSS、分段 <hr>、能力標記上色、可點卡名
* @param {string} cardText
* @returns {string}
*/
function formatCardTextHtml(cardText) {
    var raw = (cardText == null || cardText === '') ? '-' : String(cardText);
    var escaped = raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    var tagClassMap = {
        '永': 'cont',
        '自': 'auto',
        '起': 'act',
        'カウンター': 'counter',
        'CXコンボ': 'cx'
    };
    var tagPattern = /【(永|自|起|カウンター|CXコンボ)】/g;

    return escaped
        .split(/\n+/)
        .map(function (part) { return part.trim(); })
        .filter(Boolean)
        .map(function (part) {
            var highlighted = part.replace(tagPattern, function (_match, tag) {
                var cls = tagClassMap[tag] || 'misc';
                return '<span class="cardtext-tag cardtext-tag-' + cls + '">【' + tag + '】</span>';
            });
            highlighted = linkQuotedCardNamesInHtml(highlighted);
            return '<p class="cardtext-block">' + highlighted + '</p>';
        })
        .join('<hr class="cardtext-sep">');
}

/** 由目前產品卡表建立「卡名 → 卡號」索引 */
function rebuildCurrentSetNameIndex(cards, currentCardId) {
    _currentSetNameIndex = Object.create(null);
    _currentCardSetPrefix = '';
    if (currentCardId && String(currentCardId).indexOf('-') !== -1) {
        _currentCardSetPrefix = String(currentCardId).split('-')[0];
    }
    (cards || []).forEach(function (c) {
        if (!c) return;
        var name = c.name || c.cardname;
        var id = c.id || c.cardno;
        if (!name || !id) return;
        if (!_currentSetNameIndex[name]) _currentSetNameIndex[name] = [];
        _currentSetNameIndex[name].push(id);
    });
}

/** 由全站字典建立卡名索引（懶建一次） */
function ensureDictNameIndex() {
    if (_dictNameIndex || !_cardDictionary || !Array.isArray(_cardDictionary)) return;
    _dictNameIndex = Object.create(null);
    for (var i = 0; i < _cardDictionary.length; i++) {
        var row = _cardDictionary[i];
        if (!row || !row[0] || !row[1]) continue;
        var id = row[0];
        var name = row[1];
        if (!_dictNameIndex[name]) _dictNameIndex[name] = [];
        _dictNameIndex[name].push(id);
    }
}

function resolveCardIdsByName(name) {
    if (!name) return [];
    if (_currentSetNameIndex && _currentSetNameIndex[name] && _currentSetNameIndex[name].length) {
        return _currentSetNameIndex[name];
    }
    ensureDictNameIndex();
    if (_dictNameIndex && _dictNameIndex[name] && _dictNameIndex[name].length) {
        return _dictNameIndex[name];
    }
    return [];
}

/** 多印刷時優先同系列、再偏好一般稀有度（非 SP/SSP） */
function pickPreferredCardId(ids, preferPrefix) {
    if (!ids || !ids.length) return '';
    var list = ids.slice();
    if (preferPrefix) {
        var same = list.filter(function (id) {
            return String(id).indexOf(preferPrefix) === 0;
        });
        if (same.length) list = same;
    }
    function rarityScore(id) {
        var m = String(id).match(/-(\d+)([A-Za-z_]*)$/);
        if (!m) return 50;
        var suf = m[2] || '';
        if (!suf) return 0;
        if (suf === '_' || /^[a-z]$/.test(suf)) return 1;
        if (/^(C|U|R|RR|RRR|CR|CC|TD|PR|HN|N)$/i.test(suf)) return 2;
        return 10;
    }
    list.sort(function (a, b) {
        return rarityScore(a) - rarityScore(b) || a.length - b.length;
    });
    return list[0];
}

function unescapeBasicHtmlEntities(str) {
    return String(str || '')
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

/** 將效果中可對到卡表的「卡名」變成可點連結（只做精確卡名，不連短稱） */
function linkQuotedCardNamesInHtml(escapedHtml) {
    return String(escapedHtml || '').replace(/「([^」]+)」/g, function (full, escapedName) {
        var lookup = unescapeBasicHtmlEntities(escapedName);
        var ids = resolveCardIdsByName(lookup);
        if (!ids.length) return full;
        var cardId = pickPreferredCardId(ids, _currentCardSetPrefix);
        if (!cardId) return full;
        var safeId = String(cardId)
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;');
        return '<button type="button" class="cardtext-name-link" data-card-id="' + safeId +
            '" data-card-name="' + escapedName + '" aria-label="預覽卡片「' + escapedName + '」">' +
            full + '</button>';
    });
}

function ensureCardtextNamePopover() {
    var el = document.getElementById('cardtextNamePopover');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'cardtextNamePopover';
    el.className = 'cardtext-name-popover';
    el.setAttribute('hidden', '');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', '卡片預覽');
    el.innerHTML =
        '<button type="button" class="cardtext-name-popover-close" aria-label="關閉預覽">' +
        '<i class="fas fa-times" aria-hidden="true"></i></button>' +
        '<div class="cardtext-name-popover-media">' +
        '<img class="cardtext-name-popover-img" alt="" decoding="async">' +
        '<div class="cardtext-name-popover-loading" aria-hidden="true"><i class="fas fa-spinner fa-spin"></i></div>' +
        '</div>' +
        '<div class="cardtext-name-popover-meta">' +
        '<div class="cardtext-name-popover-name"></div>' +
        '<button type="button" class="cardtext-name-popover-no" data-card-id="" aria-label="以此卡號查詢"></button>' +
        '</div>';
    document.body.appendChild(el);
    // 直接綁在關閉鈕上，避免被卡圖層蓋住後只靠 document 委派失效
    var closeBtn = el.querySelector('.cardtext-name-popover-close');
    if (closeBtn) {
        closeBtn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            hideCardtextNamePopover();
        });
    }
    var noBtn = el.querySelector('.cardtext-name-popover-no');
    if (noBtn) {
        noBtn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            var id = noBtn.getAttribute('data-card-id') || (noBtn.textContent || '').trim();
            searchCardFromNamePopover(id);
        });
    }
    return el;
}

/** 從效果卡名預覽以卡號查詢（不需重打） */
function searchCardFromNamePopover(cardId) {
    if (!cardId) return;
    hideCardtextNamePopover();
    window._hasUserModified = true;
    var inputEl = document.getElementById('xxxx');
    if (inputEl) inputEl.value = cardId;
    // 允許與目前／上次相同卡號再查（使用者明確點了「查這張」）
    if (typeof _lastSearchedValue !== 'undefined') {
        _lastSearchedValue = '';
    }
    if (typeof searchByCardNumber === 'function') {
        searchByCardNumber(cardId);
    } else if (typeof loadCardData === 'function') {
        loadCardData(cardId);
    }
}

function hideCardtextNamePopover() {
    var el = document.getElementById('cardtextNamePopover');
    if (!el) return;
    el.setAttribute('hidden', '');
    el.classList.remove('is-open', 'is-landscape');
    el.style.width = '';
    var img = el.querySelector('.cardtext-name-popover-img');
    if (img) {
        img.removeAttribute('src');
        img.onload = null;
        img.onerror = null;
    }
}

function applyCardtextPopoverOrientation(popover, img) {
    if (!popover) return;
    var isLandscape = !!(img && img.naturalWidth > 0 && img.naturalHeight > 0 &&
        img.naturalWidth > img.naturalHeight);
    popover.classList.toggle('is-landscape', isLandscape);
}

function positionCardtextNamePopover(popover, anchorEl) {
    var rect = anchorEl.getBoundingClientRect();
    var pad = 10;
    var preferLandscape = popover.classList.contains('is-landscape');
    var width = Math.min(preferLandscape ? 280 : 220, window.innerWidth - pad * 2);
    popover.style.width = width + 'px';
    // 先顯示才能量高度
    popover.removeAttribute('hidden');
    popover.classList.add('is-open');
    var height = popover.offsetHeight || 320;
    var left = rect.left + rect.width / 2 - width / 2;
    left = Math.max(pad, Math.min(left, window.innerWidth - width - pad));
    var top = rect.bottom + 8;
    if (top + height > window.innerHeight - pad && rect.top - 8 - height > pad) {
        top = rect.top - 8 - height;
    }
    top = Math.max(pad, Math.min(top, window.innerHeight - height - pad));
    popover.style.left = Math.round(left) + 'px';
    popover.style.top = Math.round(top) + 'px';
}

function showCardtextNamePopover(anchorEl) {
    var cardId = anchorEl.getAttribute('data-card-id');
    var cardName = unescapeBasicHtmlEntities(anchorEl.getAttribute('data-card-name') || '');
    if (!cardId) return;

    var popover = ensureCardtextNamePopover();
    var img = popover.querySelector('.cardtext-name-popover-img');
    var loading = popover.querySelector('.cardtext-name-popover-loading');
    var nameEl = popover.querySelector('.cardtext-name-popover-name');
    var noEl = popover.querySelector('.cardtext-name-popover-no');
    if (nameEl) nameEl.textContent = cardName ? ('「' + cardName + '」') : '';
    if (noEl) {
        noEl.textContent = cardId;
        noEl.setAttribute('data-card-id', cardId);
        noEl.setAttribute('aria-label', '查詢卡號 ' + cardId);
        noEl.title = '點此查詢此卡';
    }

    // 換卡時先回到直向外框，等圖片載入後再依實際長寬調整
    popover.classList.remove('is-landscape');

    var urls = (typeof buildCardImageUrls === 'function')
        ? buildCardImageUrls(cardId)
        : { primary: '', fallback: '' };

    if (loading) loading.hidden = false;
    if (img) {
        img.style.opacity = '0';
        img.onload = function () {
            if (loading) loading.hidden = true;
            img.style.opacity = '1';
            applyCardtextPopoverOrientation(popover, img);
            positionCardtextNamePopover(popover, anchorEl);
        };
        img.onerror = function () {
            if (urls.fallback && img.src !== urls.fallback) {
                img.src = urls.fallback;
                return;
            }
            if (loading) loading.hidden = true;
            img.alt = '找不到卡圖';
            applyCardtextPopoverOrientation(popover, img);
            positionCardtextNamePopover(popover, anchorEl);
        };
        img.alt = cardName || cardId;
        img.src = urls.primary || urls.fallback || '';
        // 快取命中時 onload 可能不觸發
        if (img.complete && img.naturalWidth > 0) {
            if (loading) loading.hidden = true;
            img.style.opacity = '1';
            applyCardtextPopoverOrientation(popover, img);
        }
    }

    positionCardtextNamePopover(popover, anchorEl);
}

function bindCardtextNamePopover() {
    if (_cardtextNamePopoverBound) return;
    _cardtextNamePopoverBound = true;

    document.addEventListener('click', function (e) {
        var link = e.target.closest && e.target.closest('.cardtext-name-link');
        if (link) {
            e.preventDefault();
            e.stopPropagation();
            showCardtextNamePopover(link);
            return;
        }
        var popover = document.getElementById('cardtextNamePopover');
        if (popover && !popover.hasAttribute('hidden')) {
            if (e.target.closest && e.target.closest('.cardtext-name-popover-close')) {
                hideCardtextNamePopover();
                return;
            }
            if (!(e.target.closest && e.target.closest('#cardtextNamePopover'))) {
                hideCardtextNamePopover();
            }
        }
    });

    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') hideCardtextNamePopover();
    });

    window.addEventListener('scroll', function () {
        hideCardtextNamePopover();
    }, true);
    window.addEventListener('resize', hideCardtextNamePopover);
}

/**
* 更新卡片資訊函數
* @param {object} cardData - 卡片資料物件
* 
* 更新所有卡片資訊欄位，包括:
* - 卡號、卡名、稀有度
* - 顏色（帶背景色）
* - 種類、等級、魂
* - Cost、Power、サイド
* - 觸發、特徵、效果
*/
function updateCardInfo(cardData) {
// 更新卡號
document.getElementById('cardno').textContent = cardData.cardno || '-' ;

// 更新卡名
document.getElementById('cardname').textContent = cardData.cardname || '-' ;

// 更新稀有度
document.getElementById('cardrare').textContent = cardData.cardrare || '-' ;

// 更新顏色（帶背景色）
// 中文/日文皆強制對應到統一顯示文字
const colorElement = document.getElementById('cardcolor');
const colorMap = {
    '青': { bg: '#0437F2', text: '藍' },
    '藍': { bg: '#0437F2', text: '藍' },
    '赤': { bg: '#F20404', text: '紅' },
    '紅': { bg: '#F20404', text: '紅' },
    '黄': { bg: '#F2E205', text: '黃' },
    '黃': { bg: '#F2E205', text: '黃' },
    '緑': { bg: '#04F240', text: '綠' },
    '綠': { bg: '#04F240', text: '綠' },
    '無': { bg: '#CCCCCC', text: '無' }
};

const color = cardData.cardcolor || '無';
const colorStyle = colorMap[color] || colorMap['無'];

colorElement.textContent = colorStyle.text;
colorElement.style.background = colorStyle.bg;
colorElement.style.color = '#fff';
colorElement.style.padding = '2px 16px';
colorElement.style.borderRadius = '2px';
colorElement.style.display = 'inline-block';

// 更新種類（0→角色、1→事件、2→名場面）
document.getElementById('cardkind').textContent = (cardData.cardkind !== undefined && cardData.cardkind !== null && cardData.cardkind !== '')
    ? getAdvKindLabel(cardData.cardkind)
    : '-' ;

// 更新等級
document.getElementById('cardlevel').textContent = cardData.cardlevel || '-' ;

// 更新魂
document.getElementById('cardsoul').textContent = cardData.cardsoul || '-' ;

// 更新Cost
document.getElementById('cardcost').textContent = cardData.cardcost || '-' ;

// 更新Power
document.getElementById('cardpower').textContent = cardData.cardpower || '-' ;

// 更新サイド
document.getElementById('cardside').textContent = cardData.cardside || '-' ;

// 更新觸發（WsTriggerMap：舊碼 1/1G 與英文 id bounce/gate 皆可對到顯示名）
(function () {
    var raw = cardData.cardtrigger;
    var el = document.getElementById('cardtrigger');
    var label = '-';
    if (window.WsTriggerMap && typeof window.WsTriggerMap.labelForCode === 'function') {
        label = window.WsTriggerMap.labelForCode(raw);
    } else if (raw != null && raw !== '') {
        label = String(raw);
    }
    el.textContent = label;
    el.title = (raw != null && String(raw) !== '' && String(raw) !== label) ? String(raw) : '';
})();

// 更新特徵
document.getElementById('cardfeatures').textContent = cardData.cardfeatures || '-' ;

// 更新效果（分段 + 能力標記高亮，需先防範 XSS）
document.getElementById('cardtext').innerHTML = formatCardTextHtml(cardData.cardtext || '-');
bindCardtextNamePopover();

console.log('卡片資訊已更新:', cardData.cardno);

// 同步結果識別帶（卡號／卡名／稀有度）
if (typeof refreshResultIdentity === 'function') {
    refreshResultIdentity();
}

// 6. 如果有載入詳細資訊，更新歷史紀錄補上真實卡名與稀有度 (有變動才寫入)
if (window._hasUserModified && typeof SearchHistory !== 'undefined' && cardData.cardno && cardData.cardno !== '-') {
    SearchHistory.addItem({
        cardNumber: cardData.cardno,
        cardName: cardData.cardname || '',
        cardRare: cardData.cardrare || '',
        cardTitle: (document.getElementById('cardTitle') && document.getElementById('cardTitle').selectedIndex >= 0)
            ? document.getElementById('cardTitle').options[document.getElementById('cardTitle').selectedIndex].text
            : ''
    });
}
}

// 載入並解析JSON資料:卡片資料 (帶入display number)
function loadCardData(cardNumber) {
// 從卡號提取作品代碼（例如：BD/W54-070SSP -> BAV_W129）
let standard = cardNumber.split('-')[0]; // 取得 BD/W54

// 判斷是 w (Weiss) 還是 s (Schwarz) 還是r (Rose)
let side = 'w'; // 預設
if (standard.includes('/')) {
  let parts = standard.split('/');
  if (parts.length > 1 && parts[1].length > 0) {
      side = parts[1].charAt(0).toLowerCase();
  }
}

standard = standard.replace('/','_');
const titleCode = standard; // 需要根據您的對應規則實現

// 構建JSON URL
let jsonUrl = `https://storage.googleapis.com/divine-vehicle-292507.appspot.com/cardDataInfo/content/ws/${titleCode}.json`;

if (cardNumber === 'BD/W54-070SSP') {
jsonUrl = `https://ws-cards.cloud/json/${titleCode}.json`;
}

// 顯示載入動畫
showOverlay('overlay-1');

// 使用 fetch 載入JSON
fetch(jsonUrl)
    .then(response => {
        if (!response.ok) {
            throw new Error('JSON載入失敗');
        }
        return response.json();
    })
    .then(data => {
        // 在JSON資料中找到對應的卡片
        let rawCardData = null;
        if (data.cards && Array.isArray(data.cards)) {
            // 參照 BAV_W129.json 的格式
            rawCardData = data.cards.find(c => c.id === cardNumber);
            rebuildCurrentSetNameIndex(data.cards, cardNumber);
        } else {
            // 相容舊格式
            rawCardData = data[cardNumber];
            var legacyCards = Object.keys(data).map(function (k) {
                var item = data[k] || {};
                if (!item.id && !item.cardno) item.id = k;
                if (!item.name && item.cardname) item.name = item.cardname;
                return item;
            });
            rebuildCurrentSetNameIndex(legacyCards, cardNumber);
        }

        // 預載全站字典，補齊跨作品卡名；載入後重繪一次效果文字
        var requestedCardNumber = cardNumber;
        fetchCardDictionary(function () {
            ensureDictNameIndex();
            var textEl = document.getElementById('cardtext');
            var noEl = document.getElementById('cardno');
            if (!textEl || !rawCardData) return;
            // 使用者已換卡則略過舊回應
            if (noEl && noEl.textContent && noEl.textContent !== requestedCardNumber) return;
            var latestText = Array.isArray(rawCardData.text)
                ? rawCardData.text.join('\n')
                : (rawCardData.cardtext || '');
            if (!latestText || latestText.indexOf('「') === -1) return;
            textEl.innerHTML = formatCardTextHtml(latestText);
        });

        if (rawCardData) {
            // 將新格式轉換為 updateCardInfo 需要的格式
            const cardData = {
                cardno: rawCardData.id || rawCardData.cardno || cardNumber,
                cardname: rawCardData.name || rawCardData.cardname,
                cardrare: rawCardData.rarity || rawCardData.cardrare,
                cardcolor: rawCardData.color || rawCardData.cardcolor,
                cardkind: rawCardData.kind !== undefined ? String(rawCardData.kind) : rawCardData.cardkind,
                cardlevel: rawCardData.level !== undefined ? String(rawCardData.level) : rawCardData.cardlevel,
                cardsoul: rawCardData.soul !== undefined ? String(rawCardData.soul) : rawCardData.cardsoul,
                cardcost: rawCardData.cost !== undefined ? String(rawCardData.cost) : rawCardData.cardcost,
                cardpower: rawCardData.power !== undefined ? String(rawCardData.power) : rawCardData.cardpower,
                cardside: rawCardData.side || rawCardData.cardside,
                cardtrigger: rawCardData.trigger !== undefined ? String(rawCardData.trigger) : rawCardData.cardtrigger,
                cardfeatures: Array.isArray(rawCardData.features) ? rawCardData.features.join('・') : rawCardData.cardfeatures,
                cardtext: Array.isArray(rawCardData.text) ? rawCardData.text.join('\n') : rawCardData.cardtext
            };

            //更新搜尋關鍵字（含各連結的無障礙名稱與畫面上的卡號）
            if (typeof window.updateExternalSearchLinks === 'function') {
                window.updateExternalSearchLinks(cardNumber, cardData.cardname || '');
            }


            window._statsCardExtra = {
                pack: rawCardData.pack || rawCardData.packName || rawCardData.set_name || '',
                firstRelease: rawCardData.firstRelease || rawCardData.releaseDate || rawCardData.release_date || rawCardData.release || ''
            };
            console.log('載入的卡片資料:', cardData);
            updateCardInfo(cardData);
            hideInfoMask();
            
            // ===== 此卡其他稀有度：圖片橫滑（篩選條件下拉仍保留） =====
            let baseCardNumber = cardNumber;
            const baseMatch = cardNumber.match(/^(.+-\d+)/);
            if (baseMatch) {
                baseCardNumber = baseMatch[1];
            }

            let relatedCards = [];
            if (data.cards && Array.isArray(data.cards)) {
                relatedCards = data.cards.filter(c => c.id && c.id.startsWith(baseCardNumber));
            } else {
                relatedCards = Object.keys(data).filter(k => k.startsWith(baseCardNumber)).map(k => {
                    var item = data[k] || {};
                    if (!item.id && !item.cardno) item.id = k;
                    return item;
                });
            }

            // 過濾掉可能因為數字前綴相同但長度不同的卡號 (例如 097 和 0970)
            relatedCards = relatedCards.filter(c => {
                const id = c.id || c.cardno;
                if (!id) return false;
                if (id === baseCardNumber) return true;
                const rest = id.substring(baseCardNumber.length);
                return !/^\d/.test(rest);
            });

            // 不再把稀有度塞進篩選條件下拉；改由左欄圖片橫滑挑選
            const existingGroup = document.getElementById('rareFilterGroup');
            if (existingGroup) {
                existingGroup.remove();
            }

            if (typeof RarityVariantsModule !== 'undefined') {
                RarityVariantsModule.renderVariants(relatedCards, cardNumber);
            }
            // =====================================

        } else {
            console.error('找不到卡號:', cardNumber);
            showInfoMask('notfound');
            if (typeof RarityVariantsModule !== 'undefined') {
                RarityVariantsModule.resetUI();
            }
        }
    })
    .catch(error => {
        console.error('載入卡片資料失敗:', error);
        showInfoMask('error');
        if (typeof RarityVariantsModule !== 'undefined') {
            RarityVariantsModule.resetUI();
        }
    })
    .finally(() => {
        // 隱藏載入動畫
        hideOverlay('overlay-1');
    });
}



/**
* 顯示/隱藏 overlay
*/
function showOverlay(overlayId) {
const overlay = document.getElementById(overlayId);
if (overlay) {
    overlay.style.display = 'block';
}
}

function hideOverlay(overlayId) {
const overlay = document.getElementById(overlayId);
if (overlay) {
    overlay.style.display = 'none';
    overlay.classList.remove('is-unavailable');
}
}

/**
* 價格／庫存載入中：還原 spinner overlay
* @param {string} overlayId
* @param {string} label
*/
function showChartLoading(overlayId, label) {
    var overlay = document.getElementById(overlayId);
    if (!overlay) return;
    overlay.innerHTML =
        '<div class="overlay" role="status">' +
        '<i class="fas fa-3x fa-sync-alt fa-spin" aria-hidden="true"></i>' +
        '<div class="text-bold pt-2">' + label + '</div></div>';
    overlay.classList.remove('is-unavailable');
    overlay.style.display = 'block';
}

/**
* 價格／庫存無法取得：以 overlay 提示（對齊卡片資訊 infoSwiperMask 寫法）
* 不發右上角 toast，避免打斷閱讀；訊息留在對應圖表區塊。
* @param {string} overlayId
* @param {string} message
*/
function showChartUnavailable(overlayId, message) {
    var overlay = document.getElementById(overlayId);
    if (!overlay) return;
    overlay.innerHTML =
        '<div class="overlay overlay-unavailable" role="status">' +
        '<div class="overlay-unavailable-text">' +
        '<i class="fas fa-exclamation-circle mr-2" aria-hidden="true"></i>' +
        message +
        '</div></div>';
    overlay.classList.add('is-unavailable');
    overlay.style.display = 'block';
}

// 顯示/隱藏卡片資訊遮罩
// reason: 'notfound' = 字典裡沒有這張卡；'error' = 資料載入失敗（可重試）
// 兩者對讀者的下一步完全不同，不能都寫「無法取得資料」
function showInfoMask(reason) {
    const swiper = document.getElementById('infoSwiper');
    const mask = document.getElementById('infoSwiperMask');
    const text = document.getElementById('infoSwiperMaskText');
    if (mask && swiper) {
        if (text) {
            text.innerHTML = reason === 'error'
                ? '<i class="fas fa-exclamation-circle mr-2" aria-hidden="true"></i>詳細資料載入失敗，請重新整理頁面'
                : '<i class="fas fa-exclamation-circle mr-2" aria-hidden="true"></i>此卡號查無詳細資料';
        }
        mask.classList.add('active');
        swiper.classList.add('has-mask');
    }
}

function hideInfoMask() {
    const swiper = document.getElementById('infoSwiper');
    const mask = document.getElementById('infoSwiperMask');
    if (mask && swiper) {
        mask.classList.remove('active');
        swiper.classList.remove('has-mask');
    }
}

// ====================================================
// 搜尋歷史紀錄模組
// - 使用 localStorage 記錄最近查看的 10 張卡片
// - 提供快速回查功能
// ====================================================

var SearchHistory = (function() {
var STORAGE_KEY = 'wsCardsSearchHistory';
var MAX_ITEMS = 10;

/**
 * 取得歷史紀錄
 * @returns {Array} 歷史紀錄陣列
 */
function getHistory() {
    try {
        var data = localStorage.getItem(STORAGE_KEY);
        return data ? JSON.parse(data) : [];
    } catch (e) {
        console.error('讀取搜尋歷史失敗:', e);
        return [];
    }
}

/**
 * 儲存歷史紀錄
 * @param {Array} history - 歷史紀錄陣列
 */
function saveHistory(history) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
    } catch (e) {
        console.error('儲存搜尋歷史失敗:', e);
    }
}

/**
 * 新增一筆歷史紀錄
 * @param {object} item - { cardNumber, cardName, cardTitle, cardRare, timestamp }
 */
function addItem(item) {
    if (!item || !item.cardNumber) return;

    function normalizeText(value) {
        if (value === null || value === undefined) return '';
        var text = String(value).trim();
        return (text === '-' || text === '?') ? '' : text;
    }

    var normalizedItem = {
        cardNumber: normalizeText(item.cardNumber),
        cardName: normalizeText(item.cardName),
        cardRare: normalizeText(item.cardRare),
        cardTitle: normalizeText(item.cardTitle)
    };

    if (!normalizedItem.cardNumber) return;

    var history = getHistory();
    var existing = null;

    // 移除重複項（同一張卡號）
    history = history.filter(function(h) {
        if (h.cardNumber === normalizedItem.cardNumber) {
            existing = h;
            return false;
        }
        return true;
    });

    // 避免空值覆蓋：若新資料缺欄位，沿用舊紀錄
    if (existing) {
        normalizedItem.cardName = normalizedItem.cardName || normalizeText(existing.cardName);
        normalizedItem.cardRare = normalizedItem.cardRare || normalizeText(existing.cardRare);
        normalizedItem.cardTitle = normalizedItem.cardTitle || normalizeText(existing.cardTitle);
    }

    // 加入時間戳
    normalizedItem.timestamp = Date.now();

    // 插入到最前面
    history.unshift(normalizedItem);

    // 超過上限就截斷
    if (history.length > MAX_ITEMS) {
        history = history.slice(0, MAX_ITEMS);
    }

    saveHistory(history);
    renderHistory();
    console.log('搜尋歷史已新增:', normalizedItem.cardNumber);
}

/**
 * 移除特定歷史紀錄
 * @param {string} cardNumber - 卡號
 */
function removeItem(cardNumber) {
    var history = getHistory();
    history = history.filter(function(h) {
        return h.cardNumber !== cardNumber;
    });
    saveHistory(history);
    renderHistory();
}

/**
 * 清空所有歷史紀錄
 */
function clearAll() {
    // 清除無法復原，所以先確認；按鈕直接寫出動作，不用「確定 / 取消」
    var count = getHistory().length;
    if (count > 0 && typeof Swal !== 'undefined') {
        showWsAlert({
            icon: 'warning',
            title: '清除全部查詢紀錄？',
            text: '將移除 ' + count + ' 筆紀錄，清除後無法復原。',
            showCancelButton: true,
            confirmButtonText: '清除紀錄',
            cancelButtonText: '保留',
            focusCancel: true
        }).then(function(result) {
            if (!result.isConfirmed) return;
            localStorage.removeItem(STORAGE_KEY);
            renderHistory();
            console.log('搜尋歷史已全部清除');
        });
        return;
    }

    localStorage.removeItem(STORAGE_KEY);
    renderHistory();
    console.log('搜尋歷史已全部清除');
}

/**
 * 格式化時間差
 * @param {number} timestamp - 時間戳
 * @returns {string} 格式化後的時間文字
 */
function formatTimeAgo(timestamp) {
    var now = Date.now();
    var diff = now - timestamp;
    var minutes = Math.floor(diff / 60000);
    var hours = Math.floor(diff / 3600000);
    var days = Math.floor(diff / 86400000);

    if (minutes < 1) return '剛剛';
    if (minutes < 60) return minutes + ' 分鐘前';
    if (hours < 24) return hours + ' 小時前';
    if (days < 7) return days + ' 天前';
    // 超過一週顯示日期
    var date = new Date(timestamp);
    return (date.getMonth() + 1) + '/' + date.getDate();
}

/**
 * 稀有度對應顏色
 */
function getRareColor(rare) {
    if (!rare) return '#718096';
    var r = rare.toUpperCase();
    if (r.indexOf('SSP') >= 0 || r.indexOf('SEC') >= 0 || r.indexOf('SP') >= 0) return '#e53e3e';
    if (r.indexOf('SR') >= 0 || r.indexOf('OFR') >= 0) return '#d69e2e';
    if (r.indexOf('RRR') >= 0) return '#805ad5';
    if (r.indexOf('RR') >= 0) return '#3182ce';
    if (r.indexOf('R') >= 0) return '#38a169';
    return '#718096';
}

/**
 * 依卡號組出縮圖網址（與 buildCardImageUrls 相同邏輯，避免依賴宣告順序）
 */
function getHistoryThumbUrls(cardId) {
    if (!cardId || cardId.indexOf('-') < 0) {
        return { primary: '', fallback: '' };
    }
    if (typeof buildCardImageUrls === 'function') {
        return buildCardImageUrls(cardId);
    }
    var card_Num = cardId;
    var card_first = card_Num.substr(0, 1);
    var card_second = card_Num.substr(0, card_Num.indexOf('-'));
    card_second = card_second.replace('/', '_');
    var card_third = card_Num.replace('/', '_').replace('-', '_');
    return {
        primary: 'https://imgs.devilfox.net/ws/' + card_second.toLowerCase() + '/' + card_third.toLowerCase() + '.png',
        fallback: 'https://ws-tcg.com/wordpress/wp-content/images/cardlist/' + card_first.toLowerCase() + '/' + card_second.toLowerCase() + '/' + card_third.toLowerCase() + '.png'
    };
}

/**
 * 渲染歷史紀錄到 DOM
 */
function renderHistory() {
    var container = document.getElementById('searchHistoryContainer');
    var wrapper = document.getElementById('searchHistoryWrapper');
    if (!container || !wrapper) return;

    var history = getHistory();

    if (history.length === 0) {
        wrapper.style.display = 'none';
        return;
    }

    wrapper.style.display = 'block';

    // 更新計數
    var countEl = document.getElementById('historyCount');
    if (countEl) {
        countEl.textContent = history.length + ' 張';
    }

    var html = '';
    history.forEach(function(item, index) {
        var rareColor = getRareColor(item.cardRare);
        var timeAgo = formatTimeAgo(item.timestamp);
        var thumbs = getHistoryThumbUrls(item.cardNumber);
        var delay = Math.min(index, 8) * 45;

        // 縮圖軌道：卡面縮圖 + 稀有度角標 + mono 卡號
        html += '<div class="history-item" data-card-number="' + escapeHtml(item.cardNumber) + '" title="查詢 ' + escapeHtml(item.cardNumber) + '" style="--rail-delay:' + delay + 'ms">';
        html += '  <div class="history-item-main" role="button" tabindex="0" aria-label="查詢 ' + escapeHtml(item.cardNumber) + (item.cardName ? ' ' + escapeHtml(item.cardName) : '') + '" onclick="SearchHistory.clickItem(\'' + escapeJsString(item.cardNumber) + '\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();SearchHistory.clickItem(\'' + escapeJsString(item.cardNumber) + '\');}">';
        html += '    <div class="history-thumb" style="--rare-color:' + rareColor + '">';
        if (thumbs.primary) {
            html += '      <img class="history-thumb-img" src="' + escapeHtml(thumbs.primary) + '" alt="" loading="lazy" decoding="async" onerror="if(this.dataset.fb!==\'1\'){this.dataset.fb=\'1\';this.src=\'' + escapeJsString(thumbs.fallback) + '\';}else{this.classList.add(\'is-broken\');}">';
        }
        html += '      <span class="history-rare-badge" style="background:' + rareColor + '">' + escapeHtml(item.cardRare || '?') + '</span>';
        html += '    </div>';
        html += '    <div class="history-item-info">';
        html += '      <span class="history-card-number">' + escapeHtml(item.cardNumber) + '</span>';
        html += '      <span class="history-card-name">' + escapeHtml(item.cardName || '') + '</span>';
        html += '      <span class="history-time">' + timeAgo + '</span>';
        html += '    </div>';
        html += '  </div>';
        // 12 個都叫「移除」的按鈕對讀螢幕軟體是無解的，名稱必須指出移除哪一張
        html += '  <button type="button" class="history-remove-btn" onclick="event.stopPropagation(); SearchHistory.removeItem(\'' + escapeJsString(item.cardNumber) + '\')" title="從紀錄中移除 ' + escapeHtml(item.cardNumber) + '" aria-label="從紀錄中移除 ' + escapeHtml(item.cardNumber) + '">';
        html += '    <i class="fas fa-times" aria-hidden="true"></i>';
        html += '  </button>';
        html += '</div>';
    });

    container.innerHTML = html;
}

/**
 * HTML 跳脫
 */
function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * JS 字串跳脫（用於 onclick 屬性）
 */
function escapeJsString(str) {
    if (!str) return '';
    return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"');
}

/**
 * 點擊歷史紀錄項目 → 觸發搜尋
 * 已是明確卡號，不要彈出建議干擾操作。
 * @param {string} cardNumber - 卡號
 */
function clickItem(cardNumber) {
    console.log('從歷史紀錄快速搜尋:', cardNumber);

    suppressSuggestionsAfterSelect();
    if (_mobileSearchActive) closeMobileSearchOverlay();
    else hideCardNameSearchResults();

    var inputEl = document.getElementById('xxxx');
    if (inputEl) {
        inputEl.value = cardNumber;
        // 更新自動搜尋計時，但不 dispatch input（避免建議／手機 sheet 重開）
        _handleSearchInputState(cardNumber);
    }

    if (typeof searchByCardNumber === 'function') {
        searchByCardNumber(cardNumber);
    }
}

/**
 * 收集當前卡片的資訊，用於加入歷史紀錄
 * @returns {object|null}
 */
function collectCurrentCardInfo() {
    var cardNoEl = document.getElementById('cardno');
    var cardNameEl = document.getElementById('cardname');
    var cardRareEl = document.getElementById('cardrare');
    var cardTitleEl = document.getElementById('cardTitle');

    var cardNumber = cardNoEl ? cardNoEl.textContent.trim() : '';
    if (!cardNumber || cardNumber === '-' || cardNumber === 'BD/W54-070SSP') {
        // 嘗試從 cardNumber select 取得
        var selectEl = document.getElementById('cardNumber');
        if (selectEl && selectEl.selectedIndex >= 0) {
            cardNumber = selectEl.options[selectEl.selectedIndex].text.trim();
        }
    }

    if (!cardNumber || isCascadePlaceholderValue(cardNumber) || isCascadePlaceholderText(cardNumber)) {
        return null;
    }

    return {
        cardNumber: cardNumber,
        cardName: cardNameEl ? cardNameEl.textContent.trim() : '',
        cardRare: cardRareEl ? cardRareEl.textContent.trim() : '',
        cardTitle: cardTitleEl ? (cardTitleEl.options[cardTitleEl.selectedIndex] ? cardTitleEl.options[cardTitleEl.selectedIndex].text.trim() : '') : ''
    };
}

/**
 * 初始化：頁面載入時渲染歷史
 */
function init() {
    renderHistory();
}

// 公開 API
return {
    getHistory: getHistory,
    addItem: addItem,
    removeItem: removeItem,
    clearAll: clearAll,
    renderHistory: renderHistory,
    clickItem: clickItem,
    collectCurrentCardInfo: collectCurrentCardInfo,
    init: init
};
})();

// ====================================================
// 卡面收藏（星形）
// - 星形浮在卡圖右上角；僅在卡面成功顯示後出現
// - 本機 localStorage 為主；登入且 Firestore 可用時雙寫雲端
// ====================================================

var CardFavorites = (function() {
    var STORAGE_KEY = 'wsCardsFavorites';
    var MAX_ITEMS = 100;
    var cloudUser = null;
    var mergeInFlight = null;
    var authUnsub = null;

    function normalizeText(value) {
        if (value === null || value === undefined) return '';
        var text = String(value).trim();
        return (text === '-' || text === '?') ? '' : text;
    }

    function getFb() {
        return (typeof window !== 'undefined' && window.WsFirebase) ? window.WsFirebase : null;
    }

    function canUseCloud() {
        var fb = getFb();
        return !!(fb && fb.ready && fb.firestoreReady && cloudUser);
    }

    function getFavorites() {
        try {
            var data = localStorage.getItem(STORAGE_KEY);
            return data ? JSON.parse(data) : [];
        } catch (e) {
            console.error('讀取收藏清單失敗:', e);
            return [];
        }
    }

    function saveFavorites(list) {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
        } catch (e) {
            console.error('儲存收藏清單失敗:', e);
        }
    }

    function isFavorite(cardNumber) {
        var target = normalizeText(cardNumber);
        if (!target) return false;
        return getFavorites().some(function(item) {
            return item && item.cardNumber === target;
        });
    }

    function getCurrentCardNumber() {
        var selectEl = document.getElementById('cardNumber');
        if (selectEl && selectEl.selectedIndex >= 0) {
            var selected = normalizeText(selectEl.options[selectEl.selectedIndex].text);
            if (selected && !isCascadePlaceholderText(selected) && !isCascadePlaceholderValue(selected)) {
                return selected.indexOf(' ') >= 0 ? selected.substr(0, selected.indexOf(' ')) : selected;
            }
            var selectedValue = normalizeText(selectEl.value);
            if (selectedValue && !isCascadePlaceholderValue(selectedValue)) {
                return selectedValue;
            }
        }

        var cardNoEl = document.getElementById('cardno');
        var fromInfo = cardNoEl ? normalizeText(cardNoEl.textContent) : '';
        if (fromInfo && !isCascadePlaceholderText(fromInfo) && !isCascadePlaceholderValue(fromInfo)) {
            return fromInfo;
        }
        return '';
    }

    function collectMeta(cardNumber) {
        var cardNameEl = document.getElementById('cardname');
        var cardRareEl = document.getElementById('cardrare');
        var cardTitleEl = document.getElementById('cardTitle');
        return {
            cardNumber: cardNumber,
            cardName: cardNameEl ? normalizeText(cardNameEl.textContent) : '',
            cardRare: cardRareEl ? normalizeText(cardRareEl.textContent) : '',
            cardTitle: (cardTitleEl && cardTitleEl.selectedIndex >= 0)
                ? normalizeText(cardTitleEl.options[cardTitleEl.selectedIndex].text)
                : '',
            source: 'line',
            timestamp: Date.now()
        };
    }

    function isCardImageReady() {
        var img = document.getElementById('cardImg');
        if (!img) return false;
        if (img.style.display === 'none') return false;
        if (!img.getAttribute('src') && !img.src) return false;
        if (img.naturalWidth === 0) return false;
        return true;
    }

    /** Like Burst：重播前先移除 .on 並觸發 reflow */
    function playLikeBurst(btn) {
        if (!btn) return;
        btn.classList.remove('on');
        void btn.offsetWidth;
        btn.classList.add('on');
    }

    /**
     * @param {boolean} favorited
     * @param {{burst?: boolean}=} opts
     */
    function updateButtonDom(favorited, opts) {
        opts = opts || {};
        var btn = document.getElementById('cardFavoriteBtn');
        if (!btn) return;
        btn.classList.toggle('is-favorited', !!favorited);
        btn.setAttribute('aria-pressed', favorited ? 'true' : 'false');
        btn.setAttribute('aria-label', favorited ? '移出願望清單' : '加入願望清單');
        btn.title = favorited ? '移出願望清單' : '加入願望清單';
        var icon = btn.querySelector('i');
        if (icon) {
            icon.className = favorited ? 'fas fa-star' : 'far fa-star';
        }
        if (opts.burst && favorited) {
            playLikeBurst(btn);
        } else if (!favorited) {
            btn.classList.remove('on');
        }
    }

    function hideButton() {
        var btn = document.getElementById('cardFavoriteBtn');
        if (!btn) return;
        btn.hidden = true;
        btn.classList.remove('is-favorited', 'on');
        btn.setAttribute('aria-pressed', 'false');
        btn.setAttribute('aria-label', '加入願望清單');
        btn.title = '加入願望清單';
        var icon = btn.querySelector('i');
        if (icon) icon.className = 'far fa-star';
    }

    function syncButton() {
        var btn = document.getElementById('cardFavoriteBtn');
        if (!btn) return;

        var cardNumber = getCurrentCardNumber();
        if (!cardNumber || !isCardImageReady()) {
            hideButton();
            return;
        }

        btn.hidden = false;
        updateButtonDom(isFavorite(cardNumber));
    }

    // 收藏／雲端同步改為靜默：星形狀態與 favorites 頁面本身就是回饋
    function showSyncToast(title, ok) {
        console.log('[收藏同步]', ok ? 'ok' : 'info', title || '');
    }

    /** 本機與雲端聯集；同一卡號取較新 timestamp 的中繼資料 */
    function mergeFavoriteLists(localList, remoteList) {
        var map = {};
        function upsert(item) {
            if (!item || !item.cardNumber) return;
            var key = String(item.cardNumber).trim();
            if (!key) return;
            var ts = typeof item.timestamp === 'number' ? item.timestamp : 0;
            var prev = map[key];
            if (!prev || ts >= (prev.timestamp || 0)) {
                map[key] = {
                    cardNumber: key,
                    cardName: normalizeText(item.cardName),
                    cardRare: normalizeText(item.cardRare),
                    cardTitle: normalizeText(item.cardTitle),
                    source: normalizeText(item.source) || 'line',
                    timestamp: ts || Date.now()
                };
            }
        }
        (localList || []).forEach(upsert);
        (remoteList || []).forEach(upsert);
        return Object.keys(map)
            .map(function(k) { return map[k]; })
            .sort(function(a, b) { return (b.timestamp || 0) - (a.timestamp || 0); })
            .slice(0, MAX_ITEMS);
    }

    function pushMissingToCloud(merged, remoteList) {
        var fb = getFb();
        if (!canUseCloud() || !fb) return Promise.resolve(true);
        var remoteKeys = {};
        (remoteList || []).forEach(function(item) {
            if (item && item.cardNumber) remoteKeys[item.cardNumber] = true;
        });
        var missing = (merged || []).filter(function(item) {
            return item && item.cardNumber && !remoteKeys[item.cardNumber];
        });
        if (!missing.length) return Promise.resolve(true);

        var chain = Promise.resolve();
        missing.forEach(function(item) {
            chain = chain.then(function() {
                return fb.addCardFavorite(item).catch(function(err) {
                    console.error('上傳收藏失敗:', item.cardNumber, err);
                    return false;
                });
            });
        });
        return chain.then(function() { return true; });
    }

    function mergeLocalAndCloud() {
        var fb = getFb();
        if (!canUseCloud() || !fb) return Promise.resolve();
        if (mergeInFlight) return mergeInFlight;

        mergeInFlight = fb.loadCardFavorites()
            .then(function(remote) {
                var local = getFavorites();
                var merged = mergeFavoriteLists(local, remote || []);
                saveFavorites(merged);
                syncButton();
                return pushMissingToCloud(merged, remote || []).then(function() {
                    if ((remote || []).length && local.length === 0) {
                        showSyncToast('已載入雲端願望清單', true);
                    } else if (local.length && !(remote || []).length) {
                        showSyncToast('本機願望清單已上傳雲端', true);
                    } else if (local.length || (remote || []).length) {
                        showSyncToast('願望清單已與雲端同步', true);
                    }
                });
            })
            .catch(function(err) {
                console.error('願望清單雲端合併失敗:', err);
                showSyncToast('雲端願望清單讀取失敗（繼續用本機）', false);
            })
            .then(function() {
                mergeInFlight = null;
            });

        return mergeInFlight;
    }

    function syncAddToCloud(meta) {
        var fb = getFb();
        if (!canUseCloud() || !fb) return Promise.resolve(false);
        return fb.addCardFavorite(meta).catch(function(err) {
            console.error('收藏雲端寫入失敗:', err);
            return false;
        });
    }

    function syncRemoveFromCloud(cardNumber) {
        var fb = getFb();
        if (!canUseCloud() || !fb) return Promise.resolve(false);
        return fb.removeCardFavorite(cardNumber).catch(function(err) {
            console.error('收藏雲端刪除失敗:', err);
            return false;
        });
    }

    function toggleCurrent() {
        var cardNumber = getCurrentCardNumber();
        if (!cardNumber || !isCardImageReady()) return;

        var list = getFavorites();
        var existingIndex = -1;
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].cardNumber === cardNumber) {
                existingIndex = i;
                break;
            }
        }

        var nowFavorited;
        var meta = null;
        if (existingIndex >= 0) {
            list.splice(existingIndex, 1);
            nowFavorited = false;
        } else {
            meta = collectMeta(cardNumber);
            list.unshift(meta);
            if (list.length > MAX_ITEMS) {
                list = list.slice(0, MAX_ITEMS);
            }
            nowFavorited = true;
        }

        saveFavorites(list);
        updateButtonDom(nowFavorited, { burst: nowFavorited });

        var cloudPromise = nowFavorited
            ? syncAddToCloud(meta)
            : syncRemoveFromCloud(cardNumber);

        cloudPromise.then(function(ok) {
            var detail = cardNumber;
            if (!canUseCloud()) {
                detail += ' · 已存本機';
            } else if (ok) {
                detail += ' · 已同步雲端';
            } else {
                detail += ' · 已存本機（雲端同步失敗）';
            }
            console.log(nowFavorited ? '[已加入願望清單]' : '[已移出願望清單]', detail);
        });
    }

    function onClick(event) {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        toggleCurrent();
    }

    function onAuthChanged(user) {
        cloudUser = user || null;
        if (cloudUser && canUseCloud()) {
            mergeLocalAndCloud();
        } else {
            syncButton();
        }
    }

    function bindAuth() {
        var fb = getFb();
        if (!fb || typeof fb.onAuth !== 'function') return;
        if (authUnsub) return;
        authUnsub = fb.onAuth(onAuthChanged);
    }

    function init() {
        var btn = document.getElementById('cardFavoriteBtn');
        if (btn && !btn.dataset.favoriteBound) {
            btn.addEventListener('click', onClick);
            btn.dataset.favoriteBound = '1';
        }
        bindAuth();
        syncButton();
    }

    return {
        init: init,
        syncButton: syncButton,
        hideButton: hideButton,
        isFavorite: isFavorite,
        getFavorites: getFavorites,
        toggleCurrent: toggleCurrent,
        mergeLocalAndCloud: mergeLocalAndCloud
    };
})();

/**
* 取得週分桶 key（以週一為週首）
* @param {Date} d
* @returns {string}
*/
function _getWeekBucketKey(d) {
    var mondayOffset = (d.getDay() + 6) % 7;
    var monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - mondayOffset);
    var m = monday.getMonth() + 1;
    var day = monday.getDate();
    return monday.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
}

/**
* 下載圖專用：超過 threshold 筆時改為每週聚合
* 價格與庫存皆取該週最後一筆有效值，X 軸 label 為該週最後一個日期
* @param {Array} labels
* @param {Array} priceData
* @param {Array} stockData
* @param {number} [threshold=90]
* @returns {{labels: Array, priceData: Array, stockData: Array, aggregated: boolean}}
*/
function _aggregateWeeklyForStatsExport(labels, priceData, stockData, threshold) {
    threshold = threshold || 90;
    if (!labels || labels.length <= threshold) {
        return {
            labels: labels,
            priceData: priceData,
            stockData: stockData,
            aggregated: false
        };
    }

    var buckets = {};
    var weekOrder = [];

    for (var i = 0; i < labels.length; i++) {
        var d = parseLabelToDate(labels[i]);
        if (!d) continue;

        var weekKey = _getWeekBucketKey(d);
        if (!buckets[weekKey]) {
            buckets[weekKey] = { label: labels[i], price: null, stock: null };
            weekOrder.push(weekKey);
        } else {
            buckets[weekKey].label = labels[i];
        }

        var p = priceData[i];
        if (p !== null && p !== undefined && !isNaN(Number(p))) {
            buckets[weekKey].price = p;
        }
        var s = stockData[i];
        if (s !== null && s !== undefined && !isNaN(Number(s))) {
            buckets[weekKey].stock = s;
        }
    }

    var outLabels = [];
    var outPrice = [];
    var outStock = [];
    for (var j = 0; j < weekOrder.length; j++) {
        var bucket = buckets[weekOrder[j]];
        outLabels.push(bucket.label);
        outPrice.push(bucket.price);
        outStock.push(bucket.stock);
    }

    return {
        labels: outLabels,
        priceData: outPrice,
        stockData: outStock,
        aggregated: true
    };
}

/**
* 依價格 labels 對齊庫存資料（找不到的日期填 null）
* @param {Array} labels
* @returns {Array}
*/
function _alignStockToLabels(labels) {
    if (!labels || labels.length === 0) return [];
    // 同一天可能有 10:00 / 17:00 兩筆，不能再用日期當唯一鍵，否則後一筆會蓋掉前一筆。
    var buckets = {};
    for (var i = 0; i < _rawStockLabels.length; i++) {
        var stockKey = chartDateKey(_rawStockLabels[i]) || String(_rawStockLabels[i]);
        if (!buckets[stockKey]) buckets[stockKey] = [];
        buckets[stockKey].push(_rawStockData[i]);
    }
    var used = {};
    return labels.map(function(label) {
        var key = chartDateKey(label) || String(label);
        var occurrence = used[key] || 0;
        used[key] = occurrence + 1;
        var list = buckets[key];
        if (!list || occurrence >= list.length) return null;
        return list[occurrence];
    });
}

/**
* 統計圖匯出用 X 軸日期格式化
* @param {string} value
* @returns {string}
*/
function _formatStatsChartXTick(value) {
    if (typeof value !== 'string') return value;
    if (value.length === 8 && value.indexOf('-') < 0 && value.indexOf('/') < 0) {
        return value.substring(4, 6) + '/' + value.substring(6, 8);
    }
    if (value.indexOf('-') >= 0) {
        var dashParts = value.split('-');
        if (dashParts.length === 3) return dashParts[1] + '/' + dashParts[2];
    }
    if (value.indexOf('/') >= 0) {
        var slashParts = value.split('/');
        if (slashParts.length === 3) return slashParts[1] + '/' + slashParts[2];
    }
    return value;
}

/**
* 匯出圖的色彩系統（固定深色海報色票，不跟隨頁面淺／深模式）。
*
* 這張圖的使用場景是被貼進 LINE 群組、被縮到拇指大小掃一眼，所以它是一張
* 海報而不是頁面截圖。整張圖只有一個色相（金），加上漲跌兩色；階層靠
* 「墨 / 紙 / 墨」三段地色和字級落差撐起來，不靠更多顏色或更多方框。
*
* 頁面 UI 用墨色濃淡表示漲跌（.price-up / .price-down），匯出圖用色相 ——
* 因為轉貼出去的圖沒有 hover、沒有圖例，一眼要看得出漲還是跌。
* 方向定義跟隨台／日市場慣例：漲為紅、跌為綠。
*/
function getStatsExportTheme() {
    // 固定深色海報色票，避免貼到 LINE／社群時因使用者主題不同而長得不一樣。
    return {
        isDark: true,
        ink: '#14110d',
        inkDeep: '#0b0907',
        inkText: '#f4f1e6',
        inkMuted: '#c3bda9',
        inkGold: '#e2bd77',
        inkGoldSoft: '#b99f6d',
        inkHairline: 'rgba(226, 189, 119, 0.32)',
        inkHairlineSoft: 'rgba(226, 189, 119, 0.15)',
        paper: '#22241f',
        paperText: '#f0eee4',
        paperMuted: '#a8a89c',
        paperSubtle: '#93958a',
        paperGold: '#dbb96e',
        paperHairline: 'rgba(240, 238, 228, 0.17)',
        paperRule: 'rgba(219, 185, 110, 0.45)',
        line: '#e0b967',
        lineRgb: '224, 185, 103',
        column: 'rgba(240, 238, 228, 0.10)',
        up: '#ff8b82',
        down: '#72c79b',
        upOnPaper: '#ff9a91',
        downOnPaper: '#7fd0a6'
    };
}

/**
* 匯出圖字體分工（對齊行情室頁面）：
* 顯示明朝／UI 角ゴシック／數據 mono／頁腳襯線。
* Canvas fillText 只會畫「當下已載入」的字重，動筆前要先 load。
*/
var STATS_FONT_DISPLAY = '"Zen Old Mincho", "Noto Serif TC", serif';
var STATS_FONT_UI = '"Zen Kaku Gothic New", "Noto Sans TC", sans-serif';
var STATS_FONT_MONO = '"IBM Plex Mono", ui-monospace, monospace';
var STATS_FONT_SERIF = '"Noto Serif TC", "Zen Old Mincho", serif';

/** @param {string|number} weight @param {string|number} sizePx @param {string} family */
function _statsFont(weight, sizePx, family) {
    return String(weight) + ' ' + sizePx + 'px ' + family;
}

/**
* 動筆前先把要用到的字重載進來，並且設上限，字型 CDN 掛掉時
* 圖還是要生得出來。
* @returns {Promise}
*/
function _statsFontsReady() {
    if (typeof Promise === 'undefined') return null;
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    var sample = '0123456789¥%價格庫存最高最低今日WS-Cards卡片雲';
    var specs = [
        _statsFont(500, 12, STATS_FONT_DISPLAY),
        _statsFont(700, 30, STATS_FONT_DISPLAY),
        _statsFont(400, 12, STATS_FONT_UI),
        _statsFont(500, 12, STATS_FONT_UI),
        _statsFont(700, 20, STATS_FONT_UI),
        _statsFont(400, 12, STATS_FONT_MONO),
        _statsFont(500, 12, STATS_FONT_MONO),
        _statsFont(700, 24, STATS_FONT_MONO),
        _statsFont(700, 62, STATS_FONT_MONO),
        _statsFont(500, 11, STATS_FONT_SERIF)
    ];
    var jobs = [];
    for (var i = 0; i < specs.length; i++) {
        jobs.push(document.fonts.load(specs[i], sample));
    }
    return Promise.race([
        Promise.all(jobs).catch(function() { /* 字型載不到也要出圖 */ }),
        new Promise(function(resolve) { setTimeout(resolve, 1400); })
    ]);
}

/**
* 整理匯出圖要畫的走勢資料（價格 + 庫存），時間範圍跟隨 priceTimeRange 選單。
* 走勢是自己畫的，不再截 Chart.js 的圖 —— 2x 輸出下向量筆畫才不會糊，
* 也才控制得住最高／最低／今日這幾個標記。
* @returns {{labels: Array, price: Array, stock: Array, months: number}|null}
*/
function _buildStatsExportSeries() {
    if (!_rawPriceLabels || _rawPriceLabels.length === 0) return null;

    var months = 12;
    var priceTimeSelect = document.getElementById('priceTimeRange');
    if (priceTimeSelect) months = parseInt(priceTimeSelect.value, 10) || 12;

    var filtered = filterDataByMonths(_rawPriceLabels, _rawPriceData, months);
    if (!filtered.labels || filtered.labels.length === 0) return null;

    var stock = _alignStockToLabels(filtered.labels);
    var weekly = _aggregateWeeklyForStatsExport(filtered.labels, filtered.data, stock, 90);

    return {
        labels: weekly.labels,
        price: weekly.priceData,
        stock: weekly.stockData,
        months: months
    };
}

/**
* 找出好看又不說謊的軸刻度：每一條格線都會標上數字，
* 所以基準線不從 0 開始也讀得出來。
* @returns {{lo: number, hi: number, step: number}}
*/
function _niceAxis(min, max, targetTicks) {
    targetTicks = Math.max(2, targetTicks || 4);
    if (!isFinite(min) || !isFinite(max)) return { lo: 0, hi: 1, step: 1 };
    if (max <= min) max = min + Math.max(1, Math.abs(min) * 0.05);

    var raw = (max - min) / targetTicks;
    var magnitude = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var normalized = raw / magnitude;
    var stepFactor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
    var step = stepFactor * magnitude;

    return {
        lo: Math.floor(min / step) * step,
        hi: Math.ceil(max / step) * step,
        step: step
    };
}

/**
* 手動字距。Canvas 的 letterSpacing 在舊版 Safari 沒有支援，
* 而這頁的讀者大半在手機上，所以小標的字距自己排。
* @returns {number} 實際佔用寬度
*/
function _drawTrackedText(ctx, text, x, y, tracking, align) {
    tracking = tracking || 0;
    var chars = String(text).split('');
    var total = 0;
    var i;
    for (i = 0; i < chars.length; i++) total += ctx.measureText(chars[i]).width + tracking;
    if (chars.length > 0) total -= tracking;

    var cursor = x;
    if (align === 'right') cursor = x - total;
    else if (align === 'center') cursor = x - total / 2;

    var prevAlign = ctx.textAlign;
    ctx.textAlign = 'left';
    for (i = 0; i < chars.length; i++) {
        ctx.fillText(chars[i], cursor, y);
        cursor += ctx.measureText(chars[i]).width + tracking;
    }
    ctx.textAlign = prevAlign;
    return total;
}

/**
* 折行。卡名是這張圖的主角，寧可折兩行也不要在中文字中間截掉。
* 中文沒有空格，所以逐字累加；有空格時優先在空格斷行，避免切開英文字。
* @returns {Array<string>}
*/
function _wrapStatsText(ctx, text, maxWidth, maxLines) {
    text = String(text || '');
    maxLines = maxLines || 2;
    if (!text) return [''];
    if (ctx.measureText(text).width <= maxWidth) return [text];

    var lines = [];
    var current = '';
    var lastSpace = -1;

    for (var i = 0; i < text.length; i++) {
        var next = current + text.charAt(i);
        if (text.charAt(i) === ' ') lastSpace = current.length;

        if (ctx.measureText(next).width > maxWidth && current.length > 0) {
            if (lines.length === maxLines - 1) {
                lines.push(_truncateText(ctx, text.substring(i - current.length), maxWidth));
                return lines;
            }
            if (lastSpace > 0) {
                lines.push(current.substring(0, lastSpace));
                current = current.substring(lastSpace + 1) + text.charAt(i);
            } else {
                lines.push(current);
                current = text.charAt(i);
            }
            lastSpace = -1;
        } else {
            current = next;
        }
    }
    if (current) lines.push(current);
    return lines.slice(0, maxLines);
}

/**
* 文字截斷（根據 canvas measureText）
*/
function _truncateText(ctx, text, maxWidth) {
    text = String(text == null ? '' : text);
    if (ctx.measureText(text).width <= maxWidth) return text;
    var truncated = text;
    while (truncated.length > 0 && ctx.measureText(truncated + '…').width > maxWidth) {
        truncated = truncated.substring(0, truncated.length - 1);
    }
    return truncated + '…';
}

/**
* 判斷漲跌方向：1 漲 / -1 跌 / 0 無資料或平盤
*/
function _statsChangeDirection(text) {
    var value = String(text == null ? '' : text).trim();
    if (!value || value === '--' || value === '—') return 0;
    if (value.charAt(0) === '-' || value.charAt(0) === '−') return -1;
    if (value.charAt(0) === '+') return parseFloat(value.substring(1)) === 0 ? 0 : 1;
    var numeric = parseFloat(value.replace(/[^0-9.\-]/g, ''));
    if (isNaN(numeric) || numeric === 0) return 0;
    return numeric > 0 ? 1 : -1;
}

/**
* 漲跌三角形。用畫的，不用 ▲▼ 字元 —— 字元的大小和基線隨字型跑，
* 對不齊旁邊的數字。
*/
function _drawStatsTriangle(ctx, cx, cy, size, direction, color) {
    if (!direction) {
        ctx.fillStyle = color;
        ctx.fillRect(cx - size * 0.6, cy - 1, size * 1.2, 2);
        return;
    }
    var half = size * 0.62;
    ctx.fillStyle = color;
    ctx.beginPath();
    if (direction > 0) {
        ctx.moveTo(cx, cy - size * 0.58);
        ctx.lineTo(cx + half, cy + size * 0.42);
        ctx.lineTo(cx - half, cy + size * 0.42);
    } else {
        ctx.moveTo(cx, cy + size * 0.58);
        ctx.lineTo(cx + half, cy - size * 0.42);
        ctx.lineTo(cx - half, cy - size * 0.42);
    }
    ctx.closePath();
    ctx.fill();
}

/**
* 墨底上的屬性籤。稀有度是價值來源，給它唯一一個實心金籤；
* 其餘用金色細框，維持「只有一個色相」。
* @returns {number} 下一個籤的 x
*/
function _drawStatsChip(ctx, x, y, text, theme, filled, dotColor) {
    var height = 23;
    ctx.font = _statsFont(700, 12, STATS_FONT_UI);
    var textWidth = ctx.measureText(text).width;
    var padLeft = dotColor ? 20 : 10;
    var width = textWidth + padLeft + 10;

    if (filled) {
        ctx.fillStyle = theme.inkGold;
        roundRect(ctx, x, y, width, height, 3);
        ctx.fill();
    } else {
        ctx.strokeStyle = theme.inkHairline;
        ctx.lineWidth = 1;
        roundRect(ctx, x + 0.5, y + 0.5, width - 1, height - 1, 3);
        ctx.stroke();
    }

    if (dotColor) {
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(x + 11, y + height / 2, 4, 0, Math.PI * 2);
        ctx.fill();
    }

    ctx.fillStyle = filled ? theme.ink : theme.inkGold;
    ctx.textAlign = 'left';
    ctx.fillText(text, x + padLeft, y + 16);
    return x + width + 7;
}

/**
* 威夏卡色對應的點色。這是遊戲屬性而不是語意色，
* 所以只給一個 8px 的點，不讓它跟漲跌色搶。
*/
function _statsCardColorDot(colorText) {
    var map = {
        '藍': '#5b9bd5', '青': '#5b9bd5',
        '紅': '#e2685f', '赤': '#e2685f',
        '黃': '#e0b24a', '黄': '#e0b24a',
        '綠': '#5aab7c', '緑': '#5aab7c'
    };
    return map[colorText] || null;
}

/**
* 沒有卡圖時的替代框。墨底上用金色細框加中央的金色細十字，
* 不用 emoji 當圖示。
*/
function _drawStatsCardPlaceholder(ctx, x, y, w, h, theme) {
    ctx.fillStyle = theme.inkDeep;
    roundRect(ctx, x, y, w, h, 5);
    ctx.fill();

    ctx.strokeStyle = theme.inkHairline;
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 5);
    ctx.stroke();
    ctx.setLineDash([]);

    // 畫一個相框圖示（框 + 山稜線 + 太陽），而不是拿標點或 emoji 充當圖示
    var cx = x + w / 2;
    var cy = y + h / 2 - 8;
    ctx.strokeStyle = theme.inkHairline;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    roundRectPath(ctx, cx - 22, cy - 17, 44, 34, 3);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 16, cy + 10);
    ctx.lineTo(cx - 4, cy - 4);
    ctx.lineTo(cx + 4, cy + 4);
    ctx.lineTo(cx + 10, cy - 2);
    ctx.lineTo(cx + 16, cy + 10);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 9, cy - 8, 3, 0, Math.PI * 2);
    ctx.stroke();

    cy = y + h / 2;
    ctx.fillStyle = theme.inkGoldSoft;
    ctx.font = _statsFont(500, 11, STATS_FONT_UI);
    ctx.textAlign = 'center';
    _drawTrackedText(ctx, '無卡面圖', cx, cy + 34, 1.6, 'center');
    ctx.textAlign = 'left';
}

/**
* 生成統計圖片並在新分頁顯示。
* 版面：墨底頁首（卡面 + 卡名 + 現價）／紙底走勢／數據條／墨底頁尾。
*/
function generateStatsImage() {
    if (typeof dismissDownloadCoachMark === 'function') {
        dismissDownloadCoachMark(true);
    }
    if (!myChart) {
        showWsAlert({ icon: 'warning', title: '還沒有可下載的圖表', text: '請先查詢一張卡號，載入價格走勢後再下載。', confirmButtonText: '知道了' });
        return;
    }

    // 在使用者點擊的同步階段先開啟分頁，避免非同步合成完成後被瀏覽器阻擋
    var statsWindow = window.open('', '_blank');
    if (!statsWindow) {
        showWsAlert({ icon: 'warning', title: '無法開啟新分頁', text: '請允許此網站開啟新分頁後再試一次。', confirmButtonText: '知道了' });
        return;
    }

    // 卡圖非同步讀取期間仍要維持同一個主題，避免走勢和戰報框架來自不同模式。
    var exportTheme = getStatsExportTheme();

    // 收集卡片資訊
    var cardNo = (document.getElementById('cardno') && document.getElementById('cardno').textContent !== '-')
        ? document.getElementById('cardno').textContent : '';
    var cardName = (document.getElementById('cardname') && document.getElementById('cardname').textContent !== '-')
        ? document.getElementById('cardname').textContent : '';
    var cardRare = (document.getElementById('cardrare') && document.getElementById('cardrare').textContent !== '-')
        ? document.getElementById('cardrare').textContent : '';
    var cardColor = (document.getElementById('cardcolor') && document.getElementById('cardcolor').textContent !== '-')
        ? document.getElementById('cardcolor').textContent : '';
    var cardLevel = (document.getElementById('cardlevel') && document.getElementById('cardlevel').textContent !== '-')
        ? document.getElementById('cardlevel').textContent : '';
    var cardPower = (document.getElementById('cardpower') && document.getElementById('cardpower').textContent !== '-')
        ? document.getElementById('cardpower').textContent : '';

    // 尚未選擇時的選項要判成空字串，否則「選擇作品系列」這種提示文字
    // 會被當成作品名，直接印進下載的統計圖裡。
    // 用 value 的哨兵值 000/000-000 判斷，而不是比對顯示文字 ——
    // 顯示文字是給人看的，隨時可能被改寫。
    function _selectedOptionLabel(selectEl) {
        if (!selectEl || selectEl.selectedIndex < 0) return '';
        var opt = selectEl.options[selectEl.selectedIndex];
        if (!opt || opt.value === '000/000-000') return '';
        return opt.text || '';
    }

    // 作品名稱（從 cardStandard 選擇器）
    var productName = _selectedOptionLabel(document.getElementById('cardStandard'));

    // 系列名稱（從 cardTitle 選擇器）
    var cardTitleSelect = document.getElementById('cardTitle');
    var seriesName = _selectedOptionLabel(cardTitleSelect);

    // 價格摘要資訊
    var currentPrice = summaryPriceText(document.getElementById('summaryCurrentPrice'));
    var highPrice = summaryPriceText(document.getElementById('summaryHighPrice'));
    var lowPrice = summaryPriceText(document.getElementById('summaryLowPrice'));
    var changePercent = document.getElementById('summaryChangePercent') ? document.getElementById('summaryChangePercent').textContent : '--';

    // 額外卡片資訊（Header 2x2 卡 + 資訊 table）
    var cardKind = document.getElementById('cardkind') ? document.getElementById('cardkind').textContent.trim() : '--';
    var cardFeatures = document.getElementById('cardfeatures') ? document.getElementById('cardfeatures').textContent.trim() : '--';
    var cardPack = (_statsCardExtra && _statsCardExtra.pack) ? _statsCardExtra.pack : seriesName;
    var cardFirstRelease = (_statsCardExtra && _statsCardExtra.firstRelease) ? _statsCardExtra.firstRelease : '--';
    var highDate = '--', lowDate = '--';
    var dayChangePrice = '', currentStock = '--', dayChangeStock = '';
    var marketChangeAmount = '--', marketChangePercent = '--';
    (function() {
        if (_rawPriceLabels.length > 0 && _rawPriceData.length > 0) {
            var cutoff = new Date();
            cutoff.setDate(cutoff.getDate() - 30);
            var valid30 = [];
            for (var priceIndex = 0; priceIndex < _rawPriceData.length; priceIndex++) {
                var price = parseFloat(_rawPriceData[priceIndex]);
                var priceDate = parseLabelToDate(_rawPriceLabels[priceIndex]);
                if (!isNaN(price) && price > 0 && priceDate && priceDate >= cutoff) {
                    valid30.push({ value: price, label: _rawPriceLabels[priceIndex] });
                }
            }
            if (valid30.length > 0) {
                var hmaxObj = valid30.reduce(function(acc, x) { return x.value > acc.value ? x : acc; }, valid30[0]);
                var hminObj = valid30.reduce(function(acc, x) { return x.value < acc.value ? x : acc; }, valid30[0]);
                var fmtLabel = function(s) {
                    var date = parseLabelToDate(s);
                    return date ? (date.getMonth() + 1) + '/' + date.getDate() : s;
                };
                highDate = fmtLabel(hmaxObj.label);
                lowDate = fmtLabel(hminObj.label);
                if (valid30.length >= 2) {
                    var first30 = valid30[0].value;
                    var last30 = valid30[valid30.length - 1].value;
                    var difference = last30 - first30;
                    var sign = difference > 0 ? '+' : difference < 0 ? '-' : '';
                    marketChangeAmount = sign + '¥' + Math.abs(difference).toLocaleString();
                    marketChangePercent = (difference > 0 ? '+' : '') + ((difference / first30) * 100).toFixed(1) + '%';
                }
            }
            // 與昨日相比（price）：比前一個日期的最後一筆，避免同日兩更時比到今天 10:00
            var priceCmp = previousDateComparison(_rawPriceLabels, _rawPriceData, function(v) {
                var n = parseFloat(v);
                return !isNaN(n) && n > 0;
            });
            if (priceCmp && priceCmp.previous !== 0) {
                var pct = ((priceCmp.current - priceCmp.previous) / priceCmp.previous * 100).toFixed(1);
                dayChangePrice = (parseFloat(pct) > 0 ? '+' : '') + pct + '%';
            }
        }
        // 庫存數量 & 與昨日相比（stock）
        if (_rawStockData.length > 0) {
            var lastStock = null;
            for (var stockIndex = _rawStockData.length - 1; stockIndex >= 0; stockIndex--) {
                var stockNow = parseFloat(_rawStockData[stockIndex]);
                if (!isNaN(stockNow)) {
                    lastStock = stockNow;
                    break;
                }
            }
            if (lastStock !== null) currentStock = String(Math.round(lastStock));
            var stockCmp = previousDateComparison(_rawStockLabels, _rawStockData, function(v) {
                return !isNaN(parseFloat(v));
            });
            if (stockCmp) {
                var diff = Math.round(stockCmp.current - stockCmp.previous);
                dayChangeStock = (diff > 0 ? '+' : '') + String(diff);
            }
        }
    })();

    // 取得卡片圖片 URL
    var cardImgEl = document.getElementById('cardImg');
    var cardImgSrc = (cardImgEl && cardImgEl.src) ? cardImgEl.src : '';

    var series = _buildStatsExportSeries();

    // ===== 載入卡片圖片（跨域），載入完成後再合成 =====
    var cardImage = new Image();
    cardImage.crossOrigin = 'anonymous';
    var cardImageLoaded = false;

    function doCompose() {
        var info = {
            cardNo: cardNo,
            cardName: cardName,
            cardRare: cardRare,
            cardColor: cardColor,
            cardLevel: cardLevel,
            cardPower: cardPower,
            productName: productName,
            seriesName: seriesName,
            currentPrice: currentPrice,
            highPrice: highPrice,
            lowPrice: lowPrice,
            changePercent: changePercent,
            series: series,
            cardImage: cardImageLoaded ? cardImage : null,
            theme: exportTheme,
            statsWindow: statsWindow,
            cardKind: cardKind,
            cardFeatures: cardFeatures,
            cardPack: cardPack,
            cardFirstRelease: cardFirstRelease,
            highDate: highDate,
            lowDate: lowDate,
            currentStock: currentStock,
            dayChangePrice: dayChangePrice,
            dayChangeStock: dayChangeStock,
            marketChangeAmount: marketChangeAmount,
            marketChangePercent: marketChangePercent
        };
        var fontsReady = _statsFontsReady();
        if (fontsReady && fontsReady.then) {
            fontsReady.then(function() { _composeStatsCanvas(info); });
        } else {
            _composeStatsCanvas(info);
        }
    }

    var CARD_BACK_URL = './dist/img/cardback.png';

    function loadFallbackCardBack() {
        var fallback = new Image();
        fallback.crossOrigin = 'anonymous';
        fallback.onload = function() {
            cardImageLoaded = true;
            cardImage = fallback;
            doCompose();
        };
        fallback.onerror = function() {
            cardImageLoaded = false;
            doCompose();
        };
        fallback.src = CARD_BACK_URL;
    }

    if (cardImgSrc) {
        cardImage.onload = function() {
            cardImageLoaded = true;
            doCompose();
        };
        cardImage.onerror = function() {
            // 原圖失敗，改用卡背
            loadFallbackCardBack();
        };
        cardImage.src = cardImgSrc;
        // 如果圖片已經在快取中
        if (cardImage.complete && cardImage.naturalWidth > 0) {
            cardImageLoaded = true;
        }
    } else {
        // 沒有卡圖 src，直接用卡背
        loadFallbackCardBack();
    }
}

/* 匯出圖版面尺寸（CSS px；實際以 2x 繪製） */
var STATS_EXPORT_LAYOUT = {
    W: 800,
    GUTTER: 36,
    HEAD_H: 364,
    CHART_TOP: 364,
    PLOT_X: 88,
    PLOT_Y: 428,
    PLOT_H: 232,
    STRIP_TOP: 700,
    STRIP_BOTTOM: 800,
    FOOTER_H: 46
};

/**
* 合成匯出圖。
* 三段地色：墨（主角與現價）／紙（走勢）／墨（來源），只有一個色相。
* 走勢是直接畫在同一張 canvas 上的，所以整張圖是同步完成，沒有第二個非同步關卡。
* @param {object} info
*/
function _composeStatsCanvas(info) {
    var L = STATS_EXPORT_LAYOUT;
    var theme = info.theme || getStatsExportTheme();
    var W = L.W;
    var H = L.STRIP_BOTTOM + L.FOOTER_H;

    // ── HiDPI：以 2x 解析度繪製，確保輸出清晰 ──
    var DPR = 2;
    var offscreen = document.createElement('canvas');
    offscreen.width = W * DPR;
    offscreen.height = H * DPR;
    offscreen.style.width = W + 'px';
    offscreen.style.height = H + 'px';
    var ctx = offscreen.getContext('2d');
    ctx.scale(DPR, DPR);
    ctx.textBaseline = 'alphabetic';

    _drawStatsPaperGround(ctx, W, H, L, theme);
    _drawStatsInkHead(ctx, W, L, theme, info);
    _drawStatsTrend(ctx, W, L, theme, info);
    _drawStatsMarketStrip(ctx, W, L, theme, info);
    _drawStatsFooter(ctx, W, H, L, theme, info);

    _tryDownload(offscreen, info.cardNo, info.statsWindow, info);
}

/**
* 中段紙底
*/
function _drawStatsPaperGround(ctx, W, H, L, theme) {
    ctx.fillStyle = theme.paper;
    ctx.fillRect(0, L.CHART_TOP, W, H - L.CHART_TOP);
}

/**
* 墨底頁首：卡面在左，卡名／屬性／收錄在右上，現價與 30 日變化壓在底部。
* 現價是這張圖唯一的主角，字級直接拉到 62px；其他東西全部退到它後面。
*/
function _drawStatsInkHead(ctx, W, L, theme, info) {
    var G = L.GUTTER;
    var headH = L.HEAD_H;

    var ground = ctx.createLinearGradient(0, 0, W * 0.72, headH);
    ground.addColorStop(0, theme.ink);
    ground.addColorStop(1, theme.inkDeep);
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, W, headH);

    ctx.fillStyle = theme.inkGold;
    ctx.fillRect(0, headH - 2, W, 2);

    // ── 卡面：收藏品本身要先被看見 ──
    var boxX = G + 4, boxY = 34, boxW = 208, boxH = 296;
    if (info.cardImage) {
        var srcW = info.cardImage.naturalWidth || info.cardImage.width || boxW;
        var srcH = info.cardImage.naturalHeight || info.cardImage.height || boxH;
        var scale = Math.min(boxW / srcW, boxH / srcH);
        var drawW = srcW * scale, drawH = srcH * scale;
        var drawX = boxX + (boxW - drawW) / 2, drawY = boxY + (boxH - drawH) / 2;

        ctx.shadowColor = 'rgba(0, 0, 0, 0.62)';
        ctx.shadowBlur = 30;
        ctx.shadowOffsetY = 14;
        ctx.fillStyle = theme.inkDeep;
        roundRect(ctx, drawX, drawY, drawW, drawH, 5);
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;

        ctx.save();
        ctx.beginPath();
        roundRectPath(ctx, drawX, drawY, drawW, drawH, 5);
        ctx.clip();
        ctx.drawImage(info.cardImage, drawX, drawY, drawW, drawH);
        ctx.restore();

        ctx.strokeStyle = theme.inkHairline;
        ctx.lineWidth = 1;
        ctx.beginPath();
        roundRectPath(ctx, drawX + 0.5, drawY + 0.5, drawW - 1, drawH - 1, 5);
        ctx.stroke();
    } else {
        _drawStatsCardPlaceholder(ctx, boxX, boxY, boxW, boxH, theme);
    }

    // ── 身分：卡名是標題本身，不加上方小標 ──
    // 卡名用角ゴシック：明朝偏老氣，下載分享圖要俐落可掃讀
    var TX = boxX + boxW + 44;
    var RX = W - G;
    var colW = RX - TX;

    ctx.textAlign = 'left';
    ctx.fillStyle = theme.inkText;
    ctx.font = _statsFont(700, 30, STATS_FONT_UI);
    var nameLines = _wrapStatsText(ctx, info.cardName || info.cardNo || '卡片資料', colW, 2);
    var nameBaseline = 60;
    for (var n = 0; n < nameLines.length; n++) {
        ctx.fillText(nameLines[n], TX, nameBaseline + n * 38);
    }
    var afterName = nameBaseline + (nameLines.length - 1) * 38;

    var chipY = afterName + 14;
    var chipX = TX;
    if (info.cardRare) chipX = _drawStatsChip(ctx, chipX, chipY, info.cardRare, theme, true);
    if (info.cardColor) chipX = _drawStatsChip(ctx, chipX, chipY, info.cardColor, theme, false, _statsCardColorDot(info.cardColor));
    if (info.cardKind && info.cardKind !== '--') chipX = _drawStatsChip(ctx, chipX, chipY, info.cardKind, theme, false);
    if (info.cardLevel) chipX = _drawStatsChip(ctx, chipX, chipY, 'Lv ' + info.cardLevel, theme, false);
    if (info.cardPower) chipX = _drawStatsChip(ctx, chipX, chipY, 'P ' + info.cardPower, theme, false);

    // ── 卡號與收錄：查得到、對得上，但不跟現價搶 ──
    var factRows = [
        { label: '卡號', value: info.cardNo || '--' },
        { label: '收錄', value: info.cardPack || info.seriesName || '--' },
        { label: '特徵', value: info.cardFeatures || '--' }
    ];
    var factY = chipY + 23 + 30;
    for (var f = 0; f < factRows.length; f++) {
        var rowY = factY + f * 22;
        ctx.fillStyle = theme.inkGoldSoft;
        ctx.font = _statsFont(500, 10, STATS_FONT_UI);
        _drawTrackedText(ctx, factRows[f].label, TX, rowY, 1.8);
        ctx.fillStyle = theme.inkMuted;
        // 卡號走 mono；收錄／特徵維持 UI
        ctx.font = _statsFont(400, 12, f === 0 ? STATS_FONT_MONO : STATS_FONT_UI);
        ctx.textAlign = 'left';
        ctx.fillText(_truncateText(ctx, factRows[f].value, colW - 58), TX + 58, rowY);
    }

    // ── 現價：整張圖的答案，貼齊頁首底部 ──
    var ruleY = 228;
    ctx.strokeStyle = theme.inkHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(TX, ruleY + 0.5);
    ctx.lineTo(RX, ruleY + 0.5);
    ctx.stroke();

    ctx.fillStyle = theme.inkGold;
    ctx.font = _statsFont(700, 10, STATS_FONT_UI);
    ctx.textAlign = 'left';
    _drawTrackedText(ctx, '遊遊亭 現價 / JPY', TX, 252, 2.2);

    // 沒有報價時不要把 62px 的「--」印上去 —— 兩條粗槓看起來像被塗掉，
    // 而不是「沒有資料」。空狀態要用話講清楚。
    var hasPrice = !!info.currentPrice && info.currentPrice !== '--' && info.currentPrice !== '-';
    var hasChange = hasPrice && info.marketChangePercent && info.marketChangePercent !== '--';
    if (hasPrice) {
        var priceText = String(info.currentPrice);
        var priceMaxWidth = colW;
        if (hasChange) {
            ctx.font = _statsFont(700, 30, STATS_FONT_MONO);
            priceMaxWidth -= ctx.measureText(info.marketChangePercent).width + 34;
        }

        // IBM Plex Mono 最高到 700，不用 900 以免合成粗體發糊
        var priceFontSize = 62;
        do {
            ctx.font = _statsFont(700, priceFontSize, STATS_FONT_MONO);
            priceFontSize--;
        } while (priceFontSize >= 28 && ctx.measureText(priceText).width > priceMaxWidth);

        ctx.fillStyle = theme.inkText;
        ctx.fillText(priceText, TX, 308);
    } else {
        ctx.fillStyle = theme.inkGoldSoft;
        ctx.font = _statsFont(700, 26, STATS_FONT_UI);
        ctx.fillText('目前沒有價格紀錄', TX, 298);
    }

    if (hasChange) {
        var direction = _statsChangeDirection(info.marketChangePercent);
        var directionColor = direction > 0 ? theme.up : direction < 0 ? theme.down : theme.inkMuted;

        ctx.textAlign = 'right';
        ctx.fillStyle = directionColor;
        ctx.font = _statsFont(700, 30, STATS_FONT_MONO);
        ctx.fillText(info.marketChangePercent, RX, 302);
        if (direction !== 0) {
            var changeWidth = ctx.measureText(info.marketChangePercent).width;
            _drawStatsTriangle(ctx, RX - changeWidth - 15, 292, 12, direction, directionColor);
        }

        ctx.fillStyle = theme.inkGoldSoft;
        ctx.font = _statsFont(500, 11, STATS_FONT_UI);
        var amount = (info.marketChangeAmount && info.marketChangeAmount !== '--') ? info.marketChangeAmount + '　' : '';
        _drawTrackedText(ctx, amount + '近 30 日', RX, 328, 0.6, 'right');
        ctx.textAlign = 'left';
    }
}

/**
* 紙底走勢段。走勢直接畫在合成 canvas 上：
* 庫存是墨色底柱（配角），價格是唯一的金線（主角），
* 最高／最低只標位置，數字留給下面的數據條，避免同一個數字說兩次。
*/
function _drawStatsTrend(ctx, W, L, theme, info) {
    var G = L.GUTTER;
    var plotX = L.PLOT_X;
    var plotY = L.PLOT_Y;
    var plotW = W - G - plotX;
    var plotH = L.PLOT_H;
    var plotBottom = plotY + plotH;

    // 段落標題
    ctx.fillStyle = theme.paperGold;
    ctx.fillRect(G, 388, 4, 18);
    ctx.fillStyle = theme.paperText;
    ctx.font = _statsFont(700, 16, STATS_FONT_DISPLAY);
    ctx.textAlign = 'left';
    ctx.fillText('價格與庫存走勢', G + 16, 404);

    var months = (info.series && info.series.months) ? info.series.months : 12;
    ctx.fillStyle = theme.paperMuted;
    ctx.font = _statsFont(500, 11, STATS_FONT_UI);
    ctx.textAlign = 'right';
    ctx.fillText('近 ' + months + ' 個月　資料來源：遊遊亭', W - G, 403);
    ctx.textAlign = 'left';

    var series = info.series;
    var points = [];
    if (series && series.labels && series.labels.length > 0) {
        for (var i = 0; i < series.labels.length; i++) {
            var priceValue = parseFloat(series.price[i]);
            var stockValue = parseFloat(series.stock[i]);
            points.push({
                label: series.labels[i],
                price: (isFinite(priceValue) && priceValue > 0) ? priceValue : null,
                stock: isFinite(stockValue) ? stockValue : null
            });
        }
    }
    var pricePoints = points.filter(function(p) { return p.price !== null; });

    if (pricePoints.length < 2) {
        ctx.strokeStyle = theme.paperHairline;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        roundRectPath(ctx, plotX + 0.5, plotY + 0.5, plotW - 1, plotH - 1, 6);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = theme.paperMuted;
        ctx.font = _statsFont(500, 13, STATS_FONT_UI);
        ctx.textAlign = 'center';
        ctx.fillText('這張卡目前的價格紀錄不足，畫不出走勢。', plotX + plotW / 2, plotY + plotH / 2);
        ctx.textAlign = 'left';
        return;
    }

    var priceValues = pricePoints.map(function(p) { return p.price; });
    var axis = _niceAxis(Math.min.apply(null, priceValues), Math.max.apply(null, priceValues), 4);
    var inset = 8;
    var stepX = points.length > 1 ? (plotW - inset * 2) / (points.length - 1) : 0;

    function px(index) { return plotX + inset + index * stepX; }
    function py(value) { return plotBottom - ((value - axis.lo) / (axis.hi - axis.lo)) * plotH; }

    // 格線：每一條都標數字，所以基準線不從 0 開始也不會誤導
    ctx.font = _statsFont(500, 11, STATS_FONT_MONO);
    for (var tick = axis.lo; tick <= axis.hi + axis.step * 0.01; tick += axis.step) {
        var ty = Math.round(py(tick)) + 0.5;
        ctx.strokeStyle = theme.paperHairline;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(plotX, ty);
        ctx.lineTo(plotX + plotW, ty);
        ctx.stroke();
        ctx.fillStyle = theme.paperSubtle;
        ctx.textAlign = 'right';
        ctx.fillText(Math.round(tick).toLocaleString('en-US'), plotX - 12, ty + 4);
    }
    ctx.textAlign = 'left';

    // 庫存底柱（配角，墨色不搶金線）
    var stockValues = points.filter(function(p) { return p.stock !== null; }).map(function(p) { return p.stock; });
    var hasStock = stockValues.length > 0;
    if (hasStock) {
        var stockMax = Math.max.apply(null, stockValues) || 1;
        var barW = Math.max(1.5, Math.min(11, stepX * 0.52));
        ctx.fillStyle = theme.column;
        for (var s = 0; s < points.length; s++) {
            if (points[s].stock === null) continue;
            var barH = (points[s].stock / stockMax) * (plotH * 0.36);
            if (barH < 1) barH = 1;
            ctx.fillRect(px(s) - barW / 2, plotBottom - barH, barW, barH);
        }
    }

    // 「今日」的位置：右緣的垂直金色細線
    var lastIndex = points.length - 1;
    while (lastIndex > 0 && points[lastIndex].price === null) lastIndex--;
    var lastX = px(lastIndex);
    ctx.strokeStyle = theme.paperRule;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(Math.round(lastX) + 0.5, plotY);
    ctx.lineTo(Math.round(lastX) + 0.5, plotBottom + 8);
    ctx.stroke();
    ctx.setLineDash([]);

    // 價格線與面積
    var fill = ctx.createLinearGradient(0, plotY, 0, plotBottom);
    fill.addColorStop(0, 'rgba(' + theme.lineRgb + ', 0.22)');
    fill.addColorStop(1, 'rgba(' + theme.lineRgb + ', 0)');

    var segments = [];
    var currentSegment = [];
    for (var q = 0; q < points.length; q++) {
        if (points[q].price === null) {
            if (currentSegment.length > 0) { segments.push(currentSegment); currentSegment = []; }
        } else {
            currentSegment.push({ x: px(q), y: py(points[q].price) });
        }
    }
    if (currentSegment.length > 0) segments.push(currentSegment);

    for (var sg = 0; sg < segments.length; sg++) {
        var seg = segments[sg];
        if (seg.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(seg[0].x, plotBottom);
        for (var a = 0; a < seg.length; a++) ctx.lineTo(seg[a].x, seg[a].y);
        ctx.lineTo(seg[seg.length - 1].x, plotBottom);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
    }

    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 2.75;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (var sl = 0; sl < segments.length; sl++) {
        var line = segments[sl];
        ctx.beginPath();
        for (var b = 0; b < line.length; b++) {
            if (b === 0) ctx.moveTo(line[b].x, line[b].y);
            else ctx.lineTo(line[b].x, line[b].y);
        }
        ctx.stroke();
    }

    // 期間最高／最低。標籤一定要帶「期間」和數字：
    // 下面的數據條講的是近 30 日，這裡講的是整個顯示區間，
    // 兩個不同的窗口如果都只寫「最高」，圖就會自己跟自己矛盾。
    var highIndex = 0, lowIndex = 0;
    for (var m = 0; m < points.length; m++) {
        if (points[m].price === null) continue;
        if (points[highIndex].price === null || points[m].price > points[highIndex].price) highIndex = m;
        if (points[lowIndex].price === null || points[m].price < points[lowIndex].price) lowIndex = m;
    }

    function markExtreme(index, label, above) {
        var mx = px(index), my = py(points[index].price);
        var text = label + ' ¥' + Math.round(points[index].price).toLocaleString('en-US');
        var isToday = index === lastIndex;

        if (!isToday) {
            ctx.strokeStyle = theme.line;
            ctx.lineWidth = 1.75;
            ctx.beginPath();
            ctx.arc(mx, my, 4.5, 0, Math.PI * 2);
            ctx.stroke();
        }

        ctx.font = _statsFont(700, 9, STATS_FONT_MONO);
        var textW = ctx.measureText(text).width + (text.length - 1) * 1.4;
        var labelY = above ? my - 15 : my + 23;
        labelY = Math.max(plotY + 12, Math.min(plotBottom - 6, labelY));

        // 今日的點自己有標記，標籤往左讓開，不要疊在一起
        var anchorRight = isToday ? mx - 14 : Math.min(mx + textW / 2, plotX + plotW);
        var anchorLeft = anchorRight - textW;
        if (anchorLeft < plotX) { anchorLeft = plotX; anchorRight = plotX + textW; }

        // 標籤壓在庫存底柱上會讀不到，先鋪一塊紙色底
        ctx.fillStyle = theme.paper;
        roundRect(ctx, anchorLeft - 5, labelY - 10, textW + 10, 15, 3);
        ctx.fill();

        ctx.fillStyle = theme.paperGold;
        _drawTrackedText(ctx, text, anchorLeft, labelY, 1.4);
        ctx.textAlign = 'left';
    }
    if (points[highIndex].price !== null) markExtreme(highIndex, '期間最高', true);
    if (points[lowIndex].price !== null && lowIndex !== highIndex) markExtreme(lowIndex, '期間最低', false);

    // 今日的點
    var lastY = py(points[lastIndex].price);
    ctx.fillStyle = 'rgba(' + theme.lineRgb + ', 0.22)';
    ctx.beginPath();
    ctx.arc(lastX, lastY, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = theme.line;
    ctx.beginPath();
    ctx.arc(lastX, lastY, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = theme.paper;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(lastX, lastY, 5, 0, Math.PI * 2);
    ctx.stroke();

    // X 軸：只標月份起點，並保持最小間距，不讓標籤擠成一排斜字。
    // 「今日」掛在時間軸上，右端的月份讓位給它。
    var axisBaseline = plotBottom + 20;
    ctx.fillStyle = theme.paperGold;
    ctx.font = _statsFont(700, 10, STATS_FONT_UI);
    var todayLabelW = _drawTrackedText(ctx, '今日', Math.min(lastX + 12, plotX + plotW), axisBaseline, 1.8, 'right');
    var todayLabelLeft = Math.min(lastX + 12, plotX + plotW) - todayLabelW;

    var lastLabelX = -999;
    ctx.fillStyle = theme.paperSubtle;
    ctx.font = _statsFont(500, 10, STATS_FONT_UI);
    var previousMonth = -1;
    for (var x = 0; x < points.length; x++) {
        var d = parseLabelToDate(points[x].label);
        if (!d) continue;
        if (d.getMonth() === previousMonth) continue;
        previousMonth = d.getMonth();
        var labelX = px(x);
        if (labelX - lastLabelX < 62) continue;
        if (labelX > todayLabelLeft - 22) continue;
        lastLabelX = labelX;
        ctx.textAlign = 'center';
        ctx.fillText((d.getMonth() + 1) + ' 月', labelX, axisBaseline);
    }
    ctx.textAlign = 'left';

    // 圖例：貼在圖上，不用另開一塊圖例區
    var keyY = plotY + 14;
    var keyRight = plotX + plotW;
    ctx.font = _statsFont(500, 10, STATS_FONT_UI);
    if (hasStock) {
        ctx.fillStyle = theme.paperMuted;
        var stockLabelW = _drawTrackedText(ctx, '庫存', keyRight - 34, keyY, 1.2, 'right');
        var swatchX = keyRight - 34 - stockLabelW - 15;
        // 底柱在圖裡是刻意壓低的配角，但圖例裡要找得到，所以補一道細框
        ctx.fillStyle = theme.column;
        ctx.fillRect(swatchX, keyY - 8, 9, 9);
        ctx.strokeStyle = theme.paperHairline;
        ctx.lineWidth = 1;
        ctx.strokeRect(swatchX + 0.5, keyY - 7.5, 8, 8);
        keyRight = swatchX - 12;
    }
    ctx.fillStyle = theme.paperMuted;
    var priceLabelW = _drawTrackedText(ctx, '價格', keyRight, keyY, 1.2, 'right');
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(keyRight - priceLabelW - 22, keyY - 4);
    ctx.lineTo(keyRight - priceLabelW - 8, keyY - 4);
    ctx.stroke();
}

/**
* 數據條：四格一行，只有金色細線分隔，沒有方框。
* 最高／最低是區間端點而不是方向，維持墨色；只有「較昨日」用漲跌色。
*/
function _drawStatsMarketStrip(ctx, W, L, theme, info) {
    var G = L.GUTTER;
    var top = L.STRIP_TOP;
    var bottom = L.STRIP_BOTTOM;

    ctx.strokeStyle = theme.paperRule;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(G, top + 0.5);
    ctx.lineTo(W - G, top + 0.5);
    ctx.stroke();

    var dayDirection = _statsChangeDirection(info.dayChangePrice);
    var dayColor = dayDirection > 0 ? theme.upOnPaper : dayDirection < 0 ? theme.downOnPaper : theme.paperMuted;

    var cells = [
        { label: '30 日最高', value: info.highPrice || '--', note: info.highDate && info.highDate !== '--' ? info.highDate : '', color: theme.paperText },
        { label: '30 日最低', value: info.lowPrice || '--', note: info.lowDate && info.lowDate !== '--' ? info.lowDate : '', color: theme.paperText },
        { label: '較昨日', value: info.dayChangePrice || '--', note: '價格', color: dayColor },
        { label: '目前庫存', value: (info.currentStock && info.currentStock !== '--') ? info.currentStock + ' 件' : '--', note: info.dayChangeStock ? '較昨日 ' + info.dayChangeStock : '', color: theme.paperText }
    ];

    var cellW = (W - G * 2) / cells.length;
    for (var i = 0; i < cells.length; i++) {
        var cx = G + i * cellW;
        if (i > 0) {
            ctx.strokeStyle = theme.paperHairline;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(cx) + 0.5, top + 14);
            ctx.lineTo(Math.round(cx) + 0.5, bottom - 14);
            ctx.stroke();
        }
        var textX = cx + (i === 0 ? 0 : 20);
        // 值是 '--' 的時候連日期註記一起收掉：沒有最高價，就沒有「最高價那天」。
        var hasValue = cells[i].value !== '--';
        if (!hasValue) cells[i].note = '';

        ctx.fillStyle = theme.paperGold;
        ctx.font = _statsFont(700, 10, STATS_FONT_UI);
        _drawTrackedText(ctx, cells[i].label, textX, top + 30, 1.8);

        ctx.fillStyle = hasValue ? cells[i].color : theme.paperSubtle;
        ctx.font = _statsFont(700, 24, STATS_FONT_MONO);
        ctx.textAlign = 'left';
        ctx.fillText(_truncateText(ctx, cells[i].value, cellW - 24), textX, top + 64);

        if (cells[i].note) {
            ctx.fillStyle = theme.paperSubtle;
            ctx.font = _statsFont(500, 10, STATS_FONT_UI);
            _drawTrackedText(ctx, cells[i].note, textX, top + 84, 0.8);
        }
    }
}

/**
* 墨底頁尾：轉貼出去以後，這一條是唯一還說得出圖從哪裡來的東西。
*/
function _drawStatsFooter(ctx, W, H, L, theme, info) {
    var G = L.GUTTER;
    var top = L.STRIP_BOTTOM;

    ctx.fillStyle = theme.ink;
    ctx.fillRect(0, top, W, H - top);

    var baseline = top + 29;

    ctx.fillStyle = theme.inkGold;
    ctx.fillRect(G, top + 17, 3, 13);

    ctx.textAlign = 'left';
    ctx.fillStyle = theme.inkGold;
    ctx.font = _statsFont(700, 14, STATS_FONT_DISPLAY);
    ctx.fillText('WS-Cards', G + 11, baseline);
    var markWidth = ctx.measureText('WS-Cards').width;

    ctx.fillStyle = theme.inkGoldSoft;
    ctx.font = _statsFont(500, 11, STATS_FONT_SERIF);
    _drawTrackedText(ctx, '卡片雲　ws-cards.cloud', G + 11 + markWidth + 12, baseline, 0.6);

    var now = new Date();
    var stamp = now.getFullYear() + '/' + ('0' + (now.getMonth() + 1)).slice(-2) + '/' + ('0' + now.getDate()).slice(-2)
        + ' ' + ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2);
    ctx.fillStyle = theme.inkGoldSoft;
    ctx.font = _statsFont(500, 11, STATS_FONT_SERIF);
    _drawTrackedText(ctx, '資料來源：遊遊亭　製表 ' + stamp, W - G, baseline, 0.6, 'right');
    ctx.textAlign = 'left';
}

/**
* 嘗試顯示 canvas，若因跨域 taint 失敗則重試不含卡圖
*/
function _tryDownload(canvas, cardNo, statsWindow, info) {
    try {
        triggerDownload(canvas, cardNo, statsWindow);
    } catch (e) {
        if (!info || !info.cardImage) {
            if (statsWindow && !statsWindow.closed) statsWindow.close();
            console.error('圖片產生失敗:', e);
            showWsAlert({ icon: 'error', title: '圖片產生失敗', text: '請重新整理頁面後再試一次。', confirmButtonText: '知道了' });
            return;
        }
        console.warn('Canvas tainted，嘗試不含卡圖重新生成...', e);
        // 跨域導致 taint，重新生成不含卡圖的版本
        showWsAlert({
            icon: 'info',
            title: '圖片將不含卡面',
            text: '卡面圖片來自外部網站，無法一起存下來。其餘價格與卡片資訊都會保留。',
            timer: 2000,
            showConfirmButton: false
        });
        // 重新呼叫，但不帶卡圖
        var infoWithoutImg = Object.assign({}, info || {});
        infoWithoutImg.cardImage = null;
        _composeStatsCanvas(infoWithoutImg);
    }
}

/**
* 在預先開啟的新分頁顯示圖片
*/
function triggerDownload(canvas, cardNo, statsWindow) {
    var dataURL = canvas.toDataURL('image/jpeg', 0.94);
    var fileName = 'stats';
    if (cardNo) {
        fileName = cardNo.replace(/\//g, '_').replace(/\s/g, '') + '_stats';
    }
    if (!statsWindow || statsWindow.closed) {
        throw new Error('統計圖片新分頁已關閉');
    }
    var base64Data = dataURL.split(',')[1];
    var byteCharacters = atob(base64Data);
    var byteArray = new Uint8Array(byteCharacters.length);
    for (var i = 0; i < byteCharacters.length; i++) {
        byteArray[i] = byteCharacters.charCodeAt(i);
    }
    var imageBlob = new Blob([byteArray], { type: 'image/jpeg' });
    var imageUrl = URL.createObjectURL(imageBlob);
    statsWindow.location.href = imageUrl;
    setTimeout(function() {
        URL.revokeObjectURL(imageUrl);
    }, 60000);

    showWsAlert({
        icon: 'success',
        title: '圖片已在新分頁開啟',
        text: fileName + '.jpg',
        timer: 2000,
        showConfirmButton: false,
        toast: true,
        position: 'top-end'
    });
}

/**
* 繪製圓角矩形（填充用）
*/
function roundRect(ctx, x, y, width, height, radius) {
ctx.beginPath();
ctx.moveTo(x + radius, y);
ctx.lineTo(x + width - radius, y);
ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
ctx.lineTo(x + width, y + height - radius);
ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
ctx.lineTo(x + radius, y + height);
ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
ctx.lineTo(x, y + radius);
ctx.quadraticCurveTo(x, y, x + radius, y);
ctx.closePath();
}

/**
* 圓角矩形路徑（用於 clip）
*/
function roundRectPath(ctx, x, y, width, height, radius) {
ctx.moveTo(x + radius, y);
ctx.lineTo(x + width - radius, y);
ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
ctx.lineTo(x + width, y + height - radius);
ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
ctx.lineTo(x + radius, y + height);
ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
ctx.lineTo(x, y + radius);
ctx.quadraticCurveTo(x, y, x + radius, y);
ctx.closePath();
}

// ====================================================
// 此卡其他稀有度
// - 資料來自 content JSON 的同 base 卡號變體
// - 以圖片橫滑挑選；價格若已有產品包則一併顯示
// ====================================================

var RarityVariantsModule = (function() {
var _productPrices = null;
var _bound = false;
var _currentId = '';

function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function cacheProductPrices(productJson) {
    _productPrices = productJson && typeof productJson === 'object' ? productJson : null;
}

function getLatestPrice(cardId) {
    if (!_productPrices || !cardId) return null;
    var entry = _productPrices[cardId];
    if (!entry || !entry.cardPrice || !entry.cardPrice.length) return null;
    for (var i = entry.cardPrice.length - 1; i >= 0; i--) {
        var n = Number(entry.cardPrice[i]);
        if (!isNaN(n)) return n;
    }
    return null;
}

function formatYen(value) {
    if (value == null || isNaN(value)) return '';
    return '¥' + Number(value).toLocaleString('en-US', { maximumFractionDigits: 0 });
}

function imageUrlsFor(cardId) {
    if (typeof buildCardImageUrls === 'function') {
        return buildCardImageUrls(cardId);
    }
    return { primary: '', fallback: '' };
}

function resetUI(message) {
    var container = document.getElementById('rarityVariantsContent');
    if (!container) return;
    _currentId = '';
    container.innerHTML =
        '<div class="rarity-variants-placeholder">' +
        '<p>' + escapeHtml(message || '選擇卡號後顯示此卡其他稀有度') + '</p>' +
        '</div>';
}

function selectVariant(cardId) {
    if (!cardId || cardId === _currentId) return;

    window._hasUserModified = true;
    var inputEl = document.getElementById('xxxx');
    if (inputEl) inputEl.value = cardId;

    // 允許切到同系列不同稀有度（避免被 lastSearched 擋住）
    if (typeof _lastSearchedValue !== 'undefined') {
        _lastSearchedValue = '';
    }

    if (typeof searchByCardNumber === 'function') {
        searchByCardNumber(cardId);
    } else if (typeof loadCardData === 'function') {
        loadCardData(cardId);
    }
}

function scrollByDir(dir) {
    var track = document.getElementById('rarityVariantsTrack');
    if (!track) return;
    var delta = Math.max(160, Math.floor(track.clientWidth * 0.8)) * dir;
    track.scrollBy({ left: delta, behavior: 'smooth' });
}

function bindOnce() {
    if (_bound) return;
    var container = document.getElementById('rarityVariantsContent');
    if (!container) return;
    _bound = true;

    container.addEventListener('click', function(e) {
        var nav = e.target.closest('[data-rarity-nav]');
        if (nav) {
            e.preventDefault();
            scrollByDir(nav.getAttribute('data-rarity-nav') === 'next' ? 1 : -1);
            return;
        }
        var item = e.target.closest('[data-rarity-id]');
        if (!item) return;
        e.preventDefault();
        selectVariant(item.getAttribute('data-rarity-id'));
    });
}

function renderVariants(relatedCards, currentCardId) {
    bindOnce();
    var container = document.getElementById('rarityVariantsContent');
    if (!container) return;

    _currentId = String(currentCardId || '');
    var cards = Array.isArray(relatedCards) ? relatedCards.slice() : [];

    // 正規化
    cards = cards.map(function(c) {
        var id = c && (c.id || c.cardno);
        if (!id) return null;
        return {
            id: String(id),
            rare: String((c.rarity || c.cardrare || '未知')).trim() || '未知',
            name: String(c.name || c.cardname || '').trim()
        };
    }).filter(Boolean);

    // 去重
    var seen = {};
    cards = cards.filter(function(c) {
        if (seen[c.id]) return false;
        seen[c.id] = true;
        return true;
    });

    if (cards.length <= 1) {
        resetUI(cards.length === 1 ? '此卡目前沒有其他稀有度版本' : '選擇卡號後顯示此卡其他稀有度');
        return;
    }

    cards.sort(function(a, b) {
        return String(a.rare).localeCompare(String(b.rare), 'zh-Hant') || String(a.id).localeCompare(String(b.id));
    });

    var html = '<div class="rarity-variants-shell">';
    html += '<button type="button" class="rarity-variants-nav is-prev" data-rarity-nav="prev" aria-label="查看上一張稀有度">';
    html += '<i class="fas fa-chevron-left" aria-hidden="true"></i></button>';
    html += '<div class="rarity-variants-track" id="rarityVariantsTrack" tabindex="0" role="list" aria-label="此卡其他稀有度">';

    cards.forEach(function(card) {
        var urls = imageUrlsFor(card.id);
        var price = getLatestPrice(card.id);
        var isCurrent = card.id === _currentId;
        html += '<button type="button" class="rarity-variant-item' + (isCurrent ? ' is-current' : '') + '"';
        html += ' data-rarity-id="' + escapeHtml(card.id) + '" role="listitem"';
        html += ' aria-current="' + (isCurrent ? 'true' : 'false') + '"';
        html += ' aria-label="' + escapeHtml(card.rare + ' ' + card.id) + '">';
        html += '<span class="rarity-variant-shot">';
        html += '<img class="rarity-variant-img" src="' + escapeHtml(urls.primary) + '" alt=""';
        html += ' loading="lazy" decoding="async" referrerpolicy="no-referrer"';
        if (urls.fallback) {
            html += ' data-fallback="' + escapeHtml(urls.fallback) + '"';
            html += ' onerror="if(this.dataset.fb!==\'1\'&&this.dataset.fallback){this.dataset.fb=\'1\';this.src=this.dataset.fallback;}else{this.classList.add(\'is-broken\');}"';
        } else {
            html += ' onerror="this.classList.add(\'is-broken\')"';
        }
        html += '>';
        html += '</span>';
        html += '<span class="rarity-variant-meta">';
        html += '<span class="rarity-variant-rare">' + escapeHtml(card.rare) + '</span>';
        if (price != null) {
            html += '<span class="rarity-variant-price">' + escapeHtml(formatYen(price)) + '</span>';
        }
        html += '</span>';
        html += '</button>';
    });

    html += '</div>';
    html += '<button type="button" class="rarity-variants-nav is-next" data-rarity-nav="next" aria-label="查看下一張稀有度">';
    html += '<i class="fas fa-chevron-right" aria-hidden="true"></i></button>';
    html += '</div>';
    container.innerHTML = html;

    // 把目前這張捲到可視區中央
    var track = document.getElementById('rarityVariantsTrack');
    var currentBtn = container.querySelector('.rarity-variant-item.is-current');
    if (track && currentBtn) {
        var left = currentBtn.offsetLeft - (track.clientWidth - currentBtn.clientWidth) / 2;
        track.scrollLeft = Math.max(0, left);
    }
}

return {
    cacheProductPrices: cacheProductPrices,
    renderVariants: renderVariants,
    resetUI: resetUI,
    selectVariant: selectVariant
};

})();

// ============================================================================
// 答案抵達 — 這一頁唯一一個被授權的動畫時刻
// ----------------------------------------------------------------------------
// 查詢完成時，讀者要的答案由三件事組成，而且有先後：
//   今天多少 → 落在近 30 日的什麼位置 → 一路是怎麼走過來的
// 抵達動作就照這個順序交出來，總長約 700ms：
//
//   t+0    格線與兩軸「已經」畫好（Chart.js 自己的 tween 關掉）
//   t+0    價格線由左至右 wipe 進來，560ms
//          —— clip 只套在資料集上，所以線是被畫在已經打好格的紙上。
//             由左至右就是 x 軸的方向，這個方向本身帶著「時間經過」的意思。
//   t+120  最新售價從「7 日前的基準價」滾到今天，520ms
//          —— 基準價由旁邊那個 % 反推（current / (1 + change/100)），
//             所以滾動的起點永遠跟旁邊顯示的漲跌幅一致，不會各說各話。
//             從 0 滾上來是廣告手法，什麼都沒說；從上週的價格滾過來，
//             滾的那一段距離本身就是漲跌。
//   t+520  近 30 日最高從「今天的價格」往上滾，380ms
//   t+560  近 30 日最低從「今天的價格」往下滾，380ms
//          —— 兩個數字往外滾，等於當場把今天的價格所在的區間畫出來
//   t+120  近 7 日漲跌的箭頭轉到位（不滾數字：這一格的資訊是方向，不是量）
//
// 這整段是包在既有函式外面的 wrapper：把這個 IIFE 刪掉，頁面就完全回到
// 原本的行為，沒有任何呼叫端需要改。
//
// prefers-reduced-motion：wipe 直接給滿、數字直接寫最終值、箭頭不轉。
// 值還是會變、圖還是會重畫，所以「查詢完成了」這個回饋不會消失，
// 消失的只有位移本身。
// ============================================================================

(function () {
    'use strict';

    if (typeof Chart === 'undefined') return;

    function prefersReducedMotion() {
        return typeof window.matchMedia === 'function' &&
               window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    // 指數式減速：自信抵達的曲線，不用彈跳
    function easeOutCubic(t) {
        return 1 - Math.pow(1 - t, 3);
    }

    // ------------------------------------------------------------------
    // 1. wsWipe — Chart.js 2.8 外掛
    //
    //    beforeDatasetsDraw 把 ctx 裁切到 chartArea 的左側 p 比例，
    //    afterDatasetsDraw 還原。關鍵在於它只裁「資料集」：格線、兩軸、
    //    刻度文字從第一格就是完整的，所以看起來是「線被畫上去」，
    //    而不是「整張圖淡入」。
    //
    //    beforeUpdate 順手把格線與刻度改成隨主題走。原本兩張圖的格線都寫死
    //    rgba(0,0,0,0.05)，在 #141414 的深色底上等於不存在——而「紙已經打好格」
    //    正是這個 wipe 唯一的立足點，格線看不見的話它就只是一個隨便的揭露。
    // ------------------------------------------------------------------
    var CHART_IDS = { myChart: 1, myStockChart: 1 };

    function isPageChart(chart) {
        return !!(chart && chart.canvas && CHART_IDS[chart.canvas.id]);
    }

    function isDark() {
        return document.documentElement.getAttribute('data-theme') === 'dark';
    }

    Chart.plugins.register({
        id: 'wsWipe',

        beforeUpdate: function (chart) {
            if (!isPageChart(chart)) return;
            var scales = chart.options && chart.options.scales;
            if (!scales) return;

            var dark = isDark();
            var grid = dark ? 'rgba(233, 231, 225, 0.12)' : 'rgba(26, 32, 44, 0.10)';
            var tick = dark ? '#9a958b' : '#5a6472';

            ['xAxes', 'yAxes'].forEach(function (key) {
                (scales[key] || []).forEach(function (axis) {
                    if (axis.gridLines && axis.gridLines.display !== false) {
                        axis.gridLines.color = grid;
                        axis.gridLines.zeroLineColor = grid;
                    }
                    if (axis.ticks) axis.ticks.fontColor = tick;
                });
            });
        },

        beforeDatasetsDraw: function (chart) {
            var p = chart.$wsWipe;
            if (typeof p !== 'number' || p >= 1) return;
            var area = chart.chartArea;
            if (!area) return;
            var ctx = chart.ctx;
            ctx.save();
            ctx.beginPath();
            ctx.rect(
                area.left,
                area.top,
                Math.max(0, (area.right - area.left) * Math.max(0, p)),
                area.bottom - area.top
            );
            ctx.clip();
            chart.$wsWipeClipped = true;
        },

        afterDatasetsDraw: function (chart) {
            if (!chart.$wsWipeClipped) return;
            chart.$wsWipeClipped = false;
            chart.ctx.restore();
        }
    });

    // Chart.js 2.8 預設會把整張圖（含格線）從 0 撐開 1000ms。
    // 那個 tween 也是「切換時間範圍時點會亂飛到新位置」的原因：
    // 它把第 N 個點的舊值補間到第 N 個點的新值，而換了區間之後
    // 第 N 個點根本是不同的日期。關掉它，改用重新繪製。
    Chart.defaults.global.animation.duration = 0;

    // 依 canvas id 取圖表實例。不讀 window.myChart：頁面自己的非同步流程
    // 會重新指派那個全域變數，探測到的可能不是正在畫的那一個。
    function chartById(id) {
        var instances = Chart.instances || {};
        for (var key in instances) {
            var c = instances[key];
            if (c && c.canvas && c.canvas.id === id) return c;
        }
        return null;
    }

    var _wipeTokens = {};

    function playWipe(chartId, duration) {
        var chart = chartById(chartId);
        if (!chart) return;

        var token = (_wipeTokens[chartId] = (_wipeTokens[chartId] || 0) + 1);

        if (prefersReducedMotion() || !window.requestAnimationFrame) {
            chart.$wsWipe = 1;
            try { chart.draw(); } catch (e) {}
            return;
        }

        chart.$wsWipe = 0;
        var start = null;

        function frame(now) {
            // 讀者在動畫途中換了卡號或換了區間：舊的 wipe 必須讓位，
            // 否則它會把新的線又蓋回去裁掉一半。
            if (_wipeTokens[chartId] !== token) return;
            if (start === null) start = now;
            var t = Math.min(1, (now - start) / duration);
            chart.$wsWipe = easeOutCubic(t);
            try { chart.draw(); } catch (e) { return; }
            if (t < 1) {
                requestAnimationFrame(frame);
            } else {
                chart.$wsWipe = 1;
            }
        }

        try { chart.draw(); } catch (e) {}
        requestAnimationFrame(frame);

        // 同樣的保底。rAF 停在半路的話，clip 就永遠留在那裡——
        // 也就是有一段價格線永遠看不到。缺資料比沒有動畫嚴重得多。
        setTimeout(function () {
            if (_wipeTokens[chartId] !== token) return;
            if (chart.$wsWipe === 1) return;
            chart.$wsWipe = 1;
            try { chart.draw(); } catch (e) {}
        }, duration + 80);
    }

    // ------------------------------------------------------------------
    // 2. wsRoll — 數字滾動
    //
    //    每個元素帶自己的 token。查詢流程可能重入（讀者連續換卡號），
    //    沒有 token 的話舊的 rAF 會在新值寫進去之後又蓋回舊值，
    //    最後停在一個從來不存在的價格上。
    // ------------------------------------------------------------------
    function wsRoll(el, from, to, duration, delay, format) {
        if (!el) return;

        var token = (el.__wsRollToken = (el.__wsRollToken || 0) + 1);

        function finish() {
            if (el.__wsRollToken !== token) return;
            el.textContent = el._summaryFinalText || format(to);
        }

        if (prefersReducedMotion() || !window.requestAnimationFrame || from === to) {
            finish();
            return;
        }

        el.textContent = format(from);

        var start = null;
        function frame(now) {
            if (el.__wsRollToken !== token) return;
            if (start === null) start = now;
            var elapsed = now - start;
            if (elapsed < delay) { requestAnimationFrame(frame); return; }
            var t = Math.min(1, (elapsed - delay) / duration);
            el.textContent = format(from + (to - from) * easeOutCubic(t));
            if (t < 1) requestAnimationFrame(frame); else finish();
        }
        requestAnimationFrame(frame);

        // 保底：時間到就把最終值寫上，不管 rAF 有沒有把最後一格送來。
        //
        // rAF 不保證會被呼叫到底——分頁切到背景、被節流、或渲染器認為自己
        // 閒置了，迴圈就停在半路。停在半路的價格是「一個從來不存在的數字」，
        // 而這一頁存在的理由就是那個數字要能拿去做決定。動畫可以被犧牲，
        // 答案不行。token 檢查讓這裡是幂等的：如果 rAF 自己跑完了，
        // 這一次只是把同樣的字再寫一遍；如果期間又查了新的卡號，
        // token 已經換了，這一次什麼都不做。
        setTimeout(finish, delay + duration + 80);
    }

    function yen(v) {
        return '¥' + Math.round(v).toLocaleString('en-US');
    }

    // 讀回畫面上已經寫好的字，而不是重算一次。
    // 這樣滾動的終點必然等於最終顯示值——不可能出現「動畫停在 ¥1,531，
    // 但答案其實是 ¥1,630」這種對不起來的情況。
    function numFrom(el) {
        if (!el) return null;
        var raw = String(el._summaryFinalText || el.textContent || '').replace(/[^0-9.+-]/g, '');
        if (!raw || raw === '-' || raw === '+') return null;
        var n = parseFloat(raw);
        return isNaN(n) ? null : n;
    }

    // ------------------------------------------------------------------
    // 3. 抵達的編排
    // ------------------------------------------------------------------
    function playArrival() {
        var card = document.getElementById('priceSummaryCard');
        if (!card) return;

        var elCurrent = document.getElementById('summaryCurrentPrice');
        var elHigh = document.getElementById('summaryHighPrice');
        var elLow = document.getElementById('summaryLowPrice');
        var elChange = document.getElementById('summaryChangePercent');

        var current = numFrom(elCurrent);
        var high = numFrom(elHigh);
        var low = numFrom(elLow);
        var change = numFrom(elChange);

        // 走勢線：不管有沒有摘要數字都要 wipe，它是這個時刻的主體
        playWipe('myChart', 560);

        if (current === null) return;   // 沒有價格可言，就沒有答案可以抵達

        // 售價：從 7 日前的基準價滾到今天。
        // 基準價由旁邊的 % 反推，所以兩個格子永遠說同一件事。
        // 沒有漲跌幅可算時（區間內不足兩筆）就沒有起點，直接顯示今天的價格。
        if (change !== null && change !== 0) {
            var basis = current / (1 + change / 100);
            if (isFinite(basis) && basis > 0) {
                wsRoll(elCurrent, basis, current, 520, 120, yen);
            }
        }

        // 最高／最低：從今天的價格往外滾，兩個數字一起把區間畫出來
        if (high !== null && high !== current) wsRoll(elHigh, current, high, 380, 520, yen);
        if (low !== null && low !== current) wsRoll(elLow, current, low, 380, 560, yen);

        // 漲跌：只轉箭頭。方向是資訊，數字大小不是。
        var changeItem = card.querySelector('.price-summary-item.change');
        if (changeItem && change !== null && change !== 0 && !prefersReducedMotion()) {
            changeItem.classList.remove('is-arriving');
            void changeItem.offsetWidth;                // 讓動畫可以重播
            changeItem.classList.add('is-arriving');

            // 用 timer 收尾，不用 animationend。
            //
            // 這個箭頭的「方向」就是這一格的資訊，而動畫的起始格是 rotate(±90deg)
            // ——也就是箭頭指向側邊、看不出漲跌。動畫時間軸並不保證會前進
            // （背景分頁、節流、被停用的合成動畫都會讓它停在起始格），
            // 那時 animationend 永遠不會來，箭頭就永遠橫著。
            // timer 是另一條時鐘，它一定會到；class 一移除，圖示就回到
            // 靜止角度，也就是正確的方向。這也是為什麼這裡刻意不用
            // animation-fill-mode: forwards——沒有 fill-mode 的動畫沒跑完
            // 就會回到靜止狀態，正好是我們要的失敗方式。
            setTimeout(function () {
                changeItem.classList.remove('is-arriving');
            }, 480);
        }
    }

    // ------------------------------------------------------------------
    // 4. 接到既有流程上（全部用 wrapper，不動原本的函式內容）
    // ------------------------------------------------------------------

    // updatePriceSummary 負責把最終值寫進 DOM；抵達動作接在它之後，
    // 讀回它寫好的字當終點。
    if (typeof window.updatePriceSummary === 'function') {
        var _updatePriceSummary = window.updatePriceSummary;
        window.updatePriceSummary = function (priceData) {
            var r = _updatePriceSummary.apply(this, arguments);
            try { playArrival(); } catch (e) { console.error('答案抵達動作失敗（不影響資料）:', e); }
            return r;
        };
    }

    // 庫存圖用同一種語言，但短一些、也不帶數字滾動：
    // 它是補充資訊，不是答案本身。它的資料來自另一個 XHR，
    // 所以在它自己抵達的時候 wipe。
    if (typeof window.getCardStockData === 'function') {
        var _getCardStockData = window.getCardStockData;
        window.getCardStockData = function () {
            var r = _getCardStockData.apply(this, arguments);
            try { playWipe('myStockChart', 380); } catch (e) {}
            return r;
        };
    }

    // 換時間範圍是「重剪」，不是「抵達」：讀者已經知道這條線的樣子了，
    // 所以走同一個 wipe 但更短，而且不重滾數字（摘要講的是近 30／7 日，
    // 跟圖表選的區間無關，滾一次會讓人以為那些數字也跟著變了）。
    ['applyPriceTimeFilter', 'applyStockTimeFilter'].forEach(function (name) {
        if (typeof window[name] !== 'function') return;
        var orig = window[name];
        var chartId = name === 'applyPriceTimeFilter' ? 'myChart' : 'myStockChart';
        window[name] = function () {
            var r = orig.apply(this, arguments);
            try { playWipe(chartId, 320); } catch (e) {}
            return r;
        };
    });

    // 主題切換時 refreshChartThemeColors 會 chart.update()，
    // 那會經過 beforeUpdate 把格線重新上色。但 update() 也會重畫資料集，
    // 而此時 $wsWipe 可能還停在 1 以外的值（極少數：切主題時剛好在抵達中）。
    // 保險起見把它歸零成「不裁切」。
    if (typeof window.refreshChartThemeColors === 'function') {
        var _refreshChartThemeColors = window.refreshChartThemeColors;
        window.refreshChartThemeColors = function () {
            ['myChart', 'myStockChart'].forEach(function (id) {
                _wipeTokens[id] = (_wipeTokens[id] || 0) + 1;   // 取消進行中的 wipe
                var c = chartById(id);
                if (c) c.$wsWipe = 1;
            });
            return _refreshChartThemeColors.apply(this, arguments);
        };
    }
})();

// ── 下載行情圖：首次可用時的一次性 coach mark ──
(function() {
    var COACH_STORAGE_KEY = 'ws-v102-download-coach-seen';
    var _downloadCoachPending = false;
    var _downloadCoachVisible = false;
    var _downloadCoachTimer = null;

    function hasSeenDownloadCoach() {
        try {
            return localStorage.getItem(COACH_STORAGE_KEY) === 'true';
        } catch (e) {
            return false;
        }
    }

    function markDownloadCoachSeen() {
        try {
            localStorage.setItem(COACH_STORAGE_KEY, 'true');
        } catch (e) { /* ignore */ }
    }

    function getCoachEl() {
        return document.getElementById('downloadCoachMark');
    }

    function isDownloadFabVisible() {
        var btn = document.getElementById('downloadStatsBtn');
        return !!(btn && btn.classList.contains('visible'));
    }

    function isDownloadFeatureReady() {
        var tag = document.getElementById('download-card-tag');
        return !!(tag && tag.style.display !== 'none' && myChart);
    }

    window.dismissDownloadCoachMark = function(markSeen) {
        var coach = getCoachEl();
        if (coach) {
            coach.classList.remove('visible');
            coach.setAttribute('aria-hidden', 'true');
        }
        _downloadCoachVisible = false;
        _downloadCoachPending = false;
        if (_downloadCoachTimer) {
            clearTimeout(_downloadCoachTimer);
            _downloadCoachTimer = null;
        }
        if (markSeen) markDownloadCoachSeen();
    };

    window.maybeShowDownloadCoachMark = function() {
        if (hasSeenDownloadCoach()) return;
        // 初次教學進行中時先不要跳出下載提示，避免兩層說明疊在一起
        if (window.LineFirstTour && typeof window.LineFirstTour.isBlockingCoach === 'function' && window.LineFirstTour.isBlockingCoach()) {
            return;
        }

        if (_downloadCoachVisible && !isDownloadFabVisible()) {
            var hiddenCoach = getCoachEl();
            if (hiddenCoach) {
                hiddenCoach.classList.remove('visible');
                hiddenCoach.setAttribute('aria-hidden', 'true');
            }
            _downloadCoachVisible = false;
            if (!hasSeenDownloadCoach()) _downloadCoachPending = true;
            return;
        }

        if (_downloadCoachVisible) return;
        if (!_downloadCoachPending || !isDownloadFeatureReady() || !isDownloadFabVisible()) return;

        var coach = getCoachEl();
        if (!coach) return;

        coach.classList.add('visible');
        coach.setAttribute('aria-hidden', 'false');
        _downloadCoachVisible = true;
        _downloadCoachPending = false;

        _downloadCoachTimer = setTimeout(function() {
            window.dismissDownloadCoachMark(true);
        }, 12000);
    };

    window.notifyDownloadStatsReady = function() {
        if (hasSeenDownloadCoach()) return;
        _downloadCoachPending = true;
        window.maybeShowDownloadCoachMark();
    };

    function bindCoachDismiss() {
        var coach = getCoachEl();
        if (!coach || coach.dataset.bound === '1') return;
        coach.dataset.bound = '1';
        var dismissBtn = coach.querySelector('.download-coach-dismiss');
        if (dismissBtn) {
            dismissBtn.addEventListener('click', function(e) {
                e.preventDefault();
                e.stopPropagation();
                window.dismissDownloadCoachMark(true);
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindCoachDismiss);
    } else {
        bindCoachDismiss();
    }
})();


// ====================================================
// FancySelect — CodePen 風格自訂下拉（同步原生 select）
// 參考: https://codepen.io/cssinate/pen/KVdYjz
// 篩選條件與圖表時間選單套用；選項很多時面板可捲動。
// ====================================================

var FancySelectModule = (function() {
var SELECTOR = '.market-filter-strip select';
var instances = new WeakMap();
var openWraps = [];
var _docBound = false;
var _repositionBound = false;
// 批次填 option 時暫停 MutationObserver 觸發的全量重繪
var _refreshSuspended = false;
var _pendingRefreshSelects = [];

function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function selectedLabel(select) {
    if (!select || select.selectedIndex < 0) return '';
    var opt = select.options[select.selectedIndex];
    return (opt && (opt.textContent || opt.label || opt.value)) || '';
}

function isDisabled(select) {
    return !!(select && (select.disabled || select.classList.contains('is-cascade-pending')));
}

function clearPanelPlacement(panel) {
    if (!panel) return;
    panel.style.position = '';
    panel.style.left = '';
    panel.style.top = '';
    panel.style.width = '';
    panel.style.right = '';
    panel.style.zIndex = '';
}

function placePanelFixed(trigger, panel) {
    if (!trigger || !panel) return;
    var rect = trigger.getBoundingClientRect();
    panel.style.position = 'fixed';
    panel.style.left = Math.round(rect.left) + 'px';
    panel.style.top = Math.round(rect.bottom) + 'px';
    panel.style.width = Math.round(rect.width) + 'px';
    panel.style.right = 'auto';
    panel.style.zIndex = '10050';
}

function setHostOpenState(wrap, isOpen) {
    var host = wrap && (wrap.closest('.market-desk-search') || wrap.closest('.market-desk') || wrap.closest('.col-lg-12'));
    if (!host) return;
    if (isOpen) {
        host.classList.add('has-fancy-open');
        return;
    }
    if (!host.querySelector('.fancy-select.is-open')) {
        host.classList.remove('has-fancy-open');
    }
}

function trackOpen(wrap, add) {
    var idx = openWraps.indexOf(wrap);
    if (add) {
        if (idx === -1) openWraps.push(wrap);
    } else if (idx !== -1) {
        openWraps.splice(idx, 1);
    }
    if (openWraps.length && !_repositionBound) {
        _repositionBound = true;
        window.addEventListener('resize', repositionOpenPanels, true);
        window.addEventListener('scroll', repositionOpenPanels, true);
    } else if (!openWraps.length && _repositionBound) {
        _repositionBound = false;
        window.removeEventListener('resize', repositionOpenPanels, true);
        window.removeEventListener('scroll', repositionOpenPanels, true);
    }
}

function repositionOpenPanels() {
    openWraps.forEach(function(wrap) {
        var selectId = wrap.getAttribute('data-fancy-for');
        var select = selectId ? document.getElementById(selectId) : null;
        var inst = select && instances.get(select);
        if (inst && typeof inst.reposition === 'function') inst.reposition();
    });
}

function closeAll(except) {
    document.querySelectorAll('.fancy-select.is-open').forEach(function(el) {
        if (except && el === except) return;
        var selectId = el.getAttribute('data-fancy-for');
        var select = selectId ? document.getElementById(selectId) : null;
        var inst = select && instances.get(select);
        if (inst && typeof inst.close === 'function') {
            inst.close();
            return;
        }
        el.classList.remove('is-open');
        el.setAttribute('aria-expanded', 'false');
        var panel = el.querySelector('.fancy-select-panel');
        if (panel) {
            panel.hidden = true;
            clearPanelPlacement(panel);
        }
        setHostOpenState(el, false);
        trackOpen(el, false);
    });
}

function buildOptionsHtml(select) {
    var html = '';
    var children = select.children;
    for (var i = 0; i < children.length; i++) {
        var node = children[i];
        if (node.tagName === 'OPTGROUP') {
            if (node.hidden) continue;
            var label = node.getAttribute('label') || '';
            if (label) {
                html += '<div class="fancy-select-group" role="presentation">' + escapeHtml(label) + '</div>';
            }
            var opts = node.children;
            for (var j = 0; j < opts.length; j++) {
                html += optionButtonHtml(opts[j], select);
            }
        } else if (node.tagName === 'OPTION') {
            html += optionButtonHtml(node, select);
        }
    }
    return html;
}

function optionButtonHtml(opt, select) {
    if (!opt) return '';
    var text = (opt.textContent || '').trim();
    // 空文字的占位 option（Schwarz 預留）略過顯示
    if (!text && opt.value === '000/000-000') return '';
    var value = opt.value;
    var selected = opt.selected || (select && select.value === value && opt === select.options[select.selectedIndex]);
    var disabled = !!opt.disabled;
    return '<button type="button" class="fancy-select-option' + (selected ? ' is-selected' : '') + '"' +
        ' role="option"' +
        ' data-value="' + escapeHtml(value) + '"' +
        ' aria-selected="' + (selected ? 'true' : 'false') + '"' +
        (disabled ? ' disabled' : '') +
        '>' + escapeHtml(text || value) + '</button>';
}

/** 選項清單指紋（忽略 selected；清單不變才還原捲動） */
function optionsFingerprint(select) {
    if (!select) return '';
    var parts = [];
    var children = select.children;
    for (var i = 0; i < children.length; i++) {
        var node = children[i];
        if (node.tagName === 'OPTGROUP') {
            if (node.hidden) continue;
            parts.push('g:' + (node.getAttribute('label') || ''));
            var opts = node.children;
            for (var j = 0; j < opts.length; j++) {
                var gOpt = opts[j];
                if (!gOpt || gOpt.tagName !== 'OPTION') continue;
                var gText = (gOpt.textContent || '').trim();
                if (!gText && gOpt.value === '000/000-000') continue;
                parts.push((gOpt.value || '') + '\t' + gText);
            }
        } else if (node.tagName === 'OPTION') {
            var text = (node.textContent || '').trim();
            if (!text && node.value === '000/000-000') continue;
            parts.push((node.value || '') + '\t' + text);
        }
    }
    return parts.join('\n');
}

function syncNativeValue(select, value) {
    if (!select) return;
    var prev = select.value;
    var found = false;
    for (var i = 0; i < select.options.length; i++) {
        if (select.options[i].value === value) {
            select.selectedIndex = i;
            found = true;
            break;
        }
    }
    if (!found) return;
    if (select.value !== prev) {
        // 觸發既有 onchange / addEventListener('change')
        var ev;
        try {
            ev = new Event('change', { bubbles: true });
        } catch (e) {
            ev = document.createEvent('HTMLEvents');
            ev.initEvent('change', true, false);
        }
        select.dispatchEvent(ev);
    }
}

function enhance(select) {
    if (!select || select.dataset.fancySelect === '1') return;
    select.dataset.fancySelect = '1';
    select.classList.add('fancy-select-native');

    var wrap = document.createElement('div');
    wrap.className = 'fancy-select';
    wrap.setAttribute('tabindex', '0');
    wrap.setAttribute('role', 'combobox');
    wrap.setAttribute('aria-haspopup', 'listbox');
    wrap.setAttribute('aria-expanded', 'false');
    if (select.id) {
        wrap.setAttribute('data-fancy-for', select.id);
        wrap.id = 'fancy-' + select.id;
    }

    var trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'fancy-select-trigger option';
    trigger.setAttribute('aria-label', (select.getAttribute('aria-label') || select.name || '選擇項目'));

    var panel = document.createElement('div');
    panel.className = 'fancy-select-panel';
    panel.setAttribute('role', 'listbox');
    panel.hidden = true;

    // 把 wrap 插在 select 前，再把 select 移入 wrap（維持 DOM 可查）
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(trigger);
    wrap.appendChild(panel);
    wrap.appendChild(select);

    // 清單不變時記住關閉前捲動；清單指紋變了則不還原
    var scrollMemory = { fingerprint: '', scrollTop: 0, valid: false };
    var skipCloseRemember = false;

    function rememberPanelScroll() {
        if (panel.hidden) return;
        scrollMemory.fingerprint = optionsFingerprint(select);
        scrollMemory.scrollTop = panel.scrollTop;
        scrollMemory.valid = true;
    }

    function refresh() {
        if (_refreshSuspended) {
            if (_pendingRefreshSelects.indexOf(select) === -1) {
                _pendingRefreshSelects.push(select);
            }
            return;
        }
        var disabled = isDisabled(select);
        wrap.classList.toggle('is-disabled', disabled);
        wrap.setAttribute('aria-disabled', disabled ? 'true' : 'false');
        if (disabled && wrap.classList.contains('is-open')) {
            close();
        }
        trigger.textContent = selectedLabel(select) || '—';
        panel.innerHTML = buildOptionsHtml(select);
    }

    function reposition() {
        if (!wrap.classList.contains('is-open') || panel.hidden) return;
        placePanelFixed(trigger, panel);
    }

    function open() {
        if (isDisabled(select)) return;
        closeAll(wrap);
        wrap.classList.add('is-open');
        wrap.setAttribute('aria-expanded', 'true');
        // 掛到 body + fixed，避開搜尋卡 backdrop-filter／左右欄 stacking 蓋住
        if (panel.parentNode !== document.body) {
            document.body.appendChild(panel);
        }
        panel.hidden = false;
        placePanelFixed(trigger, panel);
        setHostOpenState(wrap, true);
        trackOpen(wrap, true);

        var fp = optionsFingerprint(select);
        if (scrollMemory.valid && scrollMemory.fingerprint === fp) {
            // 清單不變：還原關閉前位置，不再 scrollIntoView 搶位置
            panel.scrollTop = scrollMemory.scrollTop;
        } else {
            // 清單已換（或首次）：照舊對齊已選項
            var selectedBtn = panel.querySelector('.fancy-select-option.is-selected');
            if (selectedBtn) {
                selectedBtn.scrollIntoView({ block: 'nearest' });
            }
        }
    }

    function close(opts) {
        if (!wrap.classList.contains('is-open') && panel.hidden) return;
        // 選完後 refresh 已把 scrollTop 清成 0，不可再覆蓋記憶
        if (!(opts && opts.keepMemory) && !skipCloseRemember) {
            rememberPanelScroll();
        }
        skipCloseRemember = false;
        wrap.classList.remove('is-open');
        wrap.setAttribute('aria-expanded', 'false');
        panel.hidden = true;
        clearPanelPlacement(panel);
        if (panel.parentNode === document.body) {
            wrap.insertBefore(panel, select);
        }
        trackOpen(wrap, false);
        setHostOpenState(wrap, false);
    }

    function toggle() {
        if (wrap.classList.contains('is-open')) close();
        else open();
    }

    trigger.addEventListener('click', function(e) {
        e.preventDefault();
        e.stopPropagation();
        if (select.id === 'cardStandard' && typeof removeTitle === 'function') {
            removeTitle();
        }
        toggle();
    });

    wrap.addEventListener('keydown', function(e) {
        if (isDisabled(select)) return;
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
        } else if (e.key === 'Escape') {
            close();
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!wrap.classList.contains('is-open')) open();
            var first = panel.querySelector('.fancy-select-option:not([disabled])');
            if (first) first.focus();
        }
    });

    panel.addEventListener('click', function(e) {
        var btn = e.target.closest('.fancy-select-option');
        if (!btn || btn.disabled) return;
        e.preventDefault();
        var value = btn.getAttribute('data-value');
        // refresh 會重畫 HTML 並清掉 scrollTop，必須先記住
        rememberPanelScroll();
        skipCloseRemember = true;
        syncNativeValue(select, value);
        refresh();
        close({ keepMemory: true });
        // 與 CodePen 相同：選完後焦點回到容器
        wrap.focus();
    });

    // 原生 change（含既有 onchange 屬性觸發後）同步外觀
    select.addEventListener('change', function() {
        refresh();
    });

    var mo = new MutationObserver(function() {
        refresh();
    });
    mo.observe(select, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled', 'class', 'selected']
    });

    // 點外面關閉（panel 展開時掛在 body，需一併判斷）
    if (!_docBound) {
        _docBound = true;
        document.addEventListener('click', function(e) {
            if (e.target.closest('.fancy-select') || e.target.closest('.fancy-select-panel')) return;
            closeAll();
        });
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') closeAll();
        });
    }

    refresh();
    instances.set(select, {
        wrap: wrap,
        refresh: refresh,
        open: open,
        close: close,
        reposition: reposition
    });
}

function enhanceAll(root) {
    var scope = root || document;
    scope.querySelectorAll(SELECTOR).forEach(enhance);
}

function refresh(selectOrId) {
    var select = typeof selectOrId === 'string' ? document.getElementById(selectOrId) : selectOrId;
    var inst = select && instances.get(select);
    if (inst) inst.refresh();
}

function suspendRefresh(suspended) {
    _refreshSuspended = !!suspended;
    if (_refreshSuspended) return;
    var pending = _pendingRefreshSelects.slice();
    _pendingRefreshSelects.length = 0;
    pending.forEach(function(sel) {
        refresh(sel);
    });
}

function init() {
    enhanceAll(document);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

return {
    init: init,
    enhanceAll: enhanceAll,
    enhance: enhance,
    refresh: refresh,
    suspendRefresh: suspendRefresh
};
})();

/**
 * 卡面交接視差：捲動時把結果識別帶的卡面「送進」卡面預覽，
 * 避免同一時間看到兩張相同卡面。
 */
(function initCardHandoffParallax() {
    var flight = null;
    var flightImg = null;
    var identityStrip = null;
    var sourceArt = null;
    var sourceImg = null;
    var targetWrap = null;
    var targetImg = null;
    var previewCard = null;
    var previewBody = null;
    var previewHeader = null;
    var rafId = 0;
    var reducedMotion = false;
    var elsCached = false;
    var flightBaseW = 0;
    var flightBaseH = 0;
    var flightVisible = false;
    var lastShowSource = null;
    var lastShowTarget = null;
    var lastPreviewExpanded = null;
    var lastStripFaded = null;
    var lastStripDriven = false;
    var lastFlightSrc = '';
    // 兩格滾輪內落地；預覽略晚開門，避免飛入前露出空白 body
    var previewOpenThreshold = 0.42;
    var previewCloseThreshold = 0.28;
    // 常見滑鼠一格 ≈ 100～120px；兩格約 240px 完成飛入
    var WHEEL_NOTCH_PX = 120;
    var HANDOFF_WHEEL_NOTCHES = 2;
    // 落地後短距 soft-snap：僅在離定位點約一格內時輕吸，避免飛入中段被拽
    var SNAP_MAX_PX = Math.round(WHEEL_NOTCH_PX * 1.25); // ~150
    var SNAP_MIN_PX = 8;
    var SNAP_DURATION_MS = 220;
    var landingSnapDone = false;
    var landingSnapInProgress = false;
    var wasLanded = false;
    // 飛行中鎖定降落尺寸，避免用整欄寬推估把卡面放太大、落地再縮回
    var lockedLandingW = 0;
    var lockedLandingH = 0;

    function qs(id) { return document.getElementById(id); }

    function clamp(n, min, max) {
        return Math.max(min, Math.min(max, n));
    }

    function smoothstep(t) {
        return t * t * (3 - 2 * t);
    }

    function prefersReducedMotion() {
        return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function cacheEls(force) {
        if (elsCached && !force) {
            return !!(flight && flightImg && sourceArt && sourceImg && targetWrap && targetImg);
        }
        flight = qs('cardHandoffFlight');
        flightImg = qs('cardHandoffImg');
        identityStrip = qs('resultIdentityStrip');
        sourceArt = qs('identityArt') || document.querySelector('.result-identity-art');
        sourceImg = qs('identityCardImg');
        targetWrap = qs('cardImageWrap');
        targetImg = qs('cardImg');
        previewCard = qs('preview-card-tag');
        previewBody = qs('previewCardBody') || (previewCard && previewCard.querySelector('.card-body'));
        previewHeader = previewCard ? previewCard.querySelector('.card-header') : null;
        elsCached = true;
        return !!(flight && flightImg && sourceArt && sourceImg && targetWrap && targetImg);
    }

    function invalidateCache() {
        elsCached = false;
        flightBaseW = 0;
        flightBaseH = 0;
        lastFlightSrc = '';
        lockedLandingW = 0;
        lockedLandingH = 0;
    }

    function clearLandingLock() {
        lockedLandingW = 0;
        lockedLandingH = 0;
    }

    function hasReadySource() {
        if (!sourceImg) return false;
        var src = sourceImg.getAttribute('src') || '';
        return !sourceImg.hidden && !!src && sourceImg.naturalWidth > 0;
    }

    function syncFlightImage() {
        if (!flightImg || !sourceImg) return;
        var src = sourceImg.getAttribute('src') || '';
        if (!src) return;
        if (lastFlightSrc !== src) {
            flightImg.setAttribute('src', src);
            lastFlightSrc = src;
        }
        if (flightImg.alt !== (sourceImg.alt || '')) {
            flightImg.alt = sourceImg.alt || '';
        }
    }

    function setSlotVisibility(showSource, showTarget) {
        if (sourceArt && lastShowSource !== showSource) {
            sourceArt.classList.toggle('is-handoff-source', !showSource);
            lastShowSource = showSource;
        }
        if (targetWrap && lastShowTarget !== showTarget) {
            targetWrap.classList.toggle('is-handoff-target', !showTarget);
            lastShowTarget = showTarget;
        }
    }

    function hideFlight() {
        if (!flight) return;
        if (flightVisible) {
            flight.hidden = true;
            flight.setAttribute('aria-hidden', 'true');
            flightVisible = false;
        }
        flight.style.transform = '';
        // 保留 width/height 作為下一趟飛行基準，避免反覆觸發 layout
    }

    function clearPreviewInlineStyles() {
        if (!previewBody) return;
        previewBody.style.height = '';
        previewBody.style.maxHeight = '';
        previewBody.style.opacity = '';
        previewBody.style.overflow = '';
        previewBody.style.paddingTop = '';
        previewBody.style.paddingBottom = '';
    }

    /**
     * 卡面預覽預設收合；僅由視差進度切 class（無手動開合）。
     */
    function updatePreviewExpand(t) {
        if (!previewCard) return;

        var shouldOpen = lastPreviewExpanded
            ? t >= previewCloseThreshold
            : t >= previewOpenThreshold;

        if (lastPreviewExpanded === shouldOpen) return;

        lastPreviewExpanded = shouldOpen;
        previewCard.classList.toggle('is-preview-scrollfold', !shouldOpen);
        previewCard.classList.toggle('is-preview-open', shouldOpen);
        previewCard.classList.remove('is-preview-expanding');
        clearPreviewInlineStyles();
    }

    function openPreviewFully() {
        if (!previewCard) return;
        lastPreviewExpanded = true;
        previewCard.classList.remove('is-preview-scrollfold');
        previewCard.classList.remove('is-preview-expanding');
        previewCard.classList.add('is-preview-open');
        clearPreviewInlineStyles();
    }

    function foldPreviewFully() {
        if (!previewCard) return;
        lastPreviewExpanded = false;
        previewCard.classList.add('is-preview-scrollfold');
        previewCard.classList.remove('is-preview-expanding');
        previewCard.classList.remove('is-preview-open');
        clearPreviewInlineStyles();
    }

    /** 換卡跳轉時：強制收合預覽並清掉降落鎖定 */
    function resetForCardJump() {
        cacheEls(false);
        lastPreviewExpanded = null;
        lastShowSource = null;
        lastShowTarget = null;
        landingSnapDone = false;
        landingSnapInProgress = false;
        wasLanded = false;
        clearLandingLock();
        hideFlight();
        resetStripFade();
        foldPreviewFully();
        setSlotVisibility(true, false);
        scheduleUpdate();
    }

    function getScrollY() {
        return window.scrollY
            || window.pageYOffset
            || document.documentElement.scrollTop
            || document.body.scrollTop
            || 0;
    }

    function setScrollY(y) {
        var se = document.scrollingElement || document.documentElement;
        se.scrollTop = y;
        try { window.scrollTo(0, y); } catch (e) {}
    }

    /**
     * 落地後短距 soft-snap：預覽頂端已靠近導覽列下方時，輕吸到對齊點。
     * 距離過大不吸（使用者繼續往下看時不被拽回）。
     */
    function softSnapPreviewToTop(topClear) {
        if (landingSnapInProgress || landingSnapDone) return;
        // 教學捲到價格走勢時，不要被預覽落地的 soft-snap 拽回去
        if (window.LineFirstTour && typeof window.LineFirstTour.isActive === 'function' && window.LineFirstTour.isActive()) {
            return;
        }
        if (reducedMotion || prefersReducedMotion()) {
            landingSnapDone = true;
            return;
        }
        if (!previewCard) return;

        var rect = previewCard.getBoundingClientRect();
        if (rect.width < 8) return;
        var delta = rect.top - topClear;
        if (Math.abs(delta) < SNAP_MIN_PX) {
            landingSnapDone = true;
            return;
        }
        if (Math.abs(delta) > SNAP_MAX_PX) return;

        landingSnapInProgress = true;
        var startY = getScrollY();
        var targetY = Math.max(0, Math.round(startY + delta));
        var startTs = 0;

        function step(ts) {
            if (!startTs) startTs = ts;
            var p = Math.min(1, (ts - startTs) / SNAP_DURATION_MS);
            var eased = 1 - (1 - p) * (1 - p);
            setScrollY(startY + (targetY - startY) * eased);
            if (p < 1) {
                window.requestAnimationFrame(step);
                return;
            }
            landingSnapInProgress = false;
            landingSnapDone = true;
            scheduleUpdate();
        }
        window.requestAnimationFrame(step);
    }

    /**
     * 識別帶整體淡出／浮入（只寫 opacity／transform；class 僅在門檻切換）。
     */
    function updateStripFade(t) {
        if (!identityStrip) return;
        // 教學第 3 步要看今日售價；捲動交接不能把識別帶淡掉
        if (window.LineFirstTour && typeof window.LineFirstTour.isActive === 'function' && window.LineFirstTour.isActive()) {
            identityStrip.style.opacity = '1';
            identityStrip.style.transform = '';
            identityStrip.style.pointerEvents = '';
            identityStrip.classList.remove('is-strip-faded');
            identityStrip.setAttribute('aria-hidden', 'false');
            return;
        }

        var fade = smoothstep(clamp(t, 0, 1));
        var opacity = 1 - fade;
        var y = reducedMotion ? 0 : (16 * fade);

        if (!lastStripDriven) {
            identityStrip.classList.add('is-handoff-driven');
            lastStripDriven = true;
        }
        identityStrip.style.opacity = String(opacity);
        identityStrip.style.transform = 'translate3d(0,' + y + 'px,0)';
        identityStrip.style.pointerEvents = opacity < 0.12 ? 'none' : '';

        var faded = fade > 0.82;
        if (lastStripFaded !== faded) {
            lastStripFaded = faded;
            identityStrip.classList.toggle('is-strip-faded', faded);
            identityStrip.setAttribute('aria-hidden', faded ? 'true' : 'false');
        }
    }

    function resetStripFade() {
        if (!identityStrip) return;
        if (lastStripDriven) {
            identityStrip.classList.remove('is-handoff-driven');
            lastStripDriven = false;
        }
        identityStrip.style.opacity = '';
        identityStrip.style.transform = '';
        identityStrip.style.pointerEvents = '';
        if (lastStripFaded) {
            identityStrip.classList.remove('is-strip-faded');
            lastStripFaded = false;
        }
        identityStrip.removeAttribute('aria-hidden');
    }

    function previewCardMaxHeight() {
        // 對齊 .modern-card-image 在 market-desk-page 的 max-height
        try {
            if (window.matchMedia && window.matchMedia('(max-width: 768px)').matches) return 380;
        } catch (e) {}
        return 430;
    }

    function cardAspectRatio() {
        if (targetImg && targetImg.naturalWidth > 0 && targetImg.naturalHeight > 0) {
            return targetImg.naturalWidth / targetImg.naturalHeight;
        }
        if (sourceImg && sourceImg.naturalWidth > 0 && sourceImg.naturalHeight > 0) {
            return sourceImg.naturalWidth / sourceImg.naturalHeight;
        }
        return 63 / 88;
    }

    function readMeasuredLandingRect() {
        // 優先量真實卡圖；wrap 在收合／opacity:0 時可能失真
        if (targetImg) {
            var ir = targetImg.getBoundingClientRect();
            if (ir.width >= 40 && ir.height >= 60) return ir;
        }
        if (targetWrap) {
            var wr = targetWrap.getBoundingClientRect();
            if (wr.width >= 40 && wr.height >= 60) return wr;
        }
        return null;
    }

    function estimateTargetRectFromHeader() {
        if (!previewHeader) return null;
        var hr = previewHeader.getBoundingClientRect();
        if (hr.width < 8) return null;
        var bodyPad = 16;
        var availW = Math.max(120, hr.width - bodyPad * 2);
        var aspect = cardAspectRatio(); // width / height
        var maxH = previewCardMaxHeight();
        // 以 max-height 為主（與實際預覽卡圖一致），再受欄寬限制；置中對齊 .preview-container
        var height = maxH;
        var width = height * aspect;
        if (width > availW) {
            width = availW;
            height = width / aspect;
        }
        var left = hr.left + bodyPad + (availW - width) / 2;
        var top = hr.bottom + bodyPad;
        return {
            left: left,
            top: top,
            width: width,
            height: height,
            right: left + width,
            bottom: top + height
        };
    }

    function resolveTargetRect(inFlight) {
        var measured = readMeasuredLandingRect();
        if (measured) {
            // 首次量到可信尺寸就鎖定，避免展開動畫期間每幀變大再縮
            if (lockedLandingW < 40 || lockedLandingH < 40) {
                lockedLandingW = measured.width;
                lockedLandingH = measured.height;
            }
        }

        var estimated = estimateTargetRectFromHeader();
        var sizeW = lockedLandingW >= 40 ? lockedLandingW : (estimated ? estimated.width : 0);
        var sizeH = lockedLandingH >= 40 ? lockedLandingH : (estimated ? estimated.height : 0);

        if (inFlight && sizeW >= 40 && sizeH >= 40) {
            var left;
            var top;
            if (measured) {
                left = measured.left;
                top = measured.top;
            } else if (estimated) {
                left = estimated.left;
                top = estimated.top;
            } else {
                return null;
            }
            return {
                left: left,
                top: top,
                width: sizeW,
                height: sizeH,
                right: left + sizeW,
                bottom: top + sizeH
            };
        }

        if (measured) return measured;
        return estimated;
    }

    function ensureFlightBaseSize(fromW, fromH) {
        if (!flight) return;
        var w = Math.round(fromW);
        var h = Math.round(fromH);
        if (w < 1 || h < 1) return;
        // 僅在基準尺寸明顯變化時寫入，避免每幀觸發 layout
        if (Math.abs(w - flightBaseW) > 0.5 || Math.abs(h - flightBaseH) > 0.5) {
            flightBaseW = w;
            flightBaseH = h;
            flight.style.width = w + 'px';
            flight.style.height = h + 'px';
        }
    }

    /**
     * 交接進度（配合「跳轉後識別帶在頂、約兩格滾輪落地」）：
     * - 起點：識別帶抵達導覽列下方（跳轉定位點）
     * - 終點：約兩格滾輪（~240px），且不晚於預覽頂端碰到導覽區
     * - 落地時畫面停在卡面預覽、卡圖已在預覽槽位
     */
    function computeHandoffTiming(from, to, scrollY, viewH) {
        var topClear = Math.max(72, Math.round(viewH * 0.09));
        var fromDoc = scrollY + from.top;

        var previewRect = null;
        if (previewCard) previewRect = previewCard.getBoundingClientRect();
        else if (previewHeader) previewRect = previewHeader.getBoundingClientRect();
        var progressTop = previewRect && previewRect.width >= 8
            ? previewRect.top
            : to.top;
        var progressDoc = scrollY + progressTop;

        // 跳轉後識別帶在頂 → t=0
        var startScroll = fromDoc - topClear;
        // 預設兩格滾輪完成飛入
        var twoWheelSpan = Math.round(WHEEL_NOTCH_PX * HANDOFF_WHEEL_NOTCHES);
        var endScroll = startScroll + twoWheelSpan;

        // 不可晚於「預覽頂端抵達導覽區」——否則到頂才飛完
        var endByPreviewAtTop = progressDoc - topClear - 8;
        if (endScroll > endByPreviewAtTop) {
            endScroll = endByPreviewAtTop;
        }

        var span = endScroll - startScroll;
        // 預覽緊貼識別帶時，至少保留約 1.25 格，避免瞬移
        var minSpan = Math.round(WHEEL_NOTCH_PX * 1.25);
        if (span < minSpan) {
            startScroll = endScroll - minSpan;
            span = minSpan;
        }

        if (span < 1) span = 1;
        var t = clamp((scrollY - startScroll) / span, 0, 1);

        var landed = t >= 0.98
            || from.bottom < 12
            || progressTop <= topClear + 20
            || to.top <= topClear + 20;

        return {
            t: landed ? 1 : t,
            landed: landed,
            topClear: topClear,
            startScroll: startScroll,
            endScroll: endScroll
        };
    }

    function updateHandoff() {
        if (!cacheEls(false)) return;

        // 教學進行中固定識別帶，避免飛入卡面蓋住第 3 步的今日售價
        if (window.LineFirstTour && typeof window.LineFirstTour.isActive === 'function' && window.LineFirstTour.isActive()) {
            hideFlight();
            setSlotVisibility(true, true);
            identityStrip.style.opacity = '1';
            identityStrip.style.transform = '';
            identityStrip.style.pointerEvents = '';
            identityStrip.classList.remove('is-strip-faded');
            return;
        }

        reducedMotion = prefersReducedMotion();
        if (reducedMotion || !hasReadySource()) {
            hideFlight();
            setSlotVisibility(true, true);
            resetStripFade();
            openPreviewFully();
            return;
        }

        // 預覽尚未顯示圖時不做交接（避免飛向空白）
        var targetReady = targetImg.style.display !== 'none'
            && !!(targetImg.getAttribute('src') || '')
            && targetImg.naturalWidth > 0;
        if (!targetReady) {
            hideFlight();
            setSlotVisibility(true, true);
            resetStripFade();
            foldPreviewFully();
            return;
        }

        syncFlightImage();

        // —— 讀取階段（集中 getBoundingClientRect，避免與寫入交錯）——
        var from = sourceArt.getBoundingClientRect();
        // 飛行中用「鎖定的真實預覽尺寸」或 max-height 推估，勿用整欄寬（會先放大再縮回）
        var to = resolveTargetRect(true);
        var scrollY = window.scrollY;
        var viewH = window.innerHeight;

        if (!to || from.width < 8 || from.height < 8 || to.width < 8 || to.height < 8) {
            hideFlight();
            setSlotVisibility(true, true);
            resetStripFade();
            return;
        }

        var timing = computeHandoffTiming(from, to, scrollY, viewH);
        var t = timing.t;
        var landed = timing.landed;
        var e = smoothstep(t);

        // 滑回上半段時重新允許落地 snap（同一趟往下再吸一次）
        if (t < 0.55) {
            landingSnapDone = false;
            wasLanded = false;
        }

        // —— 寫入階段 ——
        updateStripFade(t);
        updatePreviewExpand(t);

        if (t <= 0.02) {
            hideFlight();
            setSlotVisibility(true, false);
            return;
        }
        if (landed || t >= 0.98) {
            hideFlight();
            setSlotVisibility(false, true);
            // 剛落地：短距 soft-snap 對齊預覽頂（修正兩格後停歪）
            if (!wasLanded && !landingSnapInProgress) {
                softSnapPreviewToTop(timing.topClear);
            }
            wasLanded = true;
            return;
        }

        // 固定飛行層基準尺寸＝來源框；以 translate + scale 插值至目標（composited）
        ensureFlightBaseSize(from.width, from.height);
        if (flightBaseW < 1 || flightBaseH < 1) {
            hideFlight();
            setSlotVisibility(true, false);
            return;
        }

        var x = from.left + (to.left - from.left) * e;
        var y = from.top + (to.top - from.top) * e;
        var sx = (from.width + (to.width - from.width) * e) / flightBaseW;
        var sy = (from.height + (to.height - from.height) * e) / flightBaseH;
        var lift = Math.sin(Math.PI * e) * 12;

        if (!flightVisible) {
            flight.hidden = false;
            flight.setAttribute('aria-hidden', 'true');
            flightVisible = true;
        }
        flight.style.transform =
            'translate3d(' + x + 'px,' + (y - lift) + 'px,0) scale(' + sx + ',' + sy + ')';
        setSlotVisibility(false, false);
    }

    function scheduleUpdate() {
        if (rafId) return;
        rafId = window.requestAnimationFrame(function () {
            rafId = 0;
            updateHandoff();
        });
    }

    function bind() {
        if (!cacheEls(true)) return;
        foldPreviewFully();

        window.addEventListener('scroll', scheduleUpdate, { passive: true });
        window.addEventListener('resize', function () {
            flightBaseW = 0;
            flightBaseH = 0;
            clearLandingLock();
            scheduleUpdate();
        });
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', scheduleUpdate);
            window.visualViewport.addEventListener('scroll', scheduleUpdate);
        }

        // 卡圖載入／識別帶刷新後重算
        if (typeof window.refreshResultIdentity === 'function') {
            var _refresh = window.refreshResultIdentity;
            window.refreshResultIdentity = function () {
                var r = _refresh.apply(this, arguments);
                invalidateCache();
                scheduleUpdate();
                return r;
            };
        } else if (typeof refreshResultIdentity === 'function') {
            var _refreshLocal = refreshResultIdentity;
            window.refreshResultIdentity = function () {
                var r = _refreshLocal.apply(this, arguments);
                invalidateCache();
                scheduleUpdate();
                return r;
            };
            try { refreshResultIdentity = window.refreshResultIdentity; } catch (e) {}
        }

        if (targetImg) {
            targetImg.addEventListener('load', function () {
                invalidateCache();
                scheduleUpdate();
            });
        }
        if (sourceImg) {
            sourceImg.addEventListener('load', function () {
                lastFlightSrc = '';
                flightBaseW = 0;
                flightBaseH = 0;
                clearLandingLock();
                scheduleUpdate();
            });
        }

        scheduleUpdate();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }

    window.updateCardHandoffParallax = scheduleUpdate;
    window.resetCardHandoffForCardJump = resetForCardJump;
    // 測試／除錯：落地 soft-snap 狀態
    window.getCardHandoffSnapState = function () {
        return {
            done: landingSnapDone,
            inProgress: landingSnapInProgress,
            wasLanded: wasLanded,
            maxPx: SNAP_MAX_PX,
            minPx: SNAP_MIN_PX
        };
    };
})();
