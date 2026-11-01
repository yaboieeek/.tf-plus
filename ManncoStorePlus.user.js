// ==UserScript==
// @name         ManncoStore+
// @namespace    https://steamcommunity.com/profiles/76561198967088046
// @version      2.2.2
// @description  Adds backpack.tf stat page button for unusuals | Replaces sc links with bptf history | Deal calculator
// @author       eeek
// @match        https://mannco.store/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=mannco.store
// @downloadURL  https://github.com/yaboieeek/.tf-plus/raw/refs/heads/main/ManncoStorePlus.user.js
// @updateURL    https://github.com/yaboieeek/.tf-plus/raw/refs/heads/main/ManncoStorePlus.user.js
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// ==/UserScript==

const SELECTORS = {
    LOAD_SPINNER: '#transacContent .spinner-border',
    ITEM_TABLE_ROW: '.itemListPagination',
    ITEM_INFO: {
        SELF: '.card__title.item-details__title.mb-0',
        EFFECT: '.item-details__title .item-details__title-effect',
        NAME: '.item-details__title-effect',
    },
    ITEM_BUTTONS: {
        STEAM: '.item-listing__actions .btn.btn--secondary.btn--sm.item-listing__action'
    },
    PRICE_CARD: '.card__body.item-page__price',
    PRICE_EACH: '.item-page__price-each',
    PRICE_UNAVAILABLE: '.item-page__price-unavailable',
};

const schemaURL = `https://schema.autobot.tf/schema`;

const LINKS = {
    BP: ({ name, priceIndex }) =>
    `https://backpack.tf/stats/Unusual/${encodeURIComponent(name)}/Tradable/Craftable/${priceIndex}`,
};

const style = `
${SELECTORS.ITEM_INFO.SELF} {
    padding: 0.5rem 1rem;
    border-radius: 0.25rem;
    &:hover {
        background-color: rgba(255,255,255, .1);
        cursor: pointer
    }
}

.mannco-tfplus-calc {
    display: flex;
    flex-direction: column;
    margin-top: .5rem;
    padding-top: .5rem;
    font-size: .875rem;
    line-height: 1.35;
    position: relative;
}
.mannco-tfplus-calc-row {
    display: flex;
    justify-content: space-between;
    gap: .5rem;
    opacity: .9;
}
.mannco-tfplus-calc-row + .mannco-tfplus-calc-row {
    margin-top: .15rem;
}
.mannco-tfplus-calc-label {
    opacity: .65;
}
.mannco-tfplus-calc-value {
    font-variant-numeric: tabular-nums;
    font-weight: bold;
    font-size: 16px;
}
.mannco-tfplus-calc-settings {
    position: absolute;
    top: -0.5rem;
    right: -1.5rem;
    width: 1.25rem;
    height: 1.25rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    opacity: .45;
    cursor: pointer;
    border-radius: .25rem;
    transition: opacity .15s ease, background-color .15s ease;
}
.mannco-tfplus-calc-settings:hover {
    opacity: 1;
    background-color: rgba(255,255,255,.1);
}
.mannco-tfplus-calc-input {
    align-self: start;
    display: flex;
    gap: .35rem;
    margin-top: .5rem;
    width: 50%;
}
.mannco-tfplus-calc-input::before {
    content: "$";
    display: inline-flex;
    align-items: center;
    opacity: .7;
    margin-right: .35rem;
    font-size: 30px;
}

.mannco-tfplus-calc-input input {
    flex: 1 1 auto;
    min-width: 0;
    background: rgba(0,0,0,.25);
    border: 1px solid rgba(255,255,255,.15);
    color: inherit;
    border-radius: .25rem;
    padding: .25rem .4rem;
    font-size: 28px;
}
.mannco-tfplus-calc-input button {
    background: rgba(255,255,255,.12);
    border: 1px solid rgba(255,255,255,.15);
    color: inherit;
    border-radius: .25rem;
    padding: .25rem .55rem;
    font-size: .8rem;
    cursor: pointer;
}
.mannco-tfplus-calc-input button:hover {
    background: rgba(255,255,255,.2);
}
.mannco-tfplus-inactive {
    opacity: .6;
    font-size: .8rem;
    margin-top: .35rem;
}
`;
GM_addStyle(style);

/* ------------------------------------------------------------------ */
/* changeTag helper                                                    */
/* ------------------------------------------------------------------ */

function changeTag(node, tag) {
    if (node.tagName.toLowerCase() === tag.toLowerCase()) {
        return node;
    }

    const clone = document.createElement(tag);
    for (const attr of node.attributes) {
        clone.setAttributeNS(null, attr.name, attr.value);
    }
    while (node.firstChild) {
        clone.appendChild(node.firstChild);
    }
    node.replaceWith(clone);
    return clone;
}

