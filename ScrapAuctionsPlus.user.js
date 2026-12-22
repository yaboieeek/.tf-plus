// ==UserScript==
// @name         ScrapAuctions+
// @namespace    https://discord.gg/jygnfCRjna <<< for more of my scripts/announcements/suggestions
// @version      2.5.0
// @description  it adds cool buttons
// @author       eeek
// @match        https://scrap.tf/auctions*
// @match        https://scrap.tf/inventory*
// @match        https://scrap.tf/deposit*
// @updateURL https://github.com/yaboieeek/.tf-plus/raw/refs/heads/main/ScrapAuctionsPlus.user.js
// @downloadURL https://github.com/yaboieeek/.tf-plus/raw/refs/heads/main/ScrapAuctionsPlus.user.js
// @icon         https://www.google.com/s2/favicons?sz=64&domain=scrap.tf
// @grant        GM_info
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// ==/UserScript==

/* GM_setValue('AVAILABLE_LINKS', null) */
///////////////////////CONST///////////////////////////////////
const SELECTORS = {
    AUCTION: '.panel-auction',
    AUCTION_NAME: '.raffle-name',
    MINIMAL_BID: '.bid-big',
    TIME_LEFT: '.raffle-time-left',
    USER: '.auction-user',
    USER_NAME: '.username',
    ITEM: '.item',

    HEADER_PANEL: '.new-raffle',
    AUCTIONS_FILTER_PANEL: '.filter-options',
    BLOCKLIST_PANEL: '.panel-title',

    TARGET_HEADER: '.inv-switcher',
    TARGET_INDICATOR: '#user-bp-440'
}

const QUALITIES = {
    '1': 'Genuine',
    '3':'Vintage',
    '5':'Unusual',
    '6':'Unique',
    '9':'Self-Made',
    '11':'Strange',
    '13': 'Haunted',
    '14': 'Collector\'s',
    '15': 'Decorated Weapon'
}

const KILLSTREAKS = {
    '1': 'Killstreak ',
    '2': 'Specialized Killstreak ',
    '3': 'Professional Killstreak ',
}
const QUALITY_WEIGHT = {
    CRAFT: 1,
    SKIN: 2,
    GENUINE: 2,
    VINTAGE: 2,
    STRANGE: 3,
    COLLECTOR: 999,
    UNUSUAL: 999
}

const SCRAP_LINK = {
    PROFILE_PREFIX: '/profile/'
}


const DEFAULT_AVAILABLE_LINKS = [
    { name: 'marketplace', status: true },
    { name: 'backpack stats', status: true },
    { name: 'mannco', status: true },
    { name: 'history', status: true },
    { name: 'steamcommunity', status: true },
    { name: 'STN', status: true },
];

const EXTERNAL_LINKS = {
    mp: 'marketplace',
    bp: 'backpack stats',
    history: 'history',
    mannco: 'mannco',
    scm: 'steamcommunity',
    stn: 'STN'
};

const verifyAndUpdateLinks = () => {
    const currentLinks = GM_getValue('AVAILABLE_LINKS') || [];

    const existingNames = new Set(currentLinks.map(link => link.name));

    const missingLinks = DEFAULT_AVAILABLE_LINKS.filter(link => !existingNames.has(link.name));

    if (missingLinks.length > 0) {
        const updatedLinks = [...currentLinks, ...missingLinks];
        GM_setValue('AVAILABLE_LINKS', updatedLinks);
        return updatedLinks;
    }

    return currentLinks;
};

const AVAILABLE_LINKS = verifyAndUpdateLinks();


// The border the pulsed fields are restored to. Not every page we match has a
// .form-control, and a missing one must not take the whole script down.
const defStyle = document.querySelector('.form-control')?.style.border ?? '';

const index = {
    key: '5021',
    scrap: '5000',
    rec: '5001',
    ref: '5002',
}

// Scrap denomination of every metal item. Keys are deliberately missing: they are
// counted, never valued, because the site's `data-item-value` for a key (687) is a
// ref-equivalent and not a scrap denomination.
const METAL_SCRAP_VALUE = {
    [index.ref]: 9,
    [index.rec]: 3,
    [index.scrap]: 1
}

// One entry per page the quick add UI can live on.
// `host`    - the site element our widget is placed above. Its parent is the site's own
//             inventory panel, so the widget joins the panel without the site's markup
//             being touched at all.
// `grid`    - the container holding the selectable items
// `action`  - what the selection is for on that page
// `maxItems`- fallback selection cap, used only when the site does not expose one
const PAGE_CONFIGS = {
    auction: {
        host: '#reverse-body',
        grid: SELECTORS.TARGET_INDICATOR,
        action: 'Bid',
        maxItems: 200
    },
    inventory: {
        host: '#reverse-body',
        grid: SELECTORS.TARGET_INDICATOR,
        action: 'Withdraw',
        maxItems: 5000
    },
    deposit: {
        host: '#reverse-body',
        grid: SELECTORS.TARGET_INDICATOR,
        action: 'Deposit',
        maxItems: 10
    }
}

// /auctions/<name> paths that are not a single auction. They have no item grid.
const AUCTION_SUBPAGES = ['create', 'joined', 'won', 'mine'];

// Marks the nodes we insert ourselves, so a re-init can remove exactly those and
// leave the site's own markup alone.
const UI_NODE_CLASS = 'scrap-plus-quickadd';

const MIN_COLOR = 100; //min value of a color that will be used for creating a profile picture background (over the middle since we need it bright)

const EMOJI_LIST = [..."😀😃😄😁😆😅🤣😂🙂🙃🫠😉😊😇🥰😍🤩😘😗☺️😚😙🥲😋😛😜🤪😝🤑🤗🤭🫢🫣🤫🤔🫡🤐🤨😐😑😶🫥😶‍🌫️😏😒🙄😬😮‍🤥🙂‍🙂‍😌😔😪🤤😴😷🤒🤕🤢🤮🤧🥵🥶🥴😵😵‍💫🤯🤠🥳🥸😎🤓🧐😕🫤😟🙁☹️😮😯😲😳🥺🥹😦😧😨😰😥😢😭😱😖😣😞😓😩😫🥱😤😡😠🤬😈👿💀☠️💩🤡👹👺👻👽👾🤖😺😸😹😻😼😽🙀😿😾🙈🙉🙊"];

const DEBUG = {
    MODAL: {
        AUTO_OPEN: false
    },
    ITEMS: {
        UNUSUAL_ONLY: false
    }
}

//////////////////////STYLES///////////////////////////////////
const styles = `
    .block-ui-btn {
        margin-right: 0.5rem;
    }

    .user-avatar {
        display: flex;
        align-items: center;
        justify-content: center;
        align-self: center;
        height: 4rem;
        width: 4rem;
        border-radius: 50%;
        line-height: 1
    }

    .user-panel {
        display: flex;
        width: 100%;
        flex-direction: row;
        margin-bottom: 1rem;
        border-bottom: 1px solid #888
    }

    .user-data-container {
        display: flex;
        padding: 10px 20px;
        width: 100%;
        align-content: center;
    }

    .user-side-container {
        display: flex;
        justify-content: space-between;
        width: 50%;
        align-content: center;
        margin-left: 5rem;
    }

    .user-interractions-container {
        font-size: 16px;
        padding: 0;
        margin: 0;
    }

    .blocked-auction {
        display: none
    }

    .block-button {
        padding: 3px 6px;
        margin-left: 1rem;
        border: 1px solid #444;
        color: #444;
        background: transparent;
        &:hover {
            color:  var(--color-red);
            border-color:  var(--color-red)
        }
    }
    .keys-input {
        font-weight: bold;
        color: gold;
        min-width: 5rem;
    }

    .ref-input {
        font-weight: bold;
        color: silver;
        min-width: 5rem
    }

    .filter-hidden {
        display: none;
    }
`
GM_addStyle(styles);
//////////////////////TYPES////////////////////////////////////
class Subscriber {
    constructor() {};
    on(event, data) {
        throw new Error(`[${this.constructor.name}] Method on() must be implemented`);
    }
}

