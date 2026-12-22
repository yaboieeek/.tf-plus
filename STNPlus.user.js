// ==UserScript==
// @name         STN+
// @version      2.8.0
// @namespace    https://steamcommunity.com/profiles/76561198967088046
// @description  Changes unusual item page UI | Changes bot page age UI
// @author       eeek
// @match        https://stntrading.eu/item/tf2/*
// @match        https://stntrading.eu/buy/unusuals/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=stntrading.eu
// @downloadURL https://github.com/yaboieeek/.tf-plus/raw/refs/heads/main/STNPlus.user.js
// @updateURL https://github.com/yaboieeek/.tf-plus/raw/refs/heads/main/STNPlus.user.js
// @connect backpack.tf
// @connect pricedb.io
// @connect autobot.tf
// @grant GM_setValue
// @grant GM_getValue
// @grant GM_xmlhttpRequest
// @grant GM_registerMenuCommand
// @grant GM_addStyle
// ==/UserScript==
//test comment

class Config {
    static cache = {
        timeToLiveInHours: 0.5 // 0.5 = 30 min and so on
    }
    static defaultKeyPrice = 1.8 //$ per key used for conversion
    static defaultGlobalKeyPriceInRef = 60 //ref per key used for conversion
    static defaultKeyPriceFetchInterval = 12 * 60 * 1000 // every 12 hours

    static defaultBuyersStabilityCount = 3; // We will consider buyers stable based on this amount of buyorders
    static maxNearestEffects = 4 // amount of effects AROUND the current one in the effects selector. Must be an odd number
}

/// backpack.tf data sources.
/// 'page' reads the stats page HTML; 'api' uses the classifieds API, which needs a
/// token that expires and is rate limited. The page is the default so that the panel
/// still fills in when the token is dead.
const BP_SOURCE_KEY = 'bpDataSource';
const BP_SOURCE_PAGE = 'page';
const BP_SOURCE_API = 'api';

/// When a source is blocked, the timestamp until which it is skipped, plus WHY - both in
/// GM storage. A cooldown that hides its reason leaves the next report a guess.
const BP_PAGE_BLOCKED_UNTIL_KEY = 'bpPageBlockedUntil';
const BP_PAGE_BLOCKED_REASON_KEY = 'bpPageBlockedReason';
const BP_PAGE_COOLDOWN_MS = 5 * 60 * 1000;
/// The API has its own limit ("Request limit exceeded"), so it gets its own cooldown.
const BP_API_BLOCKED_UNTIL_KEY = 'bpApiBlockedUntil';
const BP_API_BLOCKED_REASON_KEY = 'bpApiBlockedReason';
const BP_API_COOLDOWN_MS = 5 * 60 * 1000;

/// Last-known-good orders per item, NOT subject to the 30-minute TTL: when every source
/// fails, showing yesterday's buy orders beats a dead panel. Capped so GM storage cannot
/// grow without bound - the oldest entries are evicted first.
const BP_LKG_KEY = 'bpLastGood';
const BP_LKG_MAX_ITEMS = 50;

/// Selectors for the backpack.tf stats page - VERIFIED live on 2026-12-14 against
/// /stats/Unusual/Mean%20Captain/Tradable/Craftable/409 (see tests/stn/bptf-stats-409.html).
/// The intent lives in a data attribute on the item, NOT in the Sell/Buy headings or the
/// column wrappers, so it is read per listing. The visible `.tag.bottom-right` price is
/// ROUNDED ("20.23 keys" for a real "20 keys, 15 ref") and is only used for the USD case,
/// where `data-listing_price` is empty.
const BP_PAGE_SELECTORS = {
    listing: 'li.listing',
    item: '.item',
    intentAttribute: 'data-listing_intent',
    priceAttribute: 'data-listing_price',
    usdTag: '.tag.bottom-right span'
};

/// Wear names as STN writes them -> next.backpack.tf's wearTier.
/// VERIFIED against next.backpack.tf's own classifieds links (Factory New = 1,
/// Minimal Wear = 2, Field-Tested = 3) - the order is best wear first, not worst.
const SKIN_WEAR_TIERS = [
    ['Battle Scarred', 5],
    ['Well-Worn', 4],
    ['Field-Tested', 3],
    ['Minimal Wear', 2],
    ['Factory New', 1]
];
const KILLSTREAK_TIERS = [
    ['Professional Killstreak', 3],
    ['Specialized Killstreak', 2],
    ['Killstreak', 1]
];
/// TF2 quality numbers for the prefixes STN puts in front of an item name.
const QUALITY_PREFIXES = [
    ['Strange ', 11],
    ['Vintage ', 3],
    ['Genuine ', 1],
    ['Haunted ', 13],
    ["Collector's ", 14],
    ['Normal ', 0]
];

/// Classifies an STN item page from the only facts the page gives:
///   defCat    - STN's own category ("skins", "unusuals", "hats", "stranges", ...)
///   itemName  - the display name, which carries the wear for skins
///   hasEffect - whether the "★ Unusual Effect:" line is there (unusual pages only)
function classifyItemPage({ itemName, defCat, hasEffect }) {
    const hasWear = / \((Battle Scarred|Well-Worn|Field-Tested|Minimal Wear|Factory New)\)\s*$/.test(String(itemName || ''));
    const isSkin = defCat === 'skins' || hasWear;
    const isUnusual = !!hasEffect || defCat === 'unusuals';
    if (isUnusual) return isSkin ? 'unusual-skin' : 'unusual';
    return isSkin ? 'skin' : 'plain';
}

/// Works out what a skin page is from its display name, because STN exposes no ids.
/// "Unusual Isotope Team Serviced Pistol (Well-Worn)" -> texture "Team Serviced" (417),
/// weapon "Pistol", wearTier 4, quality 5 (Unusual);
/// "Strange Secretly Serviced War Paint (Field-Tested)" -> texture "Secretly Serviced"
/// (412), itemName "War Paint", wearTier 3, quality 11 (Strange);
/// "Strange Unusual Isotope ..." -> quality 5 + elevatedQuality 11.
/// `paintkitIds` is the autobot schema's paintkit name -> id map.
function parseSkinName(itemName, { effectName = null, paintkitIds = new Map() } = {}) {
    let name = String(itemName || '').trim();

    let wear = null;
    let wearTier = null;
    const wearMatch = name.match(/ \((Battle Scarred|Well-Worn|Field-Tested|Minimal Wear|Factory New)\)$/);
    if (wearMatch) {
        wear = wearMatch[1];
        wearTier = SKIN_WEAR_TIERS.find(([w]) => w === wear)?.[1] ?? null;
        name = name.slice(0, wearMatch.index).trim();
    }

    let killstreakTier = 0;
    for (const [label, tier] of KILLSTREAK_TIERS) {
        const re = new RegExp(`(?:^| )${label}(?= |$)`);
        if (re.test(name)) {
            killstreakTier = tier;
            name = name.replace(re, ' ').replace(/\s+/g, ' ').trim();
            break;
        }
    }

    // Qualities a skin can carry: plain (Decorated Weapon 15), Strange (11), Unusual (5),
    // or Strange on top of Unusual (elevatedQuality 11). Only these two prefixes count
    // here - "Haunted Ghosts" is a paintkit name, not a quality.
    const qualities = [];
    let changed = true;
    while (changed) {
        changed = false;
        if (name.startsWith('Strange ')) {
            qualities.push(11);
            name = name.slice('Strange '.length).trim();
            changed = true;
        } else if (name.startsWith('Unusual ')) {
            qualities.push(5);
            if (effectName && name.startsWith(`Unusual ${effectName}`)) {
                name = name.slice(`Unusual ${effectName}`.length).trim();
            } else {
                name = name.slice('Unusual '.length).trim();
            }
            changed = true;
        }
    }

    let quality = 15; // Decorated Weapon for an unprefixed skin
    let elevatedQuality = null;
    if (qualities.length > 0) {
        const strange = qualities.includes(11);
        const base = qualities.find(q => q !== 11);
        if (strange && base !== undefined) {
            quality = base;
            elevatedQuality = 11;
        } else {
            quality = qualities[0];
        }
    }

    // The texture is the longest paintkit name that prefixes what is left.
    let textureName = null;
    let textureId = null;
    for (const [pkName, pkId] of paintkitIds) {
        if (name === pkName || name.startsWith(pkName + ' ')) {
            if (!textureName || pkName.length > textureName.length) {
                textureName = pkName;
                textureId = pkId;
            }
        }
    }

    let weapon = null;
    let nextItemName = null;
    let backpackName = null;
    if (textureName) {
        const rest = name.slice(textureName.length).trim();
        if (rest === 'War Paint') {
            weapon = 'War Paint';
            nextItemName = 'War Paint';
            if (wear) backpackName = `${textureName} War Paint (${wear})`;
        } else if (rest) {
            weapon = rest;
            nextItemName = rest;
            if (wear) backpackName = `${textureName} | ${rest} (${wear})`;
        }
    }

    return { wear, wearTier, killstreakTier, quality, elevatedQuality, textureName, textureId, weapon, itemName: nextItemName, backpackName };
}

/// next.backpack.tf classifieds URL in the shape the user gave, plus the quality filters
/// next itself uses: `quality` (15 Decorated Weapon / 11 Strange / 5 Unusual) and
/// `elevatedQuality` (11 Strange on top of another quality). A field with no value is
/// left out rather than guessed.
function buildNextClassifiedsUrl({ itemName = null, quality = null, particle = null, texture = null, wearTier = null, killstreakTier = 0, elevatedQuality = null } = {}) {
    const params = [];
    if (itemName) params.push(`itemName=${encodeURIComponent(itemName)}`);
    if (quality !== null && quality !== undefined && quality !== '') params.push(`quality=${encodeURIComponent(quality)}`);
    if (particle !== null && particle !== undefined && particle !== '') params.push(`particle=${encodeURIComponent(particle)}`);
    if (texture !== null && texture !== undefined && texture !== '') params.push(`texture=${encodeURIComponent(texture)}`);
    if (wearTier !== null && wearTier !== undefined && wearTier !== '') params.push(`wearTier=${encodeURIComponent(wearTier)}`);
    if (killstreakTier) params.push(`killstreakTier=${encodeURIComponent(killstreakTier)}`);
    if (elevatedQuality !== null && elevatedQuality !== undefined && elevatedQuality !== '') params.push(`elevatedQuality=${encodeURIComponent(elevatedQuality)}`);
    return `https://next.backpack.tf/classifieds?${params.join('&')}`;
}