/* ------------------------------------------------------------------ */
/* Key price storage                                                   */
/* ------------------------------------------------------------------ */

const KEY_PRICE_STORAGE = 'manncoPlus.keyPrice';

function getKeyPrice() {
    const v = Number(GM_getValue(KEY_PRICE_STORAGE, 0));
    return Number.isFinite(v) && v > 0 ? v : null;
}

function setKeyPrice(value) {
    const v = Number(value);
    if (!Number.isFinite(v) || v <= 0) return false;
    GM_setValue(KEY_PRICE_STORAGE, v);
    return true;
}

function promptForKeyPrice(reason = 'Set the key price in USD') {
    const current = getKeyPrice();
    const initial = current ? String(current) : '';
    const raw = prompt(
        `${reason}.\nThis value is used to convert item price into keys and to compute post-fee prices.`,
        initial
    );
    if (raw === null) return null; // cancelled
    if (!setKeyPrice(raw)) {
        alert('Invalid key price. Enter a positive number.');
        return null;
    }
    return getKeyPrice();
}

// First run: ask once. If cancelled — stay inactive until menu command.
(function initKeyPriceOnFirstRun() {
    if (getKeyPrice() === null) {
        promptForKeyPrice('First run: set the key price in USD');
    }
})();

GM_registerMenuCommand('Set key price (USD)', () => {
    const v = promptForKeyPrice('Set the key price in USD');
    if (v !== null) refreshCalculator();
});

GM_registerMenuCommand('Clear key price', () => {
    if (!confirm('Clear saved key price? Calculator will be disabled until you set it again.')) return;
    GM_setValue(KEY_PRICE_STORAGE, 0);
    refreshCalculator();
});

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

class SchemaManager {
    constructor(schemaUrl = schemaURL) {
        this.url = schemaUrl;
        this.schema = GM_getValue('SCHEMA') || [];
        this.items = new Map();
        this.effects = new Map();
    }

    async init() {
        if (this.schema.length === 0) {
            try {
                this.schema = await this.fetchSchema();
                this.updateCache();
            } catch (e) {
                console.log('Error initializing schema: ', e);
            }
        }
        this.storeData();
    }

    async fetchSchema() {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: this.url,
                responseType: 'json',
                timeout: 30 * 1000,
                onload: (res) => {
                    if (res.status !== 200) reject(`Status: ${res.status} | ${res.statusText}`);
                    resolve(res.response);
                },
                onerror: (err) => reject(err),
                ontimeout: () => reject(`Schema request timed out after 30 seconds. Try again later`),
            });
        });
    }

    storeData() {
        this.storeItems();
        this.storeEffects();
    }

    storeItems() {
        const items = this.schema.raw?.schema?.items || {};
        for (const id in items) {
            this.items.set(items[id].item_name, items[id].defindex);
        }
    }

    storeEffects() {
        const particles = this.schema.raw?.schema?.attribute_controlled_attached_particles || [];
        for (const effect of particles) {
            if (!effect.name.includes('_')) this.effects.set(effect.name, effect.id);
        }
    }

    updateCache() {
        GM_setValue('SCHEMA', this.schema);
    }
}

/* ------------------------------------------------------------------ */
/* Item info (unusual stats page)                                      */
/* ------------------------------------------------------------------ */

class ItemsController {
    constructor(schemaManager) {
        this.schemaManager = schemaManager;
        this.getItemInfo();
    }

    getItemInfo() {
        const $title = document.querySelector(SELECTORS.ITEM_INFO.SELF);
        if (!$title) return;
        const fullItem = $title.innerText.split('\n');
        const effectName = fullItem[0]?.replace('★ ', '') ?? '';
        const rawName = fullItem[1]?.replace('Unusual ', '') ?? '';
        const priceIndex = this.getEffect(effectName);

        this.itemInfo = { name: rawName, priceIndex };
    }

    getEffect(effectName) {
        return this.schemaManager.effects.get(effectName);
    }
}

/* ------------------------------------------------------------------ */
/* Deal calculator                                                     */
/* ------------------------------------------------------------------ */

const FEE_MULTIPLIER = 0.95; // -5%

function parseMoney(text) {
    if (!text) return null;
    const m = String(text).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
    if (!m) return null;
    const v = Number(m[0]);
    return Number.isFinite(v) && v > 0 ? v : null;
}

function formatUSD(v) {
    return `$${v.toFixed(2)}`;
}

