import type { EngineAdapter, EngineHost, EngineStartOptions, SavedAttachment } from "../src/engines/types.js";

/** محرّك وهمي للاختبارات: نحرّك host يدوياً بدون أي اتصال بنموذج */
export class FakeAdapter implements EngineAdapter {
  readonly id = "claude-code" as const;
  host!: EngineHost;
  options!: EngineStartOptions;
  sent: string[] = [];
  closed = false;

  constructor(readonly reportsCost = true) {}

  start(options: EngineStartOptions, host: EngineHost) {
    this.options = options;
    this.host = host;
  }
  send(text: string, _attachments: SavedAttachment[]) {
    this.sent.push(text);
  }
  async interrupt() {}
  close() {
    this.closed = true;
  }
}
