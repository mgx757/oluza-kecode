/**
 * معاينة نظام تصميم SeeWork (S2): المتغيّرات والمكوّنات الأساسية بالوضعين.
 * وضع التطوير بس: main.tsx يحمّلها من /__design داخل import.meta.env.DEV، فما تدخل في بناء الإنتاج
 * (test/dev-tools.test.ts يتأكد في بناء الإنتاج).
 */
import { useEffect, useState } from "react";
import "./design-preview.css";
import { IconCheck, IconClose, IconFolder, IconSearch, IconSettings, IconTerminal } from "./icons";
import { applyTheme, type Theme } from "./theme";
import { activeSkin, selectSkin, SKINS, type Skin } from "./skin";

export const DESIGN_PREVIEW_MARKER = "seework-design-preview";

const SURFACES = ["--surface", "--canvas-inset", "--panel", "--raised", "--hover", "--soft"];
const LINES = ["--line", "--line-strong", "--control-line"];
const TEXT = ["--ink", "--muted", "--oluza", "--success", "--signal", "--danger"];
const WASHES: Array<[string, string]> = [
  ["--add-bg", "--success"],
  ["--del-bg", "--danger"],
  ["--signal-wash", "--signal"],
];

function Swatch(props: { name: string; text?: string }) {
  return (
    <div className="dp-swatch">
      <span className="dp-chip" style={{ background: `var(${props.name})`, color: props.text ? `var(${props.text})` : undefined }}>
        {props.text ? "نص Aa" : ""}
      </span>
      <code dir="ltr">{props.text ? `${props.text} / ${props.name}` : props.name}</code>
    </div>
  );
}

export function DesignPreview() {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark"));
  const [skin, setSkin] = useState<Skin>(activeSkin);
  useEffect(() => applyTheme(theme), [theme]);

  return (
    <main className="dp" data-marker={DESIGN_PREVIEW_MARKER} dir="rtl" lang="ar">
      <header className="dp-head">
        <h1>نظام التصميم</h1>
        <div className="seg" role="group" aria-label="الثيم">
          {SKINS.map((value) => (
            <label key={value} className={skin === value ? "on" : ""}>
              <input
                type="radio"
                name="dp-skin"
                checked={skin === value}
                onChange={() => {
                  selectSkin(value);
                  setSkin(value);
                }}
              />
              {value}
            </label>
          ))}
        </div>
        <div className="seg" role="group" aria-label="الوضع">
          {(["dark", "light"] as const).map((value) => (
            <label key={value} className={theme === value ? "on" : ""}>
              <input type="radio" name="dp-theme" checked={theme === value} onChange={() => setTheme(value)} />
              {value === "dark" ? "داكن" : "فاتح"}
            </label>
          ))}
        </div>
      </header>

      <section>
        <h2>الأسطح</h2>
        <div className="dp-grid">{SURFACES.map((name) => <Swatch key={name} name={name} />)}</div>
        <h2>الخطوط الفاصلة</h2>
        <div className="dp-grid">{LINES.map((name) => <Swatch key={name} name={name} />)}</div>
        <h2>النصوص على السطح</h2>
        <div className="dp-grid">{TEXT.map((name) => <Swatch key={name} name="--surface" text={name} />)}</div>
        <h2>الحالات</h2>
        <div className="dp-grid">{WASHES.map(([bg, fg]) => <Swatch key={bg} name={bg} text={fg} />)}</div>
      </section>

      <section>
        <h2>الخطوط</h2>
        <p className="dp-display">عنوان كبير · SeeWork</p>
        <p className="dp-headline">إعادة هيكلة نظام الصلاحيات</p>
        <p>نص عادي بحجم 14px. الوكيل يقترح تعديلات، وكل تعديل يمر على موافقتك.</p>
        <p className="muted small-text">نص ثانوي صغير · قبل 4 دقائق</p>
        <p dir="ltr" className="mono">src/permission-policy.mjs · +14 −6 · pnpm -r --no-bail test</p>
      </section>

      <section>
        <h2>الأزرار</h2>
        <div className="row dp-wrap">
          <button className="btn primary">موافقة مرة واحدة</button>
          <button className="btn">رفض</button>
          <button className="btn danger primary">موافقة رغم الخطر</button>
          <button className="btn small">صغير</button>
          <button className="btn" disabled>معطّل</button>
          <button className="icon-btn" aria-label="بحث"><IconSearch /></button>
          <button className="icon-btn outline" aria-label="الإعدادات"><IconSettings /></button>
          <button className="icon-btn primary" aria-label="تم"><IconCheck /></button>
        </div>
        <h2>الحقول</h2>
        <div className="dp-form">
          <input className="input" placeholder="ابحث في المشاريع والمحادثات…" />
          <textarea className="textarea" rows={3} placeholder="اكتب طلبك أو وجّه الوكيل للتعديل التالي…" />
          <label className="check-row">
            <input type="checkbox" defaultChecked /> الموافقة اليدوية قبل أوامر البناء
          </label>
          <div className="seg">
            <label className="on"><input type="radio" name="dp-seg" defaultChecked />الكل</label>
            <label><input type="radio" name="dp-seg" />متصل</label>
            <label><input type="radio" name="dp-seg" />غير متصل</label>
          </div>
        </div>
        <h2>الشارات</h2>
        <div className="row dp-wrap">
          <span className="sw-badge">محلي</span>
          <span className="sw-badge success"><IconCheck /> متصل</span>
          <span className="sw-badge warning">ينتظر موافقة</span>
          <span className="sw-badge error"><IconClose /> فشل</span>
        </div>
      </section>

      <section>
        <h2>بطاقة وقائمة</h2>
        <div className="dp-cards">
          <div className="dp-card">
            <div className="row">
              <IconFolder />
              <strong>SeeWork-UI</strong>
              <span className="sw-badge push">محلي</span>
            </div>
            <p className="muted small-text mono" dir="ltr">C:\Users\dev\SeeWork-UI</p>
          </div>
          <div className="menu dp-menu" role="menu">
            <button role="menuitem" className="dp-item"><IconTerminal /> فتح الطرفية</button>
            <button role="menuitem" className="dp-item"><IconSettings /> الإعدادات</button>
          </div>
        </div>
      </section>

      <section>
        <h2>الـ diff</h2>
        <div className="diff-body" dir="ltr">
          <div className="diff-row"><span className="ln">41</span><span className="sign"> </span><code>const target = resolve(root, input);</code></div>
          <div className="diff-row del"><span className="ln">42</span><span className="sign">-</span><code>return !target.includes("..");</code></div>
          <div className="diff-row add"><span className="ln">42</span><span className="sign">+</span><code>return target.startsWith(resolve(root));</code></div>
        </div>
      </section>
    </main>
  );
}
