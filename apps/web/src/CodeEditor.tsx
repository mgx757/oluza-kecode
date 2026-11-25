import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { HighlightStyle, bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { useSetting } from "./appSettings";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, StateEffect, StateField, Text, type Extension } from "@codemirror/state";
import { Decoration, EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { LangId } from "./editorModel";

/**
 * CodeMirror 6 مضمّن في الحزمة (بدون CDN ولا eval؛ أنماطه عبر adoptedStyleSheets فتشتغل تحت CSP صارمة).
 * عرض واحد، ولكل تبويب EditorState محفوظ (فالتراجع لكل ملف يبقى لما تتنقّل بين التبويبات).
 * الألوان من متغيّرات التصميم فتتبع الوضع الفاتح والداكن.
 */

export interface CodeEditorHandle {
  /** نص التبويب الحالي (بـ \n) */
  text(key: string): string | null;
  /** يستبدل محتوى التبويب (إعادة تحميل من القرص) ويعتبره محفوظاً */
  reset(key: string, content: string): void;
  /** النص الحالي صار هو المحفوظ */
  markSaved(key: string, text: string): void;
  drop(key: string): void;
  focus(): void;
  /** أسطر التحديد الحالي (1-based)؛ null = ما فيه تحديد أو التبويب مو الحالي */
  selection(key: string): { from: number; to: number } | null;
  /** ينقل المؤشر للسطر (والعمود) في التبويب الحالي ويمرّره للمنتصف */
  goto(key: string, line: number, col?: number): void;
}

export interface CodeEditorProps {
  /** base = المحفوظ على القرص لو content مسودة ما انحفظت (غير كذا content نفسه هو المحفوظ) */
  active: { key: string; content: string; lang: LangId | null; base?: string } | null;
  readOnly: boolean;
  onDirty: (key: string, dirty: boolean) => void;
  /** تغيّر تحديد التبويب الحالي (أسطر 1-based) أو انمسح */
  onSelection?: (key: string, range: { from: number; to: number } | null) => void;
  /** أسطر تتلوّن بالأخضر في التبويب الحالي (1-based)؛ undefined = اترك الموجود (يتحرّك مع الكتابة) */
  marks?: readonly number[];
}

const LANG: Record<LangId, () => Extension> = {
  javascript: () => javascript(),
  jsx: () => javascript({ jsx: true }),
  typescript: () => javascript({ typescript: true }),
  tsx: () => javascript({ jsx: true, typescript: true }),
  json: () => json(),
  css: () => css(),
  html: () => html(),
  markdown: () => markdown(),
  python: () => python(),
};

export const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: "var(--violet)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--success)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--warning)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--text-3)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--info)" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--accent-text)" },
  { tag: [t.tagName], color: "var(--danger)" },
  { tag: [t.attributeName, t.propertyName], color: "var(--diff-hunk-text)" },
  { tag: [t.heading], color: "var(--accent-text)", fontWeight: "600" },
  { tag: [t.link, t.url], color: "var(--info)", textDecoration: "underline" },
  { tag: t.invalid, color: "var(--danger)" },
]);

export const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--bg-1)", color: "var(--text-1)", fontSize: "var(--fs-13)" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--accent)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--accent-muted) !important" },
  ".cm-gutters": { backgroundColor: "var(--bg-1)", color: "var(--diff-line-num)", border: "none", borderRight: "1px solid var(--border-subtle)" },
  ".cm-activeLine": { backgroundColor: "var(--editor-line)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--editor-line)", color: "var(--text-2)" },
  ".cm-matchingBracket": { backgroundColor: "var(--accent-muted)", outline: "1px solid var(--border-strong)" },
  ".cm-searchMatch": { backgroundColor: "var(--warning-bg)" },
  ".cm-panels": { backgroundColor: "var(--bg-2)", color: "var(--text-1)" },
  ".cm-panels input, .cm-panels button": { fontFamily: "var(--font-ui)" },
});

/** أسطر الوكيل: خلفية خضراء للسطر كله، تتحرّك مع التعديل */
const markLine = Decoration.line({ class: "cm-agent-line" });
const setMarks = StateEffect.define<readonly number[]>();
const buildMarks = (doc: Text, lines: readonly number[]): DecorationSet => Decoration.set(lines.filter((n) => n >= 1 && n <= doc.lines).map((n) => markLine.range(doc.line(n).from)));
const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    for (const e of tr.effects) if (e.is(setMarks)) return buildMarks(tr.state.doc, e.value);
    return set.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** أسطر التحديد (1-based)؛ null = بدون تحديد. تحديد ينتهي عند بداية سطر ما يحسب ذلك السطر */
function linesOf(state: EditorState): { from: number; to: number } | null {
  const { from, to } = state.selection.main;
  if (from === to) return null;
  return { from: state.doc.lineAt(from).number, to: state.doc.lineAt(to - 1 < from ? to : to - 1).number };
}