function formatKeys(v) {
    return `${v.toFixed(2)} keys`;
}

function readPriceFromCard($card) {
    // Prefer the actual "X each" price element
    const $each = $card.querySelector(SELECTORS.PRICE_EACH);
    if ($each) {
        const v = parseMoney($each.innerText);
        if (v !== null) return v;
    }

        const clone = $card.cloneNode(true);
    clone.querySelectorAll('.mannco-tfplus-calc').forEach((el) => el.remove());
    const m = clone.innerText.match(/\$\s?\d+(?:[.,]\d+)?/);
    if (m) return parseMoney(m[0]);
    return null;
}
function buildCalculatorUI($card, price, keyPrice) {
    const $wrap = document.createElement('div');
    $wrap.className = 'mannco-tfplus-calc';

    const $settings = document.createElement('div');
    $settings.className = 'mannco-tfplus-calc-settings';
    $settings.title = 'Set key price';
    $settings.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09A1.65 1.65 0 0 0 21 10h.09a2 2 0 1 1 0 4H21a1.65 1.65 0 0 0-1.51 1z"></path></svg>`;
    $settings.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const v = promptForKeyPrice('Set the key price in USD');
        if (v !== null) refreshCalculator();
    });

    $wrap.appendChild($settings);

    if (price === null) {
        const $inputWrap = document.createElement('div');
        $inputWrap.className = 'mannco-tfplus-calc-input';
        const $input = document.createElement('input');

        // Use text + inputmode=decimal so the browser does NOT reject partial
        // values like "1." or "209." mid-typing (Firefox type=number+step bug).
        $input.type = 'text';
        $input.inputMode = 'decimal';
        $input.autocomplete = 'off';
        $input.spellcheck = false;
        $input.placeholder = 'Price';
        $inputWrap.appendChild($input);

        $wrap.appendChild($inputWrap);

        const $results = document.createElement('div');
        $results.style.marginTop = '.4rem';
        $wrap.appendChild($results);

        const render = () => {
            $results.innerHTML = '';
            const raw = $input.value.trim();
            // Allow intermediate states like "", ".", "1.", "1.5" — only
            // render when the string parses to a positive number.
            if (raw === '' || raw === '.') return;
            const v = parseMoney(raw);
            if (v === null) return;
            renderCalcRows($results, v, keyPrice);
        };
        $input.addEventListener('input', render);

        return $wrap;
    }

    renderCalcRows($wrap, price, keyPrice);
    return $wrap;
}

function renderCalcRows($parent, price, keyPrice) {
    const afterFeeUSD = price * FEE_MULTIPLIER;
    const keys = keyPrice ? (price / keyPrice) * FEE_MULTIPLIER : null;

    const rows = [
        { label: 'After -5% fee', value: formatUSD(afterFeeUSD) },
    ];
    if (keys !== null) {
        rows.push({ label: 'In keys (-5%)', value: formatKeys(keys) });
    } else {
        rows.push({ label: 'In keys (-5%)', value: 'set key price' });
    }

    for (const row of rows) {
        const $row = document.createElement('div');
        $row.className = 'mannco-tfplus-calc-row';
        const $label = document.createElement('span');
        $label.className = 'mannco-tfplus-calc-label';
        $label.textContent = row.label;
        const $value = document.createElement('span');
        $value.className = 'mannco-tfplus-calc-value';
        $value.textContent = row.value;
        $row.appendChild($label);
        $row.appendChild($value);
        $parent.appendChild($row);
    }
}

function findPriceCard() {
    return document.querySelector(SELECTORS.PRICE_CARD);
}

function processCalculator() {
    const $card = findPriceCard();
    if (!$card) return;

    const keyPrice = getKeyPrice();
    if (keyPrice === null) return;

    const price = readPriceFromCard($card);

    const existing = $card.querySelector('.mannco-tfplus-calc');
    const signature = `${price ?? 'none'}|${keyPrice}`;
    if (existing && existing.dataset.manncoSignature === signature) {
        return;
    }
    if (existing) existing.remove();

    const $calc = buildCalculatorUI($card, price, keyPrice);
    $calc.dataset.manncoSignature = signature;
    $card.appendChild($calc);
}

function refreshCalculator() {
    document.querySelectorAll('.mannco-tfplus-calc').forEach((el) => el.remove());
    processCalculator();
}

/* ------------------------------------------------------------------ */
/* Unusual stats page: backpack.tf stats link + history buttons        */
/* ------------------------------------------------------------------ */

