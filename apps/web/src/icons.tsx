// أيقونات خطية بسيطة بنفس السماكة، تاخذ لونها من النص
const base = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export const IconSend = () => (
  <svg {...base} strokeWidth={2.2}>
    <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />
  </svg>
);

export const IconStop = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="7" y="7" width="10" height="10" rx="2.2" fill="currentColor" />
  </svg>
);

export const IconPaperclip = () => (
  <svg {...base}>
    <path d="m20.5 11.2-8.3 8.3a5 5 0 0 1-7.1-7.1l8.3-8.3a3.3 3.3 0 0 1 4.7 4.7l-8.3 8.3a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6" />
  </svg>
);

export const IconFolder = () => (
  <svg {...base}>
    <path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
  </svg>
);

export const IconChevron = () => (
  <svg {...base} strokeWidth={2.2}>
    <path d="m7 10 5 5 5-5" />
  </svg>
);

export const IconCheck = () => (
  <svg {...base} strokeWidth={2.4}>
    <path d="m5.5 12.5 4.2 4.2 8.8-9.2" />
  </svg>
);

export const IconClose = () => (
  <svg {...base} strokeWidth={2.2}>
    <path d="M7 7l10 10M17 7 7 17" />
  </svg>
);

export const IconUp = () => (
  <svg {...base} strokeWidth={2.1}>
    <path d="M12 18V6M7 11l5-5 5 5" />
  </svg>
);

export const IconDrive = () => (
  <svg {...base}>
    <rect x="3.5" y="6" width="17" height="12" rx="2.2" />
    <path d="M7.5 14.5h.01M11 14.5h5" />
  </svg>
);
