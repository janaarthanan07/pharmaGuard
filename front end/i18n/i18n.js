// Centralized i18n Engine for INTERACTX
(function () {
    const STORAGE_KEY = 'interactx.uiLang';
    window.INTERACTX_TRANSLATIONS = window.INTERACTX_TRANSLATIONS || {};

    const LANGUAGES = [
        // Indian Languages
        { code: 'en', iso: 'EN', name: 'English', nativeName: 'English', group: 'indian', dir: 'ltr' },
        { code: 'ta', iso: 'TA', name: 'Tamil', nativeName: 'தமிழ்', group: 'indian', dir: 'ltr' },
        { code: 'hi', iso: 'HI', name: 'Hindi', nativeName: 'हिन्दी', group: 'indian', dir: 'ltr' },
        { code: 'te', iso: 'TE', name: 'Telugu', nativeName: 'తెలుగు', group: 'indian', dir: 'ltr' },
        { code: 'kn', iso: 'KN', name: 'Kannada', nativeName: 'ಕನ್ನಡ', group: 'indian', dir: 'ltr' },
        { code: 'ml', iso: 'ML', name: 'Malayalam', nativeName: 'മലയാളം', group: 'indian', dir: 'ltr' },
        { code: 'bn', iso: 'BN', name: 'Bengali', nativeName: 'বাংলা', group: 'indian', dir: 'ltr' },
        { code: 'mr', iso: 'MR', name: 'Marathi', nativeName: 'मराठी', group: 'indian', dir: 'ltr' },
        { code: 'gu', iso: 'GU', name: 'Gujarati', nativeName: 'ગુજરાતી', group: 'indian', dir: 'ltr' },
        { code: 'pa', iso: 'PA', name: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ', group: 'indian', dir: 'ltr' },
        { code: 'ur', iso: 'UR', name: 'Urdu', nativeName: 'اردو', group: 'indian', dir: 'rtl' },
        { code: 'or', iso: 'OR', name: 'Odia', nativeName: 'ଓଡ଼ିଆ', group: 'indian', dir: 'ltr' },
        { code: 'as', iso: 'AS', name: 'Assamese', nativeName: 'অসমীয়া', group: 'indian', dir: 'ltr' },
        // International Languages
        { code: 'es', iso: 'ES', name: 'Spanish', nativeName: 'Español', group: 'international', dir: 'ltr' },
        { code: 'fr', iso: 'FR', name: 'French', nativeName: 'Français', group: 'international', dir: 'ltr' },
        { code: 'de', iso: 'DE', name: 'German', nativeName: 'Deutsch', group: 'international', dir: 'ltr' },
        { code: 'zh', iso: 'ZH', name: 'Chinese (Simplified)', nativeName: '简体中文', group: 'international', dir: 'ltr' },
        { code: 'ja', iso: 'JA', name: 'Japanese', nativeName: '日本語', group: 'international', dir: 'ltr' },
        { code: 'ko', iso: 'KO', name: 'Korean', nativeName: '한국어', group: 'international', dir: 'ltr' },
        { code: 'ar', iso: 'AR', name: 'Arabic', nativeName: 'العربية', group: 'international', dir: 'rtl' },
        { code: 'pt', iso: 'PT', name: 'Portuguese', nativeName: 'Português', group: 'international', dir: 'ltr' }
    ];

    const listeners = [];
    let currentCode = 'en';

    function getMeta(code) {
        return LANGUAGES.find(l => l.code === code) || LANGUAGES[0];
    }

    function t(key, vars = {}) {
        const dict = window.INTERACTX_TRANSLATIONS[currentCode] || {};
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

        const currentLabel = document.getElementById('lang-current-label');
        if (currentLabel) {
            currentLabel.textContent = `${meta.nativeName} (${meta.iso})`;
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
                left.textContent = lang.nativeName;

                const right = document.createElement('span');
                right.className = 'lang-option-code';
                right.textContent = lang.iso;

                btn.append(left, right);
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    setLanguage(lang.code);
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

    function setLanguage(code) {
        const meta = getMeta(code);
        currentCode = meta.code;
        try {
            localStorage.setItem(STORAGE_KEY, currentCode);
        } catch (_err) {}
        applyTranslations();
        listeners.forEach(fn => {
            try { fn(meta); } catch (_err) {}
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
        getLanguage: () => currentCode,
        getLanguageMeta: () => getMeta(currentCode),
        applyTranslations,
        onChange: (fn) => { if (typeof fn === 'function') listeners.push(fn); }
    };
})();