class FromElement {
    constructor(e) {
        this.element = e;
    }

    fromElement() {
        throw new Error(`[${this.constructor.name}] Method fromElement() must be implemented`);
    }
}
//////////////////////////////////////////////////////////////////

////////////////////////////CLASSES///////////////////////////////
class EventBus {
    constructor() {
        this.subscribers = [];
    }

    emit(event, data) {
        this.notifySubscribers(event, data);
    }

    notifySubscribers(event, data) {
        this.subscribers.forEach(subscriber => {
            try {
                if (subscriber && typeof subscriber.on === 'function') {
                    subscriber.on(event, data);
                }
            } catch (error) {
                console.error(`Error in subscriber [${subscriber.constructor.name}]:`, error);
            }
        });
    }

    subscribe(subscriberInstance) {
        this.subscribers.push(subscriberInstance);
    }
}

/////////////////////////////////////////////////////////////////////////


/////////////////////AUCTION PAGE CLASSES///////////////////////////////

class Logger extends Subscriber {
    constructor() {
        super();
        console.log(`Logger created.`)
    }

    on(event, data, caller = null) {
        console.log(`[ScrapAuctions+]` +
                    `${caller ? '[' + caller + ']' : ''}` +
                    `[${event}]`, data);
    }
}

class Item extends FromElement {
    constructor(element) {
        super(element);
        this.fromElement()
    };

    fromElement() {
       ({ name: this.name, quality: this.quality, defindex: this.isRenamed } = this.getNameAndQuality());
        this.defindex = this.element.dataset.defindex;
        this.id = this.element.dataset.id;
        this.craftable = ![...this.element.classList].some(c => c.startsWith('uncraft'));

        this.clearNameFromQuality();
        this.checkForElevated();

        if (this.quality === 5){
            const match = this.element.dataset.content.match(/Effect: ([^<]+)/);
            if (match) this.effectName = match[1];
            this.priceIndex = this.extractPriceIndex(this.element.style.backgroundImage);
        }

        if (this.isSkin()) this.getSkinData();

        if (!this.isKillstreak()) return;

        this.killstreakTier = [...this.element.classList].find(c => c.startsWith('killstreak')).replace('killstreak', '');

    }

    checkForElevated() {
        this.isStrange = !!this.element.querySelector('.statclock2');
    }

    getSkinData() {
        const {paintKit, wear} = this.extractPaintKitAndWear(this.element.style.backgroundImage);
        this.paintKit = paintKit;
        this.wear = wear;
    }

    getNameAndQuality() {
        if (!this.element.dataset.title.includes('<')) {
            return {
                name: this.element.dataset.title,
                quality: Number([...this.element.classList].find(c => c.startsWith('quality')).replace('quality', ''))
            }
        }

        const regex = /<span class='quality(\d+)'>([^<]+)<\/span>/;
        const match = this.element.dataset.title.match(regex);

        if (!match) {
            return {
                name: null,
                defindex: this.element.dataset.defindex,
                quality: Number([...this.element.classList].find(c => c.startsWith('quality')).replace('quality', '')),
            }
        }

        if (match[2].includes('"')) {
            return {
                name: match[2],
                defindex: this.element.dataset.defindex,
                quality: Number(match[1])
            }

        }
        return {
            name: match[2],
            quality: Number(match[1])
        }
    }

    extractPaintKitAndWear(imageSrc) {
        const match = imageSrc.match(/_(\d+)_(\d+)/);
        if (!match) {
            return {
                paintKit: null,
                wear: null
            }
        }
        return {
            paintKit: match[1],
            wear: match[2]
        }
    }

    extractPriceIndex(imageSrc) {
        const match = imageSrc.match(/(\d+)_380x380/);
        if (!match) {
            return null;
        }
        return match[1]
    }

    isSkin() {
        return this.element.style.backgroundImage.includes('warpaint');
    }

    isKillstreak() {
        return [...this.element.classList].some(c => c.startsWith('killstreak'));
    }

    clearNameFromQuality() {
        if (this.name === 'Unusualifier') return;
        Object.values(QUALITIES).forEach(q => {this.name = this.name.replace(q, '').trim()});
        this.name = this.name.replace('★ ', '').replace(/\s{2,}/, '').trim();
    }
}

class User extends FromElement {
    constructor(element) {
        super(element);
        this.fromElement();
    };

    fromElement() {
        if (this.element === null) {
            return {
                name: null,
                id: null
            }
        }
        this.name = this.element.querySelector(SELECTORS.USER_NAME).innerText || null;
        this.id = this.element.querySelector(SELECTORS.USER_NAME).getAttribute('href').replace('/profile/', '') || null;

        this.emoji = Utils.randomEmoji; //This is an improvized profile picture for the blocklist
        this.color = Utils.randomColor;
    }
}

class Auction extends FromElement {
    constructor(element) {
        super(element);
        this.hidden = false;
        this.fromElement();
    };

    fromElement() {
        this.name = this.element.querySelector(SELECTORS.AUCTION_NAME).innerText || 'Unnamed auction';
        this.minimumBid = this.element.querySelector(SELECTORS.MINIMAL_BID).innerText || 'No min';
        this.expiresAfter = this.element.querySelector(SELECTORS.TIME_LEFT).dataset.time;
        this.user = new User(this.element.querySelector(SELECTORS.USER));

        this.items = [...this.element.querySelectorAll(SELECTORS.ITEM)].map(e => new Item(e));

        this.type = this.getAuctionTypeFromItems();
        this.element.setAttribute('auction_type', this.type)
    }

    getAuctionTypeFromItems() {
        if (this.items.some(i => i.quality === 5)) return 'unusual';
        return 'sucks'
    }
}

class AuctionsController {
    constructor(globalEvents) {
        this.auctions = [];
        this.events = globalEvents;
    }

    getAuctions() {
        const auctions = [...document.querySelectorAll(SELECTORS.AUCTION)];
        auctions.forEach(e => {
            const a = new Auction(e);
            this.auctions.push(a);
        })
        this.events.emit('debug', `Added ${auctions.length} auctions to controller`);
    }
}

class AuctionsUIController extends Subscriber {
    constructor(globalEvents, auctionsController) {
        super();
        this.auctionsController = auctionsController;
        this.events = globalEvents;
        this.savedFilter = GM_getValue('savedFilter', null);
        this.events.emit('debug', this.savedFilter, 'AuctionsUIController');
        this.initialFiltering(this.savedFilter);
    }

    on(event, data) {
        switch (event) {
            case 'user_blocked': this.handleUserBlocked(data); break;
            case 'user_unblocked': this.handleUserUnblocked(data); break;
            case 'filter_changed': this.handleNewFilter(data); break;
            case 'blocklist_initialized': this.events.emit('debug', 'BlockList received!'); this.initialHide(data); break;
        }
    }

    updateAuctionsList(user) {
        this.events.emit('log', `Auctions list updated.`);
    };