const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(function CodeEditor(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const states = useRef(new Map<string, EditorState>());
  const saved = useRef(new Map<string, Text>());
  const currentKey = useRef<string | null>(null);
  const readOnlyComp = useRef(new Compartment());
  const onDirty = useRef(props.onDirty);
  const onSelection = useRef(props.onSelection);
  onSelection.current = props.onSelection;
  onDirty.current = props.onDirty;
  const readOnly = useRef(props.readOnly);
  readOnly.current = props.readOnly;

  const roExt = (ro: boolean) => [EditorState.readOnly.of(ro), EditorView.editable.of(!ro)];
  /** إعدادات المحرر: حجم الخط والمسافة البادئة والالتفاف */
  const prefsComp = useRef(new Compartment());
  const fontSize = useSetting<number>("editor.fontSize");
  const tabSize = Number(useSetting<string>("editor.tabSize")) || 2;
  const wrap = useSetting<boolean>("editor.wordWrap");
  const prefsExt = () => [EditorState.tabSize.of(tabSize), indentUnit.of(" ".repeat(tabSize)), EditorView.theme({ "&": { fontSize: `${fontSize}px` } }), wrap ? EditorView.lineWrapping : []];
  useEffect(() => {
    view.current?.dispatch({ effects: prefsComp.current.reconfigure(prefsExt()) });
    // الحالات المحفوظة للتبويبات الثانية تاخذ الإعداد لما تنفتح
    for (const [k, st] of states.current) if (k !== currentKey.current) states.current.set(k, st.update({ effects: prefsComp.current.reconfigure(prefsExt()) }).state);
  }, [fontSize, tabSize, wrap]); // eslint-disable-line react-hooks/exhaustive-deps

  const makeState = (key: string, content: string, lang: LangId | null) =>
    EditorState.create({
      doc: content,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        syntaxHighlighting(highlight),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, ...foldKeymap, indentWithTab]),
        theme,
        prefsComp.current.of(prefsExt()),
        readOnlyComp.current.of(roExt(readOnly.current)),
        lang ? LANG[lang]() : [],
        marksField,
        EditorView.updateListener.of((u) => {
          if (u.selectionSet || u.docChanged) onSelection.current?.(key, linesOf(u.state));
          if (!u.docChanged) return;
          const base = saved.current.get(key);
          onDirty.current(key, !base || !u.state.doc.eq(base));
        }),
      ],
    });

  useEffect(() => {
    const v = new EditorView({ parent: host.current! });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
  }, []);

  // تبديل التبويب: نحفظ حالة الحالي ونركّب حالة الجديد (أو ننشئها)
  const active = props.active;
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    if (currentKey.current && states.current.has(currentKey.current)) states.current.set(currentKey.current, v.state);
    if (!active) {
      currentKey.current = null;
      v.setState(EditorState.create({ doc: "", extensions: [theme, EditorState.readOnly.of(true), EditorView.editable.of(false)] }));
      return;
    }
    let st = states.current.get(active.key);
    if (!st) {
      st = makeState(active.key, active.content, active.lang);
      states.current.set(active.key, st);
      saved.current.set(active.key, active.base === undefined ? st.doc : Text.of(active.base.split(/\r?\n/)));
    }
    currentKey.current = active.key;
    v.setState(st);
    v.dispatch({ effects: readOnlyComp.current.reconfigure(roExt(readOnly.current)) });
  }, [active?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    view.current?.dispatch({ effects: readOnlyComp.current.reconfigure(roExt(props.readOnly)) });
  }, [props.readOnly]);

  const marks = props.marks;
  useEffect(() => {
    if (marks && currentKey.current) view.current?.dispatch({ effects: setMarks.of(marks) });
  }, [marks, active?.key]);

  useImperativeHandle(ref, () => ({
    text(key) {
      const st = key === currentKey.current ? view.current?.state : states.current.get(key);
      return st ? st.doc.toString() : null;
    },
    reset(key, content) {
      const lang = props.active?.key === key ? props.active.lang : null;
      const st = makeState(key, content, lang);
      states.current.set(key, st);
      saved.current.set(key, st.doc);
      if (currentKey.current === key) {
        // المحتوى الجديد ما يرجّعك لأول الملف
        const top = view.current?.scrollDOM.scrollTop ?? 0;
        view.current?.setState(st);
        requestAnimationFrame(() => currentKey.current === key && view.current?.scrollDOM.scrollTo({ top }));
        view.current?.dispatch({ effects: readOnlyComp.current.reconfigure(roExt(readOnly.current)) });
      }
      onDirty.current(key, false);
    },
    markSaved(key, text) {
      const st = key === currentKey.current ? view.current?.state : states.current.get(key);
      if (!st) return;
      // المحفوظ = النص اللي انرسل، فتعديل حصل وقت الحفظ يبقي الملف غير محفوظ
      const base = Text.of(text.split("\n"));
      saved.current.set(key, base);
      onDirty.current(key, !st.doc.eq(base));
    },
    drop(key) {
      states.current.delete(key);
      saved.current.delete(key);
    },
    focus() {
      view.current?.focus();
    },
    goto(key, line, col) {
      const v = view.current;
      if (!v || key !== currentKey.current) return;
      const ln = v.state.doc.line(Math.min(Math.max(1, line), v.state.doc.lines));
      const pos = Math.min(ln.to, ln.from + Math.max(0, (col ?? 1) - 1));
      v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
      v.focus();
    },
    selection(key) {
      const v = view.current;
      if (!v || key !== currentKey.current) return null;
      return linesOf(v.state);
    },
  }));

  return <div ref={host} className="ed-cm" dir="ltr" />;
});

export default CodeEditor;