/// Splits an STN display name into its quality markers and the base item name the schema
/// knows. Double-quality items carry Strange as an ELEVATED quality on top of the base
/// one ("Strange Genuine Anger" = Genuine + elevated Strange), and some names are schema
/// items in their own right ("Vintage Tyrolean") whose quality word must not be eaten.
/// "Strange Specialized Killstreak Festive Axtinguisher" ->
///   { name: "Festive Axtinguisher", statsName: "Festive Axtinguisher", quality: 11,
///     elevatedQuality: null, killstreak: 2, australium: false }
/// "Strange Genuine Anger" -> { name: "Anger", quality: 1, elevatedQuality: 11, ... }
/// "Strange Vintage Tyrolean" -> { name: "Vintage Tyrolean", quality: 11, elevatedQuality: null }
function parseItemDisplayName(displayName, defindexByName = null) {
    const hasItem = (n) => !!defindexByName && (defindexByName instanceof Map ? defindexByName.has(n) : defindexByName[n] !== undefined);
    let name = String(displayName || '').trim();
    const qualities = [];
    let killstreak = 0;
    let australium = false;

    let changed = true;
    while (changed && name) {
        // Stop as soon as what is left is a real schema item: "Vintage Tyrolean" is one,
        // so the Strange in front of it is the only quality, not an elevated pair.
        if (hasItem(name)) break;
        changed = false;
        for (const [label, kt] of KILLSTREAK_TIERS) {
            if (name.startsWith(label + ' ')) {
                killstreak = kt;
                name = name.slice(label.length).trim();
                changed = true;
                break;
            }
        }
        if (changed) continue;
        if (name.startsWith('Australium ')) {
            australium = true;
            name = name.slice('Australium '.length).trim();
            changed = true;
        } else if (name.startsWith('The ')) {
            name = name.slice('The '.length).trim();
            changed = true;
        }
        if (changed) continue;
        for (const [label, q] of QUALITY_PREFIXES) {
            if (name.startsWith(label)) {
                qualities.push(q);
                name = name.slice(label.length).trim();
                changed = true;
                break;
            }
        }
    }

    let quality = 6; // Unique is the default for an unprefixed item
    let elevatedQuality = null;
    if (qualities.length === 1) {
        quality = qualities[0];
    } else if (qualities.length >= 2) {
        const strange = qualities.find(q => q === 11);
        const base = qualities.find(q => q !== 11);
        if (strange !== undefined && base !== undefined) {
            quality = base;
            elevatedQuality = strange;
        } else {
            quality = qualities[0];
            elevatedQuality = qualities[1];
        }
    }

    return { name, statsName: australium ? `Australium ${name}` : name, quality, elevatedQuality, killstreak, australium };
}

/// STN display name -> pricedb.io SKU, using the autobot schema's name -> defindex map.
/// "The Team Captain" -> "378;6"; "Strange Rocket Launcher" -> "205;11";
/// "Strange Specialized Killstreak Festive Axtinguisher" -> "1000;11;kt-2";
/// "Strange Vintage Tyrolean" -> "101;11" (the schema item is "Vintage Tyrolean");
/// "Strange Genuine Anger" -> "518;1;strange" (Strange is the elevated quality).
/// Returns null when the name cannot be mapped - never a guessed id.
function buildPricedbSku(displayName, defindexByName) {
    const parsed = parseItemDisplayName(displayName, defindexByName);
    const defindex = defindexByName instanceof Map ? defindexByName.get(parsed.name) : defindexByName?.[parsed.name];
    if (defindex === undefined || defindex === null) return null;

    let sku = `${defindex};${parsed.quality}`;
    if (parsed.australium) sku += ';australium';
    if (parsed.killstreak) sku += `;kt-${parsed.killstreak}`;
    // Elevated qualities use a trailing token; "strange" is the one backpack.tf's SKU
    // scheme defines (518;1;strange = Genuine Strange Anger, 1104;15;...;strange).
    if (parsed.elevatedQuality === 11) sku += ';strange';
    return sku;
}

/// backpack.tf quality names for the stats URL of a non-unusual item.
const BACKPACK_QUALITY_NAMES = {
    0: 'Normal', 1: 'Genuine', 3: 'Vintage', 5: 'Unusual', 6: 'Unique', 11: 'Strange', 13: 'Haunted', 14: "Collector's"
};

/// The classic backpack.tf stats page for a plain item, e.g.
/// https://backpack.tf/stats/Unique/Team%20Captain/Tradable/Craftable
/// An elevated quality is written before the base one in the quality segment:
/// https://backpack.tf/stats/Strange%20Genuine/Anger/Tradable/Craftable
function buildBackpackStatsUrl(displayName, defindexByName = null) {
    const parsed = parseItemDisplayName(displayName, defindexByName);
    if (!parsed.name) return null;
    const quality = BACKPACK_QUALITY_NAMES[parsed.quality] || 'Unique';
    const qualitySegment = parsed.elevatedQuality !== null
        ? `${BACKPACK_QUALITY_NAMES[parsed.elevatedQuality] || 'Strange'} ${quality}`
        : quality;
    return `https://backpack.tf/stats/${encodeURIComponent(qualitySegment)}/${encodeURIComponent(parsed.statsName)}/Tradable/Craftable`;
}

/// Pulls the stock numbers and the amount choices out of STN's native buy/sell blocks
/// before the script replaces them with its own panel:
///   buy side  "Buy it for: 6.44 ref 4 in Stock"          -> inStock 4
///   sell side "Sell it for: 2.22 ref We can buy 0 more"  -> canBuyMore 0
///   #quickBuySelect options 1..3                         -> maxBuy 3 (STN's own cap)
function readStnStock({ sellText = '', buyText = '', options = [] } = {}) {
    const inStockMatch = String(buyText).match(/(\d+)\s+in Stock/i);
    const canBuyMatch = String(sellText).match(/We can buy\s+(\d+)\s+more/i);
    const values = options.map(Number).filter(Number.isFinite);
    return {
        inStock: inStockMatch ? Number(inStockMatch[1]) : null,
        canBuyMore: canBuyMatch ? Number(canBuyMatch[1]) : null,
        maxBuy: values.length ? Math.max(...values) : 0
    };
}

/// The exact argument object the site's own quick-buy bolt builds (quickBuyItemData in
/// app.js): appId from the button's data-app-id, ctxId 2, fullName = itemData.itemName,
/// amount = the selected value (createQuickBuyRequest parseInts it).
function quickBuyRequestArgs({ appId, fullName, amount }) {
    return { appId: Number(appId), ctxId: 2, fullName, amount };
}

/// The amount choices our selector offers: none when STN only allows 1 (or none) - the
/// plain Buy strip already buys 1, so no picker is rendered then.
function multibuyAmounts(stock) {
    if (!stock || !stock.available || stock.maxBuy <= 1) return [];
    return Array.from({ length: stock.maxBuy }, (_, i) => i + 1);
}

class KeyPriceController {
    constructor() {
        this.keyPrice = GM_getValue('keyPrice', Config.defaultKeyPrice);
        this.globalKeyPriceInRef = GM_getValue('globalKeyPriceInRef', Config.defaultGlobalKeyPriceInRef);

        console.log(`Initialized key price @${this.keyPrice}\nIn ref: ${this.globalKeyPriceInRef}`)
        this.init();
    }

    init() {
        const lastFetched = GM_getValue('lastFetched');
        const timeNow = Math.floor(Date.now());

        const fetchInterval = Config.defaultKeyPriceFetchInterval ;
        if (lastFetched === undefined || (lastFetched + fetchInterval <= timeNow)) {
            this.updateKeyPrice().then(newPrice => {
                if (newPrice !== undefined) {
                    this.keyPrice = newPrice;
                    GM_setValue('keyPrice', newPrice);
                }
            }).catch(error => {
                console.error('Failed to update key price:', error);
            });

            this.getKeyPriceInRef().then(newPrice => {
                if (newPrice !== undefined) {
                    this.globalKeyPriceInRef = newPrice;
                    GM_setValue('globalKeyPriceInRef', newPrice);
                }
            }).catch(error => {
                console.error('Failed to update key price in ref:', error);
            });
        }

        GM_setValue('lastFetched', timeNow);
    }

    async updateKeyPrice() {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `https://backpack.tf/item/get_third_party_prices/Unique/Mann%20Co.%20Supply%20Crate%20Key/Tradable/Craftable`,
                responseType: 'json',

                onload: (res) => {
                    try {
                        console.log('Making an API request for key price');
                        const response = res.response;

                        if (response.message) {
                            throw new Error(response.message);
                        }

                        const keyPrice = response.prices?.mp?.lowest_price ?? null;

                        if (keyPrice === null) {
                            console.warn('Key price not found in response, using default');
                            resolve(Config.defaultKeyPrice);
                            return;
                        }

                        const numericPrice = Number(keyPrice.replace('$', ''));

                        if (isNaN(numericPrice)) {
                            console.warn('Invalid key price format, using default');
                            resolve(Config.defaultKeyPrice);
                            return;
                        }

                        resolve(numericPrice);
                    } catch (error) {
                        console.error('[ERROR] Failed to parse key price:', error);
                        resolve(Config.defaultKeyPrice);
                    }
                },

                onerror: (err) => {
                    console.error('[ERROR] Network error fetching key price:', err);
                    resolve(Config.defaultKeyPrice);
                },

                ontimeout: () => {
                    console.error('[ERROR] Request timeout fetching key price');
                    resolve(Config.defaultKeyPrice);
                }
            });
        });
    }

    getKeyPrice() {
        return this.keyPrice;
    }

    async refreshKeyPrice() {
        const newPrice = await this.updateKeyPrice();
        if (newPrice !== undefined) {
            this.keyPrice = newPrice;
            GM_setValue('keyPrice', newPrice);
            GM_setValue('lastFetched', Math.floor(Date.now() / 1000));
        }
        return newPrice;
    }

    async getKeyPriceInRef() {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `https://pricedb.io/api/item/5021;6`,
                responseType: 'json',
                onload: (res) => {
                    try {
                        console.log('Making an API request to PriceDB for key price');
                        const response = res.response;

                        const keyPrice = response.buy.metal;

                        if (keyPrice === null) {
                            console.warn('Key price not found in response, using default');
                            resolve(Config.defaultGlobalKeyPriceInRef);
                            return;
                        }
                        resolve(keyPrice);
                    } catch (error) {
                        console.error('[ERROR] Failed to parse key price:', error);
                        resolve(Config.defaultGlobalKeyPriceInRef);
                    }
                },
                onerror: (err) => {
                    console.error('[ERROR] Network error fetching key price:', err);
                    resolve(Config.defaultGlobalKeyPriceInRef);
                },
                ontimeout: () => {
                    console.error('[ERROR] Request timeout fetching key price');
                    resolve(Config.defaultGlobalKeyPriceInRef);
                }
            });
        });
    }
}


class Listing {

