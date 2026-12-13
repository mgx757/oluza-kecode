// Tailwind يشتغل على ملفات فيها @tailwind بس (src/seework/seework.css)، وباقي CSS ما يتغيّر
module.exports = {
  plugins: { tailwindcss: { config: "./tailwind.seework.config.cjs" } },
};