    handleUserBlocked(user) {
        this.events.emit('log', `Hiding user #${user.id} auctions....`)
        this.auctionsController.auctions
            .filter(a => a.user.id === user.id)
            .filter(a => !a.hidden)
            .forEach(a => {
            a.element.classList.add('blocked-auction');
            a.hidden = true;
        });
        Utils.changeHiddenCounter(this.auctionsController.auctions.filter(a => a.hidden).length)
    };

    handleUserUnblocked(user) {
        this.events.emit('log', `Revealing user #${user.id} auctions....`)
        this.auctionsController.auctions
            .filter(a => a.user.id === user.id)
            .forEach(a => {
            a.element.classList.remove('blocked-auction');
            a.hidden = false;
        });
        Utils.changeHiddenCounter(this.auctionsController.auctions.filter(a => a.hidden).length)
    }

    initialHide(data) {
        for (const user of data.blocklist) {
            this.handleUserBlocked(user);
        }
    }

    handleNewFilter(filterValue) {
        this.updateSavedFilter(filterValue);
        this.events.emit('debug',`Applying ${filterValue} filter to auctions.`, 'AuctionUIController');
        if (filterValue === 'unusual') {
            this.performUnuFilter();
        } else {
            this.revealAll();
        }
    }

    initialFiltering(filterValue = null) {
        this.events.emit('debug', 'Performing initial filtering', 'AuctionsUIController');
        if (filterValue === 'unusual') {
            this.events.emit('debug', `${this.savedFilter}, ${this.filterValue} || filtering`,
                             'AuctionsUIController');
            this.performUnuFilter();
        }
    }

    revealAll() {
        this.auctionsController.auctions.forEach(a => a.element.classList.remove('filter-hidden'))
    }

    performUnuFilter() {
        let counter = 0;
        this.auctionsController.auctions.filter(a => a.type !== 'unusual')
            .forEach(a => {
            counter++;
            a.element.classList.add('filter-hidden');
        });
        ScrapTF.Crouton.Add(`${counter} non-unusual auctions were hidden`);
    }

    updateSavedFilter(filterValue = null) {
        this.savedFilter = filterValue;
        GM_setValue('savedFilter', filterValue);
    }
}

class BlocklistController extends Subscriber {
    constructor(globalEvents) {
        super();
        this.blocklist = GM_getValue('blocklist') || [];
        this.events = globalEvents;
        this.events.emit('blocklist_initialized', {blocklist: this.blocklist});
    }

    on(event, data) {
        switch (event) {
            case 'user_blocked':
                this.addUser(data);
                break;
            case 'user_unblocked':
                this.removeUser(data);
                break;
        }
    }


    addUser(user) {
        this.events.emit('log', `Adding user ${user.id} to the blocklist...`)
        this.blocklist.push(Utils.omitProp(user));
        this.events.emit('log', user)
        this.updateCache();
    }

    removeUser(user) {
        this.events.emit('log', `Removing user ${user.id} from the blocklist...`)
        this.blocklist = this.blocklist.filter(u => u.id !== user.id);
        this.events.emit('log', user)
        this.updateCache();
    }

    updateCache() {
        this.events.emit('log', `Updating blocked users cache...`)
        GM_setValue('blocklist', this.blocklist)
    }
}

class BlockListUI extends Subscriber {
    constructor(globalEvents, blocklistController) {
        super();
        this.blocklistController = blocklistController;
        this.events = globalEvents;
        this.modal = null;
    }

    initModal() {
        const $header = document.createElement('h3');
        const $modalRevealButton = document.createElement('button');
        const $modal = document.createElement('div');
        $modalRevealButton.innerText = 'Blocklist';
        $modalRevealButton.className = 'btn btn-danger block-ui-btn';
        document.querySelector(SELECTORS.HEADER_PANEL).prepend($modalRevealButton);

        document.querySelector(SELECTORS.BLOCKLIST_PANEL).after($modal);
        $modal.before($header);
        $modal.className = 'hidden';
        $header.className = 'hidden';

        $header.style = 'padding: 1.5rem 0; border-bottom: 1px solid #777';

        this.modal = $modal;
        $header.innerText = 'Blocked users';

        $modalRevealButton.addEventListener('click', () => {
            $modal.classList.toggle('hidden');
            $header.classList.toggle('hidden')
        });
        for (const user of this.blocklistController.blocklist) {
            const userUI = this.makeUserUI(user);
            this.modal.prepend(userUI)
        };
        if (this.blocklistController.blocklist.length === 0) {
            this.modal.prepend(this.createNoUserElement())
        }

        DEBUG.MODAL.AUTO_OPEN && $modalRevealButton.click();
    }

    on(event, data) {
        switch(event) {
            case 'user_blocked': this.handleUserBlocked(data);break;
            case 'user_unblocked': this.handleUserUnblocked(data);break;
        }
    }

    handleUserBlocked(data) {
        if (this.blocklistController.blocklist.length === 1) {
            document.querySelector('.nouser-alert')?.remove();
        }
        this.addUserToUI(data);
    }

    makeUserUI(user){
        const container = document.createElement('div');
        const $userDataContainer = document.createElement('user-data-container');
        const $username = document.createElement('p');
        const $userlink = document.createElement('a');
        const $usercontainer = document.createElement('div');
        const $unblockButton = document.createElement('button');
        const $avatarContainer = document.createElement('div');
        const $userEmoji = document.createElement('p');
        const $sideContainer = document.createElement('div');

        container.setAttribute('data-userid', user.id);

        $username.innerText = user.name;
        $userlink.innerText = 'View profile';
        $unblockButton.innerText = 'Unblock';

        $userEmoji.innerText = user.emoji;
        $userlink.href = SCRAP_LINK.PROFILE_PREFIX + user.id;
        $userlink.target = '_blank';

        container.className = 'user-panel';
        $avatarContainer.className = 'user-avatar';
        $sideContainer.className = 'user-side-container';
        $unblockButton.className = 'btn btn-info';

        $avatarContainer.style.backgroundColor = user.color;
        $username.style.margin = '0 0 1rem 0';

        $userEmoji.style = `margin: 0; align-self: center`;
        $unblockButton.style = `font-size: 20px;margin: 0;height: min-content; align-self: center; padding: 5px 10px`
        $usercontainer.style = `font-size: 16px; padding: 0; margin: 0 0 1rem 0`;

        $avatarContainer.append($userEmoji);
        container.append($avatarContainer, $sideContainer);
        $usercontainer.append($username, $userlink);
        $sideContainer.append($usercontainer, $unblockButton);

        $unblockButton.addEventListener('click', () => this.handleUIUnblock(user));

        return container;
    }

    addUserToUI(user) {
        const isExisting = !!this.modal.querySelector(`[data-userid="${user.id}"]`);
        if (isExisting) return;
        const $userUI = this.makeUserUI(user);
        this.modal.prepend($userUI);
    }

    handleUIUnblock(user) {
        const isConfirmed = confirm(`Unblock ${user.name}?`);
        if (!isConfirmed) return;
        this.events.emit('user_unblocked', user);
        this.modal.querySelector(`[data-userid="${user.id}"]`)?.remove();
        if (this.blocklistController.blocklist.length === 0) {
            this.modal.append(this.createNoUserElement())
        }
    }

    handleUserUnblocked(user) {
        this.modal.querySelector(`[data-userid="${user.id}"]`)?.remove();
    }

    createNoUserElement() {
        const container = document.createElement('div');
        container.innerText = `You don't have any users blocked`;
        container.className = 'nouser-alert';
        return container
    }

}

class ItemsUIController {
    constructor(globalEvents) {
        this.events = globalEvents;
        this.items = [];
        this.availableLinks = GM_getValue('AVAILABLE_LINKS') || AVAILABLE_LINKS;
    }

