import { readFileSync, readdirSync } from "node:fs";
import { english } from "../lib/english.ts";

const errors = [];
let privacy = 0, gradients = 0;
const translations = new Set();
const hero = new Map([[".hero", "linear"], [".hero-art::before", "radial"]]);

for (const file of readdirSync("app", { recursive: true })) {
  if (!/\.(css|[jt]sx?)$/.test(file)) continue;
  const source = readFileSync("app/" + file, "utf8");
  const fail = message => errors.push(`app/${file} — ${message}`);

  if (file.endsWith(".css")) {
    const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, query] of css.matchAll(/@media\b([^{]+)/gi)) {
      const rest = query.replace(/\(\s*(?:max-width\s*:\s*(?:635|1140)|min-width\s*:\s*(?:636|1141|1280))px\s*\)/gi, "");
      if (/\bwidth\b/i.test(rest)) fail("非标准视口断点 " + query.trim());
    }
    // Check declaration blocks at any nesting depth, including media and container queries.
    for (const [, head, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = head.trim();
      if (selector !== ":root") {
        const gradient = file === "globals.css" && hero.get(selector);
        const colors = gradient ? body.replace(new RegExp(gradient + "-gradient\\([^)]+\\)", "g"), value => {
          gradients += value.match(/#[\da-f]{3,8}\b/gi)?.length ?? 0;
          return "";
        }) : body;
        if (/#[\da-f]{3,8}\b/i.test(colors)) fail(selector + " 的颜色应使用语义变量");
      }
      for (const [, z] of body.matchAll(/\bz-index\s*:\s*([^;]+)/gi)) {
        if (!/^var\(--z-[\w-]+\)$/.test(z.trim())) fail(selector + " 的 z-index 应使用 --z-*");
      }
      if (/font-weight\s*:\s*(?![4567]00\b)\d/i.test(body)) fail(selector + " 字重只能为 400 / 500 / 600 / 700");
      if (/cursor\s*:\s*wait\b/i.test(body) && (!/\[aria-busy=["']?true["']?\]/.test(selector) || /:disabled/.test(selector))) fail(selector + " 等待光标只用于忙碌态");
      if (/\bth\b/i.test(selector) && /display\s*:\s*contents\b/i.test(body)) fail(selector + " 必须保留表头语义");
      if (file === "mobile.css" && /\.lifecycle\b/.test(selector) && /\b(?:width|inline-size)\s*:/i.test(body)) fail("抽屉尺寸由 position-lifecycle.css 管理");
    }
    if (file === "mobile.css") {
      const touch = css.replace(/\s+/g, "").split("@media(max-width:635px),(pointer:coarse){")[1]?.split("@media")[0] ?? "";
      if (!touch.includes("input,select,textarea{font-size:max(1rem,16px)!important")) fail("缺少触控输入框防缩放规则");
      if (!/button,[^{]*\{(?=[^}]*min-height:44px\b)(?=[^}]*min-width:44px\b)/.test(touch)) fail("缺少 44×44px 触控底线");
      if (!touch || !css.includes("select:focus")) fail("聚焦选择框时须隐藏底栏");
    }
    continue;
  }

  if (file !== "select.tsx" && /<select\b/.test(source)) fail("请复用 Select");
  if (/返回仓位概览|Back to (?:position )?overview/i.test(source)) fail("请复用 DashboardLayout");
  if (file === "request-trader/trader-request-form.tsx" && !/<DashboardLayout\b/.test(source)) fail("申请页缺少统一布局");
  if (file !== "modal-dialog.tsx" && /<dialog\b/.test(source)) fail("请复用 ModalDialog");
  privacy += source.match(/<PrivacyButton\b/g)?.length ?? 0;
  for (const [thead] of source.matchAll(/<thead\b[^>]*>[\s\S]*?<\/thead>/g)) {
    for (const [th] of thead.matchAll(/<th\b[^>]*>/g)) {
      if (!/\sscope\s*=\s*["']col["']/.test(th)) fail("列头缺少 scope=\"col\" " + th);
    }
  }
  for (const [, double, single, template] of source.matchAll(/\bt\(\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`)\s*\)/g)) {
    const key = double ?? single ?? template;
    if (template?.includes("${")) continue;
    translations.add(key);
    if (!Object.hasOwn(english, key) || !english[key].trim()) fail("缺少英文翻译 " + key);
  }
}
if (gradients > 6) errors.push("Hero 渐变最多保留 6 处 Hex 色值");
if (privacy !== 1) errors.push("仅共享页脚可渲染一次 PrivacyButton");
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`UI check passed · CSS, navigation, dialogs, forms, tables, ${translations.size} translation keys`);
}