    static createListing(prices, intent, stn = false, multibuy = null) {
        const [listingContainer, priceContainer, keysContainer, refContainer] = [document.createElement('div'), document.createElement('div'),document.createElement('div'), document.createElement('div')];
        const {keys = 0, metal = 0, usd = 0} = prices;

        listingContainer.className = `listing ${intent}`;
        keysContainer.className = 'keys';
        refContainer.className = 'metal';
        keysContainer.innerText = keys + ' keys';
        refContainer.innerText = metal + ' ref';
        if ((keys === 0) && (metal === 0) && (usd === 0)) {
            keysContainer.innerText = `No ${intent === 'sell' ? 'sellers' : 'buyers'}!`;
            refContainer.innerText = '';
        } else if (usd !== 0) {
            keysContainer.innerText = `$${usd}`;
            const convertedPrice = Math.floor(usd * 1.1 / GM_getValue('keyPrice', Config.defaultKeyPrice) * 100) / 100;
            refContainer.innerText = `~${convertedPrice} keys`;
            refContainer.title =
                `Key rate: $${GM_getValue('keyPrice', Config.defaultKeyPrice)} (before fees)\n` +
                `Last updated: ${Math.floor(Date.now()/1000)}`

            keysContainer.style.color = '#55cc44'
        }
        priceContainer.append(keysContainer, refContainer);
        listingContainer.append(priceContainer);

        // Our amount picker sits inside the STN sell listing, between the price and the
        // Buy strip - only when more than one amount is possible (1 in stock -> no picker,
        // the Buy strip buys 1 exactly as before).
        let amountSelect = null;
        if (stn && intent === 'sell') {
            const amounts = multibuyAmounts(multibuy);
            if (amounts.length > 1) {
                amountSelect = Listing.createAmountSelect(amounts);
                listingContainer.append(amountSelect);
            }
        }

        console.log(`Created ${intent} listing @${keys} keys, ${metal} ref`);
        if (stn) {
            listingContainer.append(Listing.createStnButton(intent, prices.available, amountSelect, multibuy?.appId ?? 440));
            if (!prices.available) {
                [keysContainer, refContainer].forEach(c => c.classList.add('unavailable'));
                listingContainer.title = `STN is not ${intent === 'sell' ? 'selling' : 'buying'} this item right now.`
                new bootstrap.Tooltip(listingContainer)
            }
        }

        return listingContainer;
    }

    /// Our own compact amount picker for the sell listing - no Bootstrap form classes; the
    /// styling lives with the rest of the panel in .stn-amount-select.
    static createAmountSelect(amounts) {
        const select = document.createElement('select');
        select.className = 'stn-amount-select';
        select.id = 'stnPlusQuickBuySelect';
        select.setAttribute('aria-label', 'Amount');
        select.title = 'How many to buy';
        for (const amount of amounts) {
            const option = document.createElement('option');
            option.value = String(amount);
            option.innerText = String(amount);
            select.append(option);
        }
        return select;
    }

    static _createStnAction(intent, amount = 1, appId = 440) {
        if (this.stn === false) return;

        if (intent === 'sell') {
            return queueRequest.createQuickBuyRequest(quickBuyRequestArgs({ appId, fullName: itemData.itemName, amount }));
        }
        return sellToBot(defCat);
    }

    static createStnButton(intent, available = true, amountSelect = null, appId = 440) {
        const actionStrip = document.createElement('button');

        actionStrip.className = intent === 'sell' ? 'action buy bg-warning border-0' : 'action sell bg-success border-0';
        actionStrip.innerText = intent === 'sell' ? 'Buy' : 'Sell';
        !available && actionStrip.classList.add('unavailable');
        available && actionStrip.addEventListener('click', () =>
            Listing._createStnAction(intent, amountSelect ? amountSelect.value : 1, appId));
        return actionStrip;
    }
}

class ListingManager {
    stnPrices;
    itemName;
    stockButtons;
    pointers = []; /// we will create pointers to listing containers and append listings to them
    /// The row the script fills (backpack.tf orders on unusual pages, PriceDB on plain
    /// items). Null on non-unusual skins, which have no extra row.
    ordersRow = null;
    otherSellers = 0;
    buyOrderStability = 0;
    /// The name the orders cache and the last-known-good store are keyed by.
    cacheItemName = null;

    invalid = {invalid: false};

constructor(cache, schema = null) {
    ///we need these to use the price endpoint
    this.cache = cache;
    this.schema = schema;
    this.pageType = ListingManager.detectPageType();
    this.isUnusualPage = this.pageType === 'unusual' || this.pageType === 'unusual-skin';
    this.isSkinPage = this.pageType === 'skin' || this.pageType === 'unusual-skin';

    if (this.isUnusualPage) {
        this.effect = document.querySelector('.card-text.m-0').innerText.match(/★ Unusual Effect: (.*)/)[1].trim(); // get the effect name from the effect name on the page
        this.itemName = itemData.itemName.replace(`Unusual ${this.effect}`, '').trim(); // yuh it be like that
        this.priceIndex = document.querySelectorAll('.col-sm-4 picture')[1].querySelector('img').getAttribute('src').match(/particles\/(.*)@4x\.png$/)[1];
    } else {
        // Skins and plain items have no effect line and no particle picture.
        this.effect = null;
        this.itemName = itemData.itemName;
        this.priceIndex = null;
    }

    // A skin page's texture / weapon / wear are only in the name; the ids come from the
    // schema paintkits. Parse the raw page name (not the effect-stripped one) so an
    // elevated "Strange Unusual ..." keeps both qualities.
    this.skin = this.isSkinPage
        ? parseSkinName(itemData.itemName, { effectName: this.effect, paintkitIds: this.schema?.paintkits ?? new Map() })
        : null;

    // The wishlist / remove-from-wishlist / request-repricing buttons are account
    // actions, so stntrading.eu only renders them for a logged-in visitor. Absent, the panel
    // must still work - the orders do not depend on them.
    this.stockButtons = [
        ...(document.querySelector('.col-lg-6.p-sm-0 .px-3')?.children ?? [])
    ];
    if (this.stockButtons.length === 0) {
        // Logged out is expected; a *logged-in* regression would otherwise be silent.
        console.info('[STN+] stock buttons unavailable - not logged in?');
    }
    this.stnInventory = this._getInventoryAction();

    this.getStnPrices();
    // Read STN's stock numbers and amount choices BEFORE its block is replaced - our
    // panel shows those numbers and drives the multibuy with the same limit.
    this.stnStock = this._readStnStock();
    this._cleanField();
    this.createListingsField();
    if (this.isUnusualPage) {
        this.renderBackpackListings();
    } else if (this.pageType === 'plain') {
        this.renderPricedbListings();
    }
    this._createListing(this.pointers[0], this.stnPrices, true);
    }

    /// Reads the native stock info and quick-buy options from STN's block (called before
    /// _cleanField removes it).
    _readStnStock() {
        const cols = document.querySelectorAll('.col-sm-6');
        const select = document.querySelector('#quickBuySelect');
        const stock = readStnStock({
            sellText: cols[0]?.innerText ?? '',
            buyText: cols[1]?.innerText ?? '',
            options: select ? [...select.options].map(o => o.value) : []
        });
        const quickBuyButton = document.querySelector('button[data-app-id]');
        stock.appId = Number(quickBuyButton?.dataset.appId ?? itemData.appId ?? 440);
        // STN disables the select and offers only "0" when it has nothing to sell.
        stock.available = !!(select && !select.disabled && stock.maxBuy > 0);
        return stock;
    }

    /// Classifies the current page from the DOM and the page's own globals.
    static detectPageType() {
        return classifyItemPage({
            itemName: itemData.itemName,
            defCat: typeof defCat !== 'undefined' ? defCat : null,
            hasEffect: !!document.querySelector('.card-text.m-0')
        });
    }

    _getInventoryAction() {
        const dataset = document.querySelector('.tfip-pg-bx-wrap')?.dataset ?? null;
        if (!dataset) {
            console.log('Bot link is unavailable right now.');
            return null;
        };

        return `buyFromBot('${dataset.botId}', '${defCat}')`;
    }

    createListingsField() {
        const targetElement = document.querySelector('.col-sm-8.col-md-7.col-lg-8');

        const buttonsContainer = document.createElement('div'); /// we want it to look good
        buttonsContainer.className = 'buttons-container';

        const listingsUniteContainer = document.createElement('div');
        listingsUniteContainer.className = 'unite-container';

        ////create sell buy headers because 'someone random' deadass doesnt understand what green and blue arrows in the corner of the listing mean
        const [headerSell,headerBuy] = [document.createElement('p') ,document.createElement('p')];
        headerSell.innerText = 'Sell orders';
        headerBuy.innerText = 'Buy orders';
        const uniteHeaders = document.createElement('span');
        uniteHeaders.style.display = 'inline-flex';
        uniteHeaders.className = 'orders-headers';
        headerBuy.style.marginLeft = 'auto';
        uniteHeaders.append(headerSell, headerBuy);
        ////////////////


        const bpOrdersHeader = document.createElement('p');
        bpOrdersHeader.innerText = this.pageType === 'plain' ? 'PriceDB:' : 'Backpack.tf:';
        bpOrdersHeader.className = 'bptf-orders';

        // Every page gets our own STN row (the sell cell carries our amount picker when
        // more than one amount is possible); STN's native block is removed by _cleanField()
        // on every page type.
        listingsUniteContainer.append(uniteHeaders, this.createSellBuyContainer(true));
        // A non-unusual skin has no extra row: no orders panel, and pricedb is deliberately
        // not fetched for skins. Its next.backpack.tf link is the button.
        if (this.pageType !== 'skin') {
            listingsUniteContainer.append(bpOrdersHeader);
            this.ordersRow = this.createSellBuyContainer();
            listingsUniteContainer.append(this.ordersRow);
        }

        console.log(this.pointers);
        targetElement.append(buttonsContainer, listingsUniteContainer);
        buttonsContainer.append(...this.buttons);
    }

    createSellBuyContainer(stn = false) {
        const [sellContainer, buyContainer] = [document.createElement('div'), document.createElement('div')]; // create containers for sell/buy orders
        sellContainer.className = `listings ${!stn ? 'listing-loading' : ''}`;
        buyContainer.className = `listings ${!stn ? 'listing-loading' : ''}`;
        const container = document.createElement('div');
        container.className = 'listings-container'
        container.append(sellContainer, buyContainer);

        this.pointers.push(container);
        return container
    }

    /// The backpack.tf link. Unusual hats keep the historical stats URL (with an elevated
    /// "Strange Unusual" quality segment when present); unusual skins live under
    /// "<Texture> | <Weapon> (<Wear>)" (verified live:
    /// /stats/Unusual/Team%20Serviced%20%7C%20Pistol%20%28Well-Worn%29/Tradable/Craftable/702);
    /// plain items get their own quality stats page.
    get statsUrl() {
        if (this.pageType === 'unusual-skin' && this.skin?.backpackName) {
            // encodeURIComponent leaves ( and ) alone; backpack.tf's canonical form has
            // them as %28/%29.
            const encoded = encodeURIComponent(this.skin.backpackName)
                .replace(/\(/g, '%28')
                .replace(/\)/g, '%29');
            const quality = this.skin.elevatedQuality === 11 ? 'Strange%20Unusual' : 'Unusual';
            return `https://backpack.tf/stats/${quality}/${encoded}/Tradable/Craftable/${this.priceIndex}`;
        }
        if (!this.isUnusualPage) {
            return buildBackpackStatsUrl(itemData.itemName, this.schema?.itemDefindexes) ?? this.nextClassifiedsUrl;
        }
        // "Strange Unusual <Effect> <Hat>" is an elevated quality: /stats/Strange%20Unusual/...
        const elevated = /^Strange\s/.test(this.itemName);
        const quality = elevated ? 'Strange%20Unusual' : 'Unusual';
        const name = elevated ? this.itemName.replace(/^Strange\s+/, '') : this.itemName;
        return `https://backpack.tf/stats/${quality}/${name.replace(/%/, '%25')}/Tradable/Craftable/${this.priceIndex}`; // %% because the encoder does nothing to '%'
    }

