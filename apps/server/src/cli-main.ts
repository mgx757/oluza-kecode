import { main } from "./cli.js";

// مدخل `seework`: exit صريح لأن محرّك أو مؤقّت باقي ما يخلي الأمر يعلّق، بعد ما تنكتب المخرجات
// التطبيق المثبّت يشغّلنا بهذا المتغير: ما نبيه يوصل لأوامر الوكيل (تطبيقات Electron ثانية ما تفتح معه)
delete process.env.ELECTRON_RUN_AS_NODE;
const code = await main(process.argv.slice(2));
await Promise.all([process.stdout, process.stderr].map((s) => new Promise((r) => s.write("", r))));
process.exit(code);
