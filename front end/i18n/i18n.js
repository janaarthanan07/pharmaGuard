// Centralized i18n Engine for INTERACTX
(function () {
    const STORAGE_KEY = 'interactx.uiLang';
    window.INTERACTX_TRANSLATIONS = window.INTERACTX_TRANSLATIONS || {};

    const LANGUAGES = [
        // Major Indian Languages (13)
        { code: 'en', dictKey: 'en', name: 'English', nativeName: 'English', group: 'indian', dir: 'ltr' },
        { code: 'ta', dictKey: 'ta', name: 'Tamil', nativeName: 'தமிழ்', group: 'indian', dir: 'ltr' },
        { code: 'hi', dictKey: 'hi', name: 'Hindi', nativeName: 'हिन्दी', group: 'indian', dir: 'ltr' },
        { code: 'te', dictKey: 'te', name: 'Telugu', nativeName: 'తెలుగు', group: 'indian', dir: 'ltr' },
        { code: 'ml', dictKey: 'ml', name: 'Malayalam', nativeName: 'മലയാളം', group: 'indian', dir: 'ltr' },
        { code: 'kn', dictKey: 'kn', name: 'Kannada', nativeName: 'ಕನ್ನಡ', group: 'indian', dir: 'ltr' },
        { code: 'bn', dictKey: 'bn', name: 'Bengali', nativeName: 'বাংলা', group: 'indian', dir: 'ltr' },
        { code: 'mr', dictKey: 'mr', name: 'Marathi', nativeName: 'मराठी', group: 'indian', dir: 'ltr' },
        { code: 'gu', dictKey: 'gu', name: 'Gujarati', nativeName: 'ગુજરાતી', group: 'indian', dir: 'ltr' },
        { code: 'pa', dictKey: 'pa', name: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ', group: 'indian', dir: 'ltr' },
        { code: 'ur', dictKey: 'ur', name: 'Urdu', nativeName: 'اردو', group: 'indian', dir: 'rtl' },
        { code: 'or', dictKey: 'or', name: 'Odia', nativeName: 'ଓଡ଼ିଆ', group: 'indian', dir: 'ltr' },
        { code: 'as', dictKey: 'as', name: 'Assamese', nativeName: 'অসমীয়া', group: 'indian', dir: 'ltr' },
        // Important International Languages (7)
        { code: 'es', dictKey: 'es', name: 'Spanish', nativeName: 'Español', group: 'international', dir: 'ltr' },
        { code: 'fr', dictKey: 'fr', name: 'French', nativeName: 'Français', group: 'international', dir: 'ltr' },
        { code: 'de', dictKey: 'de', name: 'German', nativeName: 'Deutsch', group: 'international', dir: 'ltr' },
        { code: 'zh-CN', dictKey: 'zh', name: 'Chinese (Simplified)', nativeName: '简体中文', group: 'international', dir: 'ltr' },
        { code: 'ja', dictKey: 'ja', name: 'Japanese', nativeName: '日本語', group: 'international', dir: 'ltr' },
        { code: 'ko', dictKey: 'ko', name: 'Korean', nativeName: '한국어', group: 'international', dir: 'ltr' },
        { code: 'ar', dictKey: 'ar', name: 'Arabic', nativeName: 'العربية', group: 'international', dir: 'rtl' }
    ];

    const listeners = [];
    let currentCode = 'en';

    function normalizeCode(code) {
        if (!code || typeof code !== 'string') return 'en';
        const trimmed = code.trim();
        if (trimmed === 'zh' || trimmed.toLowerCase() === 'zh-cn') return 'zh-CN';
        const found = LANGUAGES.find(l => l.code.toLowerCase() === trimmed.toLowerCase());
        return found ? found.code : 'en';
    }

    function getMeta(code) {
        const normalized = normalizeCode(code);
        return LANGUAGES.find(l => l.code === normalized) || LANGUAGES[0];
    }

    function t(key, vars = {}) {
        const meta = getMeta(currentCode);
        const dict = window.INTERACTX_TRANSLATIONS[meta.dictKey] || {};
        const fallback = window.INTERACTX_TRANSLATIONS.en || {};
        let str = dict[key] !== undefined ? dict[key] : (fallback[key] !== undefined ? fallback[key] : key);
        Object.keys(vars).forEach(k => {
            str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(vars[k]));
        });
        return str;
    }

    function applyTranslations() {
        const meta = getMeta(currentCode);
        document.documentElement.lang = meta.code;
        document.documentElement.dir = meta.dir;

        document.querySelectorAll('[data-i18n]').forEach(el => {
            const key = el.getAttribute('data-i18n');
            if (key) el.textContent = t(key);
        });
        document.querySelectorAll('[data-i18n-html]').forEach(el => {
            const key = el.getAttribute('data-i18n-html');
            if (key) el.innerHTML = t(key);
        });
        document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            const key = el.getAttribute('data-i18n-placeholder');
            if (key) el.setAttribute('placeholder', t(key));
        });
        document.querySelectorAll('[data-i18n-title]').forEach(el => {
            const key = el.getAttribute('data-i18n-title');
            if (key) el.setAttribute('title', t(key));
        });
        document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
            const key = el.getAttribute('data-i18n-aria-label');
            if (key) el.setAttribute('aria-label', t(key));
        });

        const currentLabel = document.getElementById('lang-current-label');
        if (currentLabel) {
            currentLabel.textContent = `${meta.nativeName} – ${meta.code}`;
        }

        document.querySelectorAll('.lang-option-btn').forEach(btn => {
            const isActive = btn.getAttribute('data-lang') === meta.code;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        });
    }

    function buildSelectorMenu() {
        const menu = document.getElementById('lang-dropdown-menu');
        if (!menu) return;
        menu.replaceChildren();

        const appendGroup = (titleKey, groupName) => {
            const header = document.createElement('div');
            header.className = 'lang-group-header';
            header.setAttribute('data-i18n', titleKey);
            header.textContent = t(titleKey);
            menu.appendChild(header);

            LANGUAGES.filter(l => l.group === groupName).forEach(lang => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'lang-option-btn';
                btn.setAttribute('data-lang', lang.code);
                btn.setAttribute('role', 'option');

                const left = document.createElement('span');
                left.className = 'lang-option-name';
                left.textContent = lang.name === lang.nativeName
                    ? lang.nativeName
                    : `${lang.nativeName} (${lang.name})`;

                const right = document.createElement('span');
                right.className = 'lang-option-code';
                right.textContent = lang.code;

                btn.append(left, right);
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    setLanguage(lang.code, { source: 'user' });
                    closeDropdown();
                });
                menu.appendChild(btn);
            });
        };

        appendGroup('lang.groupIndian', 'indian');
        appendGroup('lang.groupInternational', 'international');
    }

    function closeDropdown() {
        const wrapper = document.getElementById('lang-switcher');
        const btn = document.getElementById('lang-switcher-btn');
        if (wrapper) wrapper.classList.remove('open');
        if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function toggleDropdown(e) {
        if (e) e.stopPropagation();
        const wrapper = document.getElementById('lang-switcher');
        const btn = document.getElementById('lang-switcher-btn');
        if (!wrapper) return;
        const willOpen = !wrapper.classList.contains('open');
        wrapper.classList.toggle('open', willOpen);
        if (btn) btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    }

    function setLanguage(code, options = {}) {
        const meta = getMeta(code);
        currentCode = meta.code;
        try {
            localStorage.setItem(STORAGE_KEY, currentCode);
        } catch (_err) {}
        applyTranslations();
        listeners.forEach(fn => {
            try { fn(meta, options); } catch (_err) {}
        });
    }

    function init() {
        let saved = 'en';
        try {
            saved = localStorage.getItem(STORAGE_KEY) || 'en';
        } catch (_err) {}
        currentCode = getMeta(saved).code;

        buildSelectorMenu();
        const btn = document.getElementById('lang-switcher-btn');
        if (btn) btn.addEventListener('click', toggleDropdown);
        document.addEventListener('click', (e) => {
            const wrapper = document.getElementById('lang-switcher');
            if (wrapper && !wrapper.contains(e.target)) closeDropdown();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') closeDropdown();
        });

        applyTranslations();
    }

    window.I18N = {
        LANGUAGES,
        init,
        t,
        setLanguage,
        normalizeCode,
        getLanguage: () => currentCode,
        getLanguageMeta: () => getMeta(currentCode),
        applyTranslations,
        onChange: (fn) => { if (typeof fn === 'function') listeners.push(fn); }
    };
})();
