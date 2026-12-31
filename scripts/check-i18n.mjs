import ts from "typescript";
import { english } from "../lib/english.ts";

export function checkTranslations(file, text, translations, fail) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t") {
      const key = node.arguments[0];
      if (key && ts.isStringLiteralLike(key)) {
        translations.add(key.text);
        if (!Object.hasOwn(english, key.text) || !english[key.text].trim()) {
          const { line } = source.getLineAndCharacterOfPosition(key.getStart(source));
          fail(`第 ${line + 1} 行缺少英文翻译 ${JSON.stringify(key.text)}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