function makeItemInfoClickable(itemInfo) {
    let $itemInfo = document.querySelector(SELECTORS.ITEM_INFO.SELF);
    if (!$itemInfo) return;

    // Guard: only build BP link when we actually resolved an effect
    if (itemInfo.priceIndex === undefined || itemInfo.priceIndex === null) {
        return;
    }

    const bplink = LINKS.BP(itemInfo);

    if ($itemInfo.dataset.tfPlusClickable === '1' && $itemInfo.tagName === 'A') {
        if ($itemInfo.getAttribute('href') !== bplink) {
            $itemInfo.setAttribute('href', bplink);
            $itemInfo.setAttribute('target', '_blank');
        }
        return;
    }

    $itemInfo = changeTag($itemInfo, 'a');
    $itemInfo.dataset.tfPlusClickable = '1';
    $itemInfo.style.cursor = 'pointer';
    $itemInfo.style.textDecoration = 'none';
    $itemInfo.setAttribute('href', bplink);
    $itemInfo.setAttribute('target', '_blank');
}

function addHistoryButtonsForIndividualItems() {
    const $steamButtons = [
        ...document.querySelectorAll(SELECTORS.ITEM_BUTTONS.STEAM),
    ].filter(($e) => $e.innerText.includes('View on Steam'));

    $steamButtons.forEach(($e) => {
        const href = $e.href || $e.getAttribute('href') || '';
        const assetId = href.split('_').at(-1);
        if (!assetId) return;

        const expectedHref = `https://backpack.tf/item/${assetId}`;

        // Remove stale buttons with wrong href near this Steam button
        let cursor = $e.nextElementSibling;
        let hops = 0;
        while (cursor && hops < 5) {
            if (cursor.classList?.contains('eeekwashere')) {
                if (cursor.getAttribute('href') !== expectedHref) {
                    cursor.remove();
                }
                break;
            }
            cursor = cursor.nextElementSibling;
            hops++;
        }

        // Idempotent re-check across whole listing block
        const $actions = $e.parentElement;
        const already = $actions
        ? [...$actions.querySelectorAll('a.eeekwashere')].some(
            (a) => a.getAttribute('href') === expectedHref
        )
        : false;
        if (already) return;

        const $b = document.createElement('a');
        $b.className =
            'btn btn--secondary btn--sm item-listing__action eeekwashere';
        $b.href = expectedHref;
        $b.target = '_blank';

        const calendar = `<?xml version="1.0" encoding="utf-8"?>
<svg viewBox="0 0 24 24" fill="transparent" xmlns="http://www.w3.org/2000/svg" width="16px">
<path d="M3 9H21M7 3V5M17 3V5M6 12H8M11 12H13M16 12H18M6 15H8M11 15H13M16 15H18M6 18H8M11 18H13M16 18H18M6.2 21H17.8C18.9201 21 19.4802 21 19.908 20.782C20.2843 20.5903 20.5903 20.2843 20.782 19.908C21 19.4802 21 18.9201 21 17.8V8.2C21 7.07989 21 6.51984 20.782 6.09202C20.5903 5.71569 20.2843 5.40973 19.908 5.21799C19.4802 5 18.9201 5 17.8 5H6.2C5.0799 5 4.51984 5 4.09202 5.21799C3.71569 5.40973 3.40973 5.71569 3.21799 6.09202C3 6.51984 3 7.07989 3 8.2V17.8C3 18.9201 3 19.4802 3.21799 19.908C3.40973 20.2843 3.71569 20.5903 4.09202 20.782C4.51984 21 5.07989 21 6.2 21Z" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
</svg>`;

        $b.innerHTML = calendar;

        const $span = document.createElement('span');
        $span.innerText = 'View item history';
        $b.append($span);

        $e.after($b);
    });
}

function initUnusualPage(schemaManager) {
    const itemInfo = document.querySelector(SELECTORS.ITEM_INFO.SELF);
    if (!itemInfo) return;

    const controller = new ItemsController(schemaManager);
    if (!controller.itemInfo) return;
    if (controller.itemInfo.priceIndex === undefined) return;

    makeItemInfoClickable(controller.itemInfo);
    addHistoryButtonsForIndividualItems();
}

/* ------------------------------------------------------------------ */
/* Orchestration                                                       */
/* ------------------------------------------------------------------ */

const schemaManager = new SchemaManager();
await schemaManager.init();

function runAll() {
    initUnusualPage(schemaManager);
    addHistoryButtonsForIndividualItems();
    processCalculator();
}

let scheduled = false;
function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
        scheduled = false;
        runAll();
    });
}

const observer = new MutationObserver(() => {
    schedule();
});

observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: false,
});

runAll();