    addItem(item) {
        this.items.push(item);
    }

    changeTooltipLinks(newModesArray) {
        this.items.forEach(changeTooltip)

        function changeTooltip(itemUI) {
            itemUI.addButtons(newModesArray);
        }
    }

    addSelectionUI() {
        const button = document.createElement('button');
        const container = document.createElement('div');
        button.style = 'margin-left: 0.5rem';
        // im sorry
        container.style = 'height: max-content; width: max-content; position: absolute; z-index: 999; border: 3px solid rgb(80, 80, 80); border-radius: 0.5rem; padding: 1rem 1rem 2rem 2rem;display: flex;flex-direction: column;gap: 0.5rem; background: #333;margin-top: 1rem; transform: translateX(50%)';
        container.classList.add('hidden');
        button.className = 'btn btn-info';
        button.innerText = 'Tooltip settings';
        for (const pl of this.availableLinks) {
            const $panel = this.constructLinkPanel(pl);
            container.append($panel)
        }

        document.querySelector(SELECTORS.HEADER_PANEL).append(button, container);
        button.addEventListener('click', () => container.classList.toggle('hidden'));

    }

    updateAvailableLinksCache() {
        console.log('Updating cache...');
        console.log(this.availableLinks)
        GM_setValue('AVAILABLE_LINKS', this.availableLinks);
    }

    handleChangedModes() {
        this.changeTooltipLinks(this.availableLinks);
        this.updateAvailableLinksCache();
    }

    updateLinkState(linkName) {
        const indexToChange = this.availableLinks.findIndex(({name}) => name === linkName);
        if (indexToChange === -1) return;
        this.availableLinks[indexToChange].status = !this.availableLinks[indexToChange].status;
    }

    constructLinkPanel(possibleLink) {
        const {name, status} = possibleLink;
        const container = document.createElement('div');
        const $input = document.createElement('input');
        const $label = document.createElement('label');
        const defaultLabel = (name) => `Enable ${name} links`;

        container.style = 'width: 100%; height: 2rem; line-height: 1';


        $input.id = `scrap-plus-${name}`
        $input.type = 'checkbox';
        $input.checked = !!status;

        $label.innerText = defaultLabel(name);

        $label.setAttribute('for', `scrap-plus-${name.replace(/\s+/g, '-')}`);


        $label.style = 'line-height: 1';

        container.append($input, $label);

        $input.addEventListener('change', () => {
            this.updateLinkState(name)
            this.handleChangedModes();
        })

        return container
    }

}

class UserUI {
    constructor(globalEvents, user, userElement) {
        this.events = globalEvents;
        this.user = user;
        this.userElement = userElement;
    }

    addBlockButton() {
        const $blockButton = document.createElement('button');
        $blockButton.className = 'btn block-button';
        $blockButton.innerText = 'Block';

        this.userElement.append($blockButton);
        $blockButton.addEventListener('click', () => {
            const toBlock = confirm(`Block ${this.user.name}?`);
            if (toBlock) this.events.emit('user_blocked', this.user);
        })
    }

}

class ItemUI {
    constructor(item) {
        this.item = item;
        this.initialTooltip = null;
    }

    initializeTooltip() {
        this.initialTooltip = this.item.element.dataset.content;
        return this
    }

    addButtons(modes = AVAILABLE_LINKS) {
        this.resetTooltip();

        const addonHTML = modes
        .filter(m => !!m.status)
        .map(m => m.name).
        reduce((acc, curr) => {
            const button = this.createExternalLinkButton(curr);
            if (!button) {
                return acc
            }
            return acc + button;
        }, '');
        const oldHTML = this.initialTooltip;

        const newHTML = oldHTML + '<br/>' + addonHTML;

        this.item.element.dataset.content = newHTML;
    }

    createExternalLinkButton(mode) {
        let buttonText, toAdd = '';
        switch (mode) {
            case EXTERNAL_LINKS.history: buttonText = 'View item history'; toAdd = 'Item history may be unavailable.'; break;
            default: buttonText = `View on ${mode}`;
        }
        const link = this.createLink(mode);
        if (!link) return;
        return `<a href=${link} target='_blank' title='${toAdd}'><button class='btn btn-embossed btn-inverse btn-xs' style='width: 100%'>${buttonText}</button></a><br/>`
    }


    ////////MAAAAYBE this looks like a complete assssssss but still does the job
    createLink(mode) {
        const properNameForBp = this.item.isRenamed ? this.item.defindex : encodeURIComponent(((KILLSTREAKS[this.item.killstreakTier])|| '') + this.item.name);

        switch (mode) {
            case EXTERNAL_LINKS.mp: {
                if (this.item.name === 'Unusualifier' || this.item.name.includes('Kit')) return null;
                return `https://marketplace.tf/items/tf2/${Utils.makeSKU(this.item)}`
            }
            case EXTERNAL_LINKS.stn: {
                if (this.item.name === 'Unusualifier' || this.item.name.includes('Kit') || this.item.isRenamed || this.item.wear || !this.item.effectName) return null;
                return `https://stntrading.eu/item/tf2/Unusual+${this.item.effectName.split(' ').join('+') + '+' + this.item.name.split(' ').join('+')}`
            }
            case EXTERNAL_LINKS.bp: 
                if (this.item.name === 'Unusualifier' || this.item.name.includes('Kit')) return null;
                if (this.item.wear) return null // CBA it RAHHHHHHHHHH just use my or not my button on mp
                return `https://backpack.tf/stats/${encodeURIComponent(QUALITIES[this.item.quality])}/${properNameForBp}/Tradable/${encodeURIComponent(this.item.craftable ? 'Craftable' : 'Non-Craftable')}/${encodeURIComponent(this.item?.priceIndex ?? '')}`
                case EXTERNAL_LINKS.history:
                return `https://backpack.tf/item/${this.item.id}`;
            case EXTERNAL_LINKS.mannco:
                if (this.item.quality !== 5 || this.item.name === 'Unusualifier' || this.item.isRenamed) return null;
                return `https://mannco.store/item/440-` +
                    this.formatForUrl(this.item.effectName) +
                    '-unusual-' +
                    this.formatForUrl(this.item.name);

            case EXTERNAL_LINKS.scm: {
                if (this.item.isRenamed) return null;
                let before = '', after = '';
                let wrap = (before, current, after) => before + encodeURIComponent(current) + after;

                if (this.item.quality === 5) {
                    after = `?filter=${encodeURIComponent(this.item.effectName)}`
                }

                if (this.item.killstreakTier) {
                    before = encodeURIComponent(KILLSTREAKS[this.item.killstreakTier]);
                }

                if(this.item.quality !== 6 && this.item.quality !== 15) before = QUALITIES[this.item.quality] + '%20' + before;


                return `https://steamcommunity.com/market/listings/440/${wrap(before, this.item.name, after)}`;
            }
        }
    }

    resetTooltip() {
        this.item.element.dataset.content = this.initialTooltip;
    }

