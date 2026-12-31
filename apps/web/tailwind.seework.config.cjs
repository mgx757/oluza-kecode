/**
 * Tailwind لواجهة SeeWork بس: نفس إعدادات تصميم Stitch (docs/seework-design/stitch) حرفياً،
 * عشان ملفات src/seework تنقل markup التصميم كما هو.
 * - important: ".sw-root": كل الأدوات محصورة داخل جذر SeeWork، فالثيمات القديمة ما تتأثر.
 * - بدون preflight (base): بدله إعادة ضبط محصورة في src/seework/seework.css.
 * - dark: = الوضع الداكن في SeeWork (الجذر بدون data-theme="light").
 */
/**
 * كل لون متغيّر بقيمة احتياطية هي لون SeeWork نفسه: ARTK1 وSeeWork ما يعرّفون المتغيّر فيبقون مثل ما هم،
 * وARTK2 وARTK3 يعرّفونه في ملفاتهم (artk2.css وartk3.css) كثلاثي "R G B". نفس الفكرة للزوايا والخطوط.
 */
const token = (name, hex) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(var(--sw-${name}, ${n >> 16} ${(n >> 8) & 255} ${n & 255}) / <alpha-value>)`;
};

/** @type {import('tailwindcss').Config} */
module.exports = {
  // ملفات SeeWork، ومكوّنات مشتركة فيها فرع SeeWork (useSeework)
  content: ["./src/seework/**/*.{ts,tsx}", "./src/Chat.tsx", "./src/PlanCard.tsx", "./src/Delegation.tsx", "./src/App.tsx", "./src/Composer.tsx", "./src/EngineModelPicker.tsx", "./src/ApprovalModeUi.tsx", "./src/TerminalPanel.tsx"],
  important: ".sw-root",
  darkMode: ["variant", ':root:not([data-theme="light"]) &'],
  corePlugins: { preflight: false },
theme: {
    extend: {
      colors: {
        'success': token('success', '#22C55E'),
        'on-success': token('on-success', '#052E16'),
        'success-container': token('success-container', '#142E1F'),
        'on-success-container': token('on-success-container', '#86EFAC'),
        'warning': token('warning', '#F59E0B'),
        'on-warning': token('on-warning', '#451A03'),
        'warning-container': token('warning-container', '#332512'),
        'on-warning-container': token('on-warning-container', '#FCD34D'),
        'light-primary': token('light-primary', '#2C2A28'),
        'light-on-primary': token('light-on-primary', '#F5F4F3'),
        'light-primary-container': token('light-primary-container', '#DAD8D6'),
        'light-on-primary-container': token('light-on-primary-container', '#2C2A28'),
        'light-secondary': token('light-secondary', '#57534E'),
        'light-on-secondary': token('light-on-secondary', '#FFFFFF'),
        'light-secondary-container': token('light-secondary-container', '#E7E5E4'),
        'light-on-secondary-container': token('light-on-secondary-container', '#2C2A28'),
        'light-tertiary': token('light-tertiary', '#78716C'),
        'light-on-tertiary': token('light-on-tertiary', '#FFFFFF'),
        'light-tertiary-container': token('light-tertiary-container', '#F5F5F4'),
        'light-on-tertiary-container': token('light-on-tertiary-container', '#2C2A28'),
        'light-error': token('light-error', '#DC2626'),
        'light-on-error': token('light-on-error', '#FFFFFF'),
        'light-error-container': token('light-error-container', '#FEE2E2'),
        'light-on-error-container': token('light-on-error-container', '#991B1B'),
        'light-background': token('light-background', '#F5F4F3'),
        'light-on-background': token('light-on-background', '#2C2A28'),
        'light-surface': token('light-surface', '#F5F4F3'),
        'light-surface-dim': token('light-surface-dim', '#DAD8D6'),
        'light-surface-bright': token('light-surface-bright', '#FFFFFF'),
        'light-surface-container-lowest': token('light-surface-container-lowest', '#FFFFFF'),
        'light-surface-container-low': token('light-surface-container-low', '#ECEAE8'),
        'light-surface-container': token('light-surface-container', '#DAD8D6'),
        'light-surface-container-high': token('light-surface-container-high', '#CECBC8'),
        'light-surface-container-highest': token('light-surface-container-highest', '#C2BFBC'),
        'light-on-surface': token('light-on-surface', '#2C2A28'),
        'light-surface-variant': token('light-surface-variant', '#E7E5E4'),
        'light-on-surface-variant': token('light-on-surface-variant', '#57534E'),
        'light-outline': token('light-outline', '#78716C'),
        'light-outline-variant': token('light-outline-variant', '#D6D3D1'),
        'light-inverse-surface': token('light-inverse-surface', '#201E1C'),
        'light-inverse-on-surface': token('light-inverse-on-surface', '#EAE8E6'),
        'light-inverse-primary': token('light-inverse-primary', '#EAE8E6'),
        'light-shadow': token('light-shadow', '#000000'),
        'light-scrim': token('light-scrim', '#000000'),
        'dark-primary': token('dark-primary', '#EAE8E6'),
        'dark-on-primary': token('dark-on-primary', '#201E1C'),
        'dark-primary-container': token('dark-primary-container', '#3A3431'),
        'dark-on-primary-container': token('dark-on-primary-container', '#EAE8E6'),
        'dark-secondary': token('dark-secondary', '#A8A29E'),
        'dark-on-secondary': token('dark-on-secondary', '#201E1C'),
        'dark-secondary-container': token('dark-secondary-container', '#302B29'),
        'dark-on-secondary-container': token('dark-on-secondary-container', '#EAE8E6'),
        'dark-tertiary': token('dark-tertiary', '#D6D3D1'),
        'dark-on-tertiary': token('dark-on-tertiary', '#201E1C'),
        'dark-tertiary-container': token('dark-tertiary-container', '#3A3431'),
        'dark-on-tertiary-container': token('dark-on-tertiary-container', '#EAE8E6'),
        'dark-error': token('dark-error', '#F87171'),
        'dark-on-error': token('dark-on-error', '#450A0A'),
        'dark-error-container': token('dark-error-container', '#3B1818'),
        'dark-on-error-container': token('dark-on-error-container', '#FCA5A5'),
        'dark-background': token('dark-background', '#201E1C'),
        'dark-on-background': token('dark-on-background', '#EAE8E6'),
        'dark-surface': token('dark-surface', '#201E1C'),
        'dark-surface-dim': token('dark-surface-dim', '#191716'),
        'dark-surface-bright': token('dark-surface-bright', '#3A3431'),
        'dark-surface-container-lowest': token('dark-surface-container-lowest', '#191716'),
        'dark-surface-container-low': token('dark-surface-container-low', '#272422'),
        'dark-surface-container': token('dark-surface-container', '#302B29'),
        'dark-surface-container-high': token('dark-surface-container-high', '#3A3431'),
        'dark-surface-container-highest': token('dark-surface-container-highest', '#453E3B'),
        'dark-on-surface': token('dark-on-surface', '#EAE8E6'),
        'dark-surface-variant': token('dark-surface-variant', '#302B29'),
        'dark-on-surface-variant': token('dark-on-surface-variant', '#A8A29E'),
        'dark-outline': token('dark-outline', '#78716C'),
        'dark-outline-variant': token('dark-outline-variant', '#3A3431'),
        'dark-inverse-surface': token('dark-inverse-surface', '#EAE8E6'),
        'dark-inverse-on-surface': token('dark-inverse-on-surface', '#201E1C'),
        'dark-inverse-primary': token('dark-inverse-primary', '#2C2A28'),
        'dark-shadow': token('dark-shadow', '#000000'),
        'dark-scrim': token('dark-scrim', '#000000'),
      },
      borderRadius: {
        'sm': 'var(--sw-r-sm, calc(4px * var(--corner, 1)))',
        'DEFAULT': 'var(--sw-r-default, calc(5px * var(--corner, 1)))',
        'md': 'var(--sw-r-md, calc(6px * var(--corner, 1)))',
        'lg': 'var(--sw-r-lg, calc(8px * var(--corner, 1)))',
        'xl': 'var(--sw-r-xl, calc(10px * var(--corner, 1)))',
        // كبسولة لين ارتفاع 56px. الدوائر الحقيقية (النقاط ودوائر الألوان) ثابتة في seework.css
        'full': 'calc(28px * var(--corner, 1))',
      },
      // طبقات z-index من src/tokens.css (z-raised و z-modal…). أرقام Tailwind (z-10…) ممنوعة في المكوّنات
      zIndex: {
        'raised': 'var(--z-raised)',
        'bar': 'var(--z-bar)',
        'popover': 'var(--z-popover)',
        'overlay': 'var(--z-overlay)',
        'sheet': 'var(--z-sheet)',
        'scrim': 'var(--z-scrim)',
        'modal': 'var(--z-modal)',
        'float': 'var(--z-float)',
        'top': 'var(--z-top)',
      },
      spacing: {
        'gutter-xs': '4px',
        'gutter-sm': '8px',
        'gutter-md': '12px',
        'gutter-lg': '16px',
        'gutter-xl': '24px',
        'section': '32px',
        'page-margin': '20px',
      },
      fontFamily: {
        'display': ['var(--sw-font-head, "SeeWork Text")', 'system-ui', 'sans-serif'],
        'headline': ['var(--sw-font-head, "SeeWork Text")', 'system-ui', 'sans-serif'],
        'title': ['var(--sw-font-head, "SeeWork Text")', 'system-ui', 'sans-serif'],
        'body': ['var(--sw-font-body, "SeeWork Text")', 'system-ui', 'sans-serif'],
        'label': ['var(--sw-font-label, "SeeWork Text")', 'system-ui', 'sans-serif'],
        'mono': ['"Red Hat Mono"', 'ui-monospace', 'monospace'],
      },
      fontSize: {
        'display-lg': ['36px', { lineHeight: '44px', letterSpacing: '0px', fontWeight: '700' }],
        'display-lg-mobile': ['28px', { lineHeight: '36px', letterSpacing: '0px', fontWeight: '700' }],
        'headline-lg': ['24px', { lineHeight: '32px', letterSpacing: '0px', fontWeight: '600' }],
        'headline-md': ['18px', { lineHeight: '26px', letterSpacing: '0px', fontWeight: '600' }],
        'title-md': ['15px', { lineHeight: '22px', letterSpacing: '0px', fontWeight: '600' }],
        'body-md': ['14px', { lineHeight: '22px', letterSpacing: '0px', fontWeight: '400' }],
        'body-sm': ['13px', { lineHeight: '20px', letterSpacing: '0px', fontWeight: '400' }],
        'label-lg': ['13px', { lineHeight: '18px', letterSpacing: '0px', fontWeight: '500' }],
        'label-sm': ['11px', { lineHeight: '16px', letterSpacing: '0px', fontWeight: '500' }],
        'mono-sm': ['12px', { lineHeight: '18px', letterSpacing: '0px', fontWeight: '400' }],
        // اختصارات الكيبورد والشارات الصغيرة بخط الكود: الحجم بس
        'mono-xs': '11px',
        // اختصار الكيبورد داخل زر صغير (موافقة/رفض)
        'mono-2xs': '10px',
        // مقاسات الأيقونات (<Ms className="text-icon-md" />): الحجم بس، بدون ارتفاع سطر ولا وزن
        'icon-xs': '12px',
        'icon-sm': '14px',
        'icon-md': '16px',
        'icon-lg': '18px',
        'icon-xl': '20px',
        'icon-2xl': '24px',
      },
      transitionDuration: {
        'state-change': '100ms',
        'surface-enter': '200ms',
        'surface-exit': '150ms',
      },
      transitionDelay: {
        'state-change': '0ms',
        'surface-enter': '0ms',
        'surface-exit': '0ms',
      },
      transitionTimingFunction: {
        'state-change': 'ease-out',
        'surface-enter': 'cubic-bezier(0.2, 0, 0, 1)',
        'surface-exit': 'cubic-bezier(0.3, 0, 1, 1)',
      },
    },
  }
};
