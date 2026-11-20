import { useEffect, useRef } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, keymap, placeholder } from "@codemirror/view";
import { highlight, theme } from "./CodeEditor";

/**
 * محرر markdown لوثيقة في عقل المشروع (CodeMirror، يُحمَّل عند الحاجة). عرض جديد لكل وثيقة (docKey)،
 * والقيمة الخارجية تتزامن لو تغيّرت من برا (استيراد، رجوع للمحفوظ). Tab ما ينحجز (يبقى للتنقل).
 */
export default function BrainMd(props: { docKey: string; value: string; onChange: (v: string) => void; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          markdown(),
          syntaxHighlighting(highlight),
          theme,
          drawSelection(),
          highlightActiveLine(),
          EditorView.lineWrapping,
          placeholder("اكتب بصيغة markdown: قواعد، قرارات، سياق يحتاجه الوكيل…"),
          EditorView.contentAttributes.of({ "aria-label": props.label, dir: "auto", spellcheck: "false" }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChange.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
  }, [props.docKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== props.value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: props.value } });
  }, [props.value]);

  return <div ref={host} className="br-cm" />;
}