    formatForUrl(text) {
        if (!text) return '';

        return text
            .replace(/[★'!()|:™®©]/g, '')
            .replace(/[\s_]+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-+|-+$/g, '')
            .toLowerCase();
    }
}

class FiltersUI {
    constructor(events) {
        this.events = events;
        this.filterTypes = ['All', 'Unusuals only']
    }

    createUI() {
        const $t = document.querySelector(SELECTORS.AUCTIONS_FILTER_PANEL);

        const $s = $('select');
        for (const filterType of this.filterTypes) {
            const option = this.createOption(filterType);
            $s.append(option);
        }
        $s.className = `btn btn-primary dropdown-toggle btn-m`

        $t.append($s);
        $s.addEventListener('change', () => this.events.emit('filter_changed', $s.value));

        this.initDefaultSelect($s);
    }

    createOption(filterType) {
        const $option = $('option');
        $option.innerText = filterType;
        $option.value = filterType === 'All' ? 'sucks' : 'unusual'

        return $option;
    }

    initDefaultSelect($s) {
        const savedFilter = GM_getValue('savedFilter', null);
        if (savedFilter === 'unusual') $s.value = savedFilter;
    }

}

//////////////////////////////////////////////////////////////////
////////////////////////SPECIFIC AUCTION CLASSES /////////////////

class SelectionUI {
    constructor(config) {
        this.config = config;
        // The site element our widget is placed above. Its parent is the site's own
        // inventory panel - we join that panel and never restyle the site.
        this.host = document.querySelector(config.host);
        this.target = this.host ? this.host.parentElement : null;
        this.inventoryController = null;
        this.statusElement = null;
        this.maxCurrencies = {
            keys: 0,
            ref: 0,
            rec: 0,
            scrap: 0
        }
    }

    async init() {
        if (!this.host) {
            console.log(`[ScrapAuctions+] No container for the quick add UI (${this.config.host}).`);
            return;
        }
        this._teardown();
        this._cleanOurNodes();
        this._createKeyRefFields();
        this._createButtons();
        this._createStatusLine();
        this._createTotalReadout();
        this._chainOnMove();
        this._blockUI();
        const loaded = await this._waitForInventoryLoad();
        this._unblockUI();
        if (!loaded) {
            // The grid is not here yet. Say so, but keep watching: on the auction page
            // the grid only appears once the user opens the bid panel.
            this._showMessage('Could not load the item grid yet. Open the panel and the quick add will start working.');
            this._watchForInventory();
            return;
        }
        this._attachInventory();
    }

    // Mounts the controller once the grid is there. Kept separate so the late-arriving
    // grid can use exactly the same path.
    _attachInventory() {
        this.inventoryController = new InventoryController(this.config);
        this._getMaxCurrencies();
        this._setupInputsHandlers();
        this._updateTotal();
    }

    // Keeps watching for the grid after the initial wait timed out. The watcher is
    // cleared as soon as the grid is there, so no timer is left behind.
    _watchForInventory() {
        this._clearInventoryWatcher();
        this.inventoryWatcher = setInterval(() => {
            if (!this._gridIsReady()) return;
            this._clearInventoryWatcher();
            this._unblockUI();
            this._attachInventory();
        }, 1000);
    }

    _clearInventoryWatcher() {
        if (!this.inventoryWatcher) return;
        clearInterval(this.inventoryWatcher);
        this.inventoryWatcher = null;
    }

    _gridIsReady() {
        const target = document.querySelector(this.config.grid);
        return !!target && !target.querySelector('p') && !target.querySelector('h4');
    }

    // Puts one of our nodes into the site's panel, directly above the item grid.
    _mount(node) {
        this.host.parentElement.insertBefore(node, this.host);
    }

    // We only ever remove the nodes we inserted ourselves; the site's own markup is
    // left exactly as it was.
    _cleanOurNodes() {
        this.target.querySelectorAll(`.${UI_NODE_CLASS}`).forEach(node => node.remove());
    }

    _createKeyRefFields() {
        const currencyInputsContainer = document.createElement('div');

        const [keyField, refField] = [
            document.createElement('input'),
            document.createElement('input')
        ];
        keyField.className = 'form-control keys-input';
        refField.className = 'form-control ref-input';
        keyField.dataset.role = 'keys';
        refField.dataset.role = 'ref';

        keyField.placeholder = 'Keys...';
        refField.placeholder = 'Ref...'

        currencyInputsContainer.style = ' width: 30%;  padding: 1rem 0px;  display: flex;  gap: 0.5rem;';
        currencyInputsContainer.append(keyField, refField);
        currencyInputsContainer.classList.add(UI_NODE_CLASS);
        this._mount(currencyInputsContainer);

        this.uiContainer = currencyInputsContainer;
    }

    _createStatusLine() {
        const status = document.createElement('div');
        // The site's own idiom for an inline error: `text-danger` is what scrap.tf
        // uses for "No Bids, minimum:" and for the withdraw warnings, and `hidden` is
        // the site's hidden state. No inline styling of our own.
        status.className = `text-danger ${UI_NODE_CLASS} hidden`;
        this._mount(status);

        this.statusElement = status;
    }

    _showMessage(text) {
        console.log(`[ScrapAuctions+] ${text}`);
        if (this.statusElement) {
            this.statusElement.textContent = text;
            this.statusElement.classList.remove('hidden');
        }
        if (typeof ScrapTF !== 'undefined' && ScrapTF.Crouton && typeof ScrapTF.Crouton.Add === 'function') {
            ScrapTF.Crouton.Add(text);
        }
    }

    // The site renders its own total as `span.bid-value.bp-txt`, but only the auction
    // page drives it (ScrapTF.Auctions.ComputeBidTotal() runs under
    // SellType === "viewauction" only). On the auction page we therefore leave the
    // site's element alone; where there is no total we render one as plain text in the
    // site's own panel. It carries only our marker class: `bid-value`/`bp-txt` add no
    // styling of their own (they resolve to the panel's inherited 18px text), so plain
    // text lands exactly where the site's own total would.
    _createTotalReadout() {
        const siteTotal = document.querySelector('span.bid-value.bp-txt');
        if (siteTotal && getComputedStyle(siteTotal).display !== 'none') return;

        const total = document.createElement('span');
        total.className = UI_NODE_CLASS;
        total.textContent = 'Total: 0 Keys, 0.00 Refined';
        this._mount(total);

        this.totalElement = total;
    }

    // The same arithmetic the site uses for its own total, but built from the currency
    // values we know: on the deposit grid the site's data-item-value is 9 for every
    // item, hats included, so it cannot be used there.
    _updateTotal() {
        if (!this.totalElement) return;

        const keyScrap = Number(typeof ScrapTF !== 'undefined' ? ScrapTF.KeyPriceInScrap : 0) || 687;
        let scrap = 0;
        document.querySelectorAll('.selected-raffle-items .item').forEach(item => {
            const defindex = item.dataset.defindex;
            if (defindex === index.key) {
                scrap += keyScrap;
                return;
            }
            scrap += METAL_SCRAP_VALUE[defindex] || 0;
        });

        const keys = Math.floor(scrap / keyScrap);
        const rest = scrap % keyScrap;
        const refined = (Math.floor(rest / 9) + .11 * (rest % 9)).toFixed(2);
        this.totalElement.textContent = `Total: ${keys} Keys, ${refined} Refined`;
    }

    // The site fires this when items move. On /inventory its own callback enables the
    // withdraw button, so we chain onto it instead of replacing it.
    _chainOnMove() {
        if (typeof ScrapTF === 'undefined' || !ScrapTF.Raffles || this.wrappedOnMove) return;

        const siteOnMove = ScrapTF.Raffles.onmove;
        const self = this;
        this.siteOnMove = siteOnMove;
        this.wrappedOnMove = function (...args) {
            if (typeof siteOnMove === 'function') siteOnMove.apply(this, args);
            // Our readout is optional and runs inside the site's own item move - the move
            // is what enables /inventory's withdraw button, so an error here must never
            // propagate into the site's code. It is warned about, never swallowed.
            try {
                self._updateTotal();
            } catch (e) {
                console.warn('[ScrapAuctions+] total update failed:', e);
            }
        };
        ScrapTF.Raffles.onmove = this.wrappedOnMove;
    }

    _clearMessage() {
        if (!this.statusElement) return;
        this.statusElement.textContent = '';
        this.statusElement.classList.add('hidden');
    }


    _blockUI() {
        [...this.uiContainer.querySelectorAll('button, input')].forEach(e => {e.disabled = true; e.classList.add('disabled')});
    }

    _unblockUI() {
        [...this.uiContainer.querySelectorAll('button, input')].forEach(e => {e.removeAttribute('disabled'); e.classList.remove('disabled')});
    }

    // Resolves true once the item grid is there, false when it never shows up. Both
    // timers are always cleared, so the interval can never leak.
    async _waitForInventoryLoad() {
        const TIMEOUT = 15000;
        const grid = this.config.grid;

        return new Promise((resolve) => {
            let settled = false;
            const interval = setInterval(checkForLoad, 300);
            const timeout = setTimeout(() => finish(false), TIMEOUT);

            function finish(loaded) {
                if (settled) return;
                settled = true;
                clearInterval(interval);
                clearTimeout(timeout);
                if (loaded) console.log(`Inventory was loaded successfully!`);
                resolve(loaded);
            }

            function checkForLoad() {
                const target = document.querySelector(grid);
                if (!target || target.querySelector('p') || target.querySelector('h4')) return;
                finish(true);
            }
        })
    }

    _getMaxCurrencies() {
        // The counts have to include what is already selected, otherwise the maximum
        // shrinks under the user's feet every time they add something.
        this.maxCurrencies = this.inventoryController.getTotalCurrencies();
    }

    // The amounts the user typed. An unusable value comes back as an `error`, never as
    // a silently coerced number.
    _readAmounts() {
        const inputs = [...this.uiContainer.querySelectorAll('input')];
        const rawKeys = inputs[0].value.trim();
        const rawRefined = inputs[1].value.trim();
        const keys = rawKeys === '' ? 0 : Number(rawKeys);
        const refined = rawRefined === '' ? 0 : Number(rawRefined);

        if (rawKeys !== '' && (!Number.isFinite(keys) || keys < 0)) {
            return { error: 'Keys must be a positive number.', field: 'keys' };
        }
        if (rawKeys !== '' && !Number.isInteger(keys)) {
            return { error: 'Keys must be a whole number.', field: 'keys' };
        }
        if (rawRefined !== '' && (!Number.isFinite(refined) || refined < 0)) {
            return { error: 'Ref must be a positive number.', field: 'ref' };
        }

        return { keys, refined };
    }

    // Compares the typed amounts with what is actually achievable. Anything that
    // cannot be satisfied is reported instead of being silently replaced by a
    // different number.
    _checkAmounts(keys, refined) {
        const problems = [];
        let effectiveKeys = keys;
        let effectiveRefined = refined;

        if (keys > this.maxCurrencies.keys) {
            effectiveKeys = this.maxCurrencies.keys;
            problems.push({
                field: 'keys',
                kind: 'clamp',
                text: `You only have ${effectiveKeys} key(s) - the request was reduced to that.`
            });
        }

        const maxRefined = MetalConverter.getFloatValue(this.maxCurrencies);
        if (refined > maxRefined) {
            effectiveRefined = maxRefined;
            problems.push({
                field: 'ref',
                kind: 'clamp',
                text: `You only have ${maxRefined.toFixed(2)} ref of metal - the request was reduced to that.`
            });
        }

        const plan = this.inventoryController.previewMetals(effectiveRefined);
        if (!plan.exact) {
            const closest = MetalConverter.toRef(plan.totalScrap);
            problems.push({
                field: 'ref',
                kind: 'compose',
                text: plan.totalScrap === 0
                    ? `nothing of that size can be made from your metal - the smallest piece you have is ${MetalConverter.toRef(plan.smallestScrap).toFixed(2)} ref.`
                    : `${effectiveRefined} ref cannot be composed exactly - only ${closest.toFixed(2)} ref can be made from your metal.`
            });
        }

        return { keys: effectiveKeys, refined: effectiveRefined, problems };
    }

    _inputFor(field) {
        return this.uiContainer.querySelector(field === 'ref' ? '.ref-input' : '.keys-input');
    }

    _setupInputsHandlers() {
        const recheck = (e) => {
            const amounts = this._readAmounts();
            if (amounts.error) {
                HTMLController.pulse(this._inputFor(amounts.field), defStyle);
                this._showMessage(amounts.error);
                return;
            }

            const { problems } = this._checkAmounts(amounts.keys, amounts.refined);
            const problem = problems.find(p => p.field === e.target.dataset.role) || problems[0];
            if (!problem) {
                this._clearMessage();
                return;
            }
            HTMLController.pulse(this._inputFor(problem.field), defStyle);
            this._showMessage(problem.text);
        };

        this.uiContainer.querySelector('.keys-input').addEventListener('change', recheck);
        this.uiContainer.querySelector('.ref-input').addEventListener('change', recheck);
    }

    // Says what was actually added when it is less than what was asked for.
    _reportSelection(result, requested, problems = []) {
        const notes = problems.map(problem => problem.text);
        // A composition problem already explains a metal shortfall.
        const composeReported = problems.some(problem => problem.kind === 'compose');

        if (result.selectedKeys < requested.keys) {
            notes.push(`only ${result.selectedKeys} of the ${requested.keys} key(s) were available`);
        }
        if (!composeReported && result.metals.totalScrap < result.metals.requested) {
            const selected = MetalConverter.toRef(result.metals.totalScrap);
            const wanted = MetalConverter.toRef(result.metals.requested);
            notes.push(`only ${selected.toFixed(2)} of the ${wanted.toFixed(2)} ref could be composed`);
        }
        if (notes.length === 0) return;

        this._showMessage(notes.join(' '));
    }

    _createButtons() {
        const container = document.createElement('div');
        container.style = 'width: 40%; display: flex; gap: 0.5rem';
        container.append(
            this._createAddButton(),
            this._createUnselectAllButton()
        )
        this.uiContainer.append(container);
    }

    _createAddButton() {
        const button = document.createElement('button');
        button.innerText = 'Add';
        button.className = 'btn btn-success btn-primary';
        button.addEventListener('click', () => {
            this._clearMessage();

            if (!this.inventoryController) {
                // The item grid has not shown up yet.
                this._showMessage('Still waiting for the item grid. Open the panel and try again.');
                return;
            }

            const amounts = this._readAmounts();
            if (amounts.error) {
                HTMLController.pulse(this._inputFor(amounts.field), defStyle);
                this._showMessage(amounts.error);
                return;
            }
            if (amounts.keys === 0 && amounts.refined === 0) {
                [...this.uiContainer.querySelectorAll('input')].forEach(e => HTMLController.pulse(e, defStyle));
                this._showMessage('Enter how many keys and how much metal to add.');
                return;
            }

            const { keys, refined, problems } = this._checkAmounts(amounts.keys, amounts.refined);
            if (problems.length > 0) {
                HTMLController.pulse(this._inputFor(problems[0].field), defStyle);
            }

            const result = this.inventoryController.select({ keys, refined });
            // The counts have to follow the selection, and the fields are cleared so the
            // next Add starts from a known state.
            this._getMaxCurrencies();
            this._clearInputs();
            this._reportSelection(result, { keys, refined }, problems);
        });

        ///////Additionaly we (yes, WE) want it to be pressed on Enter click
        this._createKeyboardListener('Enter', button);
        return button;
    }

    _createUnselectAllButton() {
        const button = document.createElement('button');
        button.innerText = 'Clear';
        button.className = 'btn btn-embossed btn-primary';
        button.addEventListener('click', () => {
            this._clearInputs();
            this.inventoryController.clearSelection()
        })
        return button
    }

    _clearInputs() {
        [...this.uiContainer.querySelectorAll('input')].forEach(input => { input.value = ''; });
    }

    _createKeyboardListener(key, button) {
        const handler = (e) => {
            if (e.key !== key) return;
            // Only Enter inside our own currency inputs may trigger Add. A global
            // listener would hijack the auction title, the description and the comment
            // box.
            const inputs = [...this.uiContainer.querySelectorAll('input')];
            if (!inputs.includes(e.target)) return;
            button.click();
        };
        window.addEventListener('keyup', handler);
        this.keyboardHandler = handler;
    }

    // Removes what we registered outside of our own DOM, so a re-init does not leave a
    // second listener behind.
    _teardown() {
        this._clearInventoryWatcher();
        if (this.wrappedOnMove) {
            if (typeof ScrapTF !== 'undefined' && ScrapTF.Raffles) {
                ScrapTF.Raffles.onmove = this.siteOnMove;
            }
            this.wrappedOnMove = null;
            this.siteOnMove = null;
        }
        if (!this.keyboardHandler) return;
        window.removeEventListener('keyup', this.keyboardHandler);
        this.keyboardHandler = null;
    }
}


class InventoryController {
    constructor(config) {
        this.config = config;
        this.items = this.updateItems();
        this.maxCurrencies = this.getMaxCurrencies();
    }

    // The site's own limit for how many items may be selected at once. It differs per
    // page (200 on an auction, 10 on the deposit page, ...), so we read it from the page
    // and only fall back to the configured value when it is not available.
    get selectionCap() {
        const siteCap = Number(typeof ScrapTF !== 'undefined' ? ScrapTF.User?.MaxReverse : 0);
        if (Number.isFinite(siteCap) && siteCap > 0) return siteCap;
        return this.config.maxItems;
    }

    get selectedCount() {
        return document.querySelectorAll('.selected-raffle-items .item').length;
    }

    select(currency) {
        const {keys, refined} = currency;
        const selectedKeys = this._selectKeys(keys);
        const metals = this._selectRefined(refined);
        this.updateItems();
        return { selectedKeys, metals };
    }

    // Currency the user still owns: what is left in the grid plus what is already
    // selected. The clamp has to offer this, otherwise the maximum shrinks under the
    // user's feet every time they add something.
    getTotalCurrencies() {
        const currencies = this.getMaxCurrencies();
        const selected = [...document.querySelectorAll('.selected-raffle-items .item')];
        selected.forEach(i => {
            switch (i.dataset.defindex) {
                case index.key: currencies.keys++; break;
                case index.ref: currencies.ref++; break;
                case index.rec: currencies.rec++; break;
                case index.scrap: currencies.scrap++; break;
                default: break;
            }
        });
        return currencies;
    }

    // Which metal pieces would be taken for the requested amount. Metal comes in whole
    // pieces, so a request that is not a whole number of scrap can never be composed
    // exactly - and the greedy pick may still come up short.
    previewMetals(refined) {
        return this._composeMetals(refined);
    }

    updateItems() {
        // Only currency is selectable through this feature. A key is counted, never
        // valued; the metals carry their scrap denomination. Everything else (weapons,
        // hats, crates, ...) is left out entirely, so it can never be picked to make up
        // a ref amount.
        this.items = [...document.querySelectorAll(`${this.config.grid} .item`)]
            .filter(i => !i.querySelector('.filtered-label'))
            .filter(i => i.dataset.defindex === index.key || Object.hasOwn(METAL_SCRAP_VALUE, i.dataset.defindex))
            .map(i => {
                return {
                    element: i,
                    defindex: i.dataset.defindex,
                    value: METAL_SCRAP_VALUE[i.dataset.defindex] ?? 0
                }
            });
        return this.items;
    }

    getMaxCurrencies() {
        const currencies = {
            keys: 0,
            ref: 0,
            rec: 0,
            scrap: 0
        };

        this.items.forEach(i => {
            switch(i.defindex) {
                case index.key:
                    currencies.keys++;
                    break;
                case index.ref:
                    currencies.ref++;
                    break;
                case index.rec:
                    currencies.rec++;
                    break;
                case index.scrap:
                    currencies.scrap++;
                    break;
                default: break;
            }
        })
        return currencies;
    }

    clearSelection() {
        // internal method rahh
        ScrapTF.Inventory.RemoveAll();
    }

    _selectKeys(keys) {
        const keysElem = this.items.filter(i => i.defindex === index.key);
        // Never select more than the page allows at once, and never more keys than
        // are actually left in the grid.
        const budget = Math.max(0, this.selectionCap - this.selectedCount);
        const selectAmount = Math.min(keys, keysElem.length, budget);
        let selected = 0;

        for (let i = 0; i < selectAmount; i++) {
            const e = keysElem[i];
            if (!e) break;
            e.element.click();
            selected++;
        }

        this.updateItems();
        return selected;
    }

    // Works out which metal pieces would be taken for the requested amount.
    _composeMetals(refined) {
        const rawScrap = MetalConverter.toScrapFromString(refined);
        // A request that is not a whole number of scrap can never be composed exactly.
        const wholeScrap = Math.abs(rawScrap - Math.round(rawScrap)) < 1e-9;
        let remaining = wholeScrap ? Math.round(rawScrap) : Math.floor(rawScrap);
        const requested = remaining;
        const chosen = [];

        const items = [...this.items]
            .filter(item => item.value > 0)
            .sort((a, b) => b.value - a.value);

        for (const item of items) {
            if (remaining <= 0) break;
            if (item.value <= remaining) {
                chosen.push(item);
                remaining -= item.value;
            }
        }

        return {
            chosen,
            requested,
            smallestScrap: items.length ? items[items.length - 1].value : 0,
            totalScrap: chosen.reduce((sum, item) => sum + item.value, 0),
            exact: wholeScrap && remaining <= 0
        };
    }

    _selectRefined(refined) {
        const plan = this._composeMetals(refined);
        let budget = Math.max(0, this.selectionCap - this.selectedCount);
        const chosen = plan.chosen.slice(0, budget);

        chosen.forEach(i => i.element.click());

        return {
            requested: plan.requested,
            totalScrap: chosen.reduce((sum, item) => sum + item.value, 0),
            exact: plan.exact && chosen.length === plan.chosen.length
        };
    }
}

class HTMLController {
    static async pulse(e, initBorderStyle = 'none') {
        if (!e) return;
        const originalBorder = e.style.border || initBorderStyle;
        async function singlePulse() {
            return new Promise(resolve => {
                let opacity = 1;
                const interval = setInterval(() => {
                    e.style.border = `2px solid rgba(255, 100, 100, ${opacity})`;
                    opacity -= 0.1;

                    if (opacity <= 0) {
                        clearInterval(interval);
                        e.style.border = originalBorder;
                        resolve();
                    }
                }, 100);
            });
        }
        await singlePulse();
        await new Promise(resolve => setTimeout(resolve, 400));
        await singlePulse();
    }
}

class MetalConverter {
    static getFloatValue(currencies) {
        return MetalConverter.toRef(MetalConverter.toScrap(currencies))
    }

    static toScrap(currencies) {
        const {keys, ...metals} = currencies;
        const {ref = 0, rec = 0, scrap = 0} = metals;
        return ref * 9 + rec * 3 + scrap;
    }

    static toRef(scrap) {
        const scrapEnd = scrap % 9 * 0.11;
        const refs = Math.floor(scrap / 9);
        return refs + scrapEnd;
    }


    static toScrapFromString(ref) {
        const scrapAmount = ref % 1 / 0.11;
        const refsToScrap = (ref - ref % 1) * 9;
        return MetalConverter.toScrap({scrap: scrapAmount + refsToScrap});
    }

}


/////////////////APPLICATION///////////////////////////////

class App {
    init() {
        const path = this._currentPath();
        const auctionMatch = path.match(/^\/auctions(?:\/([^/]+))?$/);

        if (auctionMatch) {
            const segment = auctionMatch[1];
            // /auctions and /auctions/<page number> are the list, /auctions/<id> is a
            // single auction. The remaining /auctions/* pages have no item grid.
            if (!segment || /^\d+$/.test(segment)) {
                console.log('Initializing auctions page');
                this.initAuctionsPage();
                return;
            }
            if (!AUCTION_SUBPAGES.includes(segment.toLowerCase())) {
                console.log('Initializing specific auction page');
                this.initSpecificAuctionView();
                return;
            }
            console.log(`[ScrapAuctions+] Nothing to do on ${path}`);
            return;
        }

        if (path === '/inventory') {
            console.log('Initializing inventory page');
            this.initInventoryView();
            return;
        }

        if (path === '/deposit') {
            console.log('Initializing deposit page');
            this.initDepositView();
            return;
        }

        console.log(`[ScrapAuctions+] Nothing to do on ${path}`);
    }

    _currentPath() {
        const path = window.location.pathname.replace(/\/+$/, '');
        return path === '' ? '/' : path;
    }

    initAuctionsPage() {
        this.globalEvents = new EventBus();
        this.initLogger();
        this.initFilters();
        this.initAuctionsController();
        this.initBlockController();
        this.initTitleChange();
        this.initUsersUI();
        this.initItemsUI();
        this.globalEvents.emit('log', 'App initialized');
    }

    initSpecificAuctionView() {
        this.initSpecificItemsUI();
        new SelectionUI(PAGE_CONFIGS.auction).init();
    }

    initInventoryView() {
        new SelectionUI(PAGE_CONFIGS.inventory).init();
    }

    initDepositView() {
        new SelectionUI(PAGE_CONFIGS.deposit).init();
    }

    initLogger() {
        const logger = new Logger();
        this.globalEvents.subscribe(logger);
        this.globalEvents.emit('log', 'Logger initialized');
    }

    initAuctionsController() {
        const auctionsController = new AuctionsController(this.globalEvents);
        auctionsController.getAuctions();
        this.auctionsController = auctionsController;
        const auctionsUiController = new AuctionsUIController(this.globalEvents, auctionsController);
        this.globalEvents.subscribe(auctionsUiController);
        this.globalEvents.emit('log', 'Auctions initialized');
        this.globalEvents.emit('debug', auctionsController);
    };

    initTitleChange() {
        document.title = `Auctions+ | Page ${Utils.checkCurrentPage()} | v${GM_info.script.version}`;
        this.globalEvents.emit('log', 'Title changed')
    };

    initBlockController() {
        const blocklistController = new BlocklistController(this.globalEvents);
        const blocklistUI = new BlockListUI(this.globalEvents, blocklistController);
        blocklistUI.initModal();
        this.globalEvents.subscribe(blocklistController);
        this.globalEvents.subscribe(blocklistUI);
    }

    initUsersUI() {
        this.auctionsController.auctions.forEach(auction => {
            const userElement = auction.element.querySelector(SELECTORS.USER);
            if (userElement && auction.user) {
                const userUI = new UserUI(this.globalEvents, auction.user, userElement);
                userUI.addBlockButton();
            }
        });
    }

    initItemsUI() {
        const itemsUIController = new ItemsUIController();
        itemsUIController.addSelectionUI();
        this.auctionsController.auctions.forEach(a => {
            a.items.forEach(i => {
                const item = new ItemUI(i).initializeTooltip();
                itemsUIController.addItem(item);
                if (DEBUG.ITEMS.UNUSUAL_ONLY) return i.quality === 5 && item.addButtons();
                return item.addButtons();
            })
        })
    }

    initSpecificItemsUI() {
        [...document.querySelectorAll(SELECTORS.ITEM)].forEach(ie => {
            const item = new Item(ie);
            const itemUI = new ItemUI(item).initializeTooltip().addButtons();
        })
    }

    initFilters() {
        new FiltersUI(this.globalEvents).createUI();
    }
}

//////////////////UTILS//////////////////////////////////////////////

class Utils {
    static get randomEmoji() {
        const length = EMOJI_LIST.length;
        const index = Math.round(Math.random() * length);
        return EMOJI_LIST[index]
    }

    static get randomColor() {
        const r = Math.round(Math.random() * (255 - MIN_COLOR) + MIN_COLOR);
        const g = Math.round(Math.random() * (255 - MIN_COLOR) + MIN_COLOR);
        const b = Math.round(Math.random() * (255 - MIN_COLOR) + MIN_COLOR);

        return `rgb(${r}, ${g}, ${b})`
    }

    static omitProp(object, property = 'element') {
        let finalObject = {...object};
        delete finalObject[property];
        return finalObject
    }

    static changeHiddenCounter(count) {
        const title = document.querySelector(SELECTORS.BLOCKLIST_PANEL);
        if (count === 0) {
            title.innerText = 'Public auctions';
            return;
        }
        title.innerText = `Public auctions | ${count} auction${count === 1 ? '' : 's'} hidden`;
    }

    static checkCurrentPage() {
        const currentPageURL = window.location.href;
        const match = currentPageURL.match(/auctions\/(\d+)/);
        if (!match) return 1;
        return match[1];
    }

    static makeSKU(item) {
        const defaultTemplate = ({defindex, quality, craftable = true}) =>
        `${defindex};${quality}${craftable ? '' : ';uncraftable'}`;

        const skinTemplate = ({defindex, quality, wear, paintKit}) =>
        `${defindex};${quality};w${wear};pk${paintKit}`;

        const unuSkinTemplate = ({defindex, quality, priceIndex, wear, paintKit, isStrange}) =>
        `${defindex};15;u${priceIndex};w${wear};pk${paintKit}${isStrange ? ';strange' : ''}`;

        const unusualTemplate = ({defindex, quality, priceIndex}) =>
        `${defindex};${quality};u${priceIndex}`;

        const hasKillstreak = item.killstreakTier !== undefined;
        const killstreakSuffix = hasKillstreak ? `;kt-${item.killstreakTier}` : '';



        if (item.wear !== undefined && item.paintKit !== undefined) {
            let sku = item.priceIndex !== undefined ? unuSkinTemplate(item) : skinTemplate(item);
            if (hasKillstreak) {
                sku += killstreakSuffix;
            }
            return sku;
        }
        else if (item.priceIndex !== undefined) {
            let sku = unusualTemplate(item);
            if (hasKillstreak) {
                sku += killstreakSuffix;
            }
            return sku;
        }
        else {
            let sku = defaultTemplate(item);
            if (hasKillstreak) {
                sku += killstreakSuffix;
            }
            return sku;
        }
    }
}

function $(type) {
    return document.createElement(type)
}

///////////////////////////////////////////////////////////////////////

new App().init();

/////////////////////TESTS///////////////////////////////////