    /// next.backpack.tf classifieds URL for a skin page - the shape the user asked for,
    /// plus quality / elevatedQuality so the filters land on the right quality.
    /// Resolved from the name + schema only; unresolved fields are left out.
    get nextClassifiedsUrl() {
        if (!this.skin) return this.statsUrl;
        return buildNextClassifiedsUrl({
            itemName: this.skin.itemName,
            quality: this.skin.quality,
            particle: this.priceIndex,
            texture: this.skin.textureId,
            wearTier: this.skin.wearTier,
            killstreakTier: this.skin.killstreakTier,
            elevatedQuality: this.skin.elevatedQuality
        });
    }

    get buttons() { /// because they look mad ugly smh so we rework them
        const bptfButton = document.createElement('a');
        bptfButton.className = 'backpack-tf-btn btn';
        // Skins (unusual or not) open next.backpack.tf classifieds with the filters;
        // unusual hats keep the backpack.tf stats page.
        bptfButton.href = this.isSkinPage ? this.nextClassifiedsUrl : this.statsUrl;
        bptfButton.target = `_blank`;
        if (this.isSkinPage) bptfButton.title = this.nextClassifiedsUrl;

        const viewonContainer = document.createElement('div');
        const [viewOn, siteName] = [document.createElement('div'), document.createElement('div')];

        viewonContainer.append(viewOn, siteName);

        viewOn.innerText = 'View on';
        siteName.innerText = 'Backpack.tf';

        viewOn.className = 'view-on';
        siteName.className = 'site-name';

        bptfButton.append(viewonContainer);

        const botInvButton = document.createElement('button');
        botInvButton.className = 'rounded-1 stock'
        const steamIcon = document.createElement('i');
        steamIcon.className = 'fab fa-steam-symbol fontawesome-icon';
        botInvButton.setAttribute('onclick', this.stnInventory);
        botInvButton.append(steamIcon);

        Object.assign(steamIcon.style, {
            'font-size': '2em',
            color: 'white'
        })
        Object.assign(botInvButton.style, {
            'background': 'var(--bs-primary)',
            'border': 'none'
        })
        botInvButton.title = 'Bot inventory';

        if(this.stnInventory === null){
            botInvButton.classList.add('unavailable');
            botInvButton.title = 'Bot inventory is not available right now'
        }

        new bootstrap.Tooltip(botInvButton);


        this.stockButtons.forEach(button => {button.innerText = ''; button.classList.add('stock', 'rounded-1'); button.classList.remove('ms-sm-3', 'rounded-0');});

        /////add stock symbols back
        // Only when all three are present - a logged-out visitor has none, and indexing
        // an empty array here would throw just as the constructor used to.
        if (this.stockButtons.length >= 3) {
            this.stockButtons[0].innerHTML = `<i class = 'fa fa-heart'></i>`;
            this.stockButtons[1].innerHTML = `<i class = 'far fa-heart'></i>`;
            this.stockButtons[2].innerHTML = `<i class = 'fas fa-search-dollar'></i>`;
            ///add titles cus no text
            this.stockButtons[0].title = 'Add to wishlist';
            this.stockButtons[1].title = 'Remove from wishlist';
            this.stockButtons[2].title = 'Request repricing';
        }

        this.stockButtons.forEach(b => new bootstrap.Tooltip(b))

        ///make a fancy container for buttons
        const stockContainer = document.createElement('div');
        stockContainer.append(...this.stockButtons, botInvButton)
        stockContainer.className = 'stock-buttons-container';
        stockContainer.prepend(this.createScmButton());
        ///returning a nice elements array
        return [bptfButton, stockContainer]
    }

    createScmButton() {
        const $b = $('a')
        .icon('steam-symbol')
        .square();

        // Unusual hats keep the historical "Unusual <hat>" market name; every other page
        // uses STN's own display name (an unusual skin needs its effect in there).
        const scmName = this.pageType === 'unusual'
            ? `Unusual ${this.itemName}`
            : itemData.itemName;
        $b.href = `https://steamcommunity.com/market/listings/440/${encodeURIComponent(scmName)}`
        $b.target = '_blank';
        $b.setAttribute('data-bs-toggle', 'tooltip');
        $b.setAttribute('data-bs-placement', 'top');
        $b.title = 'SCM Page';

        $b.classList.add('btn', 'stock', 'rounded-1', 'bg-secondary', 'text-white', 'fs-2');
        new bootstrap.Tooltip($b);

        return $b
    }

    getStnPrices() {
        const stnBuyElement = document.querySelector('.col-sm-6');
        const stnSellElement = document.querySelectorAll('.col-sm-6')[1];
        // parsePriceText handles both "10.11 ref" (plain items are priced in ref only -
        // the old keys-only regex threw on those) and "1 key, 6.11 ref".
        const buyPrice = ListingManager.parsePriceText(stnBuyElement?.querySelector('b')?.innerText) ?? { keys: 0, metal: 0 };
        const sellPrice = ListingManager.parsePriceText(stnSellElement?.querySelector('b')?.innerText) ?? { keys: 0, metal: 0 };

        this.stnPrices = {
            sell: {
                available: stnSellElement?.querySelector('.text-success') ? 1 : 0,
                keys: sellPrice.keys,
                metal: sellPrice.metal
            },
            buy: {
                available: stnBuyElement?.querySelector('.text-success') ? 1 : 0,
                keys: buyPrice.keys,
                metal: buyPrice.metal
            }
        }
    }

    getBackpackListings() {
        const $itemName = itemData.itemName.replace('Unusual ', '');
        // Remembered so the failure path can look up this item's last-known-good.
        this.cacheItemName = $itemName;
        return new Promise((resolve, reject) => {
            const itemInCache = this.cache.lookForName($itemName);
            if (!itemInCache.failed) {
                const header = document.querySelector('.bptf-orders');
                const timeleft = this.cache.convertTTLtoMinutes(itemInCache.timestamp);
                this.otherSellers = itemInCache.otherSellersCount;
                this.buyOrderStability = itemInCache.buyOrderStability;
                this.invalid = itemInCache.invalid;
                header.innerText = `${header.innerText} 🔄 ${timeleft} minutes`;
                header.title = `Cached data. Will expire in ${timeleft} minutes`;
                resolve(this.cache.getPriceData(itemInCache));
            } else {
                this._fetchListings($itemName).then(resolve, reject);
            }
        })
    }

    /// Which source to try first. Read at fetch time, so the menu command takes effect
    /// on the next load without any reload of the script itself.
    static get sourcePreference() {
        return GM_getValue(BP_SOURCE_KEY, BP_SOURCE_PAGE) === BP_SOURCE_API
            ? BP_SOURCE_API
            : BP_SOURCE_PAGE;
    }

    static setSourcePreference(source) {
        GM_setValue(BP_SOURCE_KEY, source === BP_SOURCE_API ? BP_SOURCE_API : BP_SOURCE_PAGE);
    }

    /// How long the page/API source stays skipped, and the reason it was skipped. Both
    /// sources get identical treatment so a rate-limit verdict is not retried every load.
    static cooldownRemainingMinutes(source) {
        const key = source === BP_SOURCE_PAGE ? BP_PAGE_BLOCKED_UNTIL_KEY : BP_API_BLOCKED_UNTIL_KEY;
        const stored = Number(GM_getValue(key, 0));
        const left = (Number.isFinite(stored) ? stored : 0) - Date.now();
        return left > 0 ? Math.ceil(left / 60000) : 0;
    }

    static blockedReason(source) {
        const stored = GM_getValue(
            source === BP_SOURCE_PAGE ? BP_PAGE_BLOCKED_REASON_KEY : BP_API_BLOCKED_REASON_KEY,
            ''
        );
        return typeof stored === 'string' ? stored : '';
    }

    static noteBlocked(source, reason) {
        const page = source === BP_SOURCE_PAGE;
        GM_setValue(
            page ? BP_PAGE_BLOCKED_UNTIL_KEY : BP_API_BLOCKED_UNTIL_KEY,
            Date.now() + (page ? BP_PAGE_COOLDOWN_MS : BP_API_COOLDOWN_MS)
        );
        GM_setValue(page ? BP_PAGE_BLOCKED_REASON_KEY : BP_API_BLOCKED_REASON_KEY, String(reason || 'unknown'));
    }

    static clearBlock(source) {
        const page = source === BP_SOURCE_PAGE;
        // GM_deleteValue is not granted, so a cleared cooldown is a zero/short-circuit.
        GM_setValue(page ? BP_PAGE_BLOCKED_UNTIL_KEY : BP_API_BLOCKED_UNTIL_KEY, 0);
        GM_setValue(page ? BP_PAGE_BLOCKED_REASON_KEY : BP_API_BLOCKED_REASON_KEY, '');
    }

    static clearCooldowns() {
        ListingManager.clearBlock(BP_SOURCE_PAGE);
        ListingManager.clearBlock(BP_SOURCE_API);
    }

    /// "2h" / "12m" / "3d" - how old a last-known-good result is, for the panel header.
    static formatAge(savedAtSeconds, nowMs = Date.now()) {
        const seconds = Math.max(0, Math.floor(nowMs / 1000) - Number(savedAtSeconds || 0));
        if (seconds < 60) return '1m';
        if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
        if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
        return `${Math.floor(seconds / 86400)}d`;
    }

