// يوقّع التحديث بمفتاح SeeWork ويكتب <file>.sig، وينشره مستودع الإصدارات جنب المثبّت (apps/desktop/updater.cjs يتحقق منه).
// الاستخدام: UPDATE_SIGNING_KEY=<PEM> node scripts/sign-update.mjs <version> <file>   ويطبع SHA256
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const { UPDATE_KEY, updateMessage } = createRequire(import.meta.url)("../apps/desktop/updater.cjs");
const [version, file] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+(?:-(?:beta|rc)\.\d+)?$/.test(version ?? "") || !file) throw new Error("usage: sign-update.mjs <version> <file>");
if (!process.env.UPDATE_SIGNING_KEY) throw new Error("UPDATE_SIGNING_KEY is not set.");

const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
const signature = sign(null, updateMessage(version, sha256), createPrivateKey(process.env.UPDATE_SIGNING_KEY));
// مفتاح غير اللي داخل التطبيق: التطبيقات المثبّتة بترفضه، فما ننشره
const key = createPublicKey({ key: Buffer.from(process.env.UPDATE_PUBLIC_KEY ?? UPDATE_KEY, "base64"), format: "der", type: "spki" });
if (!verify(null, updateMessage(version, sha256), key, signature)) throw new Error("The signing key doesn't match the key inside the app.");
writeFileSync(`${file}.sig`, `${signature.toString("base64")}\n`);
console.log(sha256);
