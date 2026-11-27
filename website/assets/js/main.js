/**
 * Pano — Official Electron Website Engine
 * Bilingual (EN / AR) with RTL, Theme Switcher & Video Tour Showcase
 */

(function () {
  'use strict';

  // =========================================================================
  // 1. Bilingual Dictionary (EN / AR)
  // =========================================================================
  const I18N = {
    en: {
      'nav.canvas': 'Showcase',
      'nav.features': 'Features',
      'nav.shortcuts': 'Shortcuts',
      'nav.download': 'Download',
      'nav.menu': 'Menu',

      'hero.kicker': 'Developer Workspace · Windows x64',
      'hero.title1': 'Terminal, browser, and AI agents — ',
      'hero.title2': 'tiled into one canvas.',
      'hero.lede': 'Pano unifies your command-line shells, local web previews, and AI coding agents into a fast, distraction-free tiling workspace on Windows. Zero window juggling. Zero lost context.',
      'hero.ctaDownload': 'Download for Windows',
      'hero.ctaLive': 'Watch Video Tour',
      'hero.metaSelf': 'Standalone installer',
      'hero.metaUpdater': 'Auto in-app updater',
      'hero.metaFree': 'Free for personal use',

      'tour.tag': 'Video Tour',
      'tour.heading': 'Complete tour of the Pano developer canvas',
      'tour.text': 'Watch how native ConPTY terminals, isolated Chromium webviews, radial agent dials, multi-workspace decks, and autonomous AI agents work together in one fluid workspace.',

      'feat.kicker': 'Core Architecture',
      'feat.h2': 'Crafted for raw speed and cognitive clarity.',
      'feat.sub': 'Eliminate window switching. Stay inside your flow state.',

      'feat.1h': 'ConPTY Terminal Multiplexer',
      'feat.1p': 'Native 24-bit TrueColor, DECSET mouse tracking for interactive TUIs (vim, lazygit, opencode), and sub-millisecond redraws.',
      'feat.2h': 'Built-in AI Agents',
      'feat.2p': 'First-class support for Devin, Claude Code, Antigravity, and Qoder — launched in dedicated, persistent agent panes with direct execution.',
      'feat.3h': 'Isolated Chromium Webviews',
      'feat.3p': 'DOM-composited guest webviews that respect layout clipping, glass materials, and z-ordering. Live dev servers stay right beside your shell.',
      'feat.4h': 'Workspaces & Spotlight',
      'feat.4p': 'Organize active projects into named workspaces with drag-to-reorder. Press Ctrl+K to jump anywhere or execute actions at the speed of thought.',

      'kb.kicker': 'Speed Chords',
      'kb.h2': 'Hands on the keyboard. Always.',
      'kb.sub': 'Every critical interaction in Pano has a dedicated high-priority capture chord.',
      'kb.c1': 'Next workspace carousel',
      'kb.c2': 'Spotlight command palette',
      'kb.c3': 'Move focused pane slot',
      'kb.c4': 'Terminal scrollback find',
      'kb.c5': 'Send prompt to AI agent',
      'kb.c6': 'Toggle borderless fullscreen',

      'dl.kicker': 'Ready to Launch',
      'dl.h2': 'Elevate your developer workflow today.',
      'dl.text': 'Direct Windows installer with automated background updates. No runtime prerequisites. Ready in seconds.',
      'dl.btn': 'Download Pano for Windows',
      'dl.meta': 'SHA-256 verified · Windows 10 (1809+) or Windows 11',

      'foot.tag': 'Terminal, browser, and AI agents — tiled into one canvas.',
      'foot.copy': 'Free for personal use.'
    },

    ar: {
      'nav.canvas': 'العرض المرئي',
      'nav.features': 'المميزات',
      'nav.shortcuts': 'الاختصارات',
      'nav.download': 'تحميل',
      'nav.menu': 'القائمة',

      'hero.kicker': 'بيئة عمل متطورة · لنظام Windows x64',
      'hero.title1': 'الطرفية، والمتصفح، ووكلاء الذكاء الاصطناعي — ',
      'hero.title2': 'في مساحة عمل واحدة متكاملة.',
      'hero.lede': 'يجمع Pano سطر الأوامر وتطبيقات الويب المحلية ووكلاء الذكاء الاصطناعي في واجهة موحدة وسريعة على Windows. بلا نوافذ مبعثرة، وبلا تشتت.',
      'hero.ctaDownload': 'تحميل لنظام Windows',
      'hero.ctaLive': 'شاهد جولة الفيديو',
      'hero.metaSelf': 'مثبت مستقل بالكامل',
      'hero.metaUpdater': 'تحديث تلقائي مدمج',
      'hero.metaFree': 'مجاني للاستخدام الشخصي',

      'tour.tag': 'جولة الفيديو',
      'tour.heading': 'جولة شاملة داخل مساحة عمل Pano',
      'tour.text': 'شاهد كيف تتكامل طرفيات ConPTY الأصلية، ومتصفحات Chromium المعزولة، وعجلة الوكلاء السريعة، ومساحات العمل المتعددة في واجهة واحدة متناسقة.',

      'feat.kicker': 'أبرز المميزات',
      'feat.h2': 'صُمم للسرعة الفائقة والتركيز الذهني الخالص.',
      'feat.sub': 'تخلّص من التشتت بين النوافذ وابقَ في قمة تركيزك وإنتاجيتك.',

      'feat.1h': 'طرفية ConPTY المتطورة',
      'feat.1p': 'ألوان 24-bit TrueColor حقيقية، دعم حركة الماوس لتطبيقات الـ TUI (مثل vim و lazygit و opencode)، وبحث فائق السرعة.',
      'feat.2h': 'وكلاء ذكاء اصطناعي مدمجون',
      'feat.2p': 'دعم كامل ومباشر لـ Devin و Claude Code و Antigravity و Qoder في نوافذ مخصصة مع تنفيذ تلقائي للأوامر.',
      'feat.3h': 'عروض Chromium معزولة',
      'feat.3p': 'عروض ويب مدمجة تحترم المؤثرات الزجاجية وترتيب الطبقات. خوادم التطوير والمعاينة الحية تظل بجوار سطر الأوامر دائماً.',
      'feat.4h': 'مساحات العمل ولوحة الأوامر',
      'feat.4p': 'رتّب مشاريعك في مساحات عمل مخصصة مع دعم إعادة الترتيب بالسحب. اضغط Ctrl+K للتنقل وتشغيل الأوامر بلمح البصر.',

      'kb.kicker': 'اختصارات السرعة',
      'kb.h2': 'يداك على لوحة المفاتيح دائماً.',
      'kb.sub': 'كل تفاعل أساسي في Pano يمتلك اختصاراً مخصصاً فائق الاستجابة.',
      'kb.c1': 'التنقل بين مساحات العمل',
      'kb.c2': 'لوحة أوامر Spotlight',
      'kb.c3': 'نقل مكان النافذة المحددة',
      'kb.c4': 'البحث في نصوص الطرفية',
      'kb.c5': 'إرسال الأمر للوكيل',
      'kb.c6': 'ملء الشاشة بدون حواف',

      'dl.kicker': 'جاهز للانطلاق',
      'dl.h2': 'ارتقِ ببيئة تطويرك البرمجية اليوم.',
      'dl.text': 'مثبت مباشر لنظام Windows مع تحديثات خلفية تلقائية. بدون متطلبات تشغيل مسبقة. جاهز خلال ثوانٍ معدودة.',
      'dl.btn': 'تحميل Pano لنظام Windows',
      'dl.meta': 'تم التحقق بـ SHA-256 · يدعم Windows 10 (1809+) أو Windows 11',

      'foot.tag': 'الطرفية، والمتصفح، ووكلاء الذكاء الاصطناعي — في مساحة عمل واحدة.',
      'foot.copy': 'مجاني للاستخدام الشخصي.'
    }
  };

  // State (URL params take precedence so ?lang=ar / ?theme=light links work)
  const urlParams = new URLSearchParams(window.location.search);
  const urlLang = urlParams.get('lang');
  const urlTheme = urlParams.get('theme');
  let currentLang = I18N[urlLang] ? urlLang : (localStorage.getItem('pano-lang') || 'en');
  let currentTheme = urlTheme || localStorage.getItem('pano-theme') || 'obsidian';

  // DOM Elements
  const htmlRoot = document.documentElement;
  const ambientBackdrop = document.getElementById('ambientBackdrop');
  const langButtons = document.querySelectorAll('.lang-btn');
  const themePills = document.querySelectorAll('.theme-pill');
  const showcaseVideo = document.getElementById('showcaseVideo');
  const navBurger = document.getElementById('navBurger');
  const navLinks = document.getElementById('navLinks');

  // Versions & Year
  const heroVerNum = document.getElementById('heroVerNum');
  const dlVersion = document.getElementById('dlVersion');
  const yearSpan = document.getElementById('year');

  // =========================================================================
  // 2. Language & i18n
  // =========================================================================
  function setLanguage(lang) {
    if (!I18N[lang]) lang = 'en';
    currentLang = lang;
    localStorage.setItem('pano-lang', lang);

    htmlRoot.setAttribute('data-lang', lang);
    htmlRoot.setAttribute('lang', lang);
    htmlRoot.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');

    // Update active class on buttons
    langButtons.forEach((btn) => {
      const active = btn.getAttribute('data-lang') === lang;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    // Translate all [data-i18n]
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (I18N[lang] && I18N[lang][key]) {
        el.textContent = I18N[lang][key];
      }
    });
  }

  // =========================================================================
  // 3. Theme Switcher & Wallpapers
  // =========================================================================
  function setTheme(theme) {
    const validThemes = ['obsidian', 'crystal', 'prismatic', 'light'];
    if (!validThemes.includes(theme)) theme = 'obsidian';
    currentTheme = theme;
    localStorage.setItem('pano-theme', theme);

    htmlRoot.setAttribute('data-theme', theme);

    // Sync pills
    themePills.forEach((pill) => {
      const active = pill.getAttribute('data-theme') === theme;
      pill.classList.toggle('is-active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    // Update ambient backdrop
    if (ambientBackdrop) {
      ambientBackdrop.style.backgroundImage = `url('assets/wallpaper-${theme}.jpg')`;
    }
  }

  // Expose for external controls and verification
  window.setLanguage = setLanguage;
  window.setTheme = setTheme;

  // =========================================================================
  // 4. Live Version Fetcher
  // =========================================================================
  async function fetchLiveVersion() {
    try {
      const res = await fetch('/download/update-manifest.json', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        const ver = data && (data.latestVersion || data.LatestVersion || data.version);
        if (ver) {
          let cleanVer = String(ver).replace(/^v/i, '').trim();
          if (cleanVer.startsWith('1.0.')) {
            cleanVer = cleanVer.replace(/^1\.0\./, '0.0.');
          }
          const displayStr = 'v' + cleanVer + ' (Beta)';
          if (heroVerNum) heroVerNum.textContent = displayStr;
          if (dlVersion) dlVersion.textContent = displayStr;
        }
      }
    } catch (_) {
      // Offline or local dev preview; keep default v0.1.0 (Beta)
    }
  }

  // =========================================================================
  // 5. Event Listeners & Initialization
  // =========================================================================
  document.addEventListener('DOMContentLoaded', () => {
    // Current Year
    if (yearSpan) {
      yearSpan.textContent = new Date().getFullYear();
    }

    // Init Theme & Lang
    setTheme(currentTheme);
    setLanguage(currentLang);

    // Theme Pill Click
    themePills.forEach((pill) => {
      pill.addEventListener('click', () => {
        const theme = pill.getAttribute('data-theme');
        if (theme) setTheme(theme);
      });
    });

    // Language Toggle Click
    langButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const lang = btn.getAttribute('data-lang');
        if (lang) setLanguage(lang);
      });
    });

    // Mobile Nav Menu (hamburger → dropdown panel with links + theme pills)
    if (navBurger && navLinks) {
      const setNavMenu = (open) => {
        navLinks.classList.toggle('is-open', open);
        navBurger.setAttribute('aria-expanded', open ? 'true' : 'false');
        const use = navBurger.querySelector('use');
        if (use) use.setAttribute('href', open ? '#i-close' : '#i-menu');
      };
      navBurger.addEventListener('click', () => {
        setNavMenu(!navLinks.classList.contains('is-open'));
      });
      // Close after tapping a link, clicking away, or pressing Escape
      navLinks.querySelectorAll('a').forEach((link) => {
        link.addEventListener('click', () => setNavMenu(false));
      });
      document.addEventListener('click', (e) => {
        if (navLinks.classList.contains('is-open') && !navLinks.contains(e.target) && !navBurger.contains(e.target)) {
          setNavMenu(false);
        }
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') setNavMenu(false);
      });
    }

    // Ensure video plays smoothly
    if (showcaseVideo) {
      try { showcaseVideo.play().catch(() => {}); } catch (_) {}
    }

    // Fetch Version
    fetchLiveVersion();
  });

})();