    /// The user's requirement is that the data loads, so one source failing is never
    /// the end of it: the other one is tried before anything is reported. Both failure
    /// reasons are kept so the panel can name them.
    async _fetchListings($itemName) {
        const preferred = ListingManager.sourcePreference;
        const order = preferred === BP_SOURCE_PAGE
            ? [BP_SOURCE_PAGE, BP_SOURCE_API]
            : [BP_SOURCE_API, BP_SOURCE_PAGE];
        const failures = [];
        let best = null;

        // A source that returns listings has answered - even when all of them are on one
        // side. The stats page shows AT MOST 5 listings per side and shows 0 sells only
        // when there are none (measured 2026-12-14 on Team Captain / Burning Flames:
        // 0 sell + 5 buy on the stats page, and /classifieds agreed with 0 sell across 95
        // buy listings). Most unusuals are buy-only, so escalating those to the API would
        // send two backpack.tf requests and cache nothing on the commonest shape - which
        // is exactly what earns the 403s. Only "no listings at all" is suspicious enough
        // to ask the other source.
        for (const source of order) {
            const label = source === BP_SOURCE_PAGE ? 'page' : 'API';
            const cooldown = ListingManager.cooldownRemainingMinutes(source);
            if (cooldown > 0) {
                // Carry the reason with the skip: "skipped" alone is what made the field
                // report say nothing about why the page was blocked.
                const last = ListingManager.blockedReason(source);
                const reason = `skipped (${cooldown} min left)${last ? ` - last: ${last}` : ''}`;
                failures.push(`${label}: ${reason}`);
                console.log(`[STN+] ${label} source ${reason}`);
                continue;
            }

            let outcome;
            try {
                outcome = source === BP_SOURCE_PAGE
                    ? await this._fetchFromStatsPage($itemName)
                    : await this._fetchFromApi($itemName);
            } catch (e) {
                const reason = e instanceof Error ? e.message : String(e);
                failures.push(`${label}: ${reason}`);
                console.log(`[STN+] ${label} source failed - ${reason}`);
                // Back off the source specifically: repeating a blocked request on every
                // reload is what turns a soft block into a hard one.
                if (e && e.cooldown) ListingManager.noteBlocked(source, reason);
                continue;
            }

            // It answered, so any cooldown on it is stale - clear it so the next report is
            // not told about a block that has already lifted.
            if (ListingManager.blockedReason(source)) ListingManager.clearBlock(source);

            best = !best || (best.empty && !outcome.empty) ? { ...outcome, source } : best;
            if (!outcome.empty) break;

            console.log(`[STN+] ${label} source returned no listings at all - trying the other source`);
        }

        if (!best) throw new Error(failures.join('; '));

        this.otherSellers = best.otherSellers;
        this.buyOrderStability = best.buyOrderStability;
        this.invalid = best.invalid;

        // Cache every successful result, one-sided included: it is what the site says.
        // An all-zero result is refused by the guard inside addNewCacheElement.
        this.cache.addNewCacheElement($itemName, best.data, best.otherSellers, best.buyOrderStability, best.invalid);

        // ...and keep a copy that no TTL can evict, for when everything fails later.
        if (!best.empty) {
            this.cache.saveLastGood($itemName, best.data, best.otherSellers, best.buyOrderStability, best.invalid);
        }

        return best.data;
    }

    /// Everything the panel and the cache need, built identically for both sources so
    /// their results can be compared. `empty` means zero listings on BOTH sides, which is
    /// the only shape treated as "this source did not really answer".
    _buildOutcome(sellPrices, buyPrices) {
        const empty = sellPrices.length === 0 && buyPrices.length === 0;
        const data = {
            sell: {keys: sellPrices[0]?.keys ?? 0, metal: sellPrices[0]?.metal ?? 0, usd: sellPrices[0]?.usd ?? 0},
            buy: {keys: buyPrices[0]?.keys ?? 0, metal: buyPrices[0]?.metal ?? 0}
        };

        const pricesInScrap = buyPrices
            .map(price => BOCalc.toScrap(price, GM_getValue('globalKeyPriceInRef', Config.defaultGlobalKeyPriceInRef)))
            .slice(0, Config.defaultBuyersStabilityCount);
        // BOCalc.calculateStability([]) returns undefined, which renders as NaN. Keep
        // "no number" as null and let the renderer say so.
        const stability = pricesInScrap.length > 0
            ? Math.floor(BOCalc.calculateStability(pricesInScrap) * 10) / 10
            : null;

        // Only a data-quality problem is "invalid". A one-sided result is not: the site
        // genuinely has no order on that side, and the panel already says so in the cell
        // ("No sellers!"). Flagging it would put an error tooltip on a perfectly good
        // stability number.
        let invalid = {invalid: false};
        if (buyPrices.length < Config.defaultBuyersStabilityCount || (stability !== null && stability < 0)) {
            invalid = {
                invalid: true,
                reason: (stability !== null && stability < 0) ? `Invalid range. Check buyers.` : `Invalid data. There are less buyers, than ${Config.defaultBuyersStabilityCount}`
            }
        }

        return { data, otherSellers: sellPrices.length, buyOrderStability: stability, invalid, empty };
    }

    /// The classifieds API. Needs a valid token; that is the source that dies.
    _fetchFromApi($itemName) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `https://backpack.tf/api/classifieds/listings/snapshot?sku=${encodeURIComponent($itemName)}&appid=440`,
                responseType: 'json',

                onload: (res) => {
                    try {
                        console.log('Making an API request for ' + $itemName)
                        if (res.response.message) {
                            throw (res.response.message);
                        }
                        const listings = res.response.listings || [];
                        const [sellListings, buyListings] = [
                            listings.filter(listing => (listing.intent === 'sell')).map(listing => listing.currencies),
                            // Parity note: the API drops buy orders don't carry a real
                            // item (attributes with defindex > 1000 are ref/badge-ish
                            // entries). The stats page exposes no equivalent attribute, so
                            // the page source cannot apply this filter - see the note in
                            // _fetchFromStatsPage.
                            listings.filter(listing => (listing.intent === 'buy') && !(listing.item.attributes.some(attr => +attr.defindex > 1000))).map(listing => listing.currencies),
                        ];

                        // An empty snapshot is not an answer: an outcome with `empty` set
                        // makes _fetchListings try the page before settling (F2).
                        resolve(this._buildOutcome(sellListings, buyListings));
                    } catch (msg) {
                        console.log('[ERROR] ' + msg);
                        const error = new Error(String(msg));
                        // "Request limit exceeded" is a verdict, not a blip - retrying it
                        // on every page load only makes the limit worse.
                        error.cooldown = /limit|too many|rate/i.test(String(msg));
                        reject(error);
                    }
                },
                onerror: () => reject(new Error('request failed')),
                ontimeout: () => reject(new Error('request timed out')),
            })
        })
    }

    /// Reads the same data out of the stats page HTML instead of the API.
    /// Refuses to run until BP_PAGE_SELECTORS has been verified against a real page -
    /// a parser that silently returns nothing would be worse than an honest failure.
    async _fetchFromStatsPage($itemName) {
        const missing = Object.entries(BP_PAGE_SELECTORS).filter(([, value]) => !value).map(([name]) => name);
        if (missing.length > 0) {
            throw new Error(`selectors not verified yet (${missing.join(', ')})`);
        }

        const html = await this._fetchStatsPageHtml();
        const doc = new DOMParser().parseFromString(html, 'text/html');

        const orders = [...doc.querySelectorAll(BP_PAGE_SELECTORS.listing)].map(listing => {
            const item = listing.querySelector(BP_PAGE_SELECTORS.item);
            if (!item) return null;

            const intent = item.getAttribute(BP_PAGE_SELECTORS.intentAttribute);
            if (intent !== 'sell' && intent !== 'buy') return null;

            const price = ListingManager.readListingPrice(
                item.getAttribute(BP_PAGE_SELECTORS.priceAttribute),
                listing.querySelector(BP_PAGE_SELECTORS.usdTag)?.textContent
            );
            return price ? { intent, price } : null;
        }).filter(Boolean);

        const sellPrices = orders.filter(order => order.intent === 'sell').map(order => order.price);
        const buyPrices = orders.filter(order => order.intent === 'buy').map(order => order.price);

        // The stats page is CAPPED at 5 listings per side, which is more than the panel
        // needs (top sell + top buy + 3 for stability). A one-sided page is therefore the
        // truth, not a partial answer - it is returned as a normal outcome so it renders
        // and caches like any other. Zero on BOTH sides is the suspicious shape (markup
        // changed, or a soft block that still returned 200), and that one is escalated.
        //
        // Parity note: the API drops buy orders whose item attributes carry a defindex
        // above 1000; this page exposes no equivalent signal, so a top buyer (and the
        // stability derived from it) can differ between the two sources. Also, USD is only
        // reported from the rounded tag, so a key-priced sell listing reports usd: 0 here
        // where the API would report the real figure. Neither is invented to look equal.
        return this._buildOutcome(sellPrices, buyPrices);
    }

    /// Is this body the Cloudflare interstitial rather than a page? Both the 200 case and
    /// the error path use this, so "challenge" is one definition.
    static isChallenge(body) {
        return /just a moment|один момент|checking your browser|cf-browser-verification|cf-challenge|attention required/i.test(String(body || ''));
    }

    /// A failed response must stay diagnosable after the body is gone: a plain "HTTP 403"
    /// cannot be told apart from a Cloudflare challenge, which is the one thing worth
    /// knowing when this fails in the wild.
    static describeHttpFailure(status, body) {
        if (ListingManager.isChallenge(body)) return `Cloudflare challenge (${status})`;
        const snippet = String(body || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        return snippet ? `HTTP ${status}: ${snippet}` : `HTTP ${status} (empty body)`;
    }

    _fetchStatsPageHtml() {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: this.statsUrl,
                // Look like the document navigation that works by hand. A bare XHR with no
                // Accept/Accept-Language is what marks the request as automated.
                // Sec-Fetch-*, Origin and Referer are deliberately absent: the browser
                // refuses to set them, so adding them would only look like a fix.
                headers: {
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
                    'Accept-Language': (navigator.languages && navigator.languages.join(',')) || navigator.language || 'en-US,en;q=0.5',
                    'Upgrade-Insecure-Requests': '1',
                    'Cache-Control': 'max-age=0'
                },
                anonymous: false, // the cf_clearance cookie is the whole point
                onload: (res) => {
                    const body = res.responseText || '';
                    if (res.status !== 200) {
                        const error = new Error(ListingManager.describeHttpFailure(res.status, body));
                        // 403 and the interstitial mean "stop asking for a while".
                        error.cooldown = res.status === 403 || ListingManager.isChallenge(body);
                        reject(error);
                        return;
                    }
                    if (ListingManager.isChallenge(body)) {
                        const error = new Error('Cloudflare challenge (200)');
                        error.cooldown = true;
                        reject(error);
                        return;
                    }
                    resolve(body);
                },
                onerror: () => reject(new Error('request failed')),
                ontimeout: () => reject(new Error('request timed out')),
            })
        })
    }

    /// Turns one listing's raw attributes into a contract price. The display tag is
    /// rounded, so it is only trusted when it carries a USD price - which is exactly the
    /// case where `data-listing_price` is empty.
    static readListingPrice(rawPrice, rawUsdTag) {
        const fromAttribute = ListingManager.parsePriceText(rawPrice);
        if (fromAttribute) return fromAttribute;

        const fromTag = ListingManager.parsePriceText(rawUsdTag);
        return fromTag && fromTag.usd !== undefined ? fromTag : null;
    }

    /// "258 keys, 72.11 ref" -> {keys: 258, metal: 72.11}
    /// "3 keys" / "5.33 ref" / "$1.63" -> the same shape, zero-filling what is absent.
    /// Format verified against the stats page (tests/stn/bptf-stats-409.html).
    static parsePriceText(text) {
        if (!text) return null;
        const clean = String(text).replace(/\s+/g, ' ').trim().toLowerCase();

        const usd = clean.match(/\$\s?([\d.,]+)/);
        if (usd) return { keys: 0, metal: 0, usd: Number(usd[1].replace(/,/g, '')) };

        const keys = clean.match(/([\d.,]+)\s*keys?/);
        const metal = clean.match(/([\d.,]+)\s*(?:ref|refined)/);
        if (!keys && !metal) return null;

        return {
            keys: keys ? Number(keys[1].replace(/,/g, '')) : 0,
            metal: metal ? Number(metal[1].replace(/,/g, '')) : 0
        };
    }

    async renderBackpackListings() {
        try {
            const prices = await this.getBackpackListings();
            this._renderPrices(prices);
        } catch (e) {
            const detail = e && e.message ? e.message : String(e);

            // Every source failed. Serving the last result we ever loaded beats a dead
            // panel - but only when there is one for this item.
            const lastGood = this.cacheItemName ? this.cache.readLastGood(this.cacheItemName) : null;
            if (!lastGood) {
                [...this.ordersRow.children].forEach(child => child.classList.add('listing-failed'));
                // Name both attempts - "failed" alone is what made this dead state opaque.
                document.querySelector('.bptf-orders').innerText = `Backpack.tf orders failed to load - ${detail}`;
                return
            }

            this.otherSellers = lastGood.otherSellers;
            this.buyOrderStability = lastGood.buyOrderStability;
            this.invalid = lastGood.invalid;
            this._renderPrices(lastGood.data);

            const header = document.querySelector('.bptf-orders');
            header.innerText = `Backpack.tf: stale - ${ListingManager.formatAge(lastGood.savedAt)} old`;
            // Every reason we have: the point of the stale panel is that it still tells the
            // user (and us) why nothing fresh arrived.
            header.title = `Showing the last result we managed to load. ${detail}`;
        }
    }

    /// The panel's order cells and the two info chips, shared by fresh and stale results so
    /// a stale render cannot drift from a fresh one.
    _renderPrices(prices) {
        [...this.ordersRow.children].forEach(child => child.classList.remove('listing-loading'));
        this._createListing(this.ordersRow, prices);
        const dataContainer = document.createElement('div');
        dataContainer.className = 'data-container';
        this.ordersRow.parentElement.append(dataContainer);

        dataContainer.append(this._createOtherSellersInfoElement());
        dataContainer.append(this._createBuyOrderStabilityInfoElement());
    }

    /// Non-unusual, non-skin items: the panel's second row is the pricedb.io price
    /// instead of backpack.tf orders. The SKU is built from the autobot schema, never
    /// guessed; if the name cannot be mapped the panel says so.
    async renderPricedbListings() {
        const header = document.querySelector('.bptf-orders');
        const sku = buildPricedbSku(itemData.itemName, this.schema?.itemDefindexes ?? new Map());
        if (!sku) {
            [...this.ordersRow.children].forEach(child => child.classList.add('listing-failed'));
            header.innerText = `PriceDB: no SKU found for "${itemData.itemName}"`;
            return;
        }

        try {
            const prices = await this._fetchPricedb(sku);
            [...this.ordersRow.children].forEach(child => child.classList.remove('listing-loading'));
            this._createListing(this.ordersRow, prices);
            header.title = `SKU ${sku} · pricedb.io`;
        } catch (e) {
            [...this.ordersRow.children].forEach(child => child.classList.add('listing-failed'));
            header.innerText = `PriceDB price failed to load - ${e && e.message ? e.message : e}`;
        }
    }

    _fetchPricedb(sku) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `https://pricedb.io/api/item/${encodeURIComponent(sku)}`,
                responseType: 'json',
                onload: (res) => {
                    if (res.status !== 200) {
                        reject(new Error(`HTTP ${res.status}`));
                        return;
                    }
                    const price = res.response || {};
                    resolve({
                        sell: { keys: price.sell?.keys ?? 0, metal: price.sell?.metal ?? 0 },
                        buy: { keys: price.buy?.keys ?? 0, metal: price.buy?.metal ?? 0 }
                    });
                },
                onerror: () => reject(new Error('request failed')),
                ontimeout: () => reject(new Error('request timed out')),
            })
        })
    }
    _cleanField() {
        document.querySelectorAll('.row.g-0')[1]?.remove(); /// removing stock field with buttons etc
    }

    _createListing(pointer, {sell, buy}, stn = false) {
        console.log({sell, buy}, stn)
        // On the STN row the sell cell carries our amount picker (only when >1 amount is
        // possible) which feeds the Buy strip.
        pointer.children[0].append(Listing.createListing(sell, 'sell', stn, stn ? this.stnStock : null));
        pointer.children[1].append(Listing.createListing(buy, 'buy', stn))
    }

    _createOtherSellersInfoElement() {
        const otherSellersContainer = document.createElement('div');
        otherSellersContainer.className = 'listings other-sellers';
        const finalSellers = this.otherSellers;

        otherSellersContainer.innerText = `${finalSellers} seller${finalSellers > 1 || finalSellers === 0 ? 's' : ''} total`;
        switch (finalSellers) {
            case 0:
            case 1: otherSellersContainer.style.color = '#9cff78'; break;
            case 2: otherSellersContainer.style.color = '#ffa04d'; break;
            default: otherSellersContainer.style.color = '#ff8080'; break;

        }
        return otherSellersContainer;
    }

    _createBuyOrderStabilityInfoElement() {
        const stabilityContainer = document.createElement('div');
        stabilityContainer.className = 'listings stability';

        // Never print NaN/null: BOCalc.calculateStability([]) is undefined and JSON turns
        // a NaN in the cache into null - and Number(null) is 0, so the type is checked
        // before any coercion.
        const raw = this.buyOrderStability;
        const stability = typeof raw === 'number' ? raw : NaN;
        if (!Number.isFinite(stability)) {
            stabilityContainer.innerText = 'Not enough buyers';
            stabilityContainer.classList.add('invalid');
            stabilityContainer.title = this.invalid?.reason ?? `Based on ${Config.defaultBuyersStabilityCount} buy orders.`;
            return stabilityContainer;
        }

        stabilityContainer.innerText = `${stability}%`;
        stabilityContainer.title = `Based on ${Config.defaultBuyersStabilityCount} buy orders.`


        if(stability > 90) {
            stabilityContainer.style.color = '#9cff78';
            stabilityContainer.innerText += ' | Stable';
        } else if (stability > 50 && stability < 90) {
            stabilityContainer.style.color = '#ffa04d'
            stabilityContainer.innerText += ' | Check buyers';
        } else {
            stabilityContainer.style.color = '#ff8080'
            stabilityContainer.innerText += ' | Not stable!';
        }

        if (this.invalid.invalid === true) {
            stabilityContainer.classList.add('invalid');
            stabilityContainer.title = this.invalid.reason;
        }
        return stabilityContainer;
    }


}

