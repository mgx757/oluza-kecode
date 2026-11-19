import { createHash } from "node:crypto";

/**
 * هوية المشروع البعيد (مستودع GitHub بدون نسخة محلية): بصمة معرّف GitHub الثابت (node id)،
 * بنفس شكل مفاتيح المشاريع المحلية (32 حرف hex) عشان مخازن العقل والمهام تشتغل عليها.
 */
export const remoteKey = (nodeId: string) => createHash("sha256").update("gh:" + nodeId).digest("hex").slice(0, 32);
