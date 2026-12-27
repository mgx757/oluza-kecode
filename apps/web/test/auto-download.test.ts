import { expect, it } from "vitest";
import type { UpdateInfo } from "@seework/shared";
import { autoDownloadTarget } from "../src/updateModel";

const info = (over: Partial<UpdateInfo> = {}): UpdateInfo => ({
  current: "0.3.0", autoCheck: true, autoDownload: true, beta: false, checking: false, available: true, skipped: [],
  latest: { version: "0.4.0", publishedAt: "", notes: "", url: "https://github.com/mgx757/seework-releases/releases/tag/v0.4.0", sha256: "a".repeat(64) },
  ...over,
});

it("ينزل لحاله بس لو فيه إصدار أحدث له بصمة، والمستخدم ما طفّى الخيار ولا تخطّى الإصدار", () => {
  expect(autoDownloadTarget(info())).toEqual({ version: "0.4.0", sha256: "a".repeat(64) });
  expect(autoDownloadTarget(info({ autoDownload: false }))).toBeNull();
  expect(autoDownloadTarget(info({ available: false }))).toBeNull();
  expect(autoDownloadTarget(info({ latest: { ...info().latest!, sha256: undefined } }))).toBeNull();
  expect(autoDownloadTarget(null)).toBeNull();
});