// sometimes i feel like checking twice and hitting the limit again and again is quite annoying
class ListingsDataCache {
    constructor() {
        this.init()
    }
    init() {
        this.#removeOutdated();
    }
    lookForName($itemName) {
        const currentCache = GM_getValue('ListingsData', []);
        if (currentCache.length === 0) return {failed: true};
        let itemInCache = currentCache.find(({itemName}) => itemName === $itemName);
        if (!itemInCache) return {failed: true};
        return itemInCache;
    }

    getPriceData(cacheElement) {
        console.log(cacheElement)
        return {
            buy: {
                keys: cacheElement.prices.buy.keys,
                metal: cacheElement.prices.buy.metal,
            },
            sell: {
                keys: cacheElement.prices.sell.keys,
                metal: cacheElement.prices.sell.metal,
                usd: cacheElement.prices.sell.usd
            }
        }
    }

    addNewCacheElement(itemName, {sell, buy}, otherSellersCount = 0, buyOrderStability = 0, invalid = {invalid: false}) {
        const timestamp = this.#getCurrentTime();
        // Skip an all-zero result. (The old chain `buy.keys === buy.metal === ...`
        // compared booleans to numbers and never fired, so each side is tested now.)
        if (buy.keys === 0 && buy.metal === 0 && sell.keys === 0 && sell.metal === 0) return;

        const elementToAdd = {
            itemName,
            prices: {
                sell: {keys: sell.keys, metal: sell.metal, usd: sell.usd},
                buy: {keys: buy.keys, metal: buy.metal}
            },
            timestamp,
            otherSellersCount,
            buyOrderStability,
            invalid
        }

        const currentCache = GM_getValue('ListingsData', []);
        currentCache.push(elementToAdd);

        this.#updateCache(currentCache);
    }

    convertTTLtoMinutes(timestamp) {
        const currentTime = Number(this.#getCurrentTime());
        const diff = timestamp + this.timeToLive - currentTime;
        return Math.round(diff / 60);
    }

    /// Last-known-good: the most recent successful result per item, NOT subject to the
    /// 30-minute TTL. This is what the panel shows when every source fails, so a blocked
    /// page plus a rate-limited API does not leave the user with nothing.
    /// No `this` inside, so the storage rules are testable on their own.
    saveLastGood(itemName, data, otherSellers, buyOrderStability, invalid) {
        const store = GM_getValue(BP_LKG_KEY, {}) || {};
        store[itemName] = {
            data,
            otherSellers,
            buyOrderStability,
            invalid,
            savedAt: Math.floor(Date.now() / 1000)
        };

        // Cap the map so GM storage cannot grow without bound: oldest entries go first.
        const names = Object.keys(store);
        if (names.length > BP_LKG_MAX_ITEMS) {
            names
                .sort((a, b) => (store[a].savedAt || 0) - (store[b].savedAt || 0))
                .slice(0, names.length - BP_LKG_MAX_ITEMS)
                .forEach(name => delete store[name]);
        }

        GM_setValue(BP_LKG_KEY, store);
    }

    readLastGood(itemName) {
        const store = GM_getValue(BP_LKG_KEY, {}) || {};
        return store[itemName] || null;
    }
    #updateCache(newCache) {
        GM_setValue('ListingsData', newCache)
    }



    #removeOutdated() {
        this.timeToLive = Config.cache.timeToLiveInHours * 3600;
        const currentCache = GM_getValue('ListingsData', []);
        if (currentCache.length === 0) return;

        const currentTime = this.#getCurrentTime();

        const threshold = currentTime - this.timeToLive;
        const freshDataArray = currentCache.filter(({timestamp}) => threshold < timestamp);

        this.#updateCache(freshDataArray);
    }

    #getCurrentTime() {
        return Math.floor(Date.now() / 1000);
    }

}

class BOCalc {
    static toScrap({keys = 0, metal = 0 }, globalKeyPrice = Config.defaultGlobalKeyPriceInRef,) {
        const scrapOfMetal = (metal % 1).toFixed(2) / 0.11;

        const refToScrap = (ref) => (ref - (ref % 1).toFixed(2)) * 9;

        const metalTotal = refToScrap(metal);
        const keyToScrap = keys * refToScrap(globalKeyPrice);

        return scrapOfMetal + metalTotal + keyToScrap;
    }

    static calculateStability(prices) {
        if (prices.length === 0) {
            return console.log(`0 prices provided. We're stable at 0 buyers`);
        }
        if (!Array.isArray(prices)) {
            throw new Error(`Please provide a valid price array`);
        }

        const max = Math.max(...prices);
        const min = Math.min(...prices);

        const med = prices.reduce((acc, price) => acc + price, 0) / prices.length;

        const relRange = ((max - min) / med) * 100;
        const invStability = 100 - Math.floor(relRange * 10) / 10

        return invStability;
    }
}


/////////////////CONST////////////////////////////////////////
const CONFIG = {
    SCHEMA_TIMEOUT: 30 * 1000,
}

const SELECTORS = {
    INVENTORY_BOX: '.tf2InventoryBox',
    LOADER: '.tf2InventoryBox h1',
    ITEM: '.inventoryItem'
}

const schemaURL = `https://schema.autobot.tf/schema`;


const LINKS = {
    UNU_MP: (item_defindex, priceindex) => item_defindex ? `https://marketplace.tf/items/tf2/${item_defindex};5;u${priceindex}` : null,
    UNU_BP: (itemname, priceindex) => itemname.includes('Unusualifier') ? null : `https://backpack.tf/stats/Unusual/${encodeURIComponent(itemname)}/Tradable/Craftable/${priceindex}`
}

//////////////////////////////////////////////////////////////
class EventBus {
    constructor() {
        this.subscribers = [];
    }

    emit(event, data) {
        for (const subscriber of this.subscribers) this.notify(event, data, subscriber);
    }

    notify(event, data, subscriber) {
        subscriber.on(event, data);
    }

    subscribe(instance) {
        if (typeof instance.on !== 'function') throw (`${instance.constructor.name} has no 'on' method...`);
        this.subscribers.push(instance);
    }
}

class Subscriber {
    on(event, data) {
        throw `[${this.constructor.name}] Method 'on' must be implemented`;
    }
}

/////////////////////////////////////////////////////////////
class Logger extends Subscriber {
    on(event, data) {
        console.log(`[LOG] ${event} | ${data}`);
    }
}

class SchemaController {
    constructor(events, schemaUrl = schemaURL) {
        this.url = schemaUrl;
        this.events = events;
        this.schema = GM_getValue('SCHEMA') || [];
        this.items = new Map();
        this.effects = new Map();
        this.paintkits = new Map();
        this.itemDefindexes = new Map();
    }

    async init() {
        this.events.emit('schema_controller', 'initializing...');
        if (this.schema.length === 0) {
            this.events.emit('schema_controller', 'schema is blank...');
            try {
                this.schema = await this.fetchSchema();
                this.updateCache();
            } catch (e) {
                this.events.emit('schema_controller', 'ERROR: ' + e)
            }
        };
        this.storeData();
    }

    async fetchSchema() {
        this.events.emit('schema_controller', 'trying to fetch...')
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: this.url,
                responseType: 'json',
                timeout: CONFIG.SCHEMA_TIMEOUT,

                onload: (res) => {
                    this.events.emit('schema_controller', 'received a response...');
                    if (res.status !== 200) reject(`Status: ${res.status} | ${res.statusText}`)
                    resolve(res.response)
                },
                onerror: (err) => reject(err),
                ontimeout: () => reject(`Schema request timed out after ${CONFIG.SCHEMA_TIMEOUT / 1000} seconds. Try again later`)
            })
        })
    }

    storeData() {
        this.storeItems();
        this.storeEffects();
        this.storePaintkits();
        this.storeItemDefindexes();
    }

    storeItems() {
        const items = this.schema.raw.schema.items;
        for (const id in items) {
            this.items.set(items[id].item_name, items[id].defindex);
        }
        this.events.emit('schema_controller', `initialized ${this.items.size} items information...`);

    }

    storeEffects() {

        for (const effect of this.schema.raw.schema.attribute_controlled_attached_particles) {
            !effect.name.includes('_') && this.effects.set(effect.id, effect.name);
        }
        this.events.emit('schema_controller', `initialized ${this.effects.size} effects information...`);

    }

    /// Paintkit name -> id, which is the `texture` next.backpack.tf filters on
    /// (verified: schema 296 = Kiln and Conquer, and next's own link says texture=296).
    storePaintkits() {
        this.paintkits = new Map();
        const paintkits = this.schema?.raw?.schema?.paintkits || {};
        for (const id in paintkits) {
            this.paintkits.set(paintkits[id], Number(id));
        }
        this.events.emit('schema_controller', `initialized ${this.paintkits.size} paintkits information...`);
    }

    /// Item name -> defindex, preferring the plain Unique (quality 6) entry. The schema
    /// lists one name under several defindexes (Rocket Launcher is 18 stock, 205 unique
    /// and a dozen decorated variants) and a pricedb SKU needs the Unique one.
    storeItemDefindexes() {
        this.itemDefindexes = new Map();
        const items = this.schema.raw.schema.items;
        for (const id in items) {
            const item = items[id];
            if (item.item_quality === 6 && !this.itemDefindexes.has(item.item_name)) {
                this.itemDefindexes.set(item.item_name, item.defindex);
            }
        }
        this.events.emit('schema_controller', `initialized ${this.itemDefindexes.size} item defindexes...`);
    }

    updateCache() {
        GM_setValue('SCHEMA', this.schema);
    }

    async forceSchemaUpdate() {
        try {
            this.schema = await this.fetchSchema();
            this.storeData();
            this.updateCache();
        } catch (e){
            throw e
        }
    }
}

class Item {
    constructor(e) {
        this.e = e;
        this.fromElement();
    }

    fromElement() {
        this.name = this.e.getAttribute('name');

        this.fullname = this.e.getAttribute('itemname');
        this.effect = {
            priceIndex: +this.getPriceIndex(),
            name: this.fullname
            .replace(`Unusual` , ``)
            .replace(this.name, ``)
            .trim()
        }
    }

    getPriceIndex() {
        const particle = this.e.querySelector('.particle-bg');
        if (!particle) return null;
        const match = particle.src.match(/particles\/([^@]+)/);
        if (!match) return null;
        return match[1];
    }
}

class ItemsController {
    constructor(events, schemaController) {
        this.items = [];
        this.events = events;
        this.schemaController = schemaController;
        this.tooltipPosition = this.getCachedTooltipPosition();
        this.initPositionSwap();

        this.menuCommandTooltipSwitch();
    }

    addItem(item) {
        let defindex = this.schemaController.items.get(item.name);
        if (defindex === undefined && item.name.toLowerCase().includes('taunt')) {
            const oldStyleName = this.convertToOldTauntName(item.name);
            defindex = this.schemaController.items.get(oldStyleName);
        }
        this.items.push({defindex, ...item});
    }

    convertToOldTauntName(tauntname) {
        this.events.emit('items_controller', `triggered a taunt name conversion for ${tauntname}`)
        return tauntname.replace('Taunt: ', '') + ' Taunt';
    }

    menuCommandTooltipSwitch() {
        const switchPos = () => {
            this.changeTooltipPosition();
            this.switchTooltipPositionStatus();
        }
        GM_registerMenuCommand('Switch tooltip buttons position', switchPos)
    }

    changeTooltipPosition() {
        this.events.emit('debug', `Switching tooltip position...` )
        const style = `
        .inventoryItem-Tooltip {
            display: flex;
            flex-direction: column;
        }

        .inventoryItem-Tooltip .btn-group {
            order: -1;
        }
        `;

        if (this.tooltipPosition === 'top') {
            document.querySelector('.buttonsTopper')?.remove();
            this.events.emit('debug', `Removing styling element...` )
            return;
        }
        this.events.emit('debug', `Creating styling element...` )
        const $s = document.createElement('style');
        $s.classList.add('buttonsTopper');
        $s.innerHTML = style;
        document.body.append($s)
    }

    switchTooltipPositionStatus() {
        this.tooltipPosition = this.tooltipPosition === 'top' ? 'bottom' : 'top';
        this.updateTooltipCache();
    }

    getCachedTooltipPosition() {
        return GM_getValue('ttpos', 'bottom');
    }

    updateTooltipCache() {
        GM_setValue('ttpos', this.tooltipPosition);
    }

    initPositionSwap() {
        this.events.emit('debug', `Initializing current tooltip position...`);
        if (this.tooltipPosition === 'bottom') return this.events.emit('debug', 'Position is bottom, returning.');

        const style = `
        .inventoryItem-Tooltip {
            display: flex;
            flex-direction: column;
        }

        .inventoryItem-Tooltip .btn-group {
            order: -1;
        }
        `;

        this.events.emit('debug', `Creating styling element...` )
        const $s = document.createElement('style');
        $s.classList.add('buttonsTopper');
        $s.innerHTML = style;
        document.body.append($s)
    }

}

class ItemUI {
    constructor(item) {
        this.item = item;
        this.imgElement = item.e.querySelector('.itemImg');
    }

    __() {
        const element = this.imgElement;
        const oldHTML = element.dataset.bsOriginalTitle;

        const template = document.createElement('template');
        template.innerHTML = oldHTML;

        const doc = template.content;
        const inspectBtn = doc.querySelector('a[href^="steam://"]');
        const reqRepBtn = doc.querySelector('a[href*="repricing"]');

        if (!inspectBtn || !reqRepBtn) return;

        reqRepBtn.textContent = 'Backpack';
        inspectBtn.textContent = 'Marketplace';

        const mpLink = LINKS.UNU_MP(this.item.defindex, this.item.effect.priceIndex);
        const bpLink = LINKS.UNU_BP(this.item.name, this.item.effect.priceIndex);
        inspectBtn.href = mpLink;
        reqRepBtn.href = bpLink;

        inspectBtn.target = '_blank';
        reqRepBtn.target = '_blank';

        if (!mpLink) {
            inspectBtn.disabled = true;
            inspectBtn.classList.add('disabled');
            inspectBtn.title = 'This item has broken defindex';
        }
        if (!bpLink) {
            reqRepBtn.disabled = true;
            reqRepBtn.classList.add('disabled');
            reqRepBtn.title = 'This item has broken defindex';
        }

        element.dataset.bsOriginalTitle = template.innerHTML;

    }




}


///////////////////////////////////////////////////////////////////////////



class NearestEffectsUI {
    constructor(schemaController) {
        this.radius = Math.floor((Config?.maxNearestEffects?? 4) / 2); //odd numbers only dawg
        this.schemaController = schemaController;
    }

    get nearestEffects() {
        const effectElement = document.querySelector("[srcset*='particles'");
        const priceIndex = +effectElement.getAttribute('srcset').match(/particles\/([^@]+)/)[1];

        const effectsArray = [...this.schemaController.effects];
        const pivotIndex = effectsArray.findIndex(([id,_]) => +id === priceIndex);

        const result = effectsArray.slice(
            Math.max(0, pivotIndex - this.radius),
            Math.min(effectsArray.length, pivotIndex + this.radius + 1)
        );

        return result; // [[id, effect], ...rest]
    }

    modifyTitleHTML() {
        const $t = document.querySelectorAll('.card-title')[1];
        const effectName = this.currentEffectName;


        const $handlerContainer = document.createElement('div');
        const $select = document.createElement('select');

        $select.className = 'nearest-effects-selection'

        for (const [id, name] of this.nearestEffects) {
            const $o = document.createElement('option');
            $o.className = 'effect-option';
            $o.value = this.sanitizeEffectName(name);
            $o.innerText = name;
            (name === effectName) && $o.setAttribute('selected', 'selected')
            $select.append($o);

        }

        $handlerContainer.append($select);
        $select.value = this.sanitizeEffectName(effectName);
        const html = $handlerContainer.innerHTML;
        $t.innerHTML = $t.innerHTML.replace(`Unusual ${effectName} `, '<span class="nearest-effect-star">★</span>' + html);
        $handlerContainer.remove();

        this.setupChangeHandler(document.querySelector('.nearest-effects-selection'), effectName);
    }

    get currentEffectName() {
        const effectElement = document.querySelector("[srcset*='particles'");
        const priceIndex = +effectElement.getAttribute('srcset').match(/particles\/([^@]+)/)[1];

        return this.schemaController.effects.get(priceIndex);
    }

    setupChangeHandler(select, current) {
        select.addEventListener('change', () => {
            const newEffect = select.value;
            console.log('value changed to ' + newEffect )
            const newUrl = window.location.href.replace(this.sanitizeEffectName(current), this.sanitizeEffectName(newEffect))
            window.location.href = newUrl;
        })
    }


    sanitizeEffectName(name) {
        return name.trim().replace(/\s+/g, '+');
    }
}
/////////////////////UTILS//////////////////////////////////////////////////
async function checkForLoad() {
    return new Promise((resolve, reject) => {
        const interval = setInterval(check, 300);
        function check() {
            const isActiveLoader = document.querySelector(SELECTORS.LOADER).innerText.includes('Loading');
            if (isActiveLoader) return;
            clearInterval(interval);
            console.log('Page is ready');
            resolve();
        }
    })
}

class App {
    async init() {
        if (window.location.href.match(/buy\/unusuals\/[\d+]/)) {
            await this.initBotPage();
            return;
        }
        this.checkAndGenerateQuickbuyRequest();
        this.initItemPage();
    }
    checkAndGenerateQuickbuyRequest() {
        const url = new URL(window.location.href);
        const quickbuyParam = url?.searchParams?.get('quickbuy') ?? false;
        const toPerform = quickbuyParam === `true`;

        if (!toPerform) return;

        queueRequest.createQuickBuyRequest( { appId: 440, ctxId: 2, fullName: itemData.itemName, amount: 1 } )
    }


    async initItemPage() {
        this.initLogger();
        this.registerDataSourceMenu();
        await this.initSchema();
        // The effect picker only exists on unusual pages - it reads the particle image,
        // which plain items and plain skins do not have.
        const pageType = ListingManager.detectPageType();
        if (pageType === 'unusual' || pageType === 'unusual-skin') {
            const nearestEffectsUI = new NearestEffectsUI(this.schemaController);
            nearestEffectsUI.modifyTitleHTML();
        }

        const keyPriceController = new KeyPriceController();
        const cache = new ListingsDataCache();
        const listingManager = new ListingManager(cache, this.schemaController);
    }

    async initBotPage() {
        this.initLogger();
        await this.initSchema();
        this.registerForceSchemaUpdateCommand()
        await checkForLoad();
        this.initItems();
    }

    /// Which source the orders are read from. The label carries both facts the user
    /// needs: the mode in force now and what pressing it will do. GM_unregisterMenuCommand
    /// is not granted, so the label cannot be swapped on toggle - registering twice would
    /// only leave two entries - hence the explicit confirmation on switch.
    registerDataSourceMenu() {
        const current = ListingManager.sourcePreference;
        const next = current === BP_SOURCE_PAGE ? BP_SOURCE_API : BP_SOURCE_PAGE;
        const label = current === BP_SOURCE_PAGE
            ? `Backpack.tf orders: read from the stats page (click for the API/token)`
            : `Backpack.tf orders: read from the API/token (click for the stats page)`;

        GM_registerMenuCommand(label, () => {
            ListingManager.setSourcePreference(next);
            alert(
                `Backpack.tf orders will be read from ${next === BP_SOURCE_PAGE ? 'the stats page' : 'the API (token)'} from now on.\n` +
                `Reload this page to apply it.`
            );
        });

        // Clears both cooldowns so the next load really asks backpack.tf again. This is how
        // a user reproduces a block on demand and reads the real error, instead of waiting
        // out a cooldown and guessing at what it was.
        GM_registerMenuCommand('Retry backpack.tf orders now', () => {
            ListingManager.clearCooldowns();
            location.reload();
        });
    }

    initLogger() {
        this.events = new EventBus();
        const logger = new Logger(this.events);
        this.events.subscribe(logger);
    }

    async initSchema() {
        this.schemaController = new SchemaController(this.events);
        await this.schemaController.init()
    }

    initItems() {
        const itemsController = new ItemsController(this.events, this.schemaController);
        const itemsCollection = document.querySelectorAll('.inventoryItem');
        this.events.emit('initialization', `Found ${itemsCollection.length || 0} items on the page`);
        for (const i of itemsCollection) {
            const item = new Item(i);
            itemsController.addItem(item);
        }

        for (const i of itemsController.items) {
            new ItemUI(i).__();
        }

    }

    registerForceSchemaUpdateCommand() {
        const updateSchema = async () => {
            try {
                await this.schemaController.forceSchemaUpdate();
                alert('Schema was updated successfully!');
                window.location.reload();
            } catch (e) {
                this.events.emit('schema_updater', 'FAILED TO UPDATE SCHEMA: ' + e);
                alert(`Failed to update schema. More info in console.`)
            }
        };

        GM_registerMenuCommand('Update game schema via autobot', updateSchema);
    }

}
let app = new App();
await app.init();

function $(type) {
    const e = document.createElement(type)

    e.square = function(remAmount) {
        Object.assign(this.style, {
            width: remAmount+'rem',
            height: remAmount+'rem',
            lineHeight: 1
        })

        return this
    }

    e.icon = function(iconName) {
        const icon = document.createElement('i');
        icon.className = `fa${iconName === 'steam-symbol' ? 'b' : ''} fa-${iconName}`;
        this.append(icon);
        return this
    }

    return e
}

GM_addStyle(`

     :root {
         --barely-visible-border-color: #3a2b54;
     }


    .buttons-container {
        width: 50%;
        min-width: 360px;
        height: 80px;
        display: flex;
        align-items: center
    }
    .bptf-orders{
        width:max-content
    }
    .unite-container {
        margin-top: 1em;
        width: 50%;
        display: flex;
        flex-direction: column;
        gap: 5px;
        color: #a7a7a7
    }

    /* Our own amount picker inside the STN sell listing, flush against the Buy strip and
       spanning the full height of the listing (like .action does). Dark translucent bg,
       warm keys colour, the expand chevron sits at the bottom of the strip. */
    .stn-amount-select {
        position: absolute;
        right: 50px;
        top: 0;
        bottom: 0;
        height: 100%;
        width: 40px;
        padding: 0 2px 14px 2px;
        font-size: 12px;
        font-weight: 600;
        text-align: center;
        text-align-last: center;
        color: #ffedc1;
        background-color: rgba(0, 0, 0, .35);
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5'%3E%3Cpath d='M0 0l4 5 4-5z' fill='%23ffedc1'/%3E%3C/svg%3E");
        background-repeat: no-repeat;
        background-position: center bottom 6px;
        border: 0;
        border-radius: 0;
        appearance: none;
        -webkit-appearance: none;
        cursor: pointer;
    }
    .stn-amount-select:hover,
    .stn-amount-select:focus {
        background-color: rgba(0, 0, 0, .55);
        outline: none;
    }
    .stn-amount-select option {
        color: #ffedc1;
        background-color: #333;
    }

    .orders-headers {
        border-bottom: 1px solid #333;
        min-width: 360px;
    }
    .listings-container {
        width: 100%;
        min-width: 360px;
        display: flex;
        gap: 5px;
        margin-bottom: 1em
    }

    .listings {
    opacity: 1;
        display: flex;
        position: relative;
        flex-direction: column;
        height: 70px;
        width: 100%;
        gap: 5px;
        border-radius: 5px;
        padding: 3px 12px;
        background: linear-gradient(45deg, #333, #3f3d3d);
        box-shadow: -3px 3px 3px rgba(0,0,0,.35);
        transition: height 1s ease, opacity 0.9s ease;
    }

    .other-sellers, .stability {
        height: 2em;
          text-align: center;
          color: #bbb;
          font-weight: 600;
          margin-top: -10px
    }

    .keys {
        font-size: 1.5em;
        font-weight: 600;
        color: #ffedc1;
    }

    .metal {
        color: lightgray;
        font-weight: 600;
    }

    .backpack-tf-btn {
    height: 50px;
    text-align: start;
      background-color: #373737;
      border-color: #494949;
      border-radius: 4px;
      border-style: solid;
      border-width: 1px;
      display: -webkit-inline-box;
      display: -ms-inline-flexbox;
      display: inline-flex;
      padding: 6px 9px;
      &:hover {
          background-color: #777;
      }
    }
    .view-on-container {
      margin-top: 4px;
      padding-left: 8px;
    }
    .view-on {
      color: #93d2ff;
      font-size: 12px;
      line-height: 1em;
    }
    .site-name {
      color: #eaeaea;
      font-size: 20px;
      line-height: 1em;
    }

    .stock {
        height: 50px;
        width: 50px;
        line-height: 1em
    }

    .stock-buttons-container {
        display: flex;
        gap: 5px;
        margin-left: auto;
    }
    .fas.fa-search-dollar {
    padding-top: 50%
    }

    .unite-container p {
        font-size: 16px;
        line-height: 1em;
        margin-bottom: 0.5em
    }

    .listing-loading {
        background: linear-gradient(90deg, #333 30%, #3f3f3f 50%, #333 70%);
          background-size: 200%;
          animation: loadingListing 3s ease-in-out infinite;
    }
    .listings.listing-failed {
        height: 0;
        opacity: 0
    }
    .action {
      height: 100%;
      position: absolute;
      left: calc(100% - 50px);
      width: 40px;
      top: 0;
      border-width: 0 2px;
      border-color: black;
      writing-mode: sideways-rl;
      font-weight: 600;
      font-size: 20px;

    }
 .unavailable {
     filter: grayscale(1) brightness(0.7);
 }
    @keyframes loadingListing {
        from {
            background-position: 200%;
        }

        to {
            background-position: 0%;
        }
    }
    .stock:not(.unavailable):has(.fa-steam-symbol):hover {
        filter: brightness(0.9)
    }

    .data-container {
        display: flex;
        gap: 5px
    }

    .invalid {
        filter: grayscale(1) brightness(0.8)
    }

    .nearest-effects-selection {
        color: var(--bs-purple) !important;
      font-size: inherit;
      margin: 0 .5rem 0 0;
      width: min-content;
      padding: 0;
      background: var(--bs-body-color);
      color: inherit;
      border: 1px solid var(--barely-visible-border-color);
      border-left: none;
      border-radius: 0 5px 5px 0;
      &:hover {
          filter: brightness(1.5);
      }
    }

    .nearest-effects-selection option {
        color: white;
    }

    .nearest-effect-star {
        border: 1px solid var(--barely-visible-border-color);
        border-right: 0;
        border-radius: 5px 0 0 5px;
        color: var(--bs-purple) !important;
    }
    .effect-option {
        font-size: 16px;
    }
    .
    `)
